"use strict";

// Slows down password guessing on the admin sign-in. Kept in memory (per server instance).
//
//   - One address trying one account: 5 wrong passwords in 15 minutes locks that pair for 15 minutes.
//   - One account being tried from many addresses: 30 wrong passwords in an hour blocks the account for 15 minutes.
//   - One address trying many accounts: 60 wrong passwords in an hour blocks the address for 15 minutes.
//
// A correct password clears the counters for that account. The pair rule is what stops a normal guesser; the account
// rule only trips under a distributed attack, and then the real admin simply waits a few minutes (or an owner unlocks it).
//
// The counters live in memory (fast, nothing to wait for), and every change is ALSO handed to `onChange` so the server can save
// it (utils/loginGuardStore.js, collection "loginthrottles"). When the server starts, `restore` loads the saved locks back. So a
// restart no longer clears a lock. Keys can be hashed (`hash`) so the saved copy holds no e-mail address or IP address.

const MINUTE = 60 * 1000;

function createLoginGuard({
    now = () => Date.now(),
    pairMax = 5,
    pairWindowMs = 15 * MINUTE,
    emailMax = 30,
    emailWindowMs = 60 * MINUTE,
    ipMax = 60,
    ipWindowMs = 60 * MINUTE,
    lockMs = 15 * MINUTE,
    maxEntries = 20000,
    hash = (value) => value,   // how a key is written down (identity here; the server passes a keyed hash)
    onChange = null            // (kind, key, entry | null) after every change; entry null = cleared
} = {}) {
    const pairs = new Map();
    const emails = new Map();
    const ips = new Map();

    const notify = (kind, key, entry) => {
        if (!onChange) return;
        try { onChange(kind, key, entry ? { ...entry } : null); } catch { /* saving must never break a sign-in */ }
    };
    const mapOf = (kind) => (kind === "pair" ? pairs : kind === "email" ? emails : kind === "ip" ? ips : null);

    function sweep(map) {
        const t = now();
        for (const [key, entry] of map) {
            if ((entry.lockedUntil || 0) <= t && entry.windowEnd <= t) map.delete(key);
        }
        if (map.size > maxEntries) map.clear(); // defensive: never grow without bound
    }

    function lockedFor(map, key) {
        const entry = map.get(key);
        if (!entry) return 0;
        const left = (entry.lockedUntil || 0) - now();
        return left > 0 ? left : 0;
    }

    function bump(map, kind, key, max, windowMs, extra = {}) {
        const t = now();
        let entry = map.get(key);
        if (!entry || (entry.windowEnd <= t && (entry.lockedUntil || 0) <= t)) {
            entry = { count: 0, windowEnd: t + windowMs, lockedUntil: 0, ...extra };
            map.set(key, entry);
        }
        entry.count += 1;
        if (entry.count >= max) entry.lockedUntil = t + lockMs;
        notify(kind, key, entry);
        return entry;
    }

    return {
        // { allowed: true } or { allowed: false, retryAfterSeconds }
        check(email, ip) {
            const left = Math.max(lockedFor(pairs, hash(`${email}|${ip}`)), lockedFor(emails, hash(email)), lockedFor(ips, hash(ip)));
            if (left > 0) return { allowed: false, retryAfterSeconds: Math.ceil(left / 1000) };
            return { allowed: true };
        },
        fail(email, ip) {
            if (pairs.size > maxEntries / 2) sweep(pairs);
            if (emails.size > maxEntries / 2) sweep(emails);
            if (ips.size > maxEntries / 2) sweep(ips);
            const before = lockedFor(pairs, hash(`${email}|${ip}`)) + lockedFor(emails, hash(email));
            const pair = bump(pairs, "pair", hash(`${email}|${ip}`), pairMax, pairWindowMs, { emailKey: hash(email) });
            const account = bump(emails, "email", hash(email), emailMax, emailWindowMs);
            bump(ips, "ip", hash(ip), ipMax, ipWindowMs);
            // true when THIS wrong password is the one that locked the account (so the caller can raise one alert)
            return before === 0 && ((pair.lockedUntil || 0) > now() || (account.lockedUntil || 0) > now());
        },
        success(email, ip) {
            const pairKey = hash(`${email}|${ip}`);
            if (pairs.delete(pairKey)) notify("pair", pairKey, null);
            if (emails.delete(hash(email))) notify("email", hash(email), null);
        },
        // An owner lifts the lock on one account (every address). Counters for that e-mail start again from zero.
        unlockEmail(email) {
            const emailKey = hash(email);
            if (emails.delete(emailKey)) notify("email", emailKey, null);
            for (const [key, entry] of [...pairs.entries()]) {
                if (entry.emailKey === emailKey || key.startsWith(`${email}|`)) { pairs.delete(key); notify("pair", key, null); }
            }
        },
        // Loads one saved entry back (at start-up). Entries that have run out are ignored.
        restore(kind, key, entry) {
            const map = mapOf(kind);
            if (!map || !entry || typeof key !== "string") return false;
            const t = now();
            const lockedUntil = Number(entry.lockedUntil) || 0;
            const windowEnd = Number(entry.windowEnd) || 0;
            if (lockedUntil <= t && windowEnd <= t) return false;
            map.set(key, { count: Number(entry.count) || 0, windowEnd, lockedUntil, ...(entry.emailKey ? { emailKey: String(entry.emailKey) } : {}) });
            return true;
        },
        // How many keys are being tracked (for the status page and tests).
        size() { return { pairs: pairs.size, emails: emails.size, ips: ips.size }; },
        reset() {
            pairs.clear();
            emails.clear();
            ips.clear();
        }
    };
}

module.exports = { createLoginGuard };
