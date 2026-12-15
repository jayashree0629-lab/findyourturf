const { netHeld, isLedger, round2 } = require("./paymentLedger");

// How much of a booking has been paid and how much is still pending.
//
// LEDGER bookings (made after the payment ledger existed): only money an admin has RECORDED counts. A player choosing
// "UPI" or "Card" at checkout, or a teammate claiming "I paid", is not money until it is recorded.
//   amountPaid     money held for this booking (received minus refunds), verified
//   amountPending  what is still to collect (0 once cancelled)
//   refundDue      money still held for a CANCELLED booking, to give back
//
// LEGACY bookings (made before): there is no record of money, only what the old rules guessed. The old figures are
// kept for display (amountPending is what the old rules said was still to collect), but nothing is counted as
// verified: amountPaid is 0 and the guessed amount is reported as unverifiedPaid until an admin accepts it.

// The rules used before the ledger existed (inference only, never verified money).
function inferredSummary(b) {
    const total = Number(b.totalAmount) || 0;

    if (b.status === "Cancelled") {
        return { amountPaid: 0, amountPending: 0, share: 0, membersPaid: 0, membersTotal: 0, mode: "cancelled" };
    }

    if (b.paymentPlan === "split") {
        const members = b.splitMembers || [];
        const share = Number(b.perPersonAmount) || 0;
        const membersPaid = members.filter((m) => m.paid).length;
        const amountPaid = Math.min(total, share * (1 + membersPaid));
        return {
            amountPaid,
            amountPending: Math.max(0, total - amountPaid),
            share,
            membersPaid,
            membersTotal: members.length,
            mode: "split"
        };
    }

    if (b.paymentMethod === "Venue") {
        return { amountPaid: 0, amountPending: total, share: 0, membersPaid: 0, membersTotal: 0, mode: "venue" };
    }

    if (b.status === "Pending") {
        return { amountPaid: 0, amountPending: total, share: 0, membersPaid: 0, membersTotal: 0, mode: "unpaid" };
    }

    return { amountPaid: total, amountPending: 0, share: 0, membersPaid: 0, membersTotal: 0, mode: "paid" };
}

function paymentSummary(b) {
    if (!isLedger(b)) {
        const inferred = inferredSummary(b);
        return {
            ...inferred,
            amountPaid: 0,
            unverifiedPaid: inferred.amountPaid,
            verified: false,
            refundDue: 0,
            paymentStatus: inferred.mode === "cancelled" ? "Cancelled" : inferred.amountPaid > 0 ? "Unverified" : inferred.amountPending > 0 ? "Unpaid" : "Unverified"
        };
    }

    const total = round2(Number(b.totalAmount) || 0);
    const held = Math.max(0, netHeld(b));
    const refunded = round2(Number(b.refundedTotal) || 0);
    const members = b.splitMembers || [];
    const split = b.paymentPlan === "split";
    const base = {
        share: split ? Number(b.perPersonAmount) || 0 : 0,
        membersPaid: split ? members.filter((m) => m.paid).length : 0,
        membersTotal: split ? members.length : 0,
        verified: true,
        unverifiedPaid: 0,
        received: round2(Number(b.receivedTotal) || 0),
        refunded
    };

    if (b.status === "Cancelled") {
        return {
            ...base, amountPaid: held, amountPending: 0, refundDue: held, mode: "cancelled",
            paymentStatus: held > 0 ? "Refund due" : refunded > 0 ? "Refunded" : "Cancelled"
        };
    }

    const pending = Math.max(0, round2(total - held));
    const mode = split ? "split" : b.paymentMethod === "Venue" ? "venue" : pending > 0 ? "unpaid" : "paid";
    const paymentStatus = pending <= 0 ? (refunded > 0 ? "Partially refunded" : "Paid") : held > 0 ? "Partially paid" : "Unpaid";
    return { ...base, amountPaid: held, amountPending: pending, refundDue: 0, mode, paymentStatus };
}

module.exports = { paymentSummary, inferredSummary };
