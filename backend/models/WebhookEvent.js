const mongoose = require("mongoose");

// Every Razorpay webhook delivery that passed the signature check. The event id Razorpay sends (X-Razorpay-Event-Id)
// is the _id, so inserting it a second time fails: the same delivery is processed once, however often Razorpay retries.
const webhookEventSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        event: { type: String, default: "" },
        orderId: { type: String, default: "" },
        paymentId: { type: String, default: "" },
        // processing = being handled now (or the handler crashed: Razorpay will retry and the record is replaced),
        // done = handled, ignored = an event type we do not use.
        state: { type: String, enum: ["processing", "done", "ignored"], default: "processing" },
        result: { type: String, default: "" }
    },
    { timestamps: true }
);

// Delivery records are only needed while Razorpay can still retry (it retries for 24 hours); keep 90 days for the record.
webhookEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

module.exports = mongoose.model("WebhookEvent", webhookEventSchema);
