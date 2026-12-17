"use strict";

// P4 Step 5: add-on ORDER management for the admin site.   Mounted at /api/admin/addon-orders.
//
//   GET  /                paged, filtered list of add-on orders                   addons.view
//   GET  /:id             one order with its history and the booking's payment     addons.view
//   POST /:id/complete    mark delivered (Confirmed -> Completed)                  addons.fulfil   (all roles)
//   POST /:id/cancel      cancel one order (Confirmed -> Cancelled)                addons.manage   (owner, manager)
//   POST /:id/reinstate   bring a cancelled order back (needs it to be free)       addons.manage
//   POST /:id/note        private note                                             addons.manage
//
// MONEY: an add-on is part of its BOOKING's price and is paid through the booking's payment ledger (P2). Nothing here changes a
// price, a payment, a refund or a payment status. Cancelling one add-on does NOT lower the booking's total: if money has to
// be given back for it, an Owner / Manager records that as an ordinary refund on the booking (POST /api/bookings/:id/refunds),
// which keeps the "never refund more than was received" rule. The cancel answer says how much the order was worth and how much
// the booking holds, so the screen can point the admin to that step.
//
// Personal details: staff see the player's phone / e-mail hidden in the list and in full in ONE order (front-desk work).

const express = require("express");
const mongoose = require("mongoose");
const AddonBooking = require("../models/AddonBooking");
const AddonService = require("../models/AddonService");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { can } = require("../utils/adminPermissions");
const { normalisePhone } = require("../utils/phone");
const { phoneFor, emailFor, canSeeContact } = require("../utils/playerPrivacy");
const { paymentSummary } = require("../utils/payments");
const { checkAvailability, committedQty } = require("../utils/addonPricing");
const L = require("../utils/paymentLedger");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, ...(code ? { code } : {}), ...extra });
const isId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v) && mongoose.Types.ObjectId.isValid(v);
const escapeRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STATUSES = ["Confirmed", "Completed", "Cancelled"];
const TYPES = ["photography", "videography", "coach", "equipment"];
const MAX_LIMIT = 50;
const MAX_QUERY = 60;
const DAY = 86400000;

