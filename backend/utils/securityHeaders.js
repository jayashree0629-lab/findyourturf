"use strict";

// Standard browser-protection headers for every API response. No extra package needed.
//
//   X-Content-Type-Options   stop browsers guessing a file type
//   X-Frame-Options          nobody may show our API inside a frame
//   Content-Security-Policy  API answers are data, never pages: no scripts, no framing
//   Referrer-Policy          never leak addresses (some contain secret links) to other sites
//   Permissions-Policy       switch off camera, microphone, payment and location APIs
//   Cross-Origin-Resource-Policy: cross-origin   (our websites and app are on other addresses)
//   Strict-Transport-Security   (production only) always use https
//   Cache-Control: no-store  on routes that carry personal or secret data, so nothing is kept in shared caches

const NO_STORE_PREFIXES = [
    "/api/auth", "/api/users", "/api/registrations", "/api/bookings", "/api/visitors", "/api/zones", "/api/coupons",
    "/api/rewards", "/api/owner-portal", "/api/owners", "/api/dashboard", "/api/insights", "/api/players", "/api/chat"
];

function securityHeaders({ production = true } = {}) {
    return function setSecurityHeaders(req, res, next) {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Permissions-Policy", "camera=(), microphone=(), payment=(), geolocation=()");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        if (production) res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
        const url = String(req.originalUrl || req.url || "");
        if (NO_STORE_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`) || url.startsWith(`${p}?`))) {
            res.setHeader("Cache-Control", "no-store");
        }
        next();
    };
}

module.exports = { securityHeaders, NO_STORE_PREFIXES };
