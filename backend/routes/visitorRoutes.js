const express = require("express");
const Visitor = require("../models/Visitor");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");

const router = express.Router();

const { normalisePhone } = require("../utils/phone");
const { verifyGoogleCredential, googleConfigured, googleFailure, GoogleAuthError } = require("../utils/google");
const { safeMessage } = require("../utils/httpErrors");
const { phoneFor, canSeeContact } = require("../utils/playerPrivacy");
const { createRateLimiter } = require("../utils/rateLimit");
const { createOtpService } = require("../utils/otp");
const { sendOtpSms, smsAvailable, SmsError } = require("../utils/sms");
const { signPhoneProof, hasPhoneProof, otpRequired } = require("../utils/phoneProof");
const { sendWelcomeEmail } = require("../utils/playerEmails");

// One-time codes cost money (SMS), so they have their OWN, tighter per-address limit on top of the per-number limits in utils/otp.js.
const otpSendLimiter = createRateLimiter({ envKey: "RATE_LIMIT_OTP_SEND_MAX", defaultMax: 10, message: "Too many code requests from your network." });
const otpVerifyLimiter = createRateLimiter({ envKey: "RATE_LIMIT_OTP_VERIFY_MAX", defaultMax: 30, message: "Too many code attempts from your network." });
let otpService = null;
const otp = () => otpService || (otpService = createOtpService());

// Codes are enforced only when an SMS provider really exists; otherwise requiring them would lock every player out.
const otpEnforced = () => otpRequired() && smsAvailable();
const proofOk = (token, phone) => hasPhoneProof(token, phone);

function toPublicVisitor(doc) {
    return {
        id: doc._id,
        name: doc.name,
        phone: doc.phone,
        email: doc.email || "",
        picture: doc.picture || ""
    };
}

// Lets the frontend know whether to offer the Google button.
router.get("/config", (req, res) => {
    res.json({ googleEnabled: googleConfigured(), otpEnabled: smsAvailable(), otpRequired: otpEnforced() });
});

// ==========================================
// ONE-TIME CODE BY SMS - PUBLIC
// POST /otp/send   { phone }        -> always the same answer for any valid number (no account is revealed)
// POST /otp/verify { phone, code }  -> { phoneProof }: a short-lived token that says "this number was proven"; send it with login / register
// ==========================================
router.post("/otp/send", otpSendLimiter, async (req, res) => {
    const phone = normalisePhone(req.body && req.body.phone);
    if (!phone) return res.status(400).json({ success: false, message: "Enter a valid 10-digit mobile number." });
    if (!smsAvailable()) {
        return res.status(503).json({ success: false, code: "OTP_UNAVAILABLE", message: "Text-message codes aren't switched on yet. Please use the other sign-in option." });
    }
    const SAME = { success: true, message: "If this number can receive text messages, a 6-digit code is on its way. It works for a few minutes." };
    try {
        const issued = await otp().issue("phone", phone);
        if (!issued.ok) {
            return res.status(429).json({ success: false, code: "OTP_WAIT", retryAfterSeconds: issued.retryAfterSeconds, message: issued.reason === "cooldown" ? "Please wait a moment before asking for another code." : "Too many codes were requested for this number. Please try again later." });
        }
        try {
            await sendOtpSms({ phone, code: issued.code, minutes: Math.round(issued.expiresInSeconds / 60) });
        } catch (error) {
            await otp().discard(issued.id); // an undelivered code must not stay valid, nor block the next try
            const unavailable = !(error instanceof SmsError) || error.code !== "rejected";
            return res.status(unavailable ? 503 : 502).json({ success: false, code: "OTP_NOT_SENT", message: "We couldn't send the code right now. Please try again in a moment." });
        }
        res.status(202).json({ ...SAME, expiresInSeconds: issued.expiresInSeconds });
    } catch (error) {
        console.error("OTP send failed:", error && error.name);
        res.status(500).json({ success: false, message: "We couldn't send the code right now. Please try again." });
    }
});

