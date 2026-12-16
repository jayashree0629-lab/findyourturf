const mongoose = require("mongoose");

// Quick-registration record captured on first visit to the public site.
// Deliberately separate from `User` (which requires a unique email and is
// only ever created from the booking flow) — a Visitor only ever supplies a
// name + phone number, no account, no password, no login.
const visitorSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },

        // Normalised to a plain 10-digit Indian mobile number (no country
        // code, no spaces/dashes) so the uniqueness check is consistent.
        phone: {
            type: String,
            required: true,
            trim: true,
            unique: true
        },

        // Set when the player signed in with Google (verified server-side).
        email: { type: String, default: "", trim: true, lowercase: true },
        googleId: { type: String, default: "", index: true },
        picture: { type: String, default: "" },
        // Set when the number was proven with a one-time code (utils/phoneProof.js).
        phoneVerifiedAt: { type: Date, default: undefined },

        lastVisitedAt: {
            type: Date,
            default: Date.now
        },

        // --- Admin-only fields (never sent to the player app: toPublicVisitor picks its fields one by one) ---
        // Blocked = cannot make NEW bookings or posts. Existing bookings are never touched. See utils/playerBlock.js.
        blockedAt: { type: Date, default: undefined },
        blockedReason: { type: String, default: undefined, trim: true, maxlength: 200 },
        blockedBy: {
            type: new mongoose.Schema({ adminId: mongoose.Schema.Types.ObjectId, email: String }, { _id: false }),
            default: undefined
        },
        // Private notes written by admins. Only ever added to (no edit, no delete route). System notes record block / unblock.
        adminNotes: {
            type: [new mongoose.Schema({
                text: { type: String, required: true, maxlength: 500 },
                at: { type: Date, default: Date.now },
                by: { type: new mongoose.Schema({ adminId: mongoose.Schema.Types.ObjectId, email: String, role: String }, { _id: false }), default: undefined },
                system: { type: Boolean, default: undefined }
            })],
            default: undefined
        }
    },
    {
        timestamps: true // createdAt = first registration, updatedAt tracked too
    }
);

module.exports = mongoose.model("Visitor", visitorSchema);
