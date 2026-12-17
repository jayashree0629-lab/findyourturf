const mongoose = require("mongoose");

// One line per admin action that matters (money, deleting, setting up, moderation, who was refused). Lines are only ever
// ADDED: there is no route that edits or deletes them. They are removed automatically 12 months after they were written.
//
// What is NOT stored: passwords, tokens, request bodies, the values people typed. Only which fields were sent and, for
// money, the amount. Phone numbers never go into the text.

const RETENTION_DAYS = 366; // "12 months", with a day of room for leap years

const auditLogSchema = new mongoose.Schema(
    {
        at: { type: Date, default: Date.now, expires: RETENTION_DAYS * 24 * 60 * 60 },
        adminId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
        adminEmail: { type: String, default: "" },
        adminRole: { type: String, default: "" },
        action: { type: String, required: true, index: true },   // a permission name, e.g. "payments.refund"
        method: { type: String, default: "" },
        route: { type: String, default: "" },                      // the route pattern, e.g. "/api/bookings/:id/refunds"
        targets: { type: Map, of: String, default: undefined },    // ids from the address (only 24-character ids)
        outcome: { type: String, enum: ["success", "failed", "denied"], required: true },
        status: { type: Number, default: 0 },                      // the HTTP status that was answered
        fields: { type: [String], default: undefined },            // names of the fields that were sent (never values)
        amount: { type: Number, default: undefined },              // money actions only
        detail: { type: String, default: undefined },                // what changed, in fixed wording (e.g. "role staff -> manager")
        reason: { type: String, default: "" },                     // why a request was refused (fixed wording)
        ip: { type: String, default: "" }                          // shortened: the last part of the address is blanked
    },
    { versionKey: false }
);

auditLogSchema.index({ at: -1 });
auditLogSchema.index({ adminId: 1, at: -1 });

// APPEND-ONLY, enforced in code as well as by there being no route: any attempt to change or delete a line through this model
// throws. (The 12-month clean-up is done by the database's own expiry index, which does not go through this model. A direct
// bulk write by someone with database access can still bypass this; that is a database-permission matter, see docs/security.)
const REFUSED = ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "findOneAndDelete", "replaceOne", "deleteOne", "deleteMany"];
for (const op of REFUSED) {
    auditLogSchema.pre(op, function refuse() { throw new Error("The activity log is append-only: lines cannot be changed or deleted."); });
}
auditLogSchema.pre("save", function refuseChange() {
    if (!this.isNew) throw new Error("The activity log is append-only: lines cannot be changed or deleted.");
});

const AuditLog = mongoose.model("AuditLog", auditLogSchema);
// An index that cannot be built (a restricted database account) must never stop the server.
AuditLog.on("index", (error) => { if (error) console.warn("[audit] could not build an index:", error.name); });

module.exports = AuditLog;
module.exports.RETENTION_DAYS = RETENTION_DAYS;
