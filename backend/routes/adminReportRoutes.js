"use strict";

// P4 Step 6: admin REPORTS (read only).   Mounted at /api/admin/reports.   Owners and managers only (reports.view).
//
//   GET /overview        one page of headline numbers for a date range
//   GET /bookings        booking counts / value, grouped by status | turf | day | paymentStatus
//   GET /revenue         money held on bookings, grouped by day | turf  (plus the cash book for the same range)
//   GET /payments        payment lines recorded in the range, grouped by method | day | turf
//   GET /refunds         refund lines recorded in the range, grouped by method | day | turf, plus refunds still due
//   GET /registrations   per event: teams by status, seats, waiting list, entry-fee records
//   GET /addons          add-on orders per service and status
//
// MONEY RULES (they match the P2 payment ledger and the dashboard, see docs/payments.md):
//   * Only money an admin RECORDED is money. A booking's "held" money = recorded payments minus recorded refunds (never below 0),
//     counted for ledger bookings only. Older bookings count 0 until an admin accepts them (they are listed as `unverified`).
//   * "Cash book" figures (payments / refunds) are the lines typed in during the range (Coimbatore days). "Held" figures follow
//     the bookings whose PLAYING DAY is in the range. They are different questions, so they are reported separately.
//   * Every report that adds money also re-checks each booking it read: do its running totals equal the sum of its lines? The
//     answer is in `consistency`.
//
// Nothing here changes anything. Staff cannot open these pages (they see no financial summaries). The activity log records each view.
// To keep a request cheap, at most SCAN_CAP bookings / registrations / orders are read; `truncated:true` says when the range had more
// (narrow it with from / to / turf).

const express = require("express");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const Event = require("../models/Event");
const Registration = require("../models/Registration");
const AddonBooking = require("../models/AddonBooking");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const L = require("../utils/paymentLedger");
const { paymentSummary } = require("../utils/payments");
const Q = require("../utils/reportQuery");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const round2 = L.round2;
const SCAN_CAP = 20000;

// ---------------------------------------------------------------- reading
function scopeOrFail(req, res, extraKeys = []) {
    const scope = Q.parseScope(req.query);
    if (!scope.ok) { fail(res, 400, scope.message, "INVALID_QUERY"); return null; }
    if (!Q.stringsOnly(req.query, ["groupBy", ...extraKeys])) { fail(res, 400, "Invalid search.", "INVALID_QUERY"); return null; }
    return scope;
}

async function scanBookings(scope, { withLines = false, extra = {} } = {}) {
    const filter = { ...extra };
    const range = Q.rangeOn(scope, "booking");
    if (range) filter.bookingDate = range;
    if (scope.turf) filter.turf = Q.oid(scope.turf);
    let query = Booking.find(filter);
    if (withLines) query = query.select("+payments");
    const rows = await query.sort({ bookingDate: 1, _id: 1 }).limit(SCAN_CAP + 1).lean();
    return { rows: rows.slice(0, SCAN_CAP), truncated: rows.length > SCAN_CAP };
}

// Ledger lines recorded in the range, with the booking each belongs to.
async function scanLines(scope) {
    const filter = { paymentModel: "ledger" };
    if (scope.turf) filter.turf = Q.oid(scope.turf);
    const range = Q.rangeOn(scope, "cash");
    if (range) filter["payments.recordedAt"] = range;
    const rows = await Booking.find(filter).select("+payments").sort({ _id: 1 }).limit(SCAN_CAP + 1).lean();
    const lines = [];
    for (const b of rows.slice(0, SCAN_CAP)) {
        for (const p of b.payments || []) {
            const at = new Date(p.recordedAt);
            if (scope.startAt && at < scope.startAt) continue;
            if (scope.endAt && at >= scope.endAt) continue;
            lines.push({ kind: p.kind, amount: Number(p.amount) || 0, method: p.method || "Other", at, turf: b.turf ? String(b.turf) : "" });
        }
    }
    return { lines, truncated: rows.length > SCAN_CAP };
}

async function turfNames() {
    const rows = await Turf.find({}).select("name").lean();
    return Object.fromEntries(rows.map((t) => [String(t._id), t.name]));
}

// How many of these bookings have running totals that disagree with their lines?
function consistencyOf(rows) {
    const ledger = rows.filter(L.isLedger);
    const bad = ledger.filter((b) => !L.reconcile(b, b.payments || []).consistent);
    return { checked: ledger.length, mismatched: bad.length, ok: bad.length === 0 };
}

