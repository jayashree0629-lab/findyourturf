const mongoose = require("mongoose");

// An in-app alert for the admin site (P4 Step 7). No e-mail, SMS or push: there is no outside provider yet (see
// docs/admin-activity-notifications-api.md, "Deferred").
//
// What an alert holds: a TYPE, fixed wording written by the server (never a typed value), the roles that should see it, the ids it
// is about, and who has read it. It never holds a phone number, an e-mail address, a name or an amount typed by anyone.
// Alerts are only added; the only change afterwards is that an admin's id is added to `readBy`. They are removed automatically
// after 90 days.

const RETENTION_DAYS = 90;

const adminAlertSchema = new mongoose.Schema(
    {
        type: { type: String, required: true, enum: ["refund_due", "payment_claim", "new_registration", "waitlisted_team", "sign_in_locked", "ledger_mismatch"] },
        severity: { type: String, enum: ["info", "warning", "critical"], default: "info" },
        title: { type: String, required: true, maxlength: 80 },
        detail: { type: String, default: "", maxlength: 200 },
        audience: { type: [String], default: ["owner", "manager"] },        // roles that see it
        targets: { type: Map, of: String, default: undefined },             // ids only: booking, registration, event, admin
        dedupeKey: { type: String, default: undefined },                    // the same event raises one alert only
        readBy: { type: [mongoose.Schema.Types.ObjectId], default: [] },
        createdAt: { type: Date, default: Date.now, expires: RETENTION_DAYS * 24 * 60 * 60 }
    },
    { versionKey: false }
);

adminAlertSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
adminAlertSchema.index({ createdAt: -1 });

const AdminAlert = mongoose.model("AdminAlert", adminAlertSchema);
AdminAlert.on("index", (error) => { if (error) console.warn("[alerts] could not build an index:", error.name); });

module.exports = AdminAlert;
module.exports.RETENTION_DAYS = RETENTION_DAYS;