router.post("/otp/verify", otpVerifyLimiter, async (req, res) => {
    const phone = normalisePhone(req.body && req.body.phone);
    const code = String((req.body && req.body.code) || "").trim();
    if (!phone || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, message: "Enter the 6-digit code." });
    try {
        const out = await otp().verify("phone", phone, code);
        if (!out.ok) {
            return res.status(401).json({ success: false, code: "OTP_INVALID", message: "That code is wrong or has expired. Check it, or ask for a new one." });
        }
        res.json({ success: true, phoneProof: signPhoneProof(phone) });
    } catch (error) {
        console.error("OTP verify failed:", error && error.name);
        res.status(500).json({ success: false, message: "We couldn't check the code right now. Please try again." });
    }
});

// ==========================================
// GOOGLE SIGN-IN - PUBLIC
// Returns the existing player when this Google account has signed up before;
// otherwise only the verified profile, so the app can ask for a mobile number.
// ==========================================
router.post("/google", async (req, res) => {
    try {
        const profile = await verifyGoogleCredential(req.body && req.body.credential);
        // Only the Google account id (sub) identifies a player here. A matching e-mail is NOT enough to sign in to someone else's record.
        const existing = await Visitor.findOne({ googleId: profile.googleId });
        if (existing) {
            existing.lastVisitedAt = new Date();
            if (!existing.email) existing.email = profile.email;
            if (!existing.picture) existing.picture = profile.picture;
            await existing.save();
            return res.json({ success: true, visitor: toPublicVisitor(existing), profile: { name: profile.name, email: profile.email, picture: profile.picture } });
        }
        res.json({ success: true, visitor: null, profile: { name: profile.name, email: profile.email, picture: profile.picture } });
    } catch (error) {
        if (error instanceof GoogleAuthError) { const f = googleFailure(error); return res.status(f.status).json(f.body); }
        res.status(500).json({ success: false, message: safeMessage(error, "Google sign-in failed.") });
    }
});

// ==========================================
// SIGN IN WITH MOBILE NUMBER - PUBLIC
// For players who already signed up. Unknown numbers are told to sign up.
// ==========================================
router.post("/login", async (req, res) => {
    try {
        const phone = normalisePhone(req.body && req.body.phone);
        if (!phone) {
            return res.status(400).json({ success: false, message: "Enter a valid 10-digit mobile number." });
        }
        if (otpEnforced() && !proofOk(req.body.phoneProof, phone)) {
            // The same answer whether or not the number has an account.
            return res.status(401).json({ success: false, code: "OTP_REQUIRED", message: "Please verify your mobile number with the code we text you." });
        }
        const visitor = await Visitor.findOne({ phone });
        if (!visitor) {
            return res.status(404).json({
                success: false,
                message: "We couldn't find an account with this number. Please sign up first."
            });
        }
        visitor.lastVisitedAt = new Date();
        await visitor.save();
        res.json({ success: true, visitor: toPublicVisitor(visitor) });
    } catch (error) {
        console.error("Visitor login failed:", error.message);
        res.status(500).json({ success: false, message: "Unable to sign you in right now. Please try again." });
    }
});

