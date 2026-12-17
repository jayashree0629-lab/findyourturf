"use strict";

// Ledger operations shared by the booking routes (admin-recorded payments) and the online-payment service (Razorpay).
// Moved here unchanged so both paths use the SAME atomic, idempotent rules: a payment is one conditional database
// update that checks the limits and appends the line and the running total together.
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const L = require("./paymentLedger");
const { normalisePhone } = require("./phone");

const moneyExpr = {
    held: { $subtract: [{ $ifNull: ["$receivedTotal", 0] }, { $ifNull: ["$refundedTotal", 0] }] }
};

// Appends one payment/refund line and changes the totals in a single atomic update.
// Returns { ok:true, duplicate?:true } or { ok:false, status, message, code, maxAllowed? }.
async function appendLedgerEntry(bookingId, entry, admin, extra = {}) {
    const isPayment = entry.kind === "payment";
    const filter = { _id: bookingId };
    if (isPayment) {
        filter.status = { $ne: "Cancelled" };
        filter.$expr = { $lte: [{ $round: [{ $add: [moneyExpr.held, entry.amount] }, 2] }, { $round: ["$totalAmount", 2] }] };
    } else {
        filter.$expr = {
            $lte: [{ $round: [{ $add: [{ $ifNull: ["$refundedTotal", 0] }, entry.amount] }, 2] }, { $round: [{ $ifNull: ["$receivedTotal", 0] }, 2] }]
        };
    }
    if (entry.requestId) filter["payments.requestId"] = { $ne: entry.requestId };

    const line = {
        kind: entry.kind,
        amount: entry.amount,
        method: entry.method,
        payerPhone: entry.payerPhone || "",
        payerName: entry.payerName || "",
        reference: entry.reference || "",
        note: entry.note || "",
        source: extra.source || "admin",
        requestId: entry.requestId || "",
        recordedBy: { adminId: admin && mongoose.Types.ObjectId.isValid(admin.adminId) ? admin.adminId : null, email: (admin && admin.email) || "" },
        recordedAt: new Date()
    };

    const result = await Booking.updateOne(filter, {
        $push: { payments: line },
        $inc: { [isPayment ? "receivedTotal" : "refundedTotal"]: entry.amount },
        $set: { paymentModel: "ledger" }
    });
    if (result.matchedCount === 1 || result.modifiedCount === 1) return { ok: true };

    // Nothing changed: work out why, in the order a person would want to hear it.
    const current = await Booking.findById(bookingId).select("+payments");
    if (!current) return { ok: false, status: 404, message: "Booking not found.", code: "NOT_FOUND" };
    if (entry.requestId && (current.payments || []).some((p) => p.requestId === entry.requestId)) return { ok: true, duplicate: true };
    if (isPayment && current.status === "Cancelled") {
        return { ok: false, status: 409, message: "This booking is cancelled, so a payment cannot be recorded. If money was received earlier, record a refund instead.", code: "BOOKING_CANCELLED" };
    }
    if (isPayment) {
        const maxAllowed = Math.max(0, L.round2((Number(current.totalAmount) || 0) - L.netHeld(current)));
        return { ok: false, status: 409, message: maxAllowed > 0 ? `That is more than the amount still to pay (₹${maxAllowed}).` : "This booking is already fully paid.", code: maxAllowed > 0 ? "OVERPAYMENT" : "ALREADY_PAID", maxAllowed };
    }
    const maxAllowed = Math.max(0, L.round2((Number(current.receivedTotal) || 0) - (Number(current.refundedTotal) || 0)));
    return { ok: false, status: 409, message: maxAllowed > 0 ? `You can refund at most ₹${maxAllowed} for this booking.` : "There is no money left to refund for this booking.", code: "OVER_REFUND", maxAllowed };
}

const samePhone = (a, b) => (normalisePhone(a) || String(a || "").trim()) === (normalisePhone(b) || String(b || "").trim());

// After a payment or refund on a split booking: tick/untick each teammate from what they have actually paid, and move
// the booking to Confirmed once the whole price has been received. Every step is conditional, so repeating it is safe.
async function syncSplitState(bookingId) {
    const b = await Booking.findById(bookingId).select("+payments");
    if (!b || b.paymentPlan !== "split") return b;
    const total = L.round2(Number(b.totalAmount) || 0);
    const held = L.netHeld(b);
    const covered = held >= total;
    const share = Number(b.perPersonAmount) || 0;
    const paidBy = {};
    (b.payments || []).forEach((p) => {
        const key = normalisePhone(p.payerPhone) || p.payerPhone;
        if (!key) return;
        paidBy[key] = L.round2((paidBy[key] || 0) + (p.kind === "payment" ? p.amount : -p.amount));
    });
    for (const m of b.splitMembers) {
        const should = covered || (share > 0 && (paidBy[normalisePhone(m.phone) || m.phone] || 0) >= share);
        if (should === !!m.paid) continue;
        await Booking.updateOne(
            { _id: b._id },
            { $set: { "splitMembers.$[m].paid": should, "splitMembers.$[m].paidAt": should ? new Date() : null } },
            { arrayFilters: [{ "m.phone": m.phone, "m.paid": !should }] }
        );
    }
    if (covered) {
        await Booking.updateOne({ _id: b._id, status: "Pending" }, { $set: { status: "Confirmed" } });
        await Booking.updateOne({ _id: b._id, splitPaymentStatus: { $ne: "Completed" } }, { $set: { splitPaymentStatus: "Completed" } });
    } else {
        await Booking.updateOne({ _id: b._id, splitPaymentStatus: "Completed" }, { $set: { splitPaymentStatus: "Pending" } });
    }
    return Booking.findById(bookingId);
}

module.exports = { moneyExpr, appendLedgerEntry, samePhone, syncSplitState };
