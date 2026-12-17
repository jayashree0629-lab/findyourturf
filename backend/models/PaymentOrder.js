const mongoose = require("mongoose");

// One Razorpay ORDER created by this server for one booking. The order id Razorpay gives back is used as the _id, so
// two requests can never make two records for the same order. The amount is fixed here, on the server, when the order
// is made; the checkout window can only pay exactly this.
const paymentOrderSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true }, // Razorpay order id ("order_...")
        booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true, index: true },
        amountPaise: { type: Number, required: true, min: 100 },
        currency: { type: String, default: "INR" },
        receipt: { type: String, default: "" },
        payerPhone: { type: String, default: "" },
        payerName: { type: String, default: "" },
        // created = open (can be paid or retried), paid = a payment on it was captured and applied, expired = its
        // booking hold ran out or the booking was cancelled before any money arrived.
        status: { type: String, enum: ["created", "paid", "expired"], default: "created" },
        mode: { type: String, enum: ["test", "mock"], default: "test" }
    },
    { timestamps: true }
);

module.exports = mongoose.model("PaymentOrder", paymentOrderSchema);
