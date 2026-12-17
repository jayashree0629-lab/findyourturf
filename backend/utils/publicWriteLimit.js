"use strict";

// A generous per-address limit on the PUBLIC routes that write data (no admin sign-in needed): booking create and quote,
// coupon check, community posts / likes / comments, find-players, visitor sign-up and sign-in, tournament registration,
// zone enquiries, reward redeeming. It only slows scripts and floods; real people never come close.
//   RATE_LIMIT_PUBLIC_WRITE_MAX   requests per address per 10 minutes for everything except chat (default 120)
//   RATE_LIMIT_CHAT_MAX           chat messages per address per 10 minutes (default 300, chat is chatty)
// Routes that already have their own, tighter limit are not listed here (admin sign-in, booking look-up / self-cancel,
// split-payment claims). tests/publicWriteLimit.test.js fails if a new public write route is added without being covered.

const { createRateLimiter } = require("./rateLimit");

const seg = "[^/]+";
const PUBLIC_WRITES = [
    { method: "POST", re: new RegExp(`^/api/bookings/?$`) },
    { method: "POST", re: new RegExp(`^/api/bookings/quote/?$`) },
    { method: "POST", re: new RegExp(`^/api/coupons/validate/?$`) },
    { method: "POST", re: new RegExp(`^/api/rewards/redeem/?$`) },
    { method: "POST", re: new RegExp(`^/api/community/posts/?$`) },
    { method: "POST", re: new RegExp(`^/api/community/posts/${seg}/(like|comments|delete)/?$`) },
    { method: "POST", re: new RegExp(`^/api/players/?$`) },
    { method: "POST", re: new RegExp(`^/api/players/${seg}/(join|leave|close)/?$`) },
    { method: "POST", re: new RegExp(`^/api/registrations/?$`) },
    { method: "POST", re: new RegExp(`^/api/registrations/status/?$`) },
    { method: "POST", re: new RegExp(`^/api/visitors/(register|login|google)/?$`) },
    { method: "POST", re: new RegExp(`^/api/zones/enquiries/?$`) }
];
const CHAT = { method: "POST", re: new RegExp(`^/api/chat/${seg}/messages/?$`) };

const general = createRateLimiter({ envKey: "RATE_LIMIT_PUBLIC_WRITE_MAX", defaultMax: 120, message: "Too many requests from your network." });
const chat = createRateLimiter({ envKey: "RATE_LIMIT_CHAT_MAX", defaultMax: 300, message: "You are sending messages too quickly." });

const matches = (rule, method, path) => rule.method === method && rule.re.test(path);
const isPublicWrite = (method, path) => PUBLIC_WRITES.some((r) => matches(r, method, path)) || matches(CHAT, method, path);

// Mount with app.use(publicWriteLimit) before the routers; req.originalUrl is used so the mount path does not matter.
function publicWriteLimit(req, res, next) {
    const path = String(req.originalUrl || req.url).split("?")[0];
    if (matches(CHAT, req.method, path)) return chat(req, res, next);
    if (PUBLIC_WRITES.some((r) => matches(r, req.method, path))) return general(req, res, next);
    return next();
}

module.exports = { publicWriteLimit, isPublicWrite, PUBLIC_WRITES, resetLimits: () => { general.reset(); chat.reset(); } };
