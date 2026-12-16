"use strict";

// Online (Razorpay) payments for the admin site.   Mounted at /api/admin/online-payments
//
//   GET  /                              every online payment attempt: status, Razorpay ids, failure details, booking, refunds   payments.view
//   GET  /summary                       money by channel: online (verified, captured) vs pay-at-turf / admin recorded         finance.view
//   GET  /:paymentId                    one payment in full                                                                    payments.view
//   POST /:paymentId/refund             refund all or part of a CAPTURED payment through Razorpay                              payments.refund
//   POST /:paymentId/refunds/:refundId/sync   "Check with Razorpay": settle a refund that is pending or unclear                payments.refund
//   POST /orders/:orderId/reconcile     "Check with Razorpay": settle a payment that did not finish cleanly                    payments.record
//
// Revenue stays what the booking ledger says: an online payment is in the ledger only after Razorpay's API confirmed it
// as captured, and a refund only after Razorpay confirmed it as processed.
const express = require("express");
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const PaymentOrder = require("../models/PaymentOrder");
const OnlinePayment = require("../models/OnlinePayment");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { phoneFor } = require("../utils/playerPrivacy");
const L = require("../utils/paymentLedger");
const R = require("../utils/razorpay");
const S = require("../utils/onlinePayments");

const router = express.Router();
const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, ...(code ? { code } : {}), ...extra });
const isId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v);
const ctxFor = (req) => ({ emit: (event, payload) => { const io = req.app.get("io"); if (io) io.emit(event, payload); } });
const PAY_ID = /^pay_[A-Za-z0-9]+$/;

function gatewayOr503(res) {
    const cfg = R.getConfig();
    const gateway = R.getGateway(cfg);
    if (!gateway) { fail(res, 503, "Online payment is switched off on this server.", "PAYMENTS_OFF"); return null; }
    return gateway;
}

function row(p, booking, turfName, role) {
    const refunded = (p.refunds || []).filter((r) => r.status === "processed").reduce((s, r) => s + r.amountPaise, 0);
    const reserved = (p.refunds || []).filter((r) => r.status !== "failed").reduce((s, r) => s + r.amountPaise, 0);
    return {
        paymentId: p._id, orderId: p.orderId, status: p.status, applyState: p.applyState, method: p.method, mode: p.mode,
        amount: R.fromPaise(p.amountPaise), currency: p.currency, createdAt: p.createdAt, capturedAt: p.capturedAt, verifiedVia: p.verifiedVia,
        // "counted" = it is money in the ledger. Only this kind of payment is revenue.
        counted: p.status === "captured" && p.applyState === "applied",
        needsRefund: p.applyState === "unapplied", unappliedReason: p.unappliedReason,
        failure: p.status === "failed" ? { code: p.errorCode, description: p.errorDescription, reason: p.errorReason } : null,
        refundedAmount: R.fromPaise(refunded), refundableAmount: p.status === "captured" ? R.fromPaise(Math.max(0, p.amountPaise - reserved)) : 0,
        refunds: (p.refunds || []).map(S.refundView),
        booking: booking ? {
            id: String(booking._id), status: booking.status, cancelReason: booking.cancelReason || "", bookingDate: booking.bookingDate, startTime: booking.startTime,
            totalAmount: booking.totalAmount, paymentMethod: booking.paymentMethod, turf: turfName || "", contactName: booking.contactName || "",
            contactPhone: phoneFor(role, booking.contactPhone)
        } : { id: String(p.booking) }
    };
}

async function withBookings(payments, role) {
    const ids = [...new Set(payments.map((p) => String(p.booking)))];
    const bookings = await Booking.find({ _id: { $in: ids } }).select("turf status cancelReason bookingDate startTime totalAmount paymentMethod contactName contactPhone").lean();
    const byId = Object.fromEntries(bookings.map((b) => [String(b._id), b]));
    const turfIds = [...new Set(bookings.map((b) => String(b.turf)))];
    const turfs = await Turf.find({ _id: { $in: turfIds } }).select("name").lean();
    const names = Object.fromEntries(turfs.map((t) => [String(t._id), t.name]));
    return payments.map((p) => { const b = byId[String(p.booking)]; return row(p, b, b && names[String(b.turf)], role); });
}

