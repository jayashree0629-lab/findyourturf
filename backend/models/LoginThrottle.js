const mongoose = require("mongoose");

// The saved copy of the admin sign-in counters (utils/loginGuard.js), so that a server restart does not clear a lock.
//
// What is stored: a one-way keyed hash of the e-mail / address pair (never the e-mail or the IP address themselves), how many
// wrong passwords, when the counting window ends and until when the lock lasts. Nothing else.
//
// The document _id IS the key, so the code needs no extra index to find or update it (a restricted database account that cannot
// build indexes still works). The TTL index below only tidies up old rows; the code itself ignores rows that have run out.
// Rows are never deleted by the code: clearing a lock sets the counters to zero and the expiry to the past.

const loginThrottleSchema = new mongoose.Schema(
    {
        _id: { type: String },                                  // "<kind>:<hash>", kind = pair | email | ip
        kind: { type: String, enum: ["pair", "email", "ip"], required: true },
        count: { type: Number, default: 0 },
        windowEnd: { type: Date, default: () => new Date(0) },
        lockedUntil: { type: Date, default: null },
        emailKey: { type: String, default: undefined },         // pairs only: hash of the e-mail (to unlock an account everywhere)
        expireAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } }
    },
    { versionKey: false, timestamps: false }
);

const LoginThrottle = mongoose.model("LoginThrottle", loginThrottleSchema);
LoginThrottle.on("index", (error) => { if (error) console.warn("[login] could not build an index:", error.name); });

module.exports = LoginThrottle;
