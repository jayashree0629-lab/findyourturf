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

        // owner | manager | staff (see utils/adminPermissions.js). Accounts created before roles existed have no value
        // and count as owner. Do not add a default here: that would silently turn every old account into whatever the
        // default is the next time it is saved.
        role: {
            type: String,
            enum: ["owner", "manager", "staff"],
            default: undefined
        },

        // True while the account has only a temporary password (new team member, password reset, first owner). The admin
        // can sign in but may do nothing except change the password (middleware/requirePermission.js).
        mustChangePassword: {
            type: Boolean,
            default: undefined
        },
        // A temporary password stops working for sign-in after this time (the first owner's has no expiry).
        tempPasswordExpiresAt: {
            type: Date,
            default: undefined
        },
        passwordChangedAt: {
            type: Date,
            default: undefined
        },
        // Who created / switched off the account (team management). Plain ids and e-mail text, for the activity trail.
        createdBy: {
            adminId: { type: mongoose.Schema.Types.ObjectId, default: undefined },
            email: { type: String, default: undefined }
        },
        disabledAt: { type: Date, default: undefined },
        disabledBy: {
            adminId: { type: mongoose.Schema.Types.ObjectId, default: undefined },
            email: { type: String, default: undefined }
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