// ==========================================
// QUICK REGISTRATION - PUBLIC
// Creates a visitor on first submission; on a repeat phone number it just
// touches lastVisitedAt and returns the existing record (no duplicates).
// ==========================================
router.post("/register", async (req, res) => {
    try {
        let name = String(req.body.name || "").trim();
        const phone = normalisePhone(req.body.phone);

        // Optional Google details are only trusted after server-side verification.
        let google = null;
        if (req.body.googleCredential) {
            google = await verifyGoogleCredential(req.body.googleCredential);
            if (!name) name = google.name;
        }

        if (!name) {
            return res.status(400).json({ success: false, message: "Please enter your name." });
        }
        if (!phone) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid 10-digit Indian mobile number."
            });
        }
        const proven = proofOk(req.body.phoneProof, phone);
        if (otpEnforced() && !proven) {
            return res.status(401).json({ success: false, code: "OTP_REQUIRED", message: "Please verify your mobile number with the code we text you." });
        }

        // A Google account belongs to ONE player record. If it is already linked, that player signs in with Google; it cannot be attached again.
        let claimed = null;
        if (google) claimed = await Visitor.findOne({ googleId: google.googleId });

        let visitor = await Visitor.findOne({ phone });
        let created = false;

        if (visitor) {
            if (google) {
                if ((visitor.googleId && visitor.googleId !== google.googleId) || (claimed && String(claimed._id) !== String(visitor._id))) {
                    return res.status(409).json({ success: false, code: "GOOGLE_CONFLICT", message: "This number or Google account is already linked to a different account. Please sign in the way you did before." });
                }
                // Linking Google to an EXISTING number needs proof of the number; otherwise anyone could attach their Google account to someone else's bookings.
                if (!visitor.googleId && !proven) {
                    return res.status(409).json({ success: false, code: "PHONE_PROOF_REQUIRED", message: "This number already has an account. Sign in with the number (and the code we text you) to continue." });
                }
                visitor.googleId = google.googleId;
                visitor.email = google.email;
                if (!visitor.picture) visitor.picture = google.picture;
            }
            if (proven) visitor.phoneVerifiedAt = new Date();
            visitor.lastVisitedAt = new Date();
            await visitor.save();
        } else {
            if (claimed) {
                return res.status(409).json({ success: false, code: "GOOGLE_CONFLICT", message: "This Google account is already linked to a player. Please use Continue with Google to sign in." });
            }
            try {
                visitor = await Visitor.create({
                    name,
                    phone,
                    ...(proven ? { phoneVerifiedAt: new Date() } : {}),
                    ...(google ? { googleId: google.googleId, email: google.email, picture: google.picture } : {})
                });
                created = true;
            } catch (createErr) {
                // Race: two tabs registered the same number at once.
                if (createErr.code === 11000) {
                    visitor = await Visitor.findOne({ phone });
                    if (visitor) {
                        visitor.lastVisitedAt = new Date();
                        await visitor.save();
                    }
                } else {
                    throw createErr;
                }
            }
        }

        if (!visitor) {
            return res.status(500).json({ success: false, message: "Unable to save your details right now." });
        }

        res.status(201).json({ success: true, visitor: toPublicVisitor(visitor) });
        if (created && google) sendWelcomeEmail(visitor).catch(() => {}); // the address is Google-verified; best effort, never blocks sign-up

    } catch (error) {
        if (error instanceof GoogleAuthError) { const f = googleFailure(error); return res.status(f.status).json(f.body); }
        if (error.status) {
            return res.status(error.status).json({ success: false, message: safeMessage(error) });
        }
        // Never surface raw Mongo errors / stack traces, and never log the phone.
        console.error("Visitor registration failed:", error.message);
        res.status(500).json({
            success: false,
            message: "Unable to save your details right now. Please try again."
        });
    }
});


// ==========================================
// LIST VISITORS - ADMIN ONLY
//   ?page=1&limit=50  (optional; defaults to a single generous page)
// ==========================================
router.get("/", protect, requirePermission("players.view", { audit: true }), async (req, res) => {
    try {
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);

        const [visitors, total] = await Promise.all([
            Visitor.find()
                .sort({ lastVisitedAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit),
            Visitor.countDocuments()
        ]);

        res.json({
            success: true,
            // Staff see phone numbers hidden (******3210); owners and managers see them in full (players.contact).
            visitors: visitors.map((v) => ({
                id: v._id,
                name: v.name,
                phone: phoneFor(req.admin.role, v.phone),
                registeredAt: v.createdAt,
                lastVisitedAt: v.lastVisitedAt,
                blocked: !!v.blockedAt
            })),
            contactHidden: !canSeeContact(req.admin.role),
            total,
            page,
            limit
        });

    } catch (error) {
        console.error("Failed to load visitors:", error.message);
        res.status(500).json({ success: false, message: "Unable to load visitors right now." });
    }
});


module.exports = router;
