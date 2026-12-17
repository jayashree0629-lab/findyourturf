"use strict";

// Online payment (Razorpay, test mode) for bookings. Everything that touches money lives here so the player routes, the
// webhook and the admin routes all follow the SAME rules:
//
//  * The amount is worked out on the server from the booking (never taken from the browser or phone).
//  * A payment counts only when Razorpay's own API says it is CAPTURED, for this order, this amount and this currency.
//    The browser's "success" message and even a signed webhook body are only a reason to ASK Razorpay; the answer from
//    Razorpay's API is what is trusted.
//  * Captured money is written to the booking's payment ledger with ledgerOps.appendLedgerEntry: one atomic, idempotent
//    update (requestId "rzp_<payment id>"), so the same payment can never be counted twice, however many times a
//    browser, a webhook retry and a refresh report it.
//  * A booking is confirmed only when the ledger holds the whole price. Pay-at-turf bookings are not touched by any of this.
//  * Refunds are asked of Razorpay first; the ledger gets the refund line only after Razorpay says "processed".
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const PaymentOrder = require("../models/PaymentOrder");
const OnlinePayment = require("../models/OnlinePayment");
const AddonBooking = require("../models/AddonBooking");
const Coupon = require("../models/Coupon");
const L = require("./paymentLedger");
const { appendLedgerEntry, syncSplitState, moneyExpr } = require("./ledgerOps");
const { normalisePhone } = require("./phone");
const { mayAct } = require("./bookingKey");
const { releaseCoupon } = require("./coupons");
const alerts = require("./adminAlerts");
const { notifyOwner } = require("./ownerNotify");
const { sendBookingEmail } = require("./playerEmails");
const R = require("./razorpay");

const DEFAULT_HOLD_SECONDS = 600; // 10 minutes
const fail = (status, code, message, extra = {}) => ({ ok: false, status, code, message, ...extra });
const noop = () => {};

function holdSeconds(env = process.env) {
    const n = Number(env.BOOKING_HOLD_SECONDS);
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_HOLD_SECONDS;
    return Math.max(10, Math.min(1800, Math.round(n))); // below 10 s exists only so automated tests need not wait
}
const holdExpiry = (nowMs = Date.now(), env = process.env) => new Date(nowMs + holdSeconds(env) * 1000);
const remainingSeconds = (booking, nowMs = Date.now()) =>
    booking && booking.holdExpiresAt ? Math.max(0, Math.ceil((new Date(booking.holdExpiresAt).getTime() - nowMs) / 1000)) : 0;

// ---------------------------------------------------------------------------------------------------------------
// Payment hold: an online booking that is still unpaid when its window ends is cancelled and the slot opens again.
// One conditional update per booking; it never touches a booking that has received any money.
// ---------------------------------------------------------------------------------------------------------------
async function expireHolds({ now = new Date(), turf = null, day = null, limit = 50, ctx = {} } = {}) {
    const filter = {
        status: "Pending",
        paymentMethod: "Online",
        holdExpiresAt: { $lte: now },
        receivedTotal: { $not: { $gt: 0 } }
    };
    if (turf) filter.turf = turf;
    if (day) filter.bookingDate = day;
    const due = await Booking.find(filter).select("_id contactPhone couponCode").limit(limit).lean();
    let expired = 0;
    for (const b of due) {
        const done = await Booking.updateOne(
            { _id: b._id, status: "Pending", holdExpiresAt: { $lte: now }, receivedTotal: { $not: { $gt: 0 } } },
            { $set: { status: "Cancelled", cancelReason: "PaymentHoldExpired" }, $unset: { slotKey: 1, holdExpiresAt: 1 } }
        );
        if (done.modifiedCount !== 1) continue;
        expired += 1;
        await AddonBooking.updateMany(
            { booking: b._id, status: "Confirmed" },
            { $set: { status: "Cancelled" }, $push: { statusHistory: { from: "Confirmed", to: "Cancelled", at: new Date(), reason: "The payment window ended" } } }
        );
        if (b.couponCode) {
            const coupon = await Coupon.findOne({ code: b.couponCode });
            const phone = normalisePhone(b.contactPhone) || b.contactPhone;
            if (coupon) await releaseCoupon(coupon, phone).catch(() => {});
        }
        await PaymentOrder.updateMany({ booking: b._id, status: "created" }, { $set: { status: "expired" } });
        (ctx.emit || noop)("booking:cancelled", { _id: b._id, reason: "PaymentHoldExpired" });
        await sendBookingEmail("booking_cancelled", b._id, { reason: "PaymentHoldExpired" });
    }
    return expired;
}

