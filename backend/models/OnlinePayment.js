const mongoose = require("mongoose");

const refundSchema = new mongoose.Schema(
    {
        // The admin's request label. The same requestId can never start a second refund (it is checked inside the same
        // database update that reserves the amount).
        requestId: { type: String, required: true },
        refundId: { type: String, default: "" }, // Razorpay refund id ("rfnd_..."), known once Razorpay answers
        amountPaise: { type: Number, required: true, min: 100 },
        // requested = we asked, no answer yet; pending = Razorpay accepted it but has not finished; processed = Razorpay
        // confirmed it; failed = Razorpay refused or it failed (the amount is released for a new try).
        status: { type: String, enum: ["requested", "pending", "processed", "failed"], default: "requested" },
        reason: { type: String, default: "" },
        failureReason: { type: String, default: "" },
        // Whether the refund line has been added to the booking's payment ledger. Only ever true after Razorpay said processed.
        ledgerRecorded: { type: Boolean, default: false },
        requestedBy: { adminId: { type: mongoose.Schema.Types.ObjectId, default: null }, email: { type: String, default: "" } },
        requestedAt: { type: Date, default: Date.now },
        processedAt: { type: Date, default: null }
    },
    { _id: true }
);

// One Razorpay PAYMENT attempt, as reported by Razorpay's own API (never copied from what a browser or app says).
// The payment id is the _id, so the same payment can never be stored, counted or confirmed twice.
const onlinePaymentSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true }, // Razorpay payment id ("pay_...")
        orderId: { type: String, required: true, index: true },
        booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true, index: true },
        amountPaise: { type: Number, required: true, min: 0 },
        currency: { type: String, default: "INR" },
        // authorized = card authorised but money not yet captured (NOT money); captured = money received; failed = the
        // attempt failed (details below). Only captured counts, and only once it is applied to the ledger.
        status: { type: String, enum: ["created", "authorized", "captured", "failed"], default: "created" },
        method: { type: String, default: "" },
        errorCode: { type: String, default: "" },
        errorDescription: { type: String, default: "" },
        errorReason: { type: String, default: "" },
        capturedAt: { type: Date, default: null },
        // pending = captured but not yet written to the ledger; applied = in the ledger (counts as money);
        // unapplied = captured at Razorpay but could not be applied (booking cancelled / already paid): needs a refund.
        applyState: { type: String, enum: ["none", "pending", "applied", "unapplied"], default: "none" },
        appliedAt: { type: Date, default: null },
        unappliedReason: { type: String, default: "" },
        verifiedVia: { type: String, default: "" }, // "checkout" | "webhook" | "reconcile" | "admin"
        refunds: { type: [refundSchema], default: [] },
        payerPhone: { type: String, default: "" },
        payerName: { type: String, default: "" },
        mode: { type: String, enum: ["test", "mock"], default: "test" }
    },
    { timestamps: true }
);

onlinePaymentSchema.index({ createdAt: -1 });
onlinePaymentSchema.index({ "refunds.refundId": 1 }, { sparse: true });

module.exports = mongoose.model("OnlinePayment", onlinePaymentSchema);