const heldOf = (b) => (L.isLedger(b) ? Math.max(0, L.netHeld(b)) : 0);
const active = (b) => b.status !== "Cancelled";

function bump(map, key, init) {
    if (!map.has(key)) map.set(key, init());
    return map.get(key);
}

const note = {
    held: "Held = recorded payments minus recorded refunds, for bookings whose playing day is in the range. Older bookings count 0 until an admin accepts them.",
    cash: "Cash book = payment and refund lines typed in during the range (Coimbatore days). It is a different question from 'held', so the two are not expected to match for a short range."
};

const rangeOut = (scope) => ({ from: scope.from, to: scope.to });

// ---------------------------------------------------------------- GET /overview
router.get("/overview", protect, requirePermission("reports.view", { audit: true }), async (req, res) => {
    try {
        const scope = scopeOrFail(req, res); if (!scope) return;
        const [{ rows: bookings, truncated: tb }, { lines, truncated: tl }] = [await scanBookings(scope, { withLines: true }), await scanLines(scope)];

        const byStatus = { Pending: 0, Confirmed: 0, Cancelled: 0 };
        let bookedValue = 0; let held = 0; let refundDue = 0; let unverified = 0; let unverifiedAmount = 0;
        for (const b of bookings) {
            byStatus[b.status] = (byStatus[b.status] || 0) + 1;
            if (active(b)) {
                bookedValue += Number(b.totalAmount) || 0;
                held += heldOf(b);
                if (!L.isLedger(b)) { const s = paymentSummary(b); if (s.unverifiedPaid > 0) { unverified += 1; unverifiedAmount += s.unverifiedPaid; } }
            } else if (L.isLedger(b)) {
                refundDue += heldOf(b);
            }
        }
        const cash = { payments: 0, paymentCount: 0, refunds: 0, refundCount: 0 };
        for (const l of lines) {
            if (l.kind === "payment") { cash.payments += l.amount; cash.paymentCount += 1; } else { cash.refunds += l.amount; cash.refundCount += 1; }
        }

        // registrations created in the range (all events), and add-on orders for playing days in the range
        const regFilter = {};
        const created = Q.rangeOn(scope, "cash");
        if (created) regFilter.createdAt = created;
        const regs = await Registration.find(regFilter).limit(SCAN_CAP + 1).lean();
        const regStatus = { Pending: 0, Confirmed: 0, Waitlisted: 0, Cancelled: 0 };
        let feeNet = 0;
        for (const r of regs.slice(0, SCAN_CAP)) { regStatus[r.status] = (regStatus[r.status] || 0) + 1; feeNet += Number(r.feeNet) || 0; }

        const orderFilter = {};
        const playing = Q.rangeOn(scope, "booking");
        if (playing) orderFilter.bookingDate = playing;
        if (scope.turf) orderFilter.turf = Q.oid(scope.turf);
        const orders = await AddonBooking.find(orderFilter).limit(SCAN_CAP + 1).lean();
        const orderStatus = { Confirmed: 0, Completed: 0, Cancelled: 0 };
        let orderValue = 0;
        for (const o of orders.slice(0, SCAN_CAP)) { orderStatus[o.status] = (orderStatus[o.status] || 0) + 1; if (o.status !== "Cancelled") orderValue += Number(o.lineTotal) || 0; }

        res.json({
            success: true, report: "overview", range: rangeOut(scope), turf: scope.turf || null,
            bookings: { total: bookings.length, byStatus, bookedValue: round2(bookedValue), held: round2(held), refundDue: round2(refundDue), unverifiedCount: unverified, unverifiedAmount: round2(unverifiedAmount) },
            cashBook: { payments: round2(cash.payments), paymentCount: cash.paymentCount, refunds: round2(cash.refunds), refundCount: cash.refundCount, net: round2(cash.payments - cash.refunds) },
            registrations: { total: Math.min(regs.length, SCAN_CAP), byStatus: regStatus, entryFeesNet: round2(feeNet), note: "Entry fees are record-keeping only (no online payment); they are not part of booking money." },
            addonOrders: { total: Math.min(orders.length, SCAN_CAP), byStatus: orderStatus, value: round2(orderValue), note: "Add-on money is already inside each booking's price." },
            consistency: consistencyOf(bookings),
            truncated: tb || tl || regs.length > SCAN_CAP || orders.length > SCAN_CAP,
            notes: [note.held, note.cash]
        });
    } catch (error) {
        console.error("[reports] overview failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- GET /bookings
const BOOKING_GROUPS = ["status", "turf", "day", "paymentStatus"];
router.get("/bookings", protect, requirePermission("reports.view", { audit: true }), async (req, res) => {
    try {
        const scope = scopeOrFail(req, res); if (!scope) return;
        const groupBy = req.query.groupBy || "status";
        if (!BOOKING_GROUPS.includes(groupBy)) return fail(res, 400, `groupBy must be one of: ${BOOKING_GROUPS.join(", ")}.`, "INVALID_QUERY");
        const { rows, truncated } = await scanBookings(scope);
        const names = groupBy === "turf" ? await turfNames() : {};
        const groups = new Map();
        for (const b of rows) {
            let key;
            if (groupBy === "status") key = b.status;
            else if (groupBy === "turf") key = b.turf ? String(b.turf) : "";
            else if (groupBy === "day") key = Q.istDay(b.bookingDate);          // the stored day is midnight UTC of the Coimbatore date
            else key = paymentSummary(b).paymentStatus;
            const g = bump(groups, key, () => ({ key, ...(groupBy === "turf" ? { label: names[key] || "" } : {}), bookings: 0, bookedValue: 0, held: 0 }));
            g.bookings += 1;
            if (active(b)) { g.bookedValue += Number(b.totalAmount) || 0; g.held += heldOf(b); }
        }
        const list = [...groups.values()].map((g) => ({ ...g, bookedValue: round2(g.bookedValue), held: round2(g.held) }));
        list.sort((a, b) => (groupBy === "day" ? (a.key < b.key ? -1 : 1) : b.bookings - a.bookings || (a.key < b.key ? -1 : 1)));
        res.json({
            success: true, report: "bookings", range: rangeOut(scope), turf: scope.turf || null, groupBy, groups: list,
            totals: { bookings: rows.length, bookedValue: round2(list.reduce((s, g) => s + g.bookedValue, 0)), held: round2(list.reduce((s, g) => s + g.held, 0)) },
            truncated, notes: ["bookedValue and held ignore cancelled bookings. " + note.held]
        });
    } catch (error) {
        console.error("[reports] bookings failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- GET /revenue
const REVENUE_GROUPS = ["day", "turf"];
router.get("/revenue", protect, requirePermission("reports.view", { audit: true }), async (req, res) => {
    try {
        const scope = scopeOrFail(req, res); if (!scope) return;
        const groupBy = req.query.groupBy || "day";
        if (!REVENUE_GROUPS.includes(groupBy)) return fail(res, 400, `groupBy must be one of: ${REVENUE_GROUPS.join(", ")}.`, "INVALID_QUERY");
        const { rows, truncated } = await scanBookings(scope, { withLines: true });
        const names = groupBy === "turf" ? await turfNames() : {};
        const groups = new Map();
        for (const b of rows) {
            const key = groupBy === "turf" ? (b.turf ? String(b.turf) : "") : Q.istDay(b.bookingDate);
            const g = bump(groups, key, () => ({ key, ...(groupBy === "turf" ? { label: names[key] || "" } : {}), bookings: 0, bookedValue: 0, held: 0, refundDue: 0, couponDiscount: 0, addonsValue: 0 }));
            if (active(b)) {
                g.bookings += 1;
                g.bookedValue += Number(b.totalAmount) || 0;
                g.held += heldOf(b);
                g.couponDiscount += Number(b.discountAmount) || 0;
                g.addonsValue += Number(b.addonsAmount) || 0;
            } else if (L.isLedger(b)) {
                g.refundDue += heldOf(b);
            }
        }
        const list = [...groups.values()].map((g) => ({ ...g, bookedValue: round2(g.bookedValue), held: round2(g.held), refundDue: round2(g.refundDue), couponDiscount: round2(g.couponDiscount), addonsValue: round2(g.addonsValue) }));
        list.sort((a, b) => (groupBy === "day" ? (a.key < b.key ? -1 : 1) : b.held - a.held || (a.key < b.key ? -1 : 1)));
        const sum = (k) => round2(list.reduce((s, g) => s + g[k], 0));
        const { lines, truncated: tl } = await scanLines(scope);
        const cash = lines.reduce((a, l) => { if (l.kind === "payment") a.payments += l.amount; else a.refunds += l.amount; return a; }, { payments: 0, refunds: 0 });
        res.json({
            success: true, report: "revenue", range: rangeOut(scope), turf: scope.turf || null, groupBy, groups: list,
            totals: { bookings: list.reduce((s, g) => s + g.bookings, 0), bookedValue: sum("bookedValue"), held: sum("held"), refundDue: sum("refundDue"), couponDiscount: sum("couponDiscount"), addonsValue: sum("addonsValue") },
            cashBook: { payments: round2(cash.payments), refunds: round2(cash.refunds), net: round2(cash.payments - cash.refunds) },
            consistency: consistencyOf(rows), truncated: truncated || tl, notes: [note.held, note.cash]
        });
    } catch (error) {
        console.error("[reports] revenue failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- GET /payments and /refunds (the cash book)
const CASH_GROUPS = ["method", "day", "turf"];
function cashBookReport(kind) {
    return async (req, res) => {
        try {
            const scope = scopeOrFail(req, res); if (!scope) return;
            const groupBy = req.query.groupBy || "method";
            if (!CASH_GROUPS.includes(groupBy)) return fail(res, 400, `groupBy must be one of: ${CASH_GROUPS.join(", ")}.`, "INVALID_QUERY");
            const { lines, truncated } = await scanLines(scope);
            const names = groupBy === "turf" ? await turfNames() : {};
            const groups = new Map();
            for (const l of lines.filter((x) => x.kind === kind)) {
                const key = groupBy === "method" ? l.method : groupBy === "turf" ? l.turf : Q.istDay(l.at);
                const g = bump(groups, key, () => ({ key, ...(groupBy === "turf" ? { label: names[key] || "" } : {}), count: 0, amount: 0 }));
                g.count += 1; g.amount += l.amount;
            }
            const list = [...groups.values()].map((g) => ({ ...g, amount: round2(g.amount) })).sort((a, b) => (groupBy === "day" ? (a.key < b.key ? -1 : 1) : b.amount - a.amount || (a.key < b.key ? -1 : 1)));
            const out = {
                success: true, report: kind === "payment" ? "payments" : "refunds", range: rangeOut(scope), turf: scope.turf || null, groupBy, groups: list,
                totals: { count: list.reduce((s, g) => s + g.count, 0), amount: round2(list.reduce((s, g) => s + g.amount, 0)) },
                truncated, notes: [note.cash]
            };
            if (kind === "refund") {
                // refunds that are still owed: cancelled bookings still holding money (whatever the date range)
                const due = await Booking.find({ paymentModel: "ledger", status: "Cancelled", ...(scope.turf ? { turf: Q.oid(scope.turf) } : {}) }).sort({ _id: 1 }).limit(SCAN_CAP + 1).lean();
                const owed = due.slice(0, SCAN_CAP).filter((b) => heldOf(b) > 0);
                out.refundsDue = { bookings: owed.length, amount: round2(owed.reduce((s, b) => s + heldOf(b), 0)), truncated: due.length > SCAN_CAP, note: "Cancelled bookings that still hold money. List: GET /api/admin/payments/refunds-due." };
            }
            res.json(out);
        } catch (error) {
            console.error("[reports] cash book failed:", error && error.name);
            res.status(500).json(SERVER_ERROR);
        }
    };
}
router.get("/payments", protect, requirePermission("reports.view", { audit: true }), cashBookReport("payment"));
router.get("/refunds", protect, requirePermission("reports.view", { audit: true }), cashBookReport("refund"));

// ---------------------------------------------------------------- GET /registrations
router.get("/registrations", protect, requirePermission("reports.view", { audit: true }), async (req, res) => {
    try {
        const scope = Q.parseScope(req.query, { defaultRange: false });
        if (!scope.ok) return fail(res, 400, scope.message, "INVALID_QUERY");
        if (req.query.event !== undefined && (typeof req.query.event !== "string" || !Q.isId(req.query.event))) return fail(res, 400, "Invalid event id.", "INVALID_QUERY");
        const filter = {};
        const created = Q.rangeOn(scope, "cash");
        if (created) filter.createdAt = created;
        if (req.query.event) filter.event = Q.oid(req.query.event);
        const rows = await Registration.find(filter).sort({ createdAt: 1, _id: 1 }).limit(SCAN_CAP + 1).lean();
        const truncated = rows.length > SCAN_CAP;
        const events = await Event.find({}).select("eventName sport eventDate entryFee maxTeams status").lean();
        const evById = Object.fromEntries(events.map((e) => [String(e._id), e]));
        const groups = new Map();
        for (const r of rows.slice(0, SCAN_CAP)) {
            const key = String(r.event);
            const e = evById[key] || {};
            const g = bump(groups, key, () => ({ event: { id: key, eventName: e.eventName || "", sport: e.sport || "", eventDate: e.eventDate || null, entryFee: e.entryFee || 0, maxTeams: e.maxTeams || 0 }, teams: 0, Pending: 0, Confirmed: 0, Waitlisted: 0, Cancelled: 0, seatsTaken: 0, feeReceived: 0, feeRefunded: 0, feeNet: 0, feeWaived: 0 }));
            g.teams += 1;
            g[r.status] = (g[r.status] || 0) + 1;
            if (r.status === "Pending" || r.status === "Confirmed") g.seatsTaken += 1;
            g.feeReceived += Number(r.feeReceived) || 0;
            g.feeRefunded += Number(r.feeRefunded) || 0;
            g.feeNet += Number(r.feeNet) || 0;
            if (r.feeWaived === true) g.feeWaived += 1;
        }
        const list = [...groups.values()].map((g) => ({ ...g, feeReceived: round2(g.feeReceived), feeRefunded: round2(g.feeRefunded), feeNet: round2(g.feeNet) }));
        list.sort((a, b) => b.teams - a.teams || (a.event.id < b.event.id ? -1 : 1));
        const total = (k) => list.reduce((s, g) => s + g[k], 0);
        res.json({
            success: true, report: "registrations", range: { from: scope.from, to: scope.to }, events: list,
            totals: { teams: total("teams"), Pending: total("Pending"), Confirmed: total("Confirmed"), Waitlisted: total("Waitlisted"), Cancelled: total("Cancelled"), seatsTaken: total("seatsTaken"), feeReceived: round2(total("feeReceived")), feeRefunded: round2(total("feeRefunded")), feeNet: round2(total("feeNet")), feeWaived: total("feeWaived") },
            truncated, notes: ["Range = the day the team registered. Entry fees are record-keeping only (no online payment) and are separate from booking money."]
        });
    } catch (error) {
        console.error("[reports] registrations failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- GET /addons
router.get("/addons", protect, requirePermission("reports.view", { audit: true }), async (req, res) => {
    try {
        const scope = scopeOrFail(req, res); if (!scope) return;
        const filter = {};
        const range = Q.rangeOn(scope, "booking");
        if (range) filter.bookingDate = range;
        if (scope.turf) filter.turf = Q.oid(scope.turf);
        const rows = await AddonBooking.find(filter).sort({ _id: 1 }).limit(SCAN_CAP + 1).lean();
        const truncated = rows.length > SCAN_CAP;
        const groups = new Map();
        for (const o of rows.slice(0, SCAN_CAP)) {
            const key = o.service ? String(o.service) : "";
            const g = bump(groups, key, () => ({ service: key, serviceName: o.serviceName || "", type: o.type || "", orders: 0, Confirmed: 0, Completed: 0, Cancelled: 0, quantity: 0, value: 0 }));
            g.orders += 1;
            g[o.status] = (g[o.status] || 0) + 1;
            if (o.status !== "Cancelled") { g.quantity += Number(o.quantity) || 0; g.value += Number(o.lineTotal) || 0; }
        }
        const list = [...groups.values()].map((g) => ({ ...g, value: round2(g.value) })).sort((a, b) => b.value - a.value || b.orders - a.orders);
        const total = (k) => list.reduce((s, g) => s + g[k], 0);
        res.json({
            success: true, report: "addons", range: rangeOut(scope), turf: scope.turf || null, services: list,
            totals: { orders: total("orders"), Confirmed: total("Confirmed"), Completed: total("Completed"), Cancelled: total("Cancelled"), quantity: total("quantity"), value: round2(total("value")) },
            truncated, notes: ["Range = the playing day. value ignores cancelled orders. Add-on money is already inside each booking's price and is paid through the booking."]
        });
    } catch (error) {
        console.error("[reports] addons failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
