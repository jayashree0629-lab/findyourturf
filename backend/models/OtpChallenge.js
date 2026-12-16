const mongoose = require("mongoose");

// One row per (purpose, target): the CURRENT one-time code for that phone number or e-mail address.
// _id = a keyed hash of purpose + target (utils/otp.js), so the phone number / e-mail itself is never stored here and
// "one active code per target" needs no extra index. Only a keyed hash of the code is kept, never the code.
const otpChallengeSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        codeHash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        attempts: { type: Number, default: 0 },
        usedAt: { type: Date, default: undefined },
        lastSentAt: { type: Date, required: true },
        windowStart: { type: Date, required: true },
        sends: { type: Number, default: 1 },
        // Housekeeping: the row disappears a day after the code stopped being usable.
        removeAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } }
    },
    { timestamps: false, _id: false }
);

module.exports = mongoose.model("OtpChallenge", otpChallengeSchema);
