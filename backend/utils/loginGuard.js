"use strict";

// Slows down password guessing on the admin sign-in. Kept in memory (per server instance).
//
//   - One address trying one account: 5 wrong passwords in 15 minutes locks that pair for 15 minutes.
//   - One account being tried from many addresses: 30 wrong passwords in an hour blocks the account for 15 minutes.
//   - One address trying many accounts: 60 wrong passwords in an hour blocks the address for 15 minutes.
//
// A correct password clears the counters for that account. The pair rule is what stops a normal guesser; the account
// rule only trips under a distributed attack, and then the real admin simply waits a few minutes (or a superadmin
// resets things). Nothing here is stored in the database, so restarting the server also clears every lock.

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
    maxEntries = 20000
} = {}) {
    const pairs = new Map();
    const emails = new Map();
    const ips = new Map();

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

    function bump(map, key, max, windowMs) {
        const t = now();
        let entry = map.get(key);
        if (!entry || (entry.windowEnd <= t && (entry.lockedUntil || 0) <= t)) {
            entry = { count: 0, windowEnd: t + windowMs, lockedUntil: 0 };
            map.set(key, entry);
        }
        entry.count += 1;
        if (entry.count >= max) entry.lockedUntil = t + lockMs;
    }

    return {
        // { allowed: true } or { allowed: false, retryAfterSeconds }
        check(email, ip) {
            const left = Math.max(lockedFor(pairs, `${email}|${ip}`), lockedFor(emails, email), lockedFor(ips, ip));
            if (left > 0) return { allowed: false, retryAfterSeconds: Math.ceil(left / 1000) };
            return { allowed: true };
        },
        fail(email, ip) {
            if (pairs.size > maxEntries / 2) sweep(pairs);
            if (emails.size > maxEntries / 2) sweep(emails);
            if (ips.size > maxEntries / 2) sweep(ips);
            bump(pairs, `${email}|${ip}`, pairMax, pairWindowMs);
            bump(emails, email, emailMax, emailWindowMs);
            bump(ips, ip, ipMax, ipWindowMs);
        },
        success(email, ip) {
            pairs.delete(`${email}|${ip}`);
            emails.delete(email);
        },
        // An owner lifts the lock on one account (every address). Counters for that e-mail start again from zero.
        unlockEmail(email) {
            emails.delete(email);
            for (const key of [...pairs.keys()]) if (key.startsWith(`${email}|`)) pairs.delete(key);
        },
        reset() {
            pairs.clear();
            emails.clear();
            ips.clear();
        }
    };
}

module.exports = { createLoginGuard };
