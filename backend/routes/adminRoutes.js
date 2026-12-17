"use strict";

// Admin area: "my account" and the admin TEAM (P4 Step 2).
//
//   GET  /api/admin/me                           who I am, my role, what I may do (permission names)
//   POST /api/admin/me/sign-out-everywhere       cancel every other session of mine; returns a fresh token
//   GET  /api/admin/team                         owner only: list the admin accounts
//   POST /api/admin/team                         owner only: add an admin (shows a one-time temporary password)
//   PUT  /api/admin/team/:id                     owner only: change name and/or role
//   POST /api/admin/team/:id/deactivate          owner only: switch an account off (signs it out at once)
//   POST /api/admin/team/:id/activate            owner only: switch it back on
//   POST /api/admin/team/:id/reset-password      owner only: new one-time temporary password (signs the account out)
//   POST /api/admin/team/:id/unlock              owner only: lift the sign-in lock on an account
//
// Rules (each has a test): the last active owner can never be switched off or demoted; nobody changes their own role,
// switches themself off or resets their own password here (they use "change password"); a temporary password is generated
// by the server, shown ONCE, stored only as a hash, expires after 7 days if unused and stops working the moment the new
// password is chosen; until then the account can do nothing but change its password. Accounts are never deleted.

const express = require("express");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const Admin = require("../models/Admin");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const authRoutes = require("./authRoutes");
const { ROLES, PERMISSION_NAMES, roleOf, can } = require("../utils/adminPermissions");
const { normaliseEmail } = require("../utils/adminPolicy");
const { generateTempPassword, tempPasswordExpiry } = require("../utils/tempPassword");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });

// ---- one team change at a time (in this server process), so two owners cannot both remove the last owner ----
let tail = Promise.resolve();
function exclusive(task) {
    const run = tail.then(task, task);
    tail = run.then(() => undefined, () => undefined);
    return run;
}

// Accounts saved before roles existed have no role and count as owners (utils/adminPermissions.js).
const OWNER_FILTER = { active: { $ne: false }, $or: [{ role: "owner" }, { role: { $exists: false } }, { role: null }] };
const countOtherActiveOwners = (excludeId) => Admin.countDocuments({ ...OWNER_FILTER, _id: { $ne: excludeId } });
const countActiveOwners = () => Admin.countDocuments(OWNER_FILTER);

const isId = (value) => typeof value === "string" && mongoose.Types.ObjectId.isValid(value) && /^[a-f0-9]{24}$/i.test(value);

function cleanName(value) {
    if (typeof value !== "string") return null;
    const name = value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
    return name.length >= 2 && name.length <= 80 ? name : null;
}

function describe(admin) {
    return {
        id: String(admin._id),
        name: admin.name,
        email: admin.email,
        role: roleOf(admin),
        roleSaved: !!admin.role,                       // false = an older account that counts as owner but has no role saved yet
        active: admin.active !== false,
        mustChangePassword: admin.mustChangePassword === true,
        tempPasswordExpiresAt: admin.mustChangePassword === true && admin.tempPasswordExpiresAt ? admin.tempPasswordExpiresAt : null,
        lastLoginAt: admin.lastLoginAt || null,
        passwordChangedAt: admin.passwordChangedAt || null,
        createdAt: admin.createdAt || null,
        createdBy: admin.createdBy && admin.createdBy.email ? admin.createdBy.email : null,
        disabledAt: admin.disabledAt || null,
        disabledBy: admin.disabledBy && admin.disabledBy.email ? admin.disabledBy.email : null
    };
}

// The reply that carries a temporary password must never be stored by a browser or a proxy.
function noStore(res) {
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
}

const note = (res, detail, adminId) => {
    res.locals.auditDetail = detail;
    if (adminId) res.locals.auditTargets = { admin: String(adminId) };
};

// ---------------------------------------------------------------- my account
router.get("/me", protect, requirePermission("account.self"), async (req, res) => {
    try {
        const admin = await Admin.findById(req.admin.adminId).select("-password").lean();
        if (!admin) return fail(res, 401, "Invalid or expired token");
        const role = roleOf(admin);
        res.json({
            success: true,
            admin: {
                id: String(admin._id), name: admin.name, email: admin.email, role,
                mustChangePassword: admin.mustChangePassword === true,
                lastLoginAt: admin.lastLoginAt || null,
                passwordChangedAt: admin.passwordChangedAt || null
            },
            // What this admin may do, by permission name (see docs/admin-roles.md). For showing / hiding buttons only: the server
            // enforces every one of these again on each request.
            permissions: admin.mustChangePassword === true ? ["account.self"] : PERMISSION_NAMES.filter((p) => can(role, p))
        });
    } catch (error) {
        console.error("Admin me failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/me/sign-out-everywhere", protect, requirePermission("account.self"), async (req, res) => {
    try {
        const admin = await Admin.findOneAndUpdate({ _id: req.admin.adminId }, { $inc: { tokenVersion: 1 } }, { new: true });
        if (!admin) return fail(res, 401, "Invalid or expired token");
        res.json({ success: true, message: "Every other session was signed out.", token: authRoutes.signToken(admin) });
    } catch (error) {
        console.error("Sign out everywhere failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- the team (owner only)
router.get("/team", protect, requirePermission("team.view"), async (req, res) => {
    try {
        const admins = await Admin.find().select("-password").sort({ createdAt: 1 }).lean();
        res.json({
            success: true,
            admins: admins.map(describe),
            activeOwners: admins.filter((a) => a.active !== false && roleOf(a) === "owner").length,
            roles: ROLES
        });
    } catch (error) {
        console.error("Team list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/team", protect, requirePermission("team.manage"), (req, res) => exclusive(async () => {
    try {
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const name = cleanName(body.name);
        const email = normaliseEmail(body.email);
        if (!name) return fail(res, 400, "Enter the person's name (2 to 80 characters).", "INVALID_NAME");
        if (!email) return fail(res, 400, "Enter a valid e-mail address.", "INVALID_EMAIL");
        if (typeof body.role !== "string" || !ROLES.includes(body.role)) {
            return fail(res, 400, `Choose a role: ${ROLES.join(", ")}.`, "INVALID_ROLE");
        }
        if (await Admin.findOne({ email }).select("_id").lean()) {
            return fail(res, 409, "An admin with this e-mail address already exists.", "EMAIL_TAKEN");
        }

        const temporaryPassword = generateTempPassword();
        const expires = tempPasswordExpiry();
        let created;
        try {
            created = await Admin.create({
                name, email, role: body.role, password: await bcrypt.hash(temporaryPassword, 12),
                mustChangePassword: true, tempPasswordExpiresAt: expires,
                createdBy: { adminId: req.admin.adminId, email: req.admin.email }
            });
        } catch (error) {
            if (error && error.code === 11000) return fail(res, 409, "An admin with this e-mail address already exists.", "EMAIL_TAKEN");
            throw error;
        }
        note(res, `created ${body.role} account`, created._id);
        noStore(res);
        res.status(201).json({
            success: true,
            message: "Admin added. Give them the temporary password now: it is shown only this once and cannot be looked up later.",
            admin: describe(created),
            temporaryPassword,
            temporaryPasswordExpiresAt: expires
        });
    } catch (error) {
        console.error("Team add failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
}));

router.put("/team/:id", protect, requirePermission("team.manage"), (req, res) => exclusive(async () => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Admin not found.");
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const target = await Admin.findById(req.params.id);
        if (!target) return fail(res, 404, "Admin not found.");
        const self = String(target._id) === req.admin.adminId;

        const set = {};
        if (body.name !== undefined) {
            const name = cleanName(body.name);
            if (!name) return fail(res, 400, "Enter the person's name (2 to 80 characters).", "INVALID_NAME");
            if (name !== target.name) set.name = name;
        }
        const before = roleOf(target);
        if (body.role !== undefined) {
            if (typeof body.role !== "string" || !ROLES.includes(body.role)) return fail(res, 400, `Choose a role: ${ROLES.join(", ")}.`, "INVALID_ROLE");
            if (self && body.role !== before) return fail(res, 400, "You cannot change your own role. Ask another owner.", "CANNOT_CHANGE_OWN_ROLE");
            if (body.role !== before || !target.role) {
                if (target.active !== false && before === "owner" && body.role !== "owner" && (await countOtherActiveOwners(target._id)) === 0) {
                    return fail(res, 409, "This is the last active owner. Make another owner first.", "LAST_OWNER");
                }
                set.role = body.role;
            }
        }
        if (!Object.keys(set).length) return fail(res, 400, "Nothing to change.", "NOTHING_TO_CHANGE");

        await Admin.updateOne({ _id: target._id }, { $set: set });
        // Two servers could both pass the check above; if no active owner is left, put the old role back.
        if (set.role && set.role !== "owner" && before === "owner" && (await countActiveOwners()) === 0) {
            await Admin.updateOne({ _id: target._id }, target.role ? { $set: { role: target.role } } : { $unset: { role: "" } });
            return fail(res, 409, "This is the last active owner. Make another owner first.", "LAST_OWNER");
        }
        const fresh = await Admin.findById(target._id).select("-password").lean();
        note(res, [set.role ? `role ${before} -> ${set.role}` : "", set.name ? "name changed" : ""].filter(Boolean).join("; "), target._id);
        res.json({ success: true, message: "Saved.", admin: describe(fresh) });
    } catch (error) {
        console.error("Team change failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
}));

router.post("/team/:id/deactivate", protect, requirePermission("team.manage"), (req, res) => exclusive(async () => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Admin not found.");
        const target = await Admin.findById(req.params.id);
        if (!target) return fail(res, 404, "Admin not found.");
        if (String(target._id) === req.admin.adminId) return fail(res, 400, "You cannot switch off your own account.", "CANNOT_DISABLE_SELF");
        if (target.active === false) return res.json({ success: true, message: "Already switched off.", admin: describe(target) });
        if (roleOf(target) === "owner" && (await countOtherActiveOwners(target._id)) === 0) {
            return fail(res, 409, "This is the last active owner. Make another owner first.", "LAST_OWNER");
        }
        await Admin.updateOne({ _id: target._id }, {
            $set: { active: false, disabledAt: new Date(), disabledBy: { adminId: req.admin.adminId, email: req.admin.email } },
            $inc: { tokenVersion: 1 }
        });
        if ((await countActiveOwners()) === 0) {
            await Admin.updateOne({ _id: target._id }, { $set: { active: true }, $unset: { disabledAt: "", disabledBy: "" } });
            return fail(res, 409, "This is the last active owner. Make another owner first.", "LAST_OWNER");
        }
        note(res, "account switched off", target._id);
        res.json({ success: true, message: "Switched off. They are signed out now.", admin: describe(await Admin.findById(target._id).select("-password").lean()) });
    } catch (error) {
        console.error("Team deactivate failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
}));

router.post("/team/:id/activate", protect, requirePermission("team.manage"), (req, res) => exclusive(async () => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Admin not found.");
        const target = await Admin.findById(req.params.id);
        if (!target) return fail(res, 404, "Admin not found.");
        if (target.active !== false) return res.json({ success: true, message: "Already switched on.", admin: describe(target) });
        await Admin.updateOne({ _id: target._id }, { $set: { active: true }, $unset: { disabledAt: "", disabledBy: "" } });
        note(res, "account switched on", target._id);
        res.json({ success: true, message: "Switched on.", admin: describe(await Admin.findById(target._id).select("-password").lean()) });
    } catch (error) {
        console.error("Team activate failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
}));

router.post("/team/:id/reset-password", protect, requirePermission("team.manage"), (req, res) => exclusive(async () => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Admin not found.");
        const target = await Admin.findById(req.params.id);
        if (!target) return fail(res, 404, "Admin not found.");
        if (String(target._id) === req.admin.adminId) {
            return fail(res, 400, "Use \"change password\" for your own account.", "USE_CHANGE_PASSWORD");
        }
        const temporaryPassword = generateTempPassword();
        const expires = tempPasswordExpiry();
        await Admin.updateOne({ _id: target._id }, {
            $set: { password: await bcrypt.hash(temporaryPassword, 12), mustChangePassword: true, tempPasswordExpiresAt: expires },
            $inc: { tokenVersion: 1 } // every session of that account ends now
        });
        authRoutes.loginGuard.unlockEmail(target.email);
        note(res, "temporary password issued", target._id);
        noStore(res);
        res.json({
            success: true,
            message: "New temporary password created. Give it to them now: it is shown only this once. Their other sessions were signed out.",
            admin: describe(await Admin.findById(target._id).select("-password").lean()),
            temporaryPassword,
            temporaryPasswordExpiresAt: expires
        });
    } catch (error) {
        console.error("Team reset failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
}));

router.post("/team/:id/unlock", protect, requirePermission("team.manage"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Admin not found.");
        const target = await Admin.findById(req.params.id).select("email").lean();
        if (!target) return fail(res, 404, "Admin not found.");
        authRoutes.loginGuard.unlockEmail(target.email);
        note(res, "sign-in lock lifted", req.params.id);
        res.json({ success: true, message: "Sign-in lock lifted for this account." });
    } catch (error) {
        console.error("Team unlock failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
