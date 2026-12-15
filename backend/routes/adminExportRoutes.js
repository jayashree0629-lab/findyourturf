"use strict";

// P4 Step 6: CSV EXPORTS for the admin site (read only).   Mounted at /api/admin/exports.   Owners and managers only (exports.run).
//
//   GET /bookings.csv        bookings with their money position             filters: from, to (playing day), turf, status
//   GET /payments.csv        payment lines from the ledger                  filters: from, to (day recorded), turf, method, source, kind
//   GET /refunds.csv         refund lines from the ledger                   filters: from, to, turf, method, source
//   GET /registrations.csv   tournament registrations with entry-fee records filters: from, to (day registered), event, status
//   GET /addon-orders.csv    add-on orders                                  filters: from, to (playing day), turf, status, type, service
//
// Every export takes   page (from 1)  and  limit (default 1000, at most 5000)  so a long list is downloaded in parts; the answer's
// headers say how many rows match (X-Total-Count), which page this is (X-Page) and whether there is a next one (X-Has-More).
// The rows come back in a fixed order, so the pages never overlap.
//
// SAFETY
//   * Every cell goes through utils/csv.js, so a player's name such as  =HYPERLINK(...)  cannot run in a spreadsheet.
//   * Phone numbers and e-mail addresses are MASKED unless the request says contact=full AND the role may see contact details
//     (players.contact: owner / manager). Staff cannot export at all.
//   * Money columns follow the P2 ledger: received - refunded = held; legacy bookings show 0 held until an admin accepts them.
//   * Nothing is changed. Each download is written to the activity log in fixed wording ("export downloaded: bookings (120 rows)"),
//     never with the data itself.
//   * An export is a copy of private data. The answer is marked no-store so a browser or proxy does not keep it.

const express = require("express");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const AddonBooking = require("../models/AddonBooking");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { can } = require("../utils/adminPermissions");
const { maskPhone, maskEmail } = require("../utils/playerPrivacy");
const L = require("../utils/paymentLedger");
const { paymentSummary } = require("../utils/payments");
const { toCsv } = require("../utils/csv");
const Q = require("../utils/reportQuery");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 5000;
const BOOKING_STATUS = ["Pending", "Confirmed", "Cancelled"];
const REG_STATUS = ["Pending", "Confirmed", "Waitlisted", "Cancelled"];
const ORDER_STATUS = ["Confirmed", "Completed", "Cancelled"];
const ORDER_TYPES = ["photography", "videography", "coach", "equipment"];

// ---------------------------------------------------------------- shared
// Reads page / limit / contact and the date range. Answers the error itself and returns null when something is wrong.
function common(req, res, extraKeys) {
    const q = req.query;
    if (!Q.stringsOnly(q, ["page", "limit", "contact", ...extraKeys])) { fail(res, 400, "Invalid search.", "INVALID_QUERY"); return null; }
    const scope = Q.parseScope(q, { defaultRange: false });
    if (!scope.ok) { fail(res, 400, scope.message, "INVALID_QUERY"); return null; }
    let limit = DEFAULT_LIMIT;
    if (q.limit !== undefined) {
        limit = Number(q.limit);
        if (!/^\d+$/.test(q.limit) || limit < 1 || limit > MAX_LIMIT) { fail(res, 400, `limit must be a whole number from 1 to ${MAX_LIMIT}.`, "INVALID_QUERY"); return null; }
    }
    let page = 1;
    if (q.page !== undefined) {
        page = Number(q.page);
        if (!/^\d+$/.test(q.page) || page < 1 || page > 100000) { fail(res, 400, "page must be a whole number from 1.", "INVALID_QUERY"); return null; }
    }
    if (q.contact !== undefined && !["masked", "full"].includes(q.contact)) { fail(res, 400, "contact must be masked or full.", "INVALID_QUERY"); return null; }
    const full = q.contact === "full";
    if (full && !can(req.admin.role, "players.contact")) { fail(res, 403, "You do not have permission to export full contact details.", "FORBIDDEN"); return null; }
    return { scope, limit, page, skip: (page - 1) * limit, full };
}

