"use strict";

// P4 Step 3: player search, player profile, private admin notes, block / unblock.   Mounted at /api/admin/players.
//
// A "player" here is a registered website visitor (Visitor record). Bookings, registrations and add-on orders are matched to
// the player by mobile number, because the player app has no login (see utils/phone.js).
//
// Who sees what (utils/adminPermissions.js):
//   players.view     search and open a profile. Phone numbers and e-mail addresses are HIDDEN (******3210, a***@x.com).
//   players.contact  full phone number and e-mail; search by part of a number or by e-mail.      owner, manager
//   players.notes    read and add private notes; see why a player is blocked.                     owner, manager
//   players.block    block / unblock.                                                              owner, manager
//   finance.view     lifetime money figures in a profile.                                          owner, manager
//
// Nothing here changes a booking. A block only stops NEW bookings and posts (utils/playerBlock.js).

const express = require("express");
const mongoose = require("mongoose");
const Visitor = require("../models/Visitor");
const Booking = require("../models/Booking");
const Registration = require("../models/Registration");
const AddonBooking = require("../models/AddonBooking");
const CommunityPost = require("../models/CommunityPost");
const PlayerRequest = require("../models/PlayerRequest");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { can } = require("../utils/adminPermissions");
const { normalisePhone, hashPhone, cleanMultiline, cleanText } = require("../utils/phone");
const { paymentSummary } = require("../utils/payments");
const { phoneFor, emailFor, canSeeContact } = require("../utils/playerPrivacy");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const isId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value);

const MAX_QUERY = 60;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const MAX_PAGE = 1000;
const MAX_NOTES = 200;       // per player
const NOTES_SHOWN = 50;      // newest notes returned in a profile
const RECENT = 20;           // bookings / orders shown in a profile

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const note = (res, detail, playerId) => {
    res.locals.auditDetail = detail;
    if (playerId) res.locals.auditTargets = { player: String(playerId) };
};

// The ways one number may have been written on older records.
const phoneVariants = (phone) => [phone, `+91${phone}`, `91${phone}`, `0${phone}`];

// A player as the given role may see them.
function shape(visitor, role) {
    const contact = canSeeContact(role);
    return {
        id: String(visitor._id),
        name: visitor.name,
        phone: phoneFor(role, visitor.phone),
        email: emailFor(role, visitor.email),
        contactHidden: !contact,
        signedUpWithGoogle: !!visitor.googleId,
        registeredAt: visitor.createdAt || null,
        lastVisitedAt: visitor.lastVisitedAt || null,
        blocked: !!visitor.blockedAt,
        blockedAt: visitor.blockedAt || null
    };
}

