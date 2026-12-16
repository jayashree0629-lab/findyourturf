"use strict";

// P4 Step 5: payment and refund HISTORY for the admin site (read only).   Mounted at /api/admin/payments.
//
//   GET /                 every payment / refund line across all bookings, paged and filtered   payments.view
//                         (staff see only the lines they recorded themselves, no totals)
//   GET /totals           money recorded per day / turf / method / kind in a date range          finance.view
//   GET /refunds-due      cancelled bookings that still hold money (to give back)                payments.refund
//   GET /claims           teammates who said "I paid" and are waiting to be checked              payments.view
//   GET /unverified       older bookings whose "paid" status is only a guess                     payments.acceptLegacy
//   GET /reconcile        checks that every booking's totals equal the sum of its lines          finance.view
//
// NOTHING here changes money. Payments, refunds and "accept an older payment" stay exactly where they were
// (POST /api/bookings/:id/payments, /refunds, /payments/accept-legacy), with their append-only, never-overpay rules.
//
// "Recorded in a date range" is the day an admin typed the line in (Coimbatore time). It is a cash-book view and is not the same
// number as the dashboard's revenue, which is money held on bookings that are not cancelled (see docs/payments.md).
//
// Personal details: staff never see a phone number in full here. Owners and managers see them.

const express = require("express");
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { can } = require("../utils/adminPermissions");
const { normalisePhone } = require("../utils/phone");
const { phoneFor } = require("../utils/playerPrivacy");
const L = require("../utils/paymentLedger");
const { paymentSummary } = require("../utils/payments");
const alerts = require("../utils/adminAlerts");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, ...(code ? { code } : {}), ...extra });
const isId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v) && mongoose.Types.ObjectId.isValid(v);
const oid = (v) => new mongoose.Types.ObjectId(v);
const escapeRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const round2 = L.round2;
const KINDS = ["payment", "refund"];
const SOURCES = ["admin", "legacy-import", "split-share", "razorpay"];
const FILTER_METHODS = [...L.METHODS, "Online"]; // "Online" lines come from Razorpay; staff cannot type that method in by hand
const MAX_LIMIT = 50;
const MAX_QUERY = 60;
const SCAN_CAP = 5000;          // most bookings looked at by the lists that are filtered in code
const MAX_RANGE_DAYS = 366;
const DAY = 86400000;
const OFFSET = "+05:30";        // Coimbatore

// ---------------------------------------------------------------- small helpers
const page = (q) => ({
    limit: Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20)),
    page: Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1))
});

// "2031-02-03" -> the start of that day in Coimbatore, or null when it is not a real date.
function dayStart(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const d = new Date(`${text}T00:00:00${OFFSET}`);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10) === text ? d : null;
}

// Every query value must be a plain string (arrays and objects are refused, not guessed at).
function stringsOnly(q, keys) {
    return keys.every((k) => q[k] === undefined || typeof q[k] === "string");
}

function money(value) {
    return round2(Number(value) || 0);
}

function parseAmountFilter(raw, name) {
    if (raw === undefined || raw === "") return { ok: true, value: undefined };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > L.MAX_AMOUNT) return { ok: false, message: `${name} must be a number from 0 to ${L.MAX_AMOUNT}.` };
    return { ok: true, value: n };
}

async function turfNames(ids) {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    if (!unique.length) return {};
    const rows = await Turf.find({ _id: { $in: unique } }).select("name").lean();
    return Object.fromEntries(rows.map((t) => [String(t._id), t.name]));
}

function bookingView(b, names, role) {
    return {
        id: String(b._id),
        status: b.status,
        bookingDate: b.bookingDate,
        startTime: b.startTime,
        endTime: b.endTime,
        turf: b.turf ? { id: String(b.turf), name: names[String(b.turf)] || "" } : null,
        totalAmount: b.totalAmount,
        contactName: b.contactName || "",
        contactPhone: phoneFor(role, b.contactPhone)
    };
}

