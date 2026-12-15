"use strict";

// Which websites may call the API from a browser (CORS). Pure function, so it can be tested.
//
//   production (the default)  ONLY the addresses listed in CLIENT_ORIGINS.
//   development / test        also localhost, 127.0.0.1 and any 192.168.x.x address, on any port.
//
// A request with no Origin header is not a browser cross-site request (the mobile app, tools, server-to-server) and is
// allowed here: CORS is not a login. Who may DO things is decided by the login rules on each route.

const LOCAL_DEV_ORIGINS = [
    "http://localhost:5173", "http://localhost:5174", "http://localhost:5175",
    "http://127.0.0.1:5173", "http://127.0.0.1:5174", "http://127.0.0.1:5175",
    "http://192.168.1.2:5173", "http://192.168.1.2:5174"
];
const LOCAL_PATTERN = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?$/;

function parseOrigins(value) {
    return String(value || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
}

function createOriginPolicy({ relaxed, configured }) {
    const list = Array.isArray(configured) ? configured : parseOrigins(configured);
    const allowed = new Set([...(relaxed ? LOCAL_DEV_ORIGINS : []), ...list]);
    return function isAllowedOrigin(origin) {
        if (!origin) return true;
        if (allowed.has(origin)) return true;
        return Boolean(relaxed && LOCAL_PATTERN.test(origin));
    };
}

module.exports = { createOriginPolicy, parseOrigins, LOCAL_DEV_ORIGINS };
