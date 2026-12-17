const mongoose = require("mongoose");

// One row per EMAIL EVENT that was sent (or tried). _id = the event key ("booking_confirmed:<booking id>"), so the same
// event can never produce two emails: creating the row is the lock. Only the masked address and a status are kept; never
// the message body, a one-time code, a reset link or payment details (see utils/playerEmails.js).
const emailLogSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        template: { type: String, required: true },
        toMasked: { type: String, default: "" },
        status: { type: String, enum: ["sending", "sent", "failed", "gave_up"], default: "sending" },
        attempts: { type: Number, default: 0 },
        nextAttemptAt: { type: Date, default: undefined },
        lastError: { type: String, default: "" },
        sentAt: { type: Date, default: undefined },
        provider: { type: String, default: "" },
        // What is needed to build the message again if a retry is needed (ids only).
        ref: { type: mongoose.Schema.Types.Mixed, default: undefined }
    },
    { timestamps: true, _id: false }
);

module.exports = mongoose.model("EmailLog", emailLogSchema);