// ---------------------------------------------------------------- 1. the history list
// GET /api/admin/payments?kind=&method=&source=&from=&to=&turf=&booking=&by=&minAmount=&maxAmount=&q=&sort=&page=&limit=
router.get("/", protect, requirePermission("payments.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        const KEYS = ["kind", "method", "source", "from", "to", "turf", "booking", "by", "minAmount", "maxAmount", "q", "sort", "page", "limit"];
        if (!stringsOnly(q, KEYS)) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const role = req.admin.role;
        const wide = can(role, "finance.view"); // owners and managers: every line and the totals. Staff: only their own lines.

        const pre = { paymentModel: "ledger" };
        const post = {};
        if (q.kind) { if (!KINDS.includes(q.kind)) return fail(res, 400, "kind must be payment or refund.", "INVALID_QUERY"); post["payments.kind"] = q.kind; }
        if (q.method) { if (!FILTER_METHODS.includes(q.method)) return fail(res, 400, `method must be one of: ${FILTER_METHODS.join(", ")}.`, "INVALID_QUERY"); post["payments.method"] = q.method; }
        if (q.source) { if (!SOURCES.includes(q.source)) return fail(res, 400, `source must be one of: ${SOURCES.join(", ")}.`, "INVALID_QUERY"); post["payments.source"] = q.source; }
        if (q.turf) { if (!isId(q.turf)) return fail(res, 400, "Invalid turf id.", "INVALID_QUERY"); pre.turf = oid(q.turf); }
        if (q.booking) { if (!isId(q.booking)) return fail(res, 400, "Invalid booking id.", "INVALID_QUERY"); pre._id = oid(q.booking); }
        if (q.by) { if (!isId(q.by)) return fail(res, 400, "Invalid admin id.", "INVALID_QUERY"); }
        // staff: always and only their own lines, whatever was asked for
        const by = wide ? q.by : req.admin.adminId;
        if (by) post["payments.recordedBy.adminId"] = oid(by);

        let from = null; let to = null;
        if (q.from) { from = dayStart(q.from); if (!from) return fail(res, 400, "from must be a date like 2031-02-03.", "INVALID_QUERY"); }
        if (q.to) { const end = dayStart(q.to); if (!end) return fail(res, 400, "to must be a date like 2031-02-03.", "INVALID_QUERY"); to = new Date(end.getTime() + DAY); }
        if (from && to && to <= from) return fail(res, 400, "to must not be before from.", "INVALID_QUERY");
        if (from || to) {
            const range = {};
            if (from) range.$gte = from;
            if (to) range.$lt = to;
            pre["payments.recordedAt"] = range;     // narrows the bookings looked at
            post["payments.recordedAt"] = range;    // and the lines kept
        }
        const lo = parseAmountFilter(q.minAmount, "minAmount"); if (!lo.ok) return fail(res, 400, lo.message, "INVALID_QUERY");
        const hi = parseAmountFilter(q.maxAmount, "maxAmount"); if (!hi.ok) return fail(res, 400, hi.message, "INVALID_QUERY");
        if (lo.value !== undefined || hi.value !== undefined) {
            post["payments.amount"] = {};
            if (lo.value !== undefined) post["payments.amount"].$gte = lo.value;
            if (hi.value !== undefined) post["payments.amount"].$lte = hi.value;
        }
        const text = (q.q || "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
        if (text.length > MAX_QUERY) return fail(res, 400, `Search text is too long (${MAX_QUERY} characters at most).`, "INVALID_QUERY");
        if (text) {
            const re = new RegExp(escapeRegex(text), "i");
            const clauses = [{ "payments.reference": re }, { "payments.payerName": re }, { contactName: re }];
            const exact = normalisePhone(text);
            if (exact) clauses.push({ "payments.payerPhone": exact }, { contactPhone: { $in: [exact, `+91${exact}`, `91${exact}`, `0${exact}`] } });
            const digits = text.replace(/\D/g, "");
            if (wide && /^[\d\s+()-]+$/.test(text) && digits.length >= 3) clauses.push({ "payments.payerPhone": new RegExp(escapeRegex(digits)) }, { contactPhone: new RegExp(escapeRegex(digits)) });
            post.$or = clauses;
        }
        const sort = { oldest: { "payments.recordedAt": 1, "payments._id": 1 }, amount: { "payments.amount": -1, "payments._id": -1 } }[q.sort] || { "payments.recordedAt": -1, "payments._id": -1 };
        if (q.sort && !["newest", "oldest", "amount"].includes(q.sort)) return fail(res, 400, "sort must be newest, oldest or amount.", "INVALID_QUERY");
        const { limit, page: pageNo } = page(q);

        const keep = { turf: 1, status: 1, bookingDate: 1, startTime: 1, endTime: 1, totalAmount: 1, contactName: 1, contactPhone: 1, payments: 1 };
        const [result] = await Booking.aggregate([
            { $match: pre },
            { $unwind: "$payments" },
            { $match: post },
            { $sort: sort },
            {
                $facet: {
                    rows: [{ $skip: (pageNo - 1) * limit }, { $limit: limit }, { $project: keep }],
                    totals: [{ $group: { _id: "$payments.kind", amount: { $sum: "$payments.amount" }, count: { $sum: 1 } } }]
                }
            }
        ]);
        const totalsByKind = Object.fromEntries((result.totals || []).map((t) => [t._id, t]));
        const total = (result.totals || []).reduce((s, t) => s + t.count, 0);
        const names = await turfNames((result.rows || []).map((r) => r.turf));
        const entries = (result.rows || []).map((r) => {
            const e = r.payments || {};
            return {
                id: String(e._id),
                kind: e.kind,
                amount: e.amount,
                method: e.method,
                source: e.source,
                reference: e.reference || "",
                note: e.note || "",
                payerName: e.payerName || "",
                payerPhone: phoneFor(role, e.payerPhone),
                recordedBy: (e.recordedBy && e.recordedBy.email) || "",
                recordedAt: e.recordedAt,
                booking: bookingView(r, names, role)
            };
        });
        const body = { success: true, entries, total, page: pageNo, limit, hasMore: pageNo * limit < total, scope: wide ? "all" : "own", contactHidden: !can(role, "players.contact") };
        if (wide) {
            const p = totalsByKind.payment || { amount: 0, count: 0 };
            const r = totalsByKind.refund || { amount: 0, count: 0 };
            body.totals = { payments: money(p.amount), paymentCount: p.count, refunds: money(r.amount), refundCount: r.count, net: money(p.amount - r.amount) };
        } else {
            body.totals = null;
            body.totalsHidden = true;
        }
        res.locals.auditDetail = wide ? "payment history viewed" : "own payment lines viewed";
        res.json(body);
    } catch (error) {
        console.error("Payment history failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- 2. totals
// GET /api/admin/payments/totals?groupBy=day|turf|method|kind&from=&to=&turf=
router.get("/totals", protect, requirePermission("finance.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        if (!stringsOnly(q, ["groupBy", "from", "to", "turf"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const groupBy = q.groupBy || "day";
        if (!["day", "turf", "method", "kind"].includes(groupBy)) return fail(res, 400, "groupBy must be day, turf, method or kind.", "INVALID_QUERY");
        const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
        const toText = q.to || today;
        const end = dayStart(toText);
        if (!end) return fail(res, 400, "to must be a date like 2031-02-03.", "INVALID_QUERY");
        const fromText = q.from || new Date(end.getTime() - 29 * DAY + 5.5 * 3600000).toISOString().slice(0, 10);
        const start = dayStart(fromText);
        if (!start) return fail(res, 400, "from must be a date like 2031-02-03.", "INVALID_QUERY");
        const upper = new Date(end.getTime() + DAY);
        if (upper <= start) return fail(res, 400, "to must not be before from.", "INVALID_QUERY");
        if ((upper - start) / DAY > MAX_RANGE_DAYS) return fail(res, 400, `Choose at most ${MAX_RANGE_DAYS} days at a time.`, "INVALID_QUERY");
        const range = { $gte: start, $lt: upper };
        const pre = { paymentModel: "ledger", "payments.recordedAt": range };
        if (q.turf) { if (!isId(q.turf)) return fail(res, 400, "Invalid turf id.", "INVALID_QUERY"); pre.turf = oid(q.turf); }
        const key = {
            day: { $dateToString: { format: "%Y-%m-%d", date: "$payments.recordedAt", timezone: "Asia/Kolkata" } },
            turf: "$turf",
            method: "$payments.method",
            kind: "$payments.kind"
        }[groupBy];
        const rows = await Booking.aggregate([
            { $match: pre },
            { $unwind: "$payments" },
            { $match: { "payments.recordedAt": range } },
            { $group: { _id: { key, kind: "$payments.kind" }, amount: { $sum: "$payments.amount" }, count: { $sum: 1 } } }
        ]);
        const merged = new Map();
        for (const r of rows) {
            const k = r._id.key === null || r._id.key === undefined ? "" : String(r._id.key);
            const row = merged.get(k) || { key: k, payments: 0, paymentCount: 0, refunds: 0, refundCount: 0 };
            if (r._id.kind === "payment") { row.payments = round2(row.payments + r.amount); row.paymentCount += r.count; }
            else { row.refunds = round2(row.refunds + r.amount); row.refundCount += r.count; }
            merged.set(k, row);
        }
        let groups = [...merged.values()].map((g) => ({ ...g, net: round2(g.payments - g.refunds) }));
        if (groupBy === "turf") {
            const names = await turfNames(groups.map((g) => g.key));
            groups = groups.map((g) => ({ ...g, label: names[g.key] || "" }));
        }
        groups.sort((a, b) => (groupBy === "day" ? (a.key < b.key ? -1 : 1) : b.net - a.net));
        const all = groups.reduce((s, g) => ({
            payments: round2(s.payments + g.payments), paymentCount: s.paymentCount + g.paymentCount,
            refunds: round2(s.refunds + g.refunds), refundCount: s.refundCount + g.refundCount
        }), { payments: 0, paymentCount: 0, refunds: 0, refundCount: 0 });
        res.locals.auditDetail = "payment totals viewed";
        res.json({
            success: true, groupBy, from: fromText, to: toText,
            totals: { ...all, net: round2(all.payments - all.refunds) },
            groups,
            note: "Money recorded on these days (Coimbatore time). The dashboard's revenue is different: it is the money held on bookings that are not cancelled."
        });
    } catch (error) {
        console.error("Payment totals failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- 3 to 5. lists that are worked out in code
function pageOf(items, q) {
    const { limit, page: pageNo } = page(q);
    return { slice: items.slice((pageNo - 1) * limit, pageNo * limit), total: items.length, page: pageNo, limit, hasMore: pageNo * limit < items.length };
}

const BOOKING_FIELDS = "turf status bookingDate startTime endTime totalAmount contactName contactPhone paymentMethod paymentPlan perPersonAmount splitMembers receivedTotal refundedTotal paymentModel updatedAt createdAt";

// GET /api/admin/payments/refunds-due   cancelled bookings that still hold money
router.get("/refunds-due", protect, requirePermission("payments.refund", { audit: true }), async (req, res) => {
    try {
        if (!stringsOnly(req.query, ["page", "limit", "turf"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const filter = { status: "Cancelled", paymentModel: "ledger", receivedTotal: { $gt: 0 } };
        if (req.query.turf) { if (!isId(req.query.turf)) return fail(res, 400, "Invalid turf id.", "INVALID_QUERY"); filter.turf = oid(req.query.turf); }
        const found = await Booking.find(filter).select(BOOKING_FIELDS).sort({ bookingDate: -1, _id: 1 }).limit(SCAN_CAP + 1).lean();
        const truncated = found.length > SCAN_CAP;
        const due = found.slice(0, SCAN_CAP).filter((b) => L.netHeld(b) > 0);
        const { slice, ...meta } = pageOf(due, req.query);
        const names = await turfNames(slice.map((b) => b.turf));
        res.json({
            success: true,
            bookings: slice.map((b) => ({ ...bookingView(b, names, req.admin.role), received: money(b.receivedTotal), refunded: money(b.refundedTotal), refundDue: L.netHeld(b) })),
            ...meta,
            totalRefundDue: round2(due.reduce((s, b) => s + L.netHeld(b), 0)),
            truncated
        });
    } catch (error) {
        console.error("Refunds due failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// GET /api/admin/payments/claims   "I have paid" claims nobody has checked yet. A claim is NOT money.
router.get("/claims", protect, requirePermission("payments.view", { audit: true }), async (req, res) => {
    try {
        if (!stringsOnly(req.query, ["page", "limit"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const role = req.admin.role;
        const found = await Booking.find({ paymentPlan: "split", status: { $ne: "Cancelled" }, "splitMembers.claimedAt": { $type: "date" } })
            .select(BOOKING_FIELDS).limit(SCAN_CAP + 1).lean();
        const truncated = found.length > SCAN_CAP;
        const claims = [];
        for (const b of found.slice(0, SCAN_CAP)) {
            for (const m of b.splitMembers || []) {
                if (m.claimedAt && !m.paid) claims.push({ booking: b, member: m });
            }
        }
        claims.sort((a, b) => new Date(a.member.claimedAt) - new Date(b.member.claimedAt) || String(a.booking._id).localeCompare(String(b.booking._id)));
        const { slice, ...meta } = pageOf(claims, req.query);
        const names = await turfNames(slice.map((c) => c.booking.turf));
        res.json({
            success: true,
            claims: slice.map(({ booking, member }) => ({
                booking: bookingView(booking, names, role),
                memberName: member.name || "",
                memberPhone: phoneFor(role, member.phone),
                claimedAt: member.claimedAt,
                share: Number(booking.perPersonAmount) || 0
            })),
            ...meta,
            truncated,
            note: "A claim is only a message from the player. It becomes money when an admin records the payment."
        });
    } catch (error) {
        console.error("Claims failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// GET /api/admin/payments/unverified   older bookings whose "paid" status is only a guess
router.get("/unverified", protect, requirePermission("payments.acceptLegacy", { audit: true }), async (req, res) => {
    try {
        if (!stringsOnly(req.query, ["page", "limit", "turf"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const filter = { paymentModel: { $ne: "ledger" }, status: { $ne: "Cancelled" } };
        if (req.query.turf) { if (!isId(req.query.turf)) return fail(res, 400, "Invalid turf id.", "INVALID_QUERY"); filter.turf = oid(req.query.turf); }
        const found = await Booking.find(filter).select(BOOKING_FIELDS).sort({ bookingDate: -1, _id: 1 }).limit(SCAN_CAP + 1).lean();
        const truncated = found.length > SCAN_CAP;
        const rows = found.slice(0, SCAN_CAP).map((b) => ({ b, p: paymentSummary(b) })).filter((x) => x.p.paymentStatus === "Unverified");
        const { slice, ...meta } = pageOf(rows, req.query);
        const names = await turfNames(slice.map((x) => x.b.turf));
        res.json({
            success: true,
            bookings: slice.map(({ b, p }) => ({ ...bookingView(b, names, req.admin.role), shownAsPaid: p.unverifiedPaid, stillToPay: p.amountPending })),
            ...meta,
            truncated,
            note: "Nothing here counts as revenue until an admin accepts it or records the real payment."
        });
    } catch (error) {
        console.error("Unverified failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- 6. do the totals equal the lines?
// GET /api/admin/payments/reconcile
router.get("/reconcile", protect, requirePermission("finance.view", { audit: true }), async (req, res) => {
    try {
        const found = await Booking.find({ paymentModel: "ledger" }).select("+payments receivedTotal refundedTotal status").sort({ _id: 1 }).limit(SCAN_CAP + 1).lean();
        const truncated = found.length > SCAN_CAP;
        const bad = [];
        let checked = 0;
        for (const b of found.slice(0, SCAN_CAP)) {
            checked += 1;
            const r = L.reconcile(b, b.payments);
            if (!r.consistent) bad.push({ booking: String(b._id), receivedTotal: r.receivedTotal, refundedTotal: r.refundedTotal, linesPayments: r.payments, linesRefunds: r.refunds });
        }
        res.locals.auditDetail = `ledger check: ${bad.length} of ${checked} booking(s) disagree`;
        for (const b of bad.slice(0, 20)) alerts.raise("ledger_mismatch", { targets: { booking: b.booking }, dedupe: b.booking });
        res.json({ success: true, checked, consistent: bad.length === 0, inconsistent: bad.length, bookings: bad.slice(0, 50), truncated });
    } catch (error) {
        console.error("Ledger check failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
