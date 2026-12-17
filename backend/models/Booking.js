const mongoose = require("mongoose");

const lineItemSchema = new mongoose.Schema(
    {
        label: { type: String, required: true },
        amount: { type: Number, required: true, min: 0 }
    },
    { _id: false }
);

const splitMemberSchema = new mongoose.Schema(
    {
        name: { type: String, default: "", trim: true },
        phone: { type: String, required: true, trim: true },
        gpayNumber: { type: String, default: "", trim: true },
        sendMethod: { type: String, enum: ["sms", "gpay"], default: "sms" },
        paid: { type: Boolean, default: false },
        paidAt: { type: Date, default: null },
        // Set when the teammate says "I have paid" on the public page. A claim is NOT money: only a payment an admin
        // records makes `paid` true.
        claimedAt: { type: Date, default: null }
    },
    { _id: false }
);

// One line of the payment ledger. Append-only: entries are added, never edited or removed. A refund is its own entry.
const paymentEntrySchema = new mongoose.Schema(
    {
        kind: { type: String, enum: ["payment", "refund"], required: true },
        amount: { type: Number, required: true, min: 0.01 },
        method: { type: String, enum: ["Cash", "UPI", "Card", "Other", "Online"], default: "Cash" },
        payerPhone: { type: String, default: "", trim: true },
        payerName: { type: String, default: "", trim: true },
        reference: { type: String, default: "", trim: true },
        note: { type: String, default: "", trim: true },
        source: { type: String, enum: ["admin", "legacy-import", "split-share", "razorpay"], default: "admin" },
        requestId: { type: String, default: "" },
        recordedBy: {
            adminId: { type: mongoose.Schema.Types.ObjectId, default: null },
            email: { type: String, default: "" }
        },
        recordedAt: { type: Date, default: Date.now }
    },
    { _id: true }
);

function dropBookingKeyHash(doc, ret) {
    delete ret.bookingKeyHash;
    delete ret.slotKey;
    delete ret.payments; // the ledger lines (they name the admin who recorded them) are shown only by the admin payment routes
    return ret;
}

const bookingSchema = new mongoose.Schema(
    {
        // Linked only when an existing User already matches the contact email /
        // phone. The player app has no login, so bookings primarily carry the
        // contact snapshot below.
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: false,
            default: null
        },

        turf: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Turf",
            required: true
        },

        bookingDate: {
            type: Date,
            required: true
        },

        startTime: {
            type: String,
            required: true
        },

        endTime: {
            type: String,
            required: true
        },

        // --- Split payment -------------------------------------------------
        players: {
            type: Number,
            default: 1,
            min: 1
        },

        // ceil(totalAmount / players)
        perPersonAmount: {
            type: Number,
            default: 0,
            min: 0
        },

        // --- Price breakdown (all computed server-side) --------------------
        baseAmount: { type: Number, default: 0, min: 0 },
        floodlightApplied: { type: Boolean, default: false },
        floodlightAmount: { type: Number, default: 0, min: 0 },
        equipmentSelected: {
            type: [lineItemSchema],
            default: []
        },
        equipmentAmount: { type: Number, default: 0, min: 0 },

        // Sum of all attached add-ons (photography / videography / coach /
        // equipment rental). Line detail lives in the AddonBooking collection.
        addonsAmount: { type: Number, default: 0, min: 0 },

        // Coupon applied at checkout. totalAmount is already net of this.
        couponCode: { type: String, default: "", trim: true },
        discountAmount: { type: Number, default: 0, min: 0 },

        totalAmount: {
            type: Number,
            required: true
        },

        // --- Contact snapshot (there is no user login on the player app) ---
        contactName: { type: String, default: "", trim: true },
        contactPhone: { type: String, default: "", trim: true },
        contactEmail: { type: String, default: "", trim: true },

        paymentMethod: { type: String, default: "UPI", trim: true },
        paymentPlan: { type: String, enum: ["full", "split"], default: "full" },
        splitMembers: { type: [splitMemberSchema], default: [] },
        splitPaymentStatus: {
            type: String,
            enum: ["NotApplicable", "Pending", "Completed"],
            default: "NotApplicable"
        },

        status: {
            type: String,
            enum: ["Pending", "Confirmed", "Cancelled"],
            required: true
        },

        // Online (Razorpay) bookings wait as "Pending" for a short payment window (10 minutes by default). Until it ends
        // the slot is held; if no money has arrived by then the booking is cancelled and the slot opens again.
        // Pay-at-turf bookings never have one.
        holdExpiresAt: { type: Date, default: undefined },
        // Why a booking was cancelled by the system ("PaymentHoldExpired"); empty for ordinary cancellations.
        cancelReason: { type: String, default: undefined },

        // Fingerprint (SHA-256) of the secret booking key of the browser that made this booking. Empty for
        // bookings made before booking keys existed ("legacy"). Never loaded by default and never sent to
        // anyone: see utils/bookingKey.js.
        bookingKeyHash: { type: String, default: "", select: false },

        // "turf|day|start-minute" while this booking holds its slot; removed when it is cancelled. A unique index
        // (below) lets the database itself refuse a second active booking for the same slot, even when two
        // requests arrive at the same instant. Bookings made before this existed have none and are never touched.
        slotKey: { type: String, default: undefined },

        // --- Payment ledger (see utils/paymentLedger.js) -------------------
        // "ledger" on every booking made after the ledger existed; missing on older bookings, whose "paid" status is
        // only a guess (shown as unverified, never counted as revenue until an admin accepts it).
        paymentModel: { type: String, enum: ["ledger"], default: undefined },
        receivedTotal: { type: Number, default: undefined, min: 0 },
        refundedTotal: { type: Number, default: undefined, min: 0 },
        payments: { type: [paymentEntrySchema], default: undefined, select: false },
        // Set once an admin has accepted the old guessed payment of a legacy booking as real money.
        legacyAccepted: { type: Boolean, default: undefined }
    },
    {
        timestamps: true,
        // The indexes of this collection are checked and created by the start-up guard (utils/bookingIndexGuard.js),
        // not automatically, so the unique slot index is only built after a conflict check and is verified before
        // booking is switched on.
        autoIndex: false,
        // Whatever turns a booking into JSON (API answers, toObject spreads) drops the fingerprint.
        toJSON: { transform: dropBookingKeyHash },
        toObject: { transform: dropBookingKeyHash }
    }
);

// Fast lookup + guard for slot clashes on a given turf/day.
bookingSchema.index({ turf: 1, bookingDate: 1, startTime: 1 });

// One ACTIVE booking per slot. Only bookings that still carry a slotKey are covered.
bookingSchema.index(
    { slotKey: 1 },
    { unique: true, partialFilterExpression: { slotKey: { $type: "string" } }, name: "unique_active_slot" }
);

module.exports = mongoose.model("Booking", bookingSchema);
