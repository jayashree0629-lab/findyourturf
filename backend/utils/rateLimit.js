"use strict";

// A small request limiter, kept in memory (no extra package). It counts requests per client IP address in a
// fixed time window and answers 429 "Too many requests" (with Retry-After) once the limit is passed.
//
// Things to know:
//   - It is per server process and resets when the server restarts. That is fine for one server instance; with
//     several instances each would count on its own.
//   - The client IP comes from req.ip. Behind a proxy (Render) the server must be told to trust it (see
//     app.set("trust proxy", 1) in server.js), otherwise every visitor would look like the proxy.
//   - Many phones on one mobile network can share one public IP, so the limits are deliberately generous.
//   - It only slows abuse (for example one script holding many slots). It does not prove who someone is.
//   - Every request counts, successful or not, so failed attempts cannot be used to probe for free.

const DEFAULT_WINDOW_SECONDS = 600; // 10 minutes
const MAX_TRACKED_CLIENTS = 100000;

// Turning the limiter off is only honoured by the guarded TEST launcher (it sets FYT_TEST_MODE=1), so a stray
// setting on the live server cannot switch the protection off.
function rateLimitsDisabled(env = process.env) {
    return String(env.RATE_LIMITS_DISABLED || "").toLowerCase() === "true" && env.FYT_TEST_MODE === "1";
}

function windowMs(env = process.env) {
    const n = Number(env.RATE_LIMIT_WINDOW_SECONDS);
    return (Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_WINDOW_SECONDS) * 1000;
}

function maxFor(env, key, fallback) {
    const n = Number(env[key]);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

function clientKey(req) {
    return String(req.ip || (req.socket && req.socket.remoteAddress) || "unknown");
}

function waitText(seconds) {
    if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minutes`;
}

const stores = [];
let cleaner = null;

function startCleaner() {
    if (cleaner) return;
    cleaner = setInterval(() => {
        const now = Date.now();
        for (const store of stores) {
            for (const [key, entry] of store) if (entry.resetAt <= now) store.delete(key);
        }
    }, 60000);
    cleaner.unref(); // never keeps the server alive by itself
}

// envKey: name of the environment variable that can change this limit. defaultMax: requests per window.
// keyFn(req) lets a limiter count per something other than the address (see utils/rateKeys.js).
// message is the first part of the reply shown to the caller ("Please wait N minutes and try again." is added).
function createRateLimiter({ envKey, defaultMax, keyFn, message: customMessage }) {
    const store = new Map();
    stores.push(store);
    startCleaner();

    function rateLimit(req, res, next) {
        const env = process.env;
        if (rateLimitsDisabled(env)) return next();

        const max = maxFor(env, envKey, defaultMax);
        const span = windowMs(env);
        const now = Date.now();
        const key = keyFn ? String(keyFn(req) || clientKey(req)) : clientKey(req);

        if (store.size > MAX_TRACKED_CLIENTS) store.clear(); // defensive: never grow without bound

        let entry = store.get(key);
        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + span };
            store.set(key, entry);
        }
        entry.count += 1;

        const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
        res.set({
            "RateLimit-Limit": String(max),
            "RateLimit-Remaining": String(Math.max(0, max - entry.count)),
            "RateLimit-Reset": String(resetSeconds)
        });

        if (entry.count > max) {
            res.set("Retry-After", String(resetSeconds));
            return res.status(429).json({
                message: `${customMessage || "Too many requests from your network."} Please wait ${waitText(resetSeconds)} and try again.`,
                code: "RATE_LIMITED",
                retryAfterSeconds: resetSeconds
            });
        }
        return next();
    }

    rateLimit.reset = () => store.clear();
    return rateLimit;
}

module.exports = { createRateLimiter, rateLimitsDisabled, clientKey, waitText, DEFAULT_WINDOW_SECONDS };
