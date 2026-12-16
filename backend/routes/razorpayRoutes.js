"use strict";

// Razorpay online payment: routes for the player website / mobile app, and the webhook.   Mounted at /api/payments/razorpay
//
//   GET  /config                  is online payment on? (public key id only; never a secret)
//   POST /order                   make (or reuse) the Razorpay order for ONE booking; the amount is worked out here
//   POST /verify                  checkout finished: check the signature, then ask Razorpay and apply a CAPTURED payment
//   GET  /status                  "what happened to this order?" (asks Razorpay): for interrupted checkouts and retries
//   GET  /booking/:id/payments    receipts / payment history of one booking (same phone + booking key as the booking)
//   POST /webhook                 Razorpay -> us (raw body, signature checked, each event handled once)
//
// Nothing a browser or phone says is trusted as proof of payment: only Razorpay's own API reply is.
const express = require("express");
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const PaymentOrder = require("../models/PaymentOrder");
const OnlinePayment = require("../models/OnlinePayment");
const WebhookEvent = require("../models/WebhookEvent");
const { paymentSummary } = require("../utils/payments");
const { readBookingKey } = require("../utils/bookingKey");
const { createRateLimiter } = require("../utils/rateLimit");
const { safeMessage } = require("../utils/httpErrors");
const R = require("../utils/razorpay");
const S = require("../utils/onlinePayments");

const router = express.Router();

const orderLimiter = createRateLimiter({ envKey: "RATE_LIMIT_PAY_ORDER_MAX", defaultMax: 40, message: "Too many payment attempts from your network." });
const verifyLimiter = createRateLimiter({ envKey: "RATE_LIMIT_PAY_VERIFY_MAX", defaultMax: 80, message: "Too many payment checks from your network." });
const statusLimiter = createRateLimiter({ envKey: "RATE_LIMIT_PAY_STATUS_MAX", defaultMax: 240, message: "Too many payment checks from your network." });

const ctxFor = (req) => ({ emit: (event, payload) => { const io = req.app && req.app.get && req.app.get("io"); if (io) io.emit(event, payload); } });
const sendFail = (res, f) => res.status(f.status || 500).json({ success: false, message: f.message, code: f.code, ...(f.maxAllowed !== undefined ? { maxAllowed: f.maxAllowed } : {}) });

// What a player may see about one payment attempt (no internal fields).
function paymentView(p) {
    if (!p) return null;
    return {
        id: p._id, orderId: p.orderId, booking: String(p.booking), amount: R.fromPaise(p.amountPaise), currency: p.currency, status: p.status,
        method: p.method, capturedAt: p.capturedAt, counted: p.status === "captured" && p.applyState === "applied",
        needsRefund: p.applyState === "unapplied", error: p.status === "failed" ? { code: p.errorCode, description: p.errorDescription } : null,
        receiptNo: p.status === "captured" ? `FYT-${String(p._id).replace(/^pay_/, "").slice(-10).toUpperCase()}` : "",
        refunds: (p.refunds || []).filter((r) => r.status === "processed").map((r) => ({ amount: R.fromPaise(r.amountPaise), at: r.processedAt, reason: r.reason }))
    };
}

async function bookingView(bookingId) {
    const b = await Booking.findById(bookingId).populate("turf");
    if (!b) return null;
    return { ...b.toObject(), payment: paymentSummary(b), holdRemainingSeconds: S.remainingSeconds(b) };
}

router.get("/config", (req, res) => {
    const pub = R.publicConfig(R.getConfig());
    res.json({ ...pub, holdSeconds: S.holdSeconds() });
});

router.post("/order", orderLimiter, async (req, res) => {
    try {
        const cfg = R.getConfig();
        const gateway = R.getGateway(cfg);
        if (!gateway) return res.status(503).json({ success: false, message: "Online payment is not available right now.", code: "PAYMENTS_OFF" });
        const b = req.body || {};
        const out = await S.createOrder({ bookingId: String(b.bookingId || ""), phone: b.phone, bookingKey: readBookingKey(req), gateway, cfg, ctx: ctxFor(req) });
        if (!out.ok) return sendFail(res, out);
        const bk = out.booking;
        const digits = String(bk.contactPhone || "").replace(/\D/g, "").slice(-10);
        res.status(out.reused ? 200 : 201).json({
            orderId: out.order._id, amount: out.order.amountPaise, currency: out.order.currency, keyId: cfg.keyId, mode: cfg.mode,
            bookingId: String(bk._id), reused: out.reused,
            hold: { expiresAt: bk.holdExpiresAt || null, remainingSeconds: S.remainingSeconds(bk) },
            prefill: { name: bk.contactName || "", contact: digits ? `+91${digits}` : "", email: bk.contactEmail || "" },
            description: `Turf booking ${new Date(bk.bookingDate).toISOString().slice(0, 10)} ${bk.startTime}`
        });
    } catch (error) {
        res.status(500).json({ success: false, message: safeMessage(error) });
    }
});

