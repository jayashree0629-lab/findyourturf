const mongoose = require("mongoose");

const registrationSchema = new mongoose.Schema(
    {
        event: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Event",
            required: true
        },

        teamName: {
            type: String,
            required: true,
            trim: true
        },

        captainName: {
            type: String,
            required: true,
            trim: true
        },

        captainEmail: {
            type: String,
            required: true,
            trim: true,
            lowercase: true
        },

        captainPhone: {
            type: String,
            required: true,
            trim: true
        },

        teamSize: {
            type: Number,
            required: true,
            min: 1
        },

        players: [
            {
                name: {
                    type: String,
                    trim: true
                },

                phone: {
                    type: String,
                    trim: true
                }
            }
        ],

        // Pending and Confirmed hold one of the event's seats. Waitlisted is a full event's waiting list (first come, first
        // served). Cancelled holds nothing and is kept as history. See utils/registrationSeats.js.
        status: {
            type: String,
            enum: ["Pending", "Confirmed", "Cancelled", "Waitlisted"],
            default: "Pending"
        },

        // Lower-case, trimmed copies used only to find duplicates. Never sent to anyone.
        captainPhoneKey: { type: String, default: undefined, select: false, index: true },
        teamNameKey: { type: String, default: undefined, select: false },

        // --- Entry fee RECORD-KEEPING (no online payment): money an admin was handed or gave back. Every entry is a line in
        // an append-only list; feeReceived / feeRefunded / feeNet are changed in the same database operation as the line.
        feeEntries: {
            type: [new mongoose.Schema({
                kind: { type: String, enum: ["payment", "refund", "waiver", "waiver-removed"], required: true },
                amount: { type: Number, default: 0, min: 0 },
                method: { type: String, default: "" },
                reference: { type: String, default: "" },
                note: { type: String, default: "" },
                requestId: { type: String, default: "" },
                recordedBy: { type: new mongoose.Schema({ adminId: mongoose.Schema.Types.ObjectId, email: String }, { _id: false }), default: undefined },
                recordedAt: { type: Date, default: Date.now }
            })],
            default: undefined
        },
        feeReceived: { type: Number, default: undefined, min: 0 },
        feeRefunded: { type: Number, default: undefined, min: 0 },
        feeNet: { type: Number, default: undefined },
        feeWaived: { type: Boolean, default: undefined },

        // Private note for the organisers (owner / manager).
        adminNote: { type: String, default: undefined, trim: true, maxlength: 500 },

        source: {
            type: String,
            enum: ["Google Form", "Admin", "Website"],
            default: "Google Form"
        }
    },
    {
        timestamps: true
    }
);

// Lists, seat counts and duplicate checks all look registrations up by event (and usually status).
registrationSchema.index({ event: 1, status: 1, createdAt: 1 });

module.exports = mongoose.model("Registration", registrationSchema);