"use strict";

// The server logs every request path (Render keeps those logs). Some paths contain a SECRET: the turf-owner portal
// link is the owner's only credential. Anything secret-looking is replaced before it is printed.

function redactPath(path) {
    return String(path || "")
        .replace(/^(\/api\/owner-portal\/)[^/?#]+/i, "$1:token")
        .replace(/\/[A-Fa-f0-9]{32,}(?=\/|$)/g, "/:token")       // any long hex secret in a path segment
        .replace(/\/[A-Za-z0-9_-]{40,}(?=\/|$)/g, "/:token");   // long random strings (JWT-like, url-safe tokens)
}

module.exports = { redactPath };