const phone = (full, value) => (full ? value || "" : maskPhone(value));
const email = (full, value) => (full ? value || "" : maskEmail(value));

function send(req, res, { name, columns, rows, total, ctx }) {
    const body = toCsv(columns, rows);
    const day = Q.todayText();
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}-${day}-page${ctx.page}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Total-Count", String(total));
    res.setHeader("X-Page", String(ctx.page));
    res.setHeader("X-Has-More", String(ctx.skip + rows.length < total));
    res.locals.auditDetail = `export downloaded: ${name} (${rows.length} row${rows.length === 1 ? "" : "s"}${ctx.full ? ", full contact" : ""})`;
    res.status(200).send(body);
}

async function turfNames() {
    const rows = await Turf.find({}).select("name").lean();
    return Object.fromEntries(rows.map((t) => [String(t._id), t.name]));
}

const oneOf = (value, list, label, res) => {
    if (value === undefined) return true;
    if (!list.includes(value)) { fail(res, 400, `${label} must be one of: ${list.join(", ")}.`, "INVALID_QUERY"); return false; }
    return true;
};

// ---------------------------------------------------------------- bookings.csv
router.get("/bookings.csv", protect, requirePermission("exports.run", { audit: true }), async (req, res) => {
    try {
        const ctx = common(req, res, ["turf", "status"]); if (!ctx) return;
        if (!oneOf(req.query.status, BOOKING_STATUS, "status", res)) return;
        const filter = {};
        const range = Q.rangeOn(ctx.scope, "booking");
        if (range) filter.bookingDate = range;
        if (ctx.scope.turf) filter.turf = Q.oid(ctx.scope.turf);
        if (req.query.status) filter.status = req.query.status;
        const [total, rows, names] = await Promise.all([
            Booking.countDocuments(filter),
            Booking.find(filter).sort({ bookingDate: 1, _id: 1 }).skip(ctx.skip).limit(ctx.limit).lean(),
            turfNames()
        ]);
        const s = (b) => paymentSummary(b);
        const columns = [
            { header: "Booking ID", value: (b) => String(b._id) },
            { header: "Playing day", value: (b) => Q.istDay(b.bookingDate) },
            { header: "Start", value: (b) => b.startTime },
            { header: "End", value: (b) => b.endTime },
            { header: "Turf", value: (b) => names[String(b.turf)] || "" },
            { header: "Status", value: (b) => b.status },
            { header: "Payment status", value: (b) => s(b).paymentStatus },
            { header: "Payment plan", value: (b) => b.paymentPlan || "full" },
            { header: "Players", value: (b) => b.players },
            { header: "Total", value: (b) => Number(b.totalAmount) || 0 },
            { header: "Coupon", value: (b) => b.couponCode || "" },
            { header: "Discount", value: (b) => Number(b.discountAmount) || 0 },
            { header: "Add-ons amount", value: (b) => Number(b.addonsAmount) || 0 },
            { header: "Received", value: (b) => (L.isLedger(b) ? L.round2(Number(b.receivedTotal) || 0) : 0) },
            { header: "Refunded", value: (b) => (L.isLedger(b) ? L.round2(Number(b.refundedTotal) || 0) : 0) },
            { header: "Held", value: (b) => (L.isLedger(b) ? Math.max(0, L.netHeld(b)) : 0) },
            { header: "Refund due", value: (b) => s(b).refundDue || 0 },
            { header: "Unverified (older booking)", value: (b) => s(b).unverifiedPaid || 0 },
            { header: "Customer", value: (b) => b.contactName },
            { header: "Phone", value: (b) => phone(ctx.full, b.contactPhone) },
            { header: "Email", value: (b) => email(ctx.full, b.contactEmail) },
            { header: "Created", value: (b) => b.createdAt }
        ];
        send(req, res, { name: "bookings", columns, rows, total, ctx });
    } catch (error) {
        console.error("[exports] bookings failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- payments.csv / refunds.csv
function ledgerExport(fixedKind) {
    const label = fixedKind === "refund" ? "refunds" : "payments";
    return async (req, res) => {
        try {
            const ctx = common(req, res, ["turf", "method", "source", "kind"]); if (!ctx) return;
            const q = req.query;
            if (!oneOf(q.method, L.METHODS, "method", res)) return;
            if (!oneOf(q.source, ["admin", "legacy-import", "split-share"], "source", res)) return;
            if (fixedKind && q.kind !== undefined) return fail(res, 400, "kind cannot be chosen on this export.", "INVALID_QUERY");
            if (!oneOf(q.kind, ["payment", "refund"], "kind", res)) return;
            const kind = fixedKind || q.kind;
            const pre = { paymentModel: "ledger" };
            const post = {};
            if (ctx.scope.turf) pre.turf = Q.oid(ctx.scope.turf);
            const range = Q.rangeOn(ctx.scope, "cash");
            if (range) { pre["payments.recordedAt"] = range; post["payments.recordedAt"] = range; }
            if (kind) post["payments.kind"] = kind;
            if (q.method) post["payments.method"] = q.method;
            if (q.source) post["payments.source"] = q.source;
            const keep = { turf: 1, status: 1, bookingDate: 1, startTime: 1, contactName: 1, contactPhone: 1, payments: 1 };
            const [result] = await Booking.aggregate([
                { $match: pre },
                { $unwind: "$payments" },
                { $match: post },
                { $sort: { "payments.recordedAt": 1, "payments._id": 1 } },
                { $facet: { rows: [{ $skip: ctx.skip }, { $limit: ctx.limit }, { $project: keep }], totals: [{ $group: { _id: "$payments.kind", count: { $sum: 1 } } }] } }
            ]);
            const total = (result.totals || []).reduce((s, t) => s + t.count, 0);
            const rows = result.rows || [];
            const names = await turfNames();
            const columns = [
                { header: "Line ID", value: (r) => String(r.payments._id) },
                { header: "Recorded at", value: (r) => r.payments.recordedAt },
                { header: "Kind", value: (r) => r.payments.kind },
                { header: "Amount", value: (r) => Number(r.payments.amount) || 0 },
                { header: "Method", value: (r) => r.payments.method },
                { header: "Source", value: (r) => r.payments.source },
                { header: "Reference", value: (r) => r.payments.reference || "" },
                { header: "Note", value: (r) => r.payments.note || "" },
                { header: "Payer", value: (r) => r.payments.payerName || "" },
                { header: "Payer phone", value: (r) => phone(ctx.full, r.payments.payerPhone) },
                { header: "Recorded by", value: (r) => (r.payments.recordedBy && r.payments.recordedBy.email) || "" },
                { header: "Booking ID", value: (r) => String(r._id) },
                { header: "Booking status", value: (r) => r.status },
                { header: "Playing day", value: (r) => Q.istDay(r.bookingDate) },
                { header: "Turf", value: (r) => names[String(r.turf)] || "" },
                { header: "Customer", value: (r) => r.contactName },
                { header: "Customer phone", value: (r) => phone(ctx.full, r.contactPhone) }
            ];
            send(req, res, { name: label, columns, rows, total, ctx });
        } catch (error) {
            console.error("[exports] ledger failed:", error && error.name);
            res.status(500).json(SERVER_ERROR);
        }
    };
}
router.get("/payments.csv", protect, requirePermission("exports.run", { audit: true }), ledgerExport(null));
router.get("/refunds.csv", protect, requirePermission("exports.run", { audit: true }), ledgerExport("refund"));

// ---------------------------------------------------------------- registrations.csv
router.get("/registrations.csv", protect, requirePermission("exports.run", { audit: true }), async (req, res) => {
    try {
        const ctx = common(req, res, ["event", "status"]); if (!ctx) return;
        const q = req.query;
        if (!oneOf(q.status, REG_STATUS, "status", res)) return;
        if (q.event !== undefined && !Q.isId(q.event)) return fail(res, 400, "Invalid event id.", "INVALID_QUERY");
        const filter = {};
        const created = Q.rangeOn(ctx.scope, "cash");
        if (created) filter.createdAt = created;
        if (q.event) filter.event = Q.oid(q.event);
        if (q.status) filter.status = q.status;
        const [total, rows, events] = await Promise.all([
            Registration.countDocuments(filter),
            Registration.find(filter).sort({ createdAt: 1, _id: 1 }).skip(ctx.skip).limit(ctx.limit).lean(),
            Event.find({}).select("eventName").lean()
        ]);
        const evName = Object.fromEntries(events.map((e) => [String(e._id), e.eventName]));
        const columns = [
            { header: "Registration ID", value: (r) => String(r._id) },
            { header: "Event", value: (r) => evName[String(r.event)] || "" },
            { header: "Event ID", value: (r) => String(r.event) },
            { header: "Team", value: (r) => r.teamName },
            { header: "Captain", value: (r) => r.captainName },
            { header: "Captain phone", value: (r) => phone(ctx.full, r.captainPhone) },
            { header: "Captain email", value: (r) => email(ctx.full, r.captainEmail) },
            { header: "Team size", value: (r) => r.teamSize },
            { header: "Status", value: (r) => r.status },
            { header: "Source", value: (r) => r.source },
            { header: "Entry fee received", value: (r) => Number(r.feeReceived) || 0 },
            { header: "Entry fee refunded", value: (r) => Number(r.feeRefunded) || 0 },
            { header: "Entry fee net", value: (r) => Number(r.feeNet) || 0 },
            { header: "Entry fee waived", value: (r) => r.feeWaived === true },
            { header: "Registered", value: (r) => r.createdAt }
        ];
        send(req, res, { name: "registrations", columns, rows, total, ctx });
    } catch (error) {
        console.error("[exports] registrations failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- addon-orders.csv
router.get("/addon-orders.csv", protect, requirePermission("exports.run", { audit: true }), async (req, res) => {
    try {
        const ctx = common(req, res, ["turf", "status", "type", "service"]); if (!ctx) return;
        const q = req.query;
        if (!oneOf(q.status, ORDER_STATUS, "status", res)) return;
        if (!oneOf(q.type, ORDER_TYPES, "type", res)) return;
        if (q.service !== undefined && !Q.isId(q.service)) return fail(res, 400, "Invalid service id.", "INVALID_QUERY");
        const filter = {};
        const range = Q.rangeOn(ctx.scope, "booking");
        if (range) filter.bookingDate = range;
        if (ctx.scope.turf) filter.turf = Q.oid(ctx.scope.turf);
        if (q.status) filter.status = q.status;
        if (q.type) filter.type = q.type;
        if (q.service) filter.service = Q.oid(q.service);
        const [total, rows, names] = await Promise.all([
            AddonBooking.countDocuments(filter),
            AddonBooking.find(filter).sort({ bookingDate: 1, _id: 1 }).skip(ctx.skip).limit(ctx.limit).lean(),
            turfNames()
        ]);
        const columns = [
            { header: "Order ID", value: (o) => String(o._id) },
            { header: "Booking ID", value: (o) => String(o.booking) },
            { header: "Playing day", value: (o) => Q.istDay(o.bookingDate) },
            { header: "Start", value: (o) => o.startTime },
            { header: "Turf", value: (o) => names[String(o.turf)] || "" },
            { header: "Type", value: (o) => o.type },
            { header: "Service", value: (o) => o.serviceName },
            { header: "Quantity", value: (o) => o.quantity },
            { header: "Unit price", value: (o) => Number(o.unitPrice) || 0 },
            { header: "Line total", value: (o) => Number(o.lineTotal) || 0 },
            { header: "Status", value: (o) => o.status },
            { header: "Completed at", value: (o) => o.completedAt || "" },
            { header: "Customer", value: (o) => o.contactName },
            { header: "Phone", value: (o) => phone(ctx.full, o.contactPhone) },
            { header: "Email", value: (o) => email(ctx.full, o.contactEmail) },
            { header: "Created", value: (o) => o.createdAt }
        ];
        send(req, res, { name: "addon-orders", columns, rows, total, ctx });
    } catch (error) {
        console.error("[exports] add-on orders failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
