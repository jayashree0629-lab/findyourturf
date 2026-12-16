"use strict";

// One-time codes (phone by SMS, e-mail by message). The rules, all in one place so they can be tested without a database:
//   * the code is 6 digits from crypto.randomInt (unpredictable); only HMAC(code) is stored, never the code;
//   * it lives OTP_TTL_SECONDS (default 300) and can be used ONCE;
//   * at most OTP_MAX_ATTEMPTS (default 5) wrong guesses per code. An attempt is claimed with ONE atomic update BEFORE the
//     code is compared, so many parallel guesses cannot exceed the limit;
//   * a new code cannot be asked for sooner than OTP_RESEND_SECONDS (default 30) after the last, and at most
//     OTP_MAX_SENDS_PER_HOUR (default 5) per target per hour; a new code replaces (invalidates) the old one;
//   * the answer to "is this code right" never says whether the target has an account.
// The store is replaceable (default: MongoDB via models/OtpChallenge.js; tests use an in-memory one).

const crypto = require("crypto");

const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : d; };
function settings(env = process.env) {
    return {
        ttlSeconds: num(env.OTP_TTL_SECONDS, 300, 60, 900),
        maxAttempts: num(env.OTP_MAX_ATTEMPTS, 5, 1, 10),
        resendSeconds: num(env.OTP_RESEND_SECONDS, 30, 10, 600),
        maxSendsPerHour: num(env.OTP_MAX_SENDS_PER_HOUR, 5, 1, 20)
    };
}

function secretFor(env = process.env) {
    const s = env.OTP_SECRET || env.JWT_SECRET || "";
    if (!s) throw new Error("OTP_SECRET or JWT_SECRET must be set");
    return s;
}
const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

// purpose: "login" | "register" | "email"...; target: a normalised phone number or a lower-case e-mail address.
const challengeId = (purpose, target, env = process.env) => hmac(secretFor(env), `id|${purpose}|${String(target).toLowerCase()}`);
const codeHash = (id, code, env = process.env) => hmac(secretFor(env), `code|${id}|${code}`);
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, "0");
const same = (a, b) => { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---- stores ----
function mongoStore() {
    const Model = require("../models/OtpChallenge");
    return {
        async get(id) { return Model.findById(id).lean(); },
        // Writes the new challenge only if nobody else did since we looked (lastSentAt unchanged). False = lost a race.
        async replaceIfUnchanged(id, expectedLastSentAt, doc) {
            try {
                if (!expectedLastSentAt) { await Model.create({ _id: id, ...doc }); return true; } // first code: insert (a duplicate id = someone else was first)
                const r = await Model.updateOne({ _id: id, lastSentAt: expectedLastSentAt }, { $set: { ...doc }, $unset: { usedAt: 1 } });
                return r.modifiedCount === 1;
            } catch (error) {
                if (error && error.code === 11000) return false;
                throw error;
            }
        },
        async claimAttempt(id, now, max) {
            return Model.findOneAndUpdate(
                { _id: id, usedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: max } },
                { $inc: { attempts: 1 } },
                { returnDocument: "after", lean: true }
            );
        },
        async markUsed(id, now) {
            const r = await Model.updateOne({ _id: id, usedAt: { $exists: false } }, { $set: { usedAt: now } });
            return r.modifiedCount === 1;
        },
        async remove(id) { await Model.deleteOne({ _id: id }); }
    };
}

function memoryStore() {
    const rows = new Map();
    return {
        rows,
        async get(id) { const r = rows.get(id); return r ? { ...r } : null; },
        async replaceIfUnchanged(id, expected, doc) {
            const cur = rows.get(id);
            if (cur && (!expected || cur.lastSentAt.getTime() !== expected.getTime())) return false;
            if (!cur && expected) return false;
            rows.set(id, { _id: id, ...doc });
            return true;
        },
        async claimAttempt(id, now, max) {
            const r = rows.get(id);
            if (!r || r.usedAt || !(r.expiresAt > now) || !(r.attempts < max)) return null;
            r.attempts += 1;
            return { ...r };
        },
        async markUsed(id, now) { const r = rows.get(id); if (!r || r.usedAt) return false; r.usedAt = now; return true; },
        async remove(id) { rows.delete(id); }
    };
}

function createOtpService({ store, now = () => new Date(), random = newCode, env = process.env } = {}) {
    const st = store || mongoStore();

    // -> { ok: true, code, id, expiresInSeconds }  (the caller delivers the code, then calls discard(id) if delivery fails)
    //    { ok: false, reason: "cooldown" | "limited", retryAfterSeconds }
    async function issue(purpose, target) {
        const s = settings(env);
        const id = challengeId(purpose, target, env);
        const t = now();
        const cur = await st.get(id);
        if (cur) {
            const sinceSend = (t - new Date(cur.lastSentAt)) / 1000;
            if (sinceSend < s.resendSeconds) return { ok: false, reason: "cooldown", retryAfterSeconds: Math.ceil(s.resendSeconds - sinceSend) };
        }
        const windowActive = cur && (t - new Date(cur.windowStart)) / 1000 < 3600;
        if (windowActive && cur.sends >= s.maxSendsPerHour) {
            return { ok: false, reason: "limited", retryAfterSeconds: Math.ceil(3600 - (t - new Date(cur.windowStart)) / 1000) };
        }
        const code = random();
        const doc = {
            codeHash: codeHash(id, code, env),
            expiresAt: new Date(t.getTime() + s.ttlSeconds * 1000),
            attempts: 0,
            lastSentAt: t,
            windowStart: windowActive ? new Date(cur.windowStart) : t,
            sends: windowActive ? cur.sends + 1 : 1,
            removeAt: new Date(t.getTime() + (s.ttlSeconds + 86400) * 1000)
        };
        // A new code replaces the old one: the old code stops working at once (usedAt is cleared on the new row).
        const written = await st.replaceIfUnchanged(id, cur ? new Date(cur.lastSentAt) : null, doc);
        if (!written) return { ok: false, reason: "cooldown", retryAfterSeconds: s.resendSeconds };
        return { ok: true, code, id, expiresInSeconds: s.ttlSeconds };
    }

    async function discard(id) { await st.remove(id); }

    // -> { ok: true } | { ok: false, reason: "invalid" | "expired" }   (one reason for the person: "wrong or expired")
    async function verify(purpose, target, code) {
        const s = settings(env);
        const id = challengeId(purpose, target, env);
        const t = now();
        if (!/^\d{6}$/.test(String(code || ""))) return { ok: false, reason: "invalid" };
        const claimed = await st.claimAttempt(id, t, s.maxAttempts); // counts this guess BEFORE looking at the code
        if (!claimed) return { ok: false, reason: "expired" };
        if (!same(claimed.codeHash, codeHash(id, String(code), env))) return { ok: false, reason: "invalid" };
        const won = await st.markUsed(id, t); // exactly one verifier can win a given code
        return won ? { ok: true } : { ok: false, reason: "expired" };
    }

    return { issue, verify, discard, challengeId };
}

module.exports = { createOtpService, settings, memoryStore, mongoStore, newCode, codeHash, challengeId };