router.get("/", protect, requirePermission("payments.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        for (const k of ["status", "applyState", "q", "from", "to", "page", "limit", "refunded"]) if (q[k] !== undefined && typeof q[k] !== "string") return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const filter = {};
        if (q.status) { if (!["captured", "failed", "authorized", "created"].includes(q.status)) return fail(res, 400, "status must be captured, failed, authorized or created.", "INVALID_QUERY"); filter.status = q.status; }
        if (q.applyState) { if (!["none", "pending", "applied", "unapplied"].includes(q.applyState)) return fail(res, 400, "Invalid applyState.", "INVALID_QUERY"); filter.applyState = q.applyState; }
        if (q.refunded === "1") filter["refunds.0"] = { $exists: true };
        if (q.q) {
            const t = q.q.trim().slice(0, 40);
            if (isId(t)) filter.booking = new mongoose.Types.ObjectId(t);
            else if (/^(pay|order)_[A-Za-z0-9]+$/.test(t)) filter.$or = [{ _id: t }, { orderId: t }];
            else return fail(res, 400, "Search by a booking id, a payment id (pay_...) or an order id (order_...).", "INVALID_QUERY");
        }
        const range = {};
        for (const [k, op] of [["from", "$gte"], ["to", "$lte"]]) {
            if (q[k]) { const d = new Date(q[k]); if (Number.isNaN(d.getTime())) return fail(res, 400, `${k} must be a date like 2031-02-03.`, "INVALID_QUERY"); range[op] = d; }
        }
        if (Object.keys(range).length) filter.createdAt = range;
        const limit = Math.min(50, Math.max(1, parseInt(q.limit, 10) || 20));
        const page = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));
        const [total, payments] = await Promise.all([
            OnlinePayment.countDocuments(filter),
            OnlinePayment.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        ]);
        res.json({ success: true, total, page, limit, hasMore: page * limit < total, payments: await withBookings(payments, req.admin.role) });
    } catch (error) {
        console.error("Online payments list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// Money by channel. "Online" = Razorpay payments that are CAPTURED and in the ledger, minus refunds Razorpay processed.
// "Pay at turf / admin recorded" = every other ledger line (cash, UPI at the counter, a teammate's share).
router.get("/summary", protect, requirePermission("finance.view", { audit: true }), async (req, res) => {
    try {
        const rows = await Booking.aggregate([
            { $match: { paymentModel: "ledger", "payments.0": { $exists: true } } },
            { $unwind: "$payments" },
            { $group: { _id: { online: { $eq: ["$payments.source", "razorpay"] }, kind: "$payments.kind" }, amount: { $sum: "$payments.amount" }, count: { $sum: 1 } } }
        ]);
        const pick = (online, kind) => { const r = rows.find((x) => x._id.online === online && x._id.kind === kind); return { amount: L.round2(r ? r.amount : 0), count: r ? r.count : 0 }; };
        const ch = (online) => { const p = pick(online, "payment"), f = pick(online, "refund"); return { received: p.amount, receivedCount: p.count, refunded: f.amount, refundedCount: f.count, net: L.round2(p.amount - f.amount) }; };
        const online = ch(true);
        const offline = ch(false);
        const [failed, unapplied, awaiting, refundsOpen] = await Promise.all([
            OnlinePayment.countDocuments({ status: "failed" }),
            OnlinePayment.countDocuments({ status: "captured", applyState: "unapplied" }),
            OnlinePayment.countDocuments({ status: "captured", applyState: "pending" }),
            OnlinePayment.countDocuments({ "refunds.status": { $in: ["requested", "pending"] } })
        ]);
        res.json({
            success: true, online, payAtTurf: offline, total: { net: L.round2(online.net + offline.net) },
            attention: { failedAttempts: failed, capturedButNotApplied: unapplied, capturedWaitingToApply: awaiting, refundsInProgress: refundsOpen },
            note: "Only verified, captured payments count. Failed and authorised-only attempts are never money. Pay at turf = cash/UPI/card recorded by staff."
        });
    } catch (error) {
        console.error("Online payment summary failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

router.get("/:paymentId", protect, requirePermission("payments.view", { audit: true }), async (req, res) => {
    try {
        if (!PAY_ID.test(req.params.paymentId)) return fail(res, 404, "Payment not found.", "NOT_FOUND");
        const p = await OnlinePayment.findById(req.params.paymentId);
        if (!p) return fail(res, 404, "Payment not found.", "NOT_FOUND");
        res.json({ success: true, payment: (await withBookings([p], req.admin.role))[0] });
    } catch (error) {
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/:paymentId/refund", protect, requirePermission("payments.refund", { amount: true }), async (req, res) => {
    try {
        if (!PAY_ID.test(req.params.paymentId)) return fail(res, 404, "Payment not found.", "NOT_FOUND");
        const gateway = gatewayOr503(res);
        if (!gateway) return;
        const b = req.body || {};
        const out = await S.requestRefund({ paymentId: req.params.paymentId, amountRupees: b.amount, reason: b.reason, requestId: b.requestId, admin: req.admin, gateway });
        if (!out.ok) return fail(res, out.status, out.message, out.code, { ...(out.maxAllowed !== undefined ? { maxAllowed: out.maxAllowed } : {}), ...(out.refund ? { refund: out.refund } : {}) });
        const p = await OnlinePayment.findById(req.params.paymentId);
        res.status(out.duplicate ? 200 : 201).json({
            success: true, duplicate: !!out.duplicate, refund: out.refund,
            message: out.refund.status === "processed" ? "Razorpay confirmed the refund." : "Razorpay has accepted the refund and is processing it. It is counted as refunded only once Razorpay confirms.",
            payment: (await withBookings([p], req.admin.role))[0]
        });
    } catch (error) {
        console.error("Online refund failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/:paymentId/refunds/:refundId/sync", protect, requirePermission("payments.refund", { amount: true }), async (req, res) => {
    try {
        if (!PAY_ID.test(req.params.paymentId) || !isId(req.params.refundId)) return fail(res, 404, "Refund not found.", "NOT_FOUND");
        const gateway = gatewayOr503(res);
        if (!gateway) return;
        const out = await S.syncRefund({ paymentId: req.params.paymentId, subId: req.params.refundId, gateway });
        if (!out.ok) return fail(res, out.status, out.message, out.code);
        const p = await OnlinePayment.findById(req.params.paymentId);
        res.json({ success: true, refund: out.refund, payment: (await withBookings([p], req.admin.role))[0] });
    } catch (error) {
        res.status(500).json(SERVER_ERROR);
    }
});

router.post("/orders/:orderId/reconcile", protect, requirePermission("payments.record", { amount: true }), async (req, res) => {
    try {
        if (!/^order_[A-Za-z0-9]+$/.test(req.params.orderId)) return fail(res, 404, "Order not found.", "NOT_FOUND");
        const gateway = gatewayOr503(res);
        if (!gateway) return;
        const order = await PaymentOrder.findById(req.params.orderId);
        if (!order) return fail(res, 404, "Order not found.", "NOT_FOUND");
        const out = await S.reconcileOrder({ order, via: "admin", gateway, ctx: ctxFor(req) });
        if (!out.ok) return fail(res, out.status, out.message, out.code);
        const state = await S.orderState(order._id);
        const payments = await OnlinePayment.find({ orderId: order._id }).sort({ createdAt: -1 });
        res.json({ success: true, state: state.state, payments: await withBookings(payments, req.admin.role) });
    } catch (error) {
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