// ---------------------------------------------------------------------------------------------------------------
// Who may pay: same rule as "cancel my booking": the booking's phone number AND (for newer bookings) the booking key.
// ---------------------------------------------------------------------------------------------------------------
async function loadOwnedBooking(bookingId, phone, bookingKey) {
    const cleanPhone = normalisePhone(phone);
    if (!cleanPhone) return fail(400, "PHONE_REQUIRED", "Enter the mobile number used for this booking.");
    if (!mongoose.Types.ObjectId.isValid(bookingId)) return fail(404, "NOT_FOUND", "Booking not found for this mobile number.");
    const booking = await Booking.findById(bookingId).select("+bookingKeyHash");
    if (!booking || (normalisePhone(booking.contactPhone) || booking.contactPhone) !== cleanPhone || !mayAct(booking, bookingKey)) {
        return fail(404, "NOT_FOUND", "Booking not found for this mobile number.");
    }
    return { ok: true, booking, phone: cleanPhone };
}

function amountDue(booking) {
    const total = L.round2(Number(booking.totalAmount) || 0);
    const pending = Math.max(0, L.round2(total - L.netHeld(booking)));
    if (booking.paymentPlan === "split") {
        const share = Number(booking.perPersonAmount) || 0;
        return L.round2(share > 0 ? Math.min(share, pending) : pending);
    }
    return pending;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Create (or reuse) the Razorpay order for a booking.
// ---------------------------------------------------------------------------------------------------------------
async function createOrder({ bookingId, phone, bookingKey, gateway, cfg, ctx = {} }) {
    const owned = await loadOwnedBooking(bookingId, phone, bookingKey);
    if (!owned.ok) return owned;
    let booking = owned.booking;

    if (booking.status === "Pending" && booking.holdExpiresAt && new Date(booking.holdExpiresAt) <= new Date() && L.netHeld(booking) <= 0) {
        await expireHolds({ turf: booking.turf, day: booking.bookingDate, ctx });
        booking = await Booking.findById(booking._id).select("+bookingKeyHash");
    }
    if (booking.status === "Cancelled") {
        const timedOut = booking.cancelReason === "PaymentHoldExpired";
        return fail(timedOut ? 410 : 409, timedOut ? "HOLD_EXPIRED" : "BOOKING_CANCELLED",
            timedOut ? "The 10-minute payment window ended, so the slot was released. Please choose the slot again." : "This booking is cancelled.");
    }
    if (booking.paymentMethod !== "Online") return fail(409, "NOT_ONLINE", "This booking is paid at the turf, not online.");
    if (!L.isLedger(booking)) return fail(409, "NOT_LEDGER", "This booking cannot be paid online.");

    const due = amountDue(booking);
    if (due <= 0) return fail(409, "ALREADY_PAID", "This booking is already fully paid.");
    const amountPaise = R.toPaise(due);
    if (amountPaise < 100) return fail(400, "AMOUNT_TOO_SMALL", "The amount is below the minimum Razorpay accepts (₹1).");

    // Reuse the open order for the same amount: an interrupted checkout, a refresh or a retry never piles up orders.
    const open = await PaymentOrder.findOne({ booking: booking._id, status: "created", amountPaise }).sort({ createdAt: -1 });
    if (open) return { ok: true, reused: true, order: open, booking, due };

    let remote;
    try {
        remote = await gateway.orders.create({
            amount: amountPaise,
            currency: cfg.currency,
            receipt: `fyt_${booking._id}`,
            notes: { bookingId: String(booking._id) }
        });
    } catch (err) {
        return fail(502, err.code || "GATEWAY_ERROR", "Online payment is not available right now. Please try again in a moment.");
    }
    if (!remote || !remote.id || Number(remote.amount) !== amountPaise || remote.currency !== cfg.currency) {
        return fail(502, "GATEWAY_MISMATCH", "Online payment is not available right now. Please try again in a moment.");
    }
    const order = await PaymentOrder.create({
        _id: remote.id, booking: booking._id, amountPaise, currency: cfg.currency, receipt: remote.receipt || "",
        payerPhone: owned.phone, payerName: booking.contactName || "", mode: cfg.mock ? "mock" : "test"
    });
    return { ok: true, reused: false, order, booking, due };
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Take what Razorpay says about ONE payment on an order, store it, and apply it if it is captured.
// ---------------------------------------------------------------------------------------------------------------
const rank = { created: 0, authorized: 1, failed: 1, captured: 2 };

async function storePayment(order, entity, via) {
    const status = entity.status === "refunded" ? "captured" : ["captured", "authorized", "failed"].includes(entity.status) ? entity.status : "created";
    const base = { orderId: order._id, booking: order.booking, amountPaise: order.amountPaise, currency: order.currency, payerPhone: order.payerPhone, payerName: order.payerName, mode: order.mode, refunds: [] };
    try {
        await OnlinePayment.updateOne({ _id: entity.id }, { $setOnInsert: base }, { upsert: true });
    } catch (err) {
        if (!(err && err.code === 11000)) throw err; // another request stored it at the same moment: fine
    }
    const method = String(entity.method || "");
    if (status === "captured") {
        await OnlinePayment.updateOne(
            { _id: entity.id, status: { $ne: "captured" } },
            { $set: { status: "captured", method, errorCode: "", errorDescription: "", errorReason: "", capturedAt: new Date(), applyState: "pending", verifiedVia: via } }
        );
    } else if (status === "failed") {
        await OnlinePayment.updateOne(
            { _id: entity.id, status: { $in: ["created", "authorized", "failed"] } },
            { $set: { status: "failed", method, errorCode: String(entity.error_code || "").slice(0, 80), errorDescription: String(entity.error_description || "").slice(0, 300), errorReason: String(entity.error_reason || "").slice(0, 80), verifiedVia: via } }
        );
    } else {
        await OnlinePayment.updateOne({ _id: entity.id, status: "created" }, { $set: { status, method } });
    }
    return OnlinePayment.findById(entity.id);
}

async function processGatewayPayment({ order, entity, via, gateway, ctx = {} }) {
    if (!entity || !entity.id) return fail(502, "BAD_GATEWAY_REPLY", "Razorpay sent an unreadable payment.");
    // Everything Razorpay reports must match what THIS server asked for.
    if (entity.order_id !== order._id || Number(entity.amount) !== order.amountPaise || entity.currency !== order.currency) {
        console.warn("Razorpay payment does not match its order; ignored (payment", String(entity.id).slice(0, 24), ")");
        return fail(409, "PAYMENT_MISMATCH", "This payment does not match the order. It was not counted.");
    }
    if (entity.status === "authorized") {
        // Authorised is not money. Ask Razorpay to capture exactly the order amount, then use ITS answer.
        try {
            entity = await gateway.payments.capture(entity.id, order.amountPaise, order.currency);
        } catch (err) {
            await storePayment(order, entity, via);
            return { ok: true, state: "pending", payment: await OnlinePayment.findById(entity.id) };
        }
        if (entity.order_id !== order._id || Number(entity.amount) !== order.amountPaise) return fail(409, "PAYMENT_MISMATCH", "This payment does not match the order. It was not counted.");
    }
    const stored = await storePayment(order, entity, via);
    if (stored.status === "failed") await sendBookingEmail("payment_failed", stored.booking, { eventId: String(stored._id) });
    if (stored.status === "captured") {
        const applied = await applyCaptured(stored._id, ctx);
        return { ok: true, state: applied.state, payment: await OnlinePayment.findById(stored._id) };
    }
    return { ok: true, state: stored.status === "failed" ? "failed" : "pending", payment: stored };
}

async function applyCaptured(paymentId, ctx = {}) {
    const pay = await OnlinePayment.findById(paymentId);
    if (!pay || pay.status !== "captured") return { state: "none" };
    if (pay.applyState === "applied") return { state: "applied" };
    if (pay.applyState === "unapplied") return { state: "unapplied", reason: pay.unappliedReason };

    const entry = {
        kind: "payment", amount: R.fromPaise(pay.amountPaise), method: "Online", payerPhone: pay.payerPhone, payerName: pay.payerName,
        reference: pay._id, note: `Razorpay order ${pay.orderId}`, requestId: `rzp_${pay._id}`
    };
    const outcome = await appendLedgerEntry(pay.booking, entry, { adminId: null, email: "Razorpay (verified)" }, { source: "razorpay" });
    if (!outcome.ok) {
        if (["BOOKING_CANCELLED", "OVERPAYMENT", "ALREADY_PAID", "NOT_FOUND"].includes(outcome.code)) {
            const moved = await OnlinePayment.updateOne({ _id: pay._id, applyState: "pending" }, { $set: { applyState: "unapplied", unappliedReason: outcome.code } });
            if (moved.modifiedCount === 1) alerts.raise("refund_due", { targets: { booking: String(pay.booking) }, dedupe: `online:${pay._id}` });
            return { state: "unapplied", reason: outcome.code };
        }
        return { state: "pending" }; // anything else is retried by the next verify / webhook / sync
    }

    const moved = await OnlinePayment.updateOne({ _id: pay._id, applyState: "pending" }, { $set: { applyState: "applied", appliedAt: new Date() } });
    const first = moved.modifiedCount === 1;
    await PaymentOrder.updateOne({ _id: pay.orderId }, { $set: { status: "paid" } });
    // Money has arrived: the payment window no longer applies to this booking.
    await Booking.updateOne({ _id: pay.booking, holdExpiresAt: { $exists: true } }, { $unset: { holdExpiresAt: 1 } });
    let fresh = await Booking.findById(pay.booking);
    if (fresh && fresh.paymentPlan === "split") fresh = await syncSplitState(pay.booking);
    else {
        await Booking.updateOne(
            { _id: pay.booking, status: "Pending", $expr: { $gte: [{ $round: [moneyExpr.held, 2] }, { $round: ["$totalAmount", 2] }] } },
            { $set: { status: "Confirmed" } }
        );
        fresh = await Booking.findById(pay.booking);
    }
    if (first && fresh) {
        (ctx.emit || noop)("booking:payment", { booking: String(fresh._id), status: fresh.status });
        (ctx.emit || noop)("booking:confirmed", { _id: fresh._id, status: fresh.status });
        // E-mail the player (best effort, never throws, one per event): "confirmed" when fully paid, otherwise "payment received" (split / part payment).
        if (fresh.status === "Confirmed") await sendBookingEmail("booking_confirmed", fresh._id);
        else await sendBookingEmail("payment_received", fresh._id, { amount: R.fromPaise(pay.amountPaise), eventId: String(pay._id) });
        try {
            if (fresh.status === "Confirmed") {
                const Turf = require("../models/Turf");
                await notifyOwner("PAYMENT_COMPLETE", await Turf.findById(fresh.turf), fresh);
            }
        } catch { /* a notification problem never undoes a payment */ }
    }
    return { state: "applied" };
}

// Ask Razorpay what happened to ONE payment id (used after checkout) and apply it.
async function verifyPayment({ order, paymentId, via, gateway, ctx }) {
    let entity;
    try {
        entity = await gateway.payments.fetch(paymentId);
    } catch (err) {
        return fail(502, err.code || "GATEWAY_ERROR", "We could not confirm the payment with Razorpay yet. Please check again in a moment; you will not be charged twice.");
    }
    return processGatewayPayment({ order, entity, via, gateway, ctx });
}

// Ask Razorpay for every payment on an order (used for interrupted checkouts, "check again", webhooks, admin sync).
async function reconcileOrder({ order, via, gateway, ctx }) {
    let list;
    try {
        list = await gateway.orders.fetchPayments(order._id);
    } catch (err) {
        return fail(502, err.code || "GATEWAY_ERROR", "We could not reach Razorpay just now. Please try again in a moment.");
    }
    const results = [];
    for (const entity of (list && list.items) || []) results.push(await processGatewayPayment({ order, entity, via, gateway, ctx }));
    return { ok: true, results };
}

// A plain answer for the browser/app: paid | failed | pending | expired | none.
async function orderState(orderId) {
    const order = await PaymentOrder.findById(orderId);
    if (!order) return { state: "none" };
    const payments = await OnlinePayment.find({ orderId }).sort({ createdAt: -1 });
    const applied = payments.find((p) => p.status === "captured" && p.applyState === "applied");
    if (applied) return { state: "paid", order, payment: applied };
    const unapplied = payments.find((p) => p.status === "captured" && p.applyState === "unapplied");
    if (unapplied) return { state: "unapplied", order, payment: unapplied };
    const captured = payments.find((p) => p.status === "captured");
    if (captured) return { state: "pending", order, payment: captured };
    const booking = await Booking.findById(order.booking).select("status cancelReason");
    if (order.status === "expired" || (booking && booking.status === "Cancelled")) return { state: "expired", order, payment: payments[0] || null };
    const failed = payments.find((p) => p.status === "failed");
    if (failed && !payments.some((p) => p.status === "authorized" || p.status === "created")) return { state: "failed", order, payment: failed };
    return { state: "pending", order, payment: payments[0] || null };
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Refunds (admin). Reserve the amount inside one conditional update, ask Razorpay, then follow Razorpay's answer.
// ---------------------------------------------------------------------------------------------------------------
const reservedPaise = {
    $sum: {
        $map: {
            input: { $filter: { input: { $ifNull: ["$refunds", []] }, as: "r", cond: { $ne: ["$$r.status", "failed"] } } },
            as: "r",
            in: "$$r.amountPaise"
        }
    }
};

function refundView(r) {
    return { id: String(r._id), requestId: r.requestId, refundId: r.refundId, amount: R.fromPaise(r.amountPaise), status: r.status, reason: r.reason, failureReason: r.failureReason, ledgerRecorded: r.ledgerRecorded, requestedBy: (r.requestedBy && r.requestedBy.email) || "", requestedAt: r.requestedAt, processedAt: r.processedAt };
}

async function requestRefund({ paymentId, amountRupees, reason, requestId, admin, gateway }) {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(String(requestId || ""))) return fail(400, "BAD_REQUEST_ID", "requestId must be 6-64 letters, digits, - or _.");
    const pay = await OnlinePayment.findById(paymentId);
    if (!pay) return fail(404, "NOT_FOUND", "Payment not found.");
    if (pay.status !== "captured") return fail(409, "NOT_CAPTURED", "Only a captured payment can be refunded.");
    if (pay.applyState === "pending") return fail(409, "NOT_APPLIED", "This payment is still being applied to the booking. Use 'Check with Razorpay' first, then refund.");

    const already = pay.refunds.find((r) => r.requestId === requestId);
    if (already) return { ok: true, duplicate: true, refund: refundView(already), payment: pay };

    let amountPaise;
    if (amountRupees === undefined || amountRupees === null || amountRupees === "") {
        amountPaise = pay.amountPaise - pay.refunds.filter((r) => r.status !== "failed").reduce((s, r) => s + r.amountPaise, 0);
    } else {
        const parsed = L.parseAmount(amountRupees);
        if (!parsed.ok) return fail(400, "BAD_AMOUNT", parsed.message);
        amountPaise = R.toPaise(parsed.value);
    }
    if (!(amountPaise >= 100)) return fail(409, "NOTHING_TO_REFUND", "There is nothing left to refund on this payment (the smallest refund is ₹1).");
    const cleanReason = String(reason || "").trim().slice(0, 200);

    const reserved = await OnlinePayment.findOneAndUpdate(
        {
            _id: paymentId, status: "captured", "refunds.requestId": { $ne: requestId },
            $expr: { $lte: [{ $add: [reservedPaise, amountPaise] }, "$amountPaise"] }
        },
        { $push: { refunds: { requestId, amountPaise, status: "requested", reason: cleanReason, requestedBy: { adminId: admin && mongoose.Types.ObjectId.isValid(admin.adminId) ? admin.adminId : null, email: (admin && admin.email) || "" }, requestedAt: new Date() } } },
        { returnDocument: "after" }
    );
    if (!reserved) {
        const now = await OnlinePayment.findById(paymentId);
        const dup = now && now.refunds.find((r) => r.requestId === requestId);
        if (dup) return { ok: true, duplicate: true, refund: refundView(dup), payment: now };
        const left = now ? now.amountPaise - now.refunds.filter((r) => r.status !== "failed").reduce((s, r) => s + r.amountPaise, 0) : 0;
        return fail(409, "OVER_REFUND", left > 0 ? `You can refund at most ₹${R.fromPaise(left)} for this payment.` : "This payment has already been fully refunded.", { maxAllowed: R.fromPaise(Math.max(0, left)) });
    }
    const sub = reserved.refunds.find((r) => r.requestId === requestId);

    let entity;
    try {
        entity = await gateway.payments.refund(paymentId, { amount: amountPaise, speed: "normal", receipt: String(sub._id), notes: { bookingId: String(pay.booking), reason: cleanReason, requestId } });
    } catch (err) {
        if (err && err.status >= 400 && err.status < 500) {
            await setRefund(paymentId, sub._id, { status: "failed", failureReason: String(err.description || err.code || "Razorpay refused the refund").slice(0, 300) });
            return fail(502, err.code || "REFUND_REFUSED", `Razorpay did not accept the refund: ${err.description || err.code}`);
        }
        // Network trouble or a server error: we cannot tell whether Razorpay made the refund. Keep it "requested" (the
        // amount stays reserved so it cannot be refunded twice) and let "Check with Razorpay" settle it.
        return fail(502, "REFUND_UNKNOWN", "Razorpay did not answer. The refund is marked as requested; use 'Check with Razorpay' in a minute to see whether it went through.", { refund: refundView(sub) });
    }
    return { ok: true, refund: await applyRefundEntity(paymentId, sub._id, entity) };
}

async function setRefund(paymentId, subId, fields) {
    const $set = {};
    for (const [k, v] of Object.entries(fields)) $set[`refunds.$[r].${k}`] = v;
    await OnlinePayment.updateOne({ _id: paymentId }, { $set }, { arrayFilters: [{ "r._id": subId }] });
}

// Follow Razorpay's refund object: only "processed" is success. The ledger line is added exactly once, after that.
async function applyRefundEntity(paymentId, subId, entity) {
    const status = ["processed", "pending", "failed"].includes(entity && entity.status) ? entity.status : "pending";
    if (status === "failed") {
        await OnlinePayment.updateOne({ _id: paymentId }, { $set: { "refunds.$[r].status": "failed", "refunds.$[r].refundId": entity.id || "", "refunds.$[r].failureReason": "Razorpay reported the refund as failed." } }, { arrayFilters: [{ "r._id": subId, "r.status": { $ne: "processed" } }] });
    } else if (status === "pending") {
        await OnlinePayment.updateOne({ _id: paymentId }, { $set: { "refunds.$[r].status": "pending", "refunds.$[r].refundId": entity.id || "" } }, { arrayFilters: [{ "r._id": subId, "r.status": { $in: ["requested", "pending"] } }] });
    } else {
        const moved = await OnlinePayment.updateOne({ _id: paymentId }, { $set: { "refunds.$[r].status": "processed", "refunds.$[r].refundId": entity.id || "", "refunds.$[r].processedAt": new Date() } }, { arrayFilters: [{ "r._id": subId, "r.status": { $ne: "processed" } }] });
        await recordRefundInLedger(paymentId, subId);
        if (moved.modifiedCount === 1) {
            const paid = await OnlinePayment.findById(paymentId).select("booking refunds");
            const done = paid && paid.refunds.find((r) => String(r._id) === String(subId));
            if (done) await sendBookingEmail("refund_processed", paid.booking, { amount: R.fromPaise(done.amountPaise), eventId: String(subId) });
        }
    }
    const now = await OnlinePayment.findById(paymentId);
    return refundView(now.refunds.find((r) => String(r._id) === String(subId)));
}

async function recordRefundInLedger(paymentId, subId) {
    const pay = await OnlinePayment.findById(paymentId);
    const sub = pay && pay.refunds.find((r) => String(r._id) === String(subId));
    if (!sub || sub.status !== "processed" || sub.ledgerRecorded) return;
    if (pay.applyState === "applied") {
        const outcome = await appendLedgerEntry(pay.booking, {
            kind: "refund", amount: R.fromPaise(sub.amountPaise), method: "Online", payerPhone: pay.payerPhone, payerName: pay.payerName,
            reference: sub.refundId, note: `Razorpay refund for ${pay._id}${sub.reason ? ": " + sub.reason : ""}`.slice(0, 200), requestId: `rzp_${sub.refundId || sub._id}`
        }, sub.requestedBy && sub.requestedBy.email ? { adminId: sub.requestedBy.adminId, email: sub.requestedBy.email } : null, { source: "razorpay" });
        if (!outcome.ok) {
            await setRefund(paymentId, sub._id, { failureReason: `Refunded at Razorpay, but the ledger line was not added (${outcome.code}). Check the booking's payments.` });
            alerts.raise("refund_due", { targets: { booking: String(pay.booking) }, dedupe: `refundledger:${sub._id}` });
            return;
        }
        await syncSplitState(pay.booking);
    }
    await setRefund(paymentId, sub._id, { ledgerRecorded: true });
}

// "Check with Razorpay": settle a refund (or find one whose answer was lost) from Razorpay's own records.
async function syncRefund({ paymentId, subId, gateway }) {
    const pay = await OnlinePayment.findById(paymentId);
    const sub = pay && pay.refunds.find((r) => String(r._id) === String(subId));
    if (!sub) return fail(404, "NOT_FOUND", "Refund not found.");
    try {
        let entity;
        if (sub.refundId) entity = await gateway.refunds.fetch(sub.refundId);
        else {
            const list = await gateway.payments.fetchRefunds(paymentId);
            entity = ((list && list.items) || []).find((r) => String(r.receipt || "") === String(sub._id));
        }
        if (!entity) {
            // Razorpay has no such refund: it never happened, so the reserved amount is released for a new try.
            if (sub.status === "requested") await setRefund(paymentId, sub._id, { status: "failed", failureReason: "Razorpay has no record of this refund." });
            return { ok: true, refund: refundView((await OnlinePayment.findById(paymentId)).refunds.find((r) => String(r._id) === String(subId))) };
        }
        return { ok: true, refund: await applyRefundEntity(paymentId, sub._id, entity) };
    } catch (err) {
        return fail(502, err.code || "GATEWAY_ERROR", "We could not reach Razorpay just now. Please try again in a moment.");
    }
}

module.exports = {
    DEFAULT_HOLD_SECONDS, holdSeconds, holdExpiry, remainingSeconds, expireHolds, loadOwnedBooking, amountDue, createOrder,
    processGatewayPayment, applyCaptured, verifyPayment, reconcileOrder, orderState, requestRefund, syncRefund, applyRefundEntity, refundView, fail
};
