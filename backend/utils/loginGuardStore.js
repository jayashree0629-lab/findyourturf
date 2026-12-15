"use strict";

// Saves the admin sign-in counters (utils/loginGuard.js) in the database and loads them back at start-up, so a lock survives a
// server restart. Everything here is best-effort: if the database cannot be reached the sign-in keeps working from memory, and
// the problem is printed (without any secret) in the server log.
//
// Keys are hashed (HMAC-SHA-256 with a server secret) before they are used: the database never holds an e-mail or an IP address.
// If the secret is changed, old saved locks simply stop matching (they run out in at most an hour), which is safe.

const crypto = require("crypto");

const KEEP_AFTER_MS = 24 * 60 * 60 * 1000;   // a saved row is tidied away a day after it stopped mattering
const LOAD_CAP = 50000;

function keyedHash(value) {
    const secret = process.env.LOGIN_GUARD_SALT || process.env.JWT_SECRET || "fyt-login-guard";
    return crypto.createHmac("sha256", secret).update(String(value)).digest("hex").slice(0, 40);
}

function attach({ createGuard, Model, mongoose, options = {} }) {
    let queue = Promise.resolve();
    const connected = () => !!mongoose && mongoose.connection && mongoose.connection.readyState === 1;

    const save = (kind, key, entry) => {
        if (!connected()) return;
        const id = `${kind}:${key}`;
        const now = Date.now();
        const job = entry
            ? Model.updateOne({ _id: id }, { $set: {
                kind, count: entry.count, windowEnd: new Date(entry.windowEnd), lockedUntil: entry.lockedUntil ? new Date(entry.lockedUntil) : null,
                ...(entry.emailKey ? { emailKey: entry.emailKey } : {}),
                expireAt: new Date(Math.max(entry.windowEnd || 0, entry.lockedUntil || 0, now) + KEEP_AFTER_MS)
            } }, { upsert: true })
            // cleared: zero the counters and let the row expire now (nothing is deleted)
            : Model.updateOne({ _id: id }, { $set: { count: 0, windowEnd: new Date(0), lockedUntil: null, expireAt: new Date(0) } });
        queue = queue.then(() => job).catch((error) => console.error("[login] could not save a sign-in counter:", (error && error.name) || "Error"));
    };

    const guard = createGuard({ ...options, hash: keyedHash, onChange: save });

    // Loads the saved counters that still matter. Returns how many were restored.
    async function hydrate() {
        if (!connected()) return 0;
        try {
            const rows = await Model.find({ expireAt: { $gt: new Date() } }).limit(LOAD_CAP).lean();
            let restored = 0;
            for (const row of rows) {
                const key = String(row._id).slice(String(row.kind).length + 1);
                const ok = guard.restore(row.kind, key, {
                    count: row.count,
                    windowEnd: row.windowEnd ? new Date(row.windowEnd).getTime() : 0,
                    lockedUntil: row.lockedUntil ? new Date(row.lockedUntil).getTime() : 0,
                    emailKey: row.emailKey
                });
                if (ok) restored += 1;
            }
            return restored;
        } catch (error) {
            console.error("[login] could not load saved sign-in locks:", (error && error.name) || "Error");
            return 0;
        }
    }

    return { guard, hydrate, flush: () => queue };
}

module.exports = { attach, keyedHash };