// The browser/app reports "checkout finished". The signature proves the message came from Razorpay Checkout for THIS
// order, and then Razorpay's API is asked: only a captured payment for the right amount counts.
router.post("/verify", verifyLimiter, async (req, res) => {
    try {
        const cfg = R.getConfig();
        const gateway = R.getGateway(cfg);
        if (!gateway) return res.status(503).json({ success: false, message: "Online payment is not available right now.", code: "PAYMENTS_OFF" });
        const b = req.body || {};
        const orderId = String(b.orderId || b.razorpay_order_id || "");
        const paymentId = String(b.paymentId || b.razorpay_payment_id || "");
        const signature = String(b.signature || b.razorpay_signature || "");
        if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
            return res.status(400).json({ success: false, message: "The payment details are not valid.", code: "BAD_REQUEST" });
        }
        const order = await PaymentOrder.findById(orderId);
        if (!order) return res.status(404).json({ success: false, message: "Payment order not found.", code: "NOT_FOUND" });
        const owned = await S.loadOwnedBooking(order.booking, b.phone, readBookingKey(req));
        if (!owned.ok) return sendFail(res, owned);
        if (!R.verifyCheckoutSignature(orderId, paymentId, signature, cfg.secret)) {
            return res.status(400).json({ success: false, message: "The payment could not be verified. If money was taken it will be checked automatically; nothing is confirmed yet.", code: "SIGNATURE_INVALID" });
        }
        const out = await S.verifyPayment({ order, paymentId, via: "checkout", gateway, ctx: ctxFor(req) });
        if (!out.ok) return sendFail(res, out);
        const state = out.state === "applied" ? "paid" : out.state;
        res.json({ success: true, state, payment: paymentView(out.payment), booking: await bookingView(order.booking) });
    } catch (error) {
        res.status(500).json({ success: false, message: safeMessage(error) });
    }
});

router.get("/status", statusLimiter, async (req, res) => {
    try {
        const cfg = R.getConfig();
        const gateway = R.getGateway(cfg);
        if (!gateway) return res.status(503).json({ success: false, message: "Online payment is not available right now.", code: "PAYMENTS_OFF" });
        const orderId = String(req.query.orderId || "");
        const order = /^order_[A-Za-z0-9]+$/.test(orderId) ? await PaymentOrder.findById(orderId) : null;
        if (!order) return res.status(404).json({ success: false, message: "Payment order not found.", code: "NOT_FOUND" });
        const owned = await S.loadOwnedBooking(order.booking, req.query.phone, readBookingKey(req));
        if (!owned.ok) return sendFail(res, owned);
        let current = await S.orderState(orderId);
        if (current.state !== "paid") {
            const synced = await S.reconcileOrder({ order, via: "reconcile", gateway, ctx: ctxFor(req) });
            if (!synced.ok && current.state === "pending") return sendFail(res, synced);
            current = await S.orderState(orderId);
        }
        res.json({ success: true, state: current.state, payment: paymentView(current.payment), booking: await bookingView(order.booking) });
    } catch (error) {
        res.status(500).json({ success: false, message: safeMessage(error) });
    }
});

router.get("/booking/:id/payments", statusLimiter, async (req, res) => {
    try {
        const owned = await S.loadOwnedBooking(req.params.id, req.query.phone, readBookingKey(req));
        if (!owned.ok) return sendFail(res, owned);
        const list = await OnlinePayment.find({ booking: owned.booking._id }).sort({ createdAt: -1 });
        res.json({ success: true, payments: list.map(paymentView), booking: await bookingView(owned.booking._id) });
    } catch (error) {
        res.status(500).json({ success: false, message: safeMessage(error) });
    }
});

// ---------------------------------------------------------------------------------------------------------------
// Webhook. Mounted in server.js with express.raw() BEFORE the JSON parser: the signature is over the exact bytes.
// ---------------------------------------------------------------------------------------------------------------
const HANDLED = new Set(["payment.captured", "payment.failed", "payment.authorized", "order.paid"]);
const REFUND_EVENTS = new Set(["refund.processed", "refund.failed", "refund.created"]);
const STALE_PROCESSING_MS = 2 * 60 * 1000;