// ---------------------------------------------------------------- search
// GET /api/admin/players?q=&blocked=true|false&page=1&limit=20
router.get("/", protect, requirePermission("players.view", { audit: true }), async (req, res) => {
    try {
        const { q, blocked } = req.query;
        for (const value of [q, blocked, req.query.page, req.query.limit]) {
            if (value !== undefined && typeof value !== "string") return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        }
        const text = (q || "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
        if (text.length > MAX_QUERY) return fail(res, 400, `Search text is too long (${MAX_QUERY} characters at most).`, "INVALID_QUERY");
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_LIMIT));
        const page = Math.min(MAX_PAGE, Math.max(1, parseInt(req.query.page, 10) || 1));
        const role = req.admin.role;
        const contact = canSeeContact(role);

        const filter = {};
        if (text) {
            const byName = { name: new RegExp(escapeRegex(text), "i") };
            const exact = normalisePhone(text);
            const clauses = [byName];
            if (exact) clauses.push({ phone: exact });           // anyone may find a player by their full number
            if (contact) {
                const digits = text.replace(/\D/g, "");
                if (/^[\d\s+()-]+$/.test(text) && digits.length >= 3) clauses.push({ phone: new RegExp(escapeRegex(digits)) });
                if (/[@.a-z]/i.test(text)) clauses.push({ email: new RegExp(escapeRegex(text.toLowerCase())) });
            }
            filter.$or = clauses;
        }
        if (blocked === "true") filter.blockedAt = { $type: "date" };
        else if (blocked === "false") filter.blockedAt = { $not: { $type: "date" } };
        else if (blocked !== undefined && blocked !== "") return fail(res, 400, "blocked must be true or false.", "INVALID_QUERY");

        const [rows, total] = await Promise.all([
            Visitor.find(filter).select("name phone email googleId createdAt lastVisitedAt blockedAt").sort({ lastVisitedAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Visitor.countDocuments(filter)
        ]);
        res.json({ success: true, players: rows.map((v) => shape(v, role)), total, page, limit, hasMore: page * limit < total, contactHidden: !contact });
    } catch (error) {
        console.error("Player search failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- profile
// GET /api/admin/players/:id
router.get("/:id", protect, requirePermission("players.view", { audit: true }), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Player not found.");
        const visitor = await Visitor.findById(req.params.id).lean();
        if (!visitor) return fail(res, 404, "Player not found.");
        const role = req.admin.role;
        const phone = visitor.phone;
        const variants = phoneVariants(phone);
        const authorId = hashPhone(phone);

        const [bookings, bookingCount, cancelledCount, registrations, registrationCount, addons, addonCount, posts, postCount, hosted] = await Promise.all([
            Booking.find({ contactPhone: { $in: variants } })
                .select("turf bookingDate startTime endTime status totalAmount paymentMethod paymentPlan perPersonAmount splitMembers paymentModel receivedTotal refundedTotal legacyAccepted createdAt")
                .populate("turf", "name").sort({ bookingDate: -1, createdAt: -1 }).limit(RECENT).lean(),
            Booking.countDocuments({ contactPhone: { $in: variants } }),
            Booking.countDocuments({ contactPhone: { $in: variants }, status: "Cancelled" }),
            Registration.find({ captainPhone: { $in: variants } }).select("event teamName status createdAt").populate("event", "eventName").sort({ createdAt: -1 }).limit(10).lean(),
            Registration.countDocuments({ captainPhone: { $in: variants } }),
            AddonBooking.find({ contactPhone: { $in: variants } }).select("serviceName type bookingDate startTime quantity lineTotal status createdAt").sort({ bookingDate: -1 }).limit(10).lean(),
            AddonBooking.countDocuments({ contactPhone: { $in: variants } }),
            CommunityPost.find({ authorId }).select("text sport createdAt hidden").sort({ createdAt: -1 }).limit(5).lean(),
            CommunityPost.countDocuments({ authorId }),
            PlayerRequest.countDocuments({ hostPhone: { $in: variants } })
        ]);

        const bookingRows = bookings.map((b) => {
            const payment = paymentSummary(b);
            return {
                id: String(b._id),
                turf: b.turf ? { id: String(b.turf._id), name: b.turf.name } : null,
                bookingDate: b.bookingDate, startTime: b.startTime, endTime: b.endTime,
                status: b.status, totalAmount: b.totalAmount, createdAt: b.createdAt,
                payment: { status: payment.paymentStatus, amountPaid: payment.amountPaid, amountPending: payment.amountPending }
            };
        });
        const money = can(role, "finance.view")
            ? { totalBooked: round(bookings.filter((b) => b.status !== "Cancelled").reduce((s, b) => s + (Number(b.totalAmount) || 0), 0)), totalPaidRecent: round(bookingRows.reduce((s, b) => s + (Number(b.payment.amountPaid) || 0), 0)), basedOnLatest: bookingRows.length }
            : { totalBooked: null, totalPaidRecent: null, basedOnLatest: bookingRows.length, financialsHidden: true };

        const player = {
            ...shape(visitor, role),
            ...(can(role, "players.notes") ? {
                blockedReason: visitor.blockedAt ? visitor.blockedReason || "" : null,
                blockedBy: visitor.blockedAt && visitor.blockedBy ? visitor.blockedBy.email || null : null,
                notes: (visitor.adminNotes || []).slice(-NOTES_SHOWN).reverse().map((n) => ({
                    id: String(n._id), text: n.text, at: n.at, by: n.by && n.by.email ? n.by.email : null, system: !!n.system
                })),
                notesCount: (visitor.adminNotes || []).length
            } : {})
        };

        res.json({
            success: true,
            player,
            permissions: { seeContact: canSeeContact(role), notes: can(role, "players.notes"), block: can(role, "players.block") },
            bookings: { total: bookingCount, cancelled: cancelledCount, recent: bookingRows, ...money },
            registrations: { total: registrationCount, recent: registrations.map((r) => ({ id: String(r._id), teamName: r.teamName, status: r.status, event: r.event ? r.event.eventName || null : null, createdAt: r.createdAt })) },
            addonOrders: { total: addonCount, recent: addons.map((a) => ({ id: String(a._id), name: a.serviceName, type: a.type, date: a.bookingDate, startTime: a.startTime, quantity: a.quantity, total: money.financialsHidden ? null : a.lineTotal, status: a.status })) },
            community: { posts: postCount, gamesHosted: hosted, recentPosts: posts.map((p) => ({ id: String(p._id), text: String(p.text || "").slice(0, 120), sport: p.sport, at: p.createdAt, hidden: !!p.hidden })) }
        });
    } catch (error) {
        console.error("Player profile failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

const round = (n) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- notes
// POST /api/admin/players/:id/notes   { "text": "..." }     (notes can be added, never edited or removed)
router.post("/:id/notes", protect, requirePermission("players.notes"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Player not found.");
        const text = typeof (req.body || {}).text === "string" ? cleanMultiline(req.body.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " "), 500) : "";
        if (text.length < 2) return fail(res, 400, "Write the note (2 to 500 characters).", "INVALID_NOTE");
        const entry = { text, at: new Date(), by: { adminId: req.admin.adminId, email: req.admin.email, role: req.admin.role } };
        const updated = await Visitor.findOneAndUpdate(
            { _id: req.params.id, [`adminNotes.${MAX_NOTES - 1}`]: { $exists: false } },
            { $push: { adminNotes: entry } },
            { new: true, projection: "adminNotes" }
        ).lean();
        if (!updated) {
            const exists = await Visitor.exists({ _id: req.params.id });
            return exists ? fail(res, 409, `This player already has ${MAX_NOTES} notes.`, "NOTES_FULL") : fail(res, 404, "Player not found.");
        }
        note(res, "note added", req.params.id);
        const saved = updated.adminNotes[updated.adminNotes.length - 1];
        res.status(201).json({ success: true, message: "Note saved.", note: { id: String(saved._id), text: saved.text, at: saved.at, by: req.admin.email, system: false }, notesCount: updated.adminNotes.length });
    } catch (error) {
        console.error("Player note failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- block / unblock
// POST /api/admin/players/:id/block     { "reason": "..." }   (reason required, 3 to 200 characters)
router.post("/:id/block", protect, requirePermission("players.block"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Player not found.");
        const reason = typeof (req.body || {}).reason === "string" ? cleanText(req.body.reason, 200) : "";
        if (reason.length < 3) return fail(res, 400, "Give a short reason for blocking (3 to 200 characters).", "INVALID_REASON");
        const now = new Date();
        const by = { adminId: req.admin.adminId, email: req.admin.email };
        const updated = await Visitor.findOneAndUpdate(
            { _id: req.params.id, blockedAt: { $not: { $type: "date" } } },
            {
                $set: { blockedAt: now, blockedReason: reason, blockedBy: by },
                $push: { adminNotes: { text: `Blocked: ${reason}`, at: now, by: { ...by, role: req.admin.role }, system: true } }
            },
            { new: true }
        ).lean();
        if (!updated) {
            const current = await Visitor.findById(req.params.id).lean();
            if (!current) return fail(res, 404, "Player not found.");
            note(res, "already blocked (no change)", req.params.id);
            return res.json({ success: true, message: "This player is already blocked.", player: { ...shape(current, req.admin.role), blockedReason: current.blockedReason || "" } });
        }
        note(res, "player blocked", req.params.id);
        res.json({ success: true, message: "Blocked. They cannot make new bookings or posts. Existing bookings are not changed.", player: { ...shape(updated, req.admin.role), blockedReason: updated.blockedReason } });
    } catch (error) {
        console.error("Player block failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/players/:id/unblock   { "reason": "..." }   (optional)
router.post("/:id/unblock", protect, requirePermission("players.block"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Player not found.");
        const reason = typeof (req.body || {}).reason === "string" ? cleanText(req.body.reason, 200) : "";
        const now = new Date();
        const by = { adminId: req.admin.adminId, email: req.admin.email, role: req.admin.role };
        const updated = await Visitor.findOneAndUpdate(
            { _id: req.params.id, blockedAt: { $type: "date" } },
            {
                $set: { blockedAt: null },
                $unset: { blockedReason: "", blockedBy: "" },
                $push: { adminNotes: { text: reason ? `Unblocked: ${reason}` : "Unblocked", at: now, by, system: true } }
            },
            { new: true }
        ).lean();
        if (!updated) {
            const current = await Visitor.findById(req.params.id).lean();
            if (!current) return fail(res, 404, "Player not found.");
            note(res, "already not blocked (no change)", req.params.id);
            return res.json({ success: true, message: "This player is not blocked.", player: shape(current, req.admin.role) });
        }
        note(res, "player unblocked", req.params.id);
        res.json({ success: true, message: "Unblocked.", player: shape(updated, req.admin.role) });
    } catch (error) {
        console.error("Player unblock failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
