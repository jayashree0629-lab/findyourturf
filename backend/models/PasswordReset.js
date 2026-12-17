const mongoose = require("mongoose");

// A password-reset request for an ADMIN account. _id = SHA-256 of the token that was e-mailed (the token itself is never
// stored), so a copy of the database cannot be used to reset anyone's password. Single use, short life.
const passwordResetSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true },
        admin: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", required: true, index: true },
        expiresAt: { type: Date, required: true },
        usedAt: { type: Date, default: undefined },
        createdAt: { type: Date, default: Date.now },
        removeAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } }
    },
    { _id: false }
);

module.exports = mongoose.model("PasswordReset", passwordResetSchema);