async function webhookHandler(req, res) {
    const cfg = R.getConfig();
    const gateway = R.getGateway(cfg);
    if (!gateway || !cfg.webhookSecret) return res.status(503).json({ success: false, message: "Webhook is not set up.", code: "WEBHOOK_OFF" });
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!R.verifyWebhookSignature(raw, req.get("x-razorpay-signature"), cfg.webhookSecret)) {
        return res.status(400).json({ success: false, message: "Invalid signature.", code: "SIGNATURE_INVALID" });
    }
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); } catch { return res.status(400).json({ success: false, message: "Unreadable body.", code: "BAD_REQUEST" }); }
    const eventId = String(req.get("x-razorpay-event-id") || "").trim();
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(eventId)) return res.status(400).json({ success: false, message: "Missing event id.", code: "BAD_REQUEST" });

    const event = String(payload.event || "");
    const body = payload.payload || {};
    const payEntity = (body.payment && body.payment.entity) || {};
    const orderEntity = (body.order && body.order.entity) || {};
    const refundEntity = (body.refund && body.refund.entity) || {};
    const orderId = String(payEntity.order_id || orderEntity.id || "");
    const paymentId = String(payEntity.id || refundEntity.payment_id || "");

    // Each delivery is handled once: its id is the record's _id, so a second insert fails.
    try {
        await WebhookEvent.create({ _id: eventId, event, orderId, paymentId, state: "processing" });
    } catch (err) {
        if (!(err && err.code === 11000)) return res.status(500).json({ success: false, message: "Try again." });
        const seen = await WebhookEvent.findById(eventId);
        const stale = seen && seen.state === "processing" && Date.now() - new Date(seen.updatedAt).getTime() > STALE_PROCESSING_MS;
        if (!stale) return res.status(200).json({ success: true, duplicate: true });
        await WebhookEvent.updateOne({ _id: eventId, state: "processing" }, { $set: { result: "retaken" } }); // a crashed earlier attempt: handle it again
    }

    try {
        let result = "ignored";
        const ctx = ctxFor(req);
        if (HANDLED.has(event) && orderId) {
            const order = await PaymentOrder.findById(orderId);
            if (order) {
                // The body only says WHICH order to look at. What happened is read from Razorpay's own API.
                const out = await S.reconcileOrder({ order, via: "webhook", gateway, ctx });
                if (!out.ok) throw new Error(out.code || "reconcile failed");
                result = "reconciled";
            } else result = "unknown order";
        } else if (REFUND_EVENTS.has(event) && refundEntity.id && refundEntity.payment_id) {
            const pay = await OnlinePayment.findById(refundEntity.payment_id);
            if (pay) {
                const remote = await gateway.refunds.fetch(refundEntity.id);
                const sub = pay.refunds.find((r) => r.refundId === remote.id) || pay.refunds.find((r) => String(r._id) === String(remote.receipt || ""));
                if (sub) { await S.applyRefundEntity(pay._id, sub._id, remote); result = "refund updated"; } else result = "unknown refund";
            } else result = "unknown payment";
        }
        await WebhookEvent.updateOne({ _id: eventId }, { $set: { state: result === "ignored" ? "ignored" : "done", result } });
        return res.status(200).json({ success: true, result });
    } catch (error) {
        // Not handled: forget the record so Razorpay's retry is processed instead of being skipped as a duplicate.
        await WebhookEvent.deleteOne({ _id: eventId, state: "processing" }).catch(() => {});
        console.error("Razorpay webhook handling failed:", error && error.name, error && error.message && String(error.message).slice(0, 120));
        return res.status(500).json({ success: false, message: "Try again." });
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Test-mode controls for the built-in fake gateway. They exist ONLY when the fake gateway is allowed (automated tests:
// FYT_TEST_MODE=1 and RAZORPAY_MOCK=1, never in production or on Render); otherwise these paths do not exist (404).
// ---------------------------------------------------------------------------------------------------------------
router.use("/_mock", (req, res, next) => {
    const cfg = R.getConfig();
    const gateway = R.mockAllowed() && cfg.enabled ? R.getGateway(cfg) : null;
    if (!gateway || !gateway.mock) return res.status(404).json({ success: false, message: "Not found" });
    req.mockGateway = gateway;
    next();
});
router.post("/_mock/pay", (req, res) => {
    try { res.json(req.mockGateway.simulatePayment(String(req.body.orderId || ""), req.body)); } catch (e) { res.status(400).json({ message: "Could not simulate that payment." }); }
});
router.post("/_mock/refund-outcome", (req, res) => { req.mockGateway.setRefundOutcome(String(req.body.status)); res.json({ ok: true }); });
router.post("/_mock/settle-refund", (req, res) => res.json(req.mockGateway.settleRefund(String(req.body.refundId), String(req.body.status))));
router.post("/_mock/tamper", (req, res) => { req.mockGateway.tamperPaymentAmount(String(req.body.paymentId), Number(req.body.amount)); res.json({ ok: true }); });
router.post("/_mock/fail-next", (req, res) => { req.mockGateway.state.failNextCall = req.body.clear ? null : { status: Number(req.body.status) || 500, code: req.body.code }; res.json({ ok: true }); });

module.exports = router;
module.exports.webhookHandler = webhookHandler;
module.exports.paymentView = paymentView;
