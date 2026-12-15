const mongoose = require("mongoose");

const adminSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },

        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true
        },

        password: {
            type: String,
            required: true
        },

        // Accounts created before this field existed have no value and count as active.
        // Setting it to false stops sign-in and cuts off tokens already issued.
        active: {
            type: Boolean,
            default: true
        },

        // Raising this number cancels every token issued earlier (password change, "sign out everywhere").
        // Tokens issued before this field existed carry no version and match 0.
        tokenVersion: {
            type: Number,
            default: 0
        },

        lastLoginAt: {
            type: Date,
            default: undefined
        }
    },
    {
        timestamps: true
    }
);

module.exports = mongoose.model("Admin", adminSchema);
