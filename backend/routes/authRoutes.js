const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const Admin = require("../models/Admin");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { roleOf } = require("../utils/adminPermissions");
const { checkPassword } = require("../utils/adminPolicy");
const mongoose = require("mongoose");
const { createLoginGuard } = require("../utils/loginGuard");
const { attach } = require("../utils/loginGuardStore");
const LoginThrottle = require("../models/LoginThrottle");
const audit = require("../utils/audit");
const alerts = require("../utils/adminAlerts");
const { createRateLimiter } = require("../utils/rateLimit");
const PasswordReset = require("../models/PasswordReset");
const { mailAvailable } = require("../utils/mailer");
const { sendAdminResetEmail } = require("../utils/playerEmails");

const router = express.Router();

// There is deliberately no public "register" route: anyone who could reach it
// got full admin access. Create admins from the server side (createAdmin.js).

// Wrong passwords lock an account + address pair (see utils/loginGuard.js). The address comes from req.ip, which is
// only the visitor's real address when "trust proxy" is set correctly (server.js, utils/runtimeSettings.js).
// The counters are also saved in the database (utils/loginGuardStore.js) and loaded again when the server starts, so a restart
// does not clear a lock. Without a database connection (unit tests) it is memory only, as before.
const loginStore = attach({ createGuard: createLoginGuard, Model: LoginThrottle, mongoose });
const loginGuard = loginStore.guard;
// Every attempt counts, right or wrong: each one costs the server a slow password check.
const loginAttemptLimiter = createRateLimiter({
    envKey: "RATE_LIMIT_ADMIN_LOGIN_MAX",
    defaultMax: 40,
    message: "Too many sign-in attempts from your network."
});

const BAD_LOGIN = { success: false, message: "Invalid email or password" };
const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };

// Used when the e-mail is unknown, so a wrong e-mail and a wrong password take the same time to answer.
let dummyHash = null;
const getDummyHash = () => dummyHash || (dummyHash = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12));

// Only tidies the address (the same way the account was saved). It does not judge the format, so every admin who
// could sign in before can still sign in.
function loginEmail(value) {
    if (typeof value !== "string") return null;
    const email = value.trim().toLowerCase();
    return email && email.length <= 254 ? email : null;
}

function signToken(admin) {
    return jwt.sign(
        { adminId: String(admin._id), email: admin.email, tv: admin.tokenVersion || 0 },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1d" }
    );
}

// ==========================================
// ADMIN LOGIN
// POST /api/auth/login
// ==========================================
router.post("/login", loginAttemptLimiter, async (req, res) => {
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const email = loginEmail(body.email);
        const password = typeof body.password === "string" ? body.password : "";

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email and password are required"
            });
        }
        if (password.length > 1024) return res.status(401).json(BAD_LOGIN);

        const gate = loginGuard.check(email, req.ip);
        if (!gate.allowed) {
            audit.record(audit.buildEvent(req, { action: "auth.login", outcome: "denied", status: 429, reason: "locked after repeated wrong passwords" }));
            res.set("Retry-After", String(gate.retryAfterSeconds));
            return res.status(429).json({
                success: false,
                message: "Too many failed sign-in attempts. Please wait a few minutes and try again.",
                retryAfterSeconds: gate.retryAfterSeconds
            });
        }

        const admin = await Admin.findOne({ email });
        const passwordOk = await bcrypt.compare(password, admin ? admin.password : getDummyHash());

        if (!admin || !passwordOk || admin.active === false) {
            const justLocked = loginGuard.fail(email, req.ip);
            const why = !admin ? "unknown account" : admin.active === false && passwordOk ? "account switched off" : "wrong password";
            audit.record(audit.buildEvent(req, { action: "auth.login", outcome: "failed", status: 401, reason: why, admin: admin ? { _id: admin._id, email: admin.email, role: roleOf(admin) } : null }));
            if (justLocked) {
                audit.record(audit.buildEvent(req, { action: "auth.lock", outcome: "denied", status: 429, reason: "locked after repeated wrong passwords", admin: admin ? { _id: admin._id, email: admin.email, role: roleOf(admin) } : null }));
                // one alert per account per hour; it names no e-mail and no address
                await alerts.raise("sign_in_locked", { targets: admin ? { admin: String(admin._id) } : {}, dedupe: `${admin ? String(admin._id) : "unknown"}:${new Date().toISOString().slice(0, 13)}` });
            }
            return res.status(401).json(BAD_LOGIN);
        }

        // A temporary password that was never used within its time is dead. Said only AFTER the password was right,
        // so it does not tell a stranger anything; the owner issues a new one.
        if (admin.mustChangePassword === true && admin.tempPasswordExpiresAt && admin.tempPasswordExpiresAt.getTime() <= Date.now()) {
            return res.status(403).json({
                success: false,
                message: "Your temporary password has expired. Ask an owner to create a new one for you.",
                code: "TEMP_PASSWORD_EXPIRED"
            });
        }

        loginGuard.success(email, req.ip);
        await Admin.updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date() } });
        audit.record(audit.buildEvent(req, { action: "auth.login", outcome: "success", status: 200, admin: { _id: admin._id, email: admin.email, role: roleOf(admin) } }));

        // Same reply shape as before.
        res.status(200).json({
            success: true,
            message: "Login successful",
            token: signToken(admin),
            admin: {
                id: admin._id,
                name: admin.name,
                email: admin.email,
                role: roleOf(admin),
                // Only present when true, so the reply is unchanged for everyone else. While true the account can do nothing
                // except change its password (POST /api/auth/change-password).
                ...(admin.mustChangePassword === true ? { mustChangePassword: true } : {})
            }
        });

    } catch (error) {
        console.error("Admin login failed:", error && error.name);
        res.status(500).json({ ...SERVER_ERROR, message: "Login failed" });
    }
});

// ==========================================
// FORGOT / RESET PASSWORD (by e-mail)
// POST /api/auth/forgot-password { email }  -> always the same answer, whether or not the address is an admin
// POST /api/auth/reset-password  { token, newPassword }
// The link carries a random token; only its hash is stored. One use, 30 minutes. Choosing a new password signs every other session out.
// ==========================================
const RESET_MINUTES = 30;
const resetLimiter = createRateLimiter({ envKey: "RATE_LIMIT_ADMIN_RESET_MAX", defaultMax: 10, message: "Too many password-reset attempts from your network." });
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const adminSiteUrl = () => String(process.env.ADMIN_SITE_URL || "").replace(/\/+$/, "");