const todayInCoimbatore = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
// Booking days are stored as midnight UTC of the Coimbatore date.
const dayText = (d) => new Date(d).toISOString().slice(0, 10);
function dayBound(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const d = new Date(`${text}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text ? null : d;
}
const stringsOnly = (q, keys) => keys.every((k) => q[k] === undefined || typeof q[k] === "string");

const BOOKING_FIELDS = "turf status bookingDate startTime endTime totalAmount paymentMethod paymentPlan perPersonAmount splitMembers receivedTotal refundedTotal paymentModel";

// ---------------------------------------------------------------- shapes
function paymentView(booking, role) {
    if (!booking) return null;
    const p = paymentSummary(booking);
    const base = { bookingStatus: booking.status, paymentStatus: p.paymentStatus, verified: p.verified };
    // staff may see the payment STATUS; the amounts are for owners and managers
    return can(role, "finance.view")
        ? { ...base, totalAmount: booking.totalAmount, amountPaid: p.amountPaid, amountPending: p.amountPending, refundDue: p.refundDue }
        : base;
}

function orderView(o, ctx, role, { full = false } = {}) {
    const row = {
        id: String(o._id),
        status: o.status,
        type: o.type,
        serviceName: o.serviceName || "",
        service: o.service ? String(o.service) : null,
        turf: o.turf ? { id: String(o.turf), name: ctx.turfs[String(o.turf)] || "" } : null,
        booking: o.booking ? { id: String(o.booking), ...paymentView(ctx.bookings[String(o.booking)], role) } : null,
        bookingDate: o.bookingDate,
        startTime: o.startTime,
        endTime: o.endTime || "",
        quantity: o.quantity,
        unitPrice: o.unitPrice,
        lineTotal: o.lineTotal,
        contactName: o.contactName || "",
        contactPhone: full ? o.contactPhone || "" : phoneFor(role, o.contactPhone),
        contactEmail: full ? o.contactEmail || "" : emailFor(role, o.contactEmail),
        contactHidden: full ? false : !canSeeContact(role),
        completedAt: o.completedAt || null,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt
    };
    if (can(role, "addons.manage")) row.adminNote = o.adminNote || "";
    return row;
}

async function context(orders) {
    const turfIds = [...new Set(orders.map((o) => o.turf && String(o.turf)).filter(Boolean))];
    const bookingIds = [...new Set(orders.map((o) => o.booking && String(o.booking)).filter(Boolean))];
    const [turfs, bookings] = await Promise.all([
        turfIds.length ? Turf.find({ _id: { $in: turfIds } }).select("name").lean() : [],
        bookingIds.length ? Booking.find({ _id: { $in: bookingIds } }).select(BOOKING_FIELDS).lean() : []
    ]);
    return {
        turfs: Object.fromEntries(turfs.map((t) => [String(t._id), t.name])),
        bookings: Object.fromEntries(bookings.map((b) => [String(b._id), b]))
    };
}

// ---------------------------------------------------------------- list
// GET /api/admin/addon-orders?status=&type=&service=&turf=&booking=&from=&to=&q=&sort=&page=&limit=
router.get("/", protect, requirePermission("addons.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        if (!stringsOnly(q, ["status", "type", "service", "turf", "booking", "from", "to", "q", "sort", "page", "limit"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const role = req.admin.role;
        const filter = {};
        if (q.type) { if (!TYPES.includes(q.type)) return fail(res, 400, `type must be one of: ${TYPES.join(", ")}.`, "INVALID_QUERY"); filter.type = q.type; }
        for (const key of ["service", "turf", "booking"]) {
            if (q[key]) { if (!isId(q[key])) return fail(res, 400, `Invalid ${key} id.`, "INVALID_QUERY"); filter[key] = q[key]; }
        }
        let from = null; let to = null;
        if (q.from) { from = dayBound(q.from); if (!from) return fail(res, 400, "from must be a date like 2031-02-03.", "INVALID_QUERY"); }
        if (q.to) { const end = dayBound(q.to); if (!end) return fail(res, 400, "to must be a date like 2031-02-03.", "INVALID_QUERY"); to = new Date(end.getTime() + DAY); }
        if (from && to && to <= from) return fail(res, 400, "to must not be before from.", "INVALID_QUERY");
        if (from || to) filter.bookingDate = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
        const text = (q.q || "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
        if (text.length > MAX_QUERY) return fail(res, 400, `Search text is too long (${MAX_QUERY} characters at most).`, "INVALID_QUERY");
        if (text) {
            const re = new RegExp(escapeRegex(text), "i");
            const clauses = [{ contactName: re }, { serviceName: re }];
            const exact = normalisePhone(text);
            if (exact) clauses.push({ contactPhone: { $in: [exact, `+91${exact}`, `91${exact}`, `0${exact}`] } });
            if (canSeeContact(role)) {
                const digits = text.replace(/\D/g, "");
                if (/^[\d\s+()-]+$/.test(text) && digits.length >= 3) clauses.push({ contactPhone: new RegExp(escapeRegex(digits)) });
                if (/[@.a-z]/i.test(text)) clauses.push({ contactEmail: new RegExp(escapeRegex(text.toLowerCase()), "i") });
            }
            filter.$or = clauses;
        }
        if (q.sort && !["newest", "oldest", "date"].includes(q.sort)) return fail(res, 400, "sort must be newest, oldest or date.", "INVALID_QUERY");
        const sort = { oldest: { createdAt: 1, _id: 1 }, date: { bookingDate: -1, startTime: 1, _id: 1 } }[q.sort] || { createdAt: -1, _id: 1 };
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20));
        const pageNo = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));

        const listFilter = { ...filter };
        if (q.status) { if (!STATUSES.includes(q.status)) return fail(res, 400, `status must be one of: ${STATUSES.join(", ")}.`, "INVALID_QUERY"); listFilter.status = q.status; }
        const [rows, total, ...counts] = await Promise.all([
            AddonBooking.find(listFilter).sort(sort).skip((pageNo - 1) * limit).limit(limit).lean(),
            AddonBooking.countDocuments(listFilter),
            ...STATUSES.map((status) => AddonBooking.countDocuments({ ...filter, status }))
        ]);
        const ctx = await context(rows);
        res.json({
            success: true,
            orders: rows.map((o) => orderView(o, ctx, role)),
            total, page: pageNo, limit, hasMore: pageNo * limit < total,
            statusCounts: Object.fromEntries(STATUSES.map((s, i) => [s, counts[i]])),
            contactHidden: !canSeeContact(role)
        });
    } catch (error) {
        console.error("Add-on order list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- one order
async function loadDetail(id, role) {
    const order = await AddonBooking.findById(id).lean();
    if (!order) return null;
    const ctx = await context([order]);
    const view = orderView(order, ctx, role, { full: true });
    view.history = (order.statusHistory || []).map((h) => ({ from: h.from, to: h.to, at: h.at, by: (h.by && h.by.email) || null, reason: h.reason || "" }));
    const booking = ctx.bookings[String(order.booking)];
    if (can(role, "finance.view") && booking) {
        const held = Math.max(0, L.netHeld(booking));
        view.money = {
            lineTotal: order.lineTotal,
            bookingHolds: held,
            note: "An add-on is part of the booking's price. Changing this order never changes the price or any payment.",
            ...(order.status === "Cancelled" ? { suggestedRefundUpTo: Math.min(order.lineTotal, held), refundRoute: `POST /api/bookings/${String(order.booking)}/refunds` } : {})
        };
    }
    return view;
}

router.get("/:id", protect, requirePermission("addons.view", { audit: true }), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Add-on order not found.");
        const order = await loadDetail(req.params.id, req.admin.role);
        if (!order) return fail(res, 404, "Add-on order not found.");
        res.json({ success: true, order });
    } catch (error) {
        console.error("Add-on order detail failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- actions
function reasonOf(body) {
    const raw = body && typeof body === "object" ? body.reason : undefined;
    if (raw === undefined || raw === null || raw === "") return { ok: true, value: "" };
    if (typeof raw !== "string") return { ok: false };
    const clean = raw.replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
    return clean.length > 200 ? { ok: false } : { ok: true, value: clean };
}

// One atomic step: the order must still be in one of the `from` states.
async function move(id, from, to, admin, reason, extraSet = {}) {
    const entry = { from: from.length === 1 ? from[0] : "", to, at: new Date(), by: { adminId: mongoose.Types.ObjectId.isValid(admin && admin.adminId) ? admin.adminId : null, email: (admin && admin.email) || "" }, reason };
    return AddonBooking.findOneAndUpdate(
        { _id: id, status: { $in: from } },
        { $set: { status: to, ...extraSet }, $push: { statusHistory: entry } },
        { new: true }
    );
}

function moneyNote(order, booking, role) {
    const out = { priceChanged: false, note: "The booking's price and payments were not changed." };
    if (can(role, "finance.view") && booking) {
        const held = Math.max(0, L.netHeld(booking));
        out.lineTotal = order.lineTotal;
        out.bookingHolds = held;
        if (order.status === "Cancelled" && held > 0) {
            out.suggestedRefundUpTo = Math.min(order.lineTotal, held);
            out.refundRoute = `POST /api/bookings/${String(order.booking)}/refunds`;
        }
    }
    return out;
}

async function afterChange(req, res, order, message, status = 200, extra = {}) {
    const io = req.app.get("io");
    if (io) io.emit("addon:order-updated", { id: String(order._id), status: order.status });
    const ctx = await context([order]);
    return res.status(status).json({ success: true, message, ...extra, order: orderView(order.toObject ? order.toObject() : order, ctx, req.admin.role, { full: true }) });
}

// POST /api/admin/addon-orders/:id/complete   (delivered)
router.post("/:id/complete", protect, requirePermission("addons.fulfil"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Add-on order not found.");
        const reason = reasonOf(req.body);
        if (!reason.ok) return fail(res, 400, "The note is too long (200 characters at most).", "INVALID_NOTE");
        const order = await AddonBooking.findById(req.params.id).lean();
        if (!order) return fail(res, 404, "Add-on order not found.");
        if (order.status === "Completed") { res.locals.auditDetail = "already completed (no change)"; return afterChange(req, res, order, "This order is already marked as delivered.", 200, { unchanged: true }); }
        if (order.status === "Cancelled") return fail(res, 409, "This order is cancelled.", "ORDER_CANCELLED");
        const booking = await Booking.findById(order.booking).select("status bookingDate").lean();
        if (!booking || booking.status === "Cancelled") return fail(res, 409, "The booking is cancelled, so this add-on cannot be delivered.", "BOOKING_CANCELLED");
        if (dayText(order.bookingDate) > todayInCoimbatore()) return fail(res, 409, "This add-on is for a later day. It can be marked delivered on the playing day.", "TOO_EARLY");
        const done = await move(order._id, ["Confirmed"], "Completed", req.admin, reason.value, { completedAt: new Date() });
        if (!done) {
            const now = await AddonBooking.findById(order._id).lean();
            if (now && now.status === "Completed") return afterChange(req, res, now, "This order is already marked as delivered.", 200, { unchanged: true });
            return fail(res, 409, "Someone just changed this order. Reload and try again.", "CHANGED");
        }
        res.locals.auditDetail = "add-on order completed";
        return afterChange(req, res, done, "Marked as delivered.");
    } catch (error) {
        console.error("Add-on complete failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/addon-orders/:id/cancel   { reason? }
router.post("/:id/cancel", protect, requirePermission("addons.manage"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Add-on order not found.");
        const reason = reasonOf(req.body);
        if (!reason.ok) return fail(res, 400, "The reason is too long (200 characters at most).", "INVALID_NOTE");
        const order = await AddonBooking.findById(req.params.id).lean();
        if (!order) return fail(res, 404, "Add-on order not found.");
        if (order.status === "Cancelled") { res.locals.auditDetail = "already cancelled (no change)"; return afterChange(req, res, order, "This order is already cancelled.", 200, { unchanged: true }); }
        if (order.status === "Completed") return fail(res, 409, "This add-on was already delivered, so it cannot be cancelled.", "ALREADY_COMPLETED");
        const done = await move(order._id, ["Confirmed"], "Cancelled", req.admin, reason.value);
        if (!done) {
            const now = await AddonBooking.findById(order._id).lean();
            if (now && now.status === "Cancelled") return afterChange(req, res, now, "This order is already cancelled.", 200, { unchanged: true });
            if (now && now.status === "Completed") return fail(res, 409, "This add-on was already delivered, so it cannot be cancelled.", "ALREADY_COMPLETED");
            return fail(res, 409, "Someone just changed this order. Reload and try again.", "CHANGED");
        }
        const booking = await Booking.findById(done.booking).select(BOOKING_FIELDS).lean();
        res.locals.auditDetail = "add-on order cancelled";
        return afterChange(req, res, done, "Add-on cancelled. It is free for someone else to book.", 200, { money: moneyNote(done, booking, req.admin.role) });
    } catch (error) {
        console.error("Add-on cancel failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/addon-orders/:id/reinstate
router.post("/:id/reinstate", protect, requirePermission("addons.manage"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Add-on order not found.");
        const reason = reasonOf(req.body);
        if (!reason.ok) return fail(res, 400, "The reason is too long (200 characters at most).", "INVALID_NOTE");
        const order = await AddonBooking.findById(req.params.id).lean();
        if (!order) return fail(res, 404, "Add-on order not found.");
        if (order.status !== "Cancelled") { res.locals.auditDetail = "not cancelled (no change)"; return afterChange(req, res, order, "This order is not cancelled.", 200, { unchanged: true }); }
        const booking = await Booking.findById(order.booking).select(BOOKING_FIELDS).lean();
        if (!booking || booking.status === "Cancelled") return fail(res, 409, "The booking is cancelled, so this add-on cannot be brought back.", "BOOKING_CANCELLED");
        const service = await AddonService.findById(order.service).lean();
        if (!service) return fail(res, 409, "This add-on service no longer exists.", "SERVICE_UNAVAILABLE");
        const free = await checkAvailability(service, order.bookingDate, order.startTime, order.quantity || 1);
        if (!free.available) return fail(res, 409, free.reason || "This add-on is not free for that slot any more.", "NOT_AVAILABLE");

        const back = await move(order._id, ["Cancelled"], "Confirmed", req.admin, reason.value);
        if (!back) return fail(res, 409, "Someone just changed this order. Reload and try again.", "CHANGED");
        // Two admins bringing back orders for the last unit at the same moment: check again now that this one counts, and step
        // back (without leaving a history line) if the slot is over-committed. Both may step back; nobody ever ends up double-booked.
        const used = await committedQty(order.service, order.bookingDate, order.startTime);
        const limit = service.type === "equipment" ? Number(service.stock) || 0 : 1;
        if (used > limit) {
            await AddonBooking.updateOne({ _id: order._id, status: "Confirmed" }, { $set: { status: "Cancelled" }, $pop: { statusHistory: 1 } });
            return fail(res, 409, "Someone else just took that slot. This order stays cancelled.", "NOT_AVAILABLE");
        }
        res.locals.auditDetail = "add-on order reinstated";
        return afterChange(req, res, back, "Add-on brought back.", 200, { money: moneyNote(back, booking, req.admin.role) });
    } catch (error) {
        console.error("Add-on reinstate failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/addon-orders/:id/note   { text }   ("" clears it)
router.post("/:id/note", protect, requirePermission("addons.manage"), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Add-on order not found.");
        const raw = req.body && typeof req.body === "object" ? req.body.text : undefined;
        if (typeof raw !== "string") return fail(res, 400, "The note must be text.", "INVALID_NOTE");
        const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim();
        if (text.length > 300) return fail(res, 400, "The note is too long (300 characters at most).", "INVALID_NOTE");
        const order = await AddonBooking.findOneAndUpdate({ _id: req.params.id }, { $set: { adminNote: text } }, { new: true });
        if (!order) return fail(res, 404, "Add-on order not found.");
        res.locals.auditDetail = text ? "add-on note changed" : "add-on note cleared";
        return afterChange(req, res, order, text ? "Note saved." : "Note cleared.");
    } catch (error) {
        console.error("Add-on note failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