router.post("/forgot-password", resetLimiter, async (req, res) => {
    try {
        if (!mailAvailable() || !adminSiteUrl()) {
            return res.status(503).json({ success: false, code: "RESET_UNAVAILABLE", message: "Password reset by e-mail is not switched on. Ask an owner to issue you a temporary password." });
        }
        const email = loginEmail(req.body && req.body.email);
        const SAME = { success: true, message: "If this e-mail belongs to an admin account, a reset link has been sent. It works for 30 minutes." };
        if (!email) return res.status(200).json(SAME);
        const admin = await Admin.findOne({ email });
        if (admin && admin.active !== false) {
            // One live request per account at a time: asking again within two minutes does nothing new.
            const recent = await PasswordReset.findOne({ admin: admin._id, createdAt: { $gt: new Date(Date.now() - 2 * 60000) } }).select("_id");
            if (!recent) {
                const token = crypto.randomBytes(32).toString("base64url");
                const now = Date.now();
                await PasswordReset.create({ _id: hashToken(token), admin: admin._id, expiresAt: new Date(now + RESET_MINUTES * 60000), removeAt: new Date(now + 86400000) });
                const link = `${adminSiteUrl()}/reset-password#token=${token}`; // in the fragment: it never reaches a server log
                await sendAdminResetEmail({ adminId: String(admin._id), to: admin.email, link, minutes: RESET_MINUTES, token });
                audit.record(audit.buildEvent(req, { action: "auth.reset_requested", outcome: "success", status: 200, admin: { _id: admin._id, email: admin.email, role: roleOf(admin) } }));
            }
        } else {
            await bcrypt.compare("x", getDummyHash()); // similar time for unknown addresses
        }
        res.status(200).json(SAME);
    } catch (error) {
        console.error("Forgot password failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/reset-password", resetLimiter, async (req, res) => {
    const BAD = { success: false, message: "This reset link is not valid or has expired. Ask for a new one." };
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const token = typeof body.token === "string" ? body.token : "";
        const next = typeof body.newPassword === "string" ? body.newPassword : "";
        if (!token || token.length > 200) return res.status(400).json(BAD);
        // Claim the token FIRST (one use), then check the password rules; a weak password gives the token back.
        const row = await PasswordReset.findOneAndUpdate({ _id: hashToken(token), usedAt: { $exists: false }, expiresAt: { $gt: new Date() } }, { $set: { usedAt: new Date() } }, { returnDocument: "after" });
        if (!row) return res.status(400).json(BAD);
        const admin = await Admin.findById(row.admin);
        if (!admin || admin.active === false) return res.status(400).json(BAD);
        const policy = checkPassword(next, { email: admin.email, name: admin.name });
        if (!policy.ok) {
            await PasswordReset.updateOne({ _id: row._id }, { $unset: { usedAt: 1 } });
            return res.status(400).json({ success: false, message: policy.problems.join(" ") });
        }
        admin.password = await bcrypt.hash(next, 12);
        admin.tokenVersion = (admin.tokenVersion || 0) + 1;
        admin.mustChangePassword = undefined;
        admin.tempPasswordExpiresAt = undefined;
        admin.passwordChangedAt = new Date();
        await admin.save();
        await PasswordReset.updateMany({ admin: admin._id, usedAt: { $exists: false } }, { $set: { usedAt: new Date() } }); // other open links die too
        loginGuard.success(admin.email, req.ip);
        audit.record(audit.buildEvent(req, { action: "auth.reset_done", outcome: "success", status: 200, admin: { _id: admin._id, email: admin.email, role: roleOf(admin) } }));
        res.json({ success: true, message: "Password changed. Please sign in with the new password." });
    } catch (error) {
        console.error("Reset password failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ==========================================
// WHO AM I
// GET /api/auth/me
// ==========================================
router.get("/me", protect, requirePermission("account.self"), (req, res) => {
    res.json({ success: true, admin: { id: req.admin.adminId, name: req.admin.name, email: req.admin.email, role: req.admin.role, ...(req.admin.mustChangePassword ? { mustChangePassword: true } : {}) } });
});

// ==========================================
// CHANGE MY PASSWORD
// POST /api/auth/change-password
// Signs every other session out (tokenVersion) and returns a fresh token for this one.
// ==========================================
router.post("/change-password", protect, requirePermission("account.self"), async (req, res) => {
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
        const next = typeof body.newPassword === "string" ? body.newPassword : "";

        const admin = await Admin.findById(req.admin.adminId);
        if (!admin || !current || !(await bcrypt.compare(current, admin.password))) {
            return res.status(401).json({ success: false, message: "Your current password is not correct." });
        }
        const policy = checkPassword(next, { email: admin.email, name: admin.name });
        if (!policy.ok) return res.status(400).json({ success: false, message: policy.problems.join(" ") });
        if (next === current) {
            return res.status(400).json({ success: false, message: "Choose a password you have not used before." });
        }

        admin.password = await bcrypt.hash(next, 12);
        admin.tokenVersion = (admin.tokenVersion || 0) + 1;
        // Choosing a new password ends the "temporary" state: the old (temporary) password no longer matches anything.
        admin.mustChangePassword = undefined;
        admin.tempPasswordExpiresAt = undefined;
        admin.passwordChangedAt = new Date();
        await admin.save();

        res.json({ success: true, message: "Password changed. Other sessions were signed out.", token: signToken(admin) });
    } catch (error) {
        console.error("Change password failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// Exposed so tests can reset the lock between cases.
router.loginGuard = loginGuard;
router.loginStore = loginStore;
router.signToken = signToken;
router.loginAttemptLimiter = loginAttemptLimiter;

module.exports = router;
