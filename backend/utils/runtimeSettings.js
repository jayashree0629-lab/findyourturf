"use strict";

// Decisions that depend on WHERE the server runs. Pure functions of the environment, so they can be tested.
//
//   production   NODE_ENV=production, or running on Render (Render always sets RENDER=true).
//   trust proxy  How many proxy servers sit in front of this one. On Render there is one, so req.ip is the real
//                visitor. Without this every visitor would look like the same address, and the sign-in lock
//                (utils/loginGuard.js) would lock the real admin out when anyone guesses passwords.
//                TRUST_PROXY_HOPS overrides the number (0 = trust none) if Render's setup turns out different.
//   CORS         In production only the addresses in CLIENT_ORIGINS may call the API from a browser.
//                Developers' own computers (localhost / 192.168.x.x) are allowed only outside production, or when
//                CORS_ALLOW_LOCALHOST=true is set on purpose (a way back without changing code).

const MAX_HOPS = 5;

function isProduction(env = process.env) {
    return String(env.NODE_ENV || "").toLowerCase() === "production" || String(env.RENDER || "").toLowerCase() === "true";
}

function trustProxyHops(env = process.env) {
    const raw = env.TRUST_PROXY_HOPS;
    if (raw !== undefined && String(raw).trim() !== "") {
        const n = Number(raw);
        if (Number.isInteger(n) && n >= 0 && n <= MAX_HOPS) return n;
    }
    return isProduction(env) ? 1 : 0;
}

function corsRelaxed(env = process.env) {
    return !isProduction(env) || String(env.CORS_ALLOW_LOCALHOST || "").toLowerCase() === "true";
}

// Plain-language warnings for the log. Never contains a secret value.
function settingWarnings(env = process.env) {
    const out = [];
    if (isProduction(env)) {
        if (!String(env.CLIENT_ORIGINS || "").trim()) {
            out.push("CLIENT_ORIGINS is empty: no website will be allowed to call this API from a browser.");
        }
        const secret = String(env.JWT_SECRET || "");
        if (secret.length < 32) out.push("JWT_SECRET is missing or shorter than 32 characters.");
        if (env.TRUST_PROXY_HOPS !== undefined && String(env.TRUST_PROXY_HOPS).trim() !== "" && trustProxyHops(env) !== Number(env.TRUST_PROXY_HOPS)) {
            out.push(`TRUST_PROXY_HOPS must be a whole number from 0 to ${MAX_HOPS}; using ${trustProxyHops(env)}.`);
        }
    }
    return out;
}

module.exports = { isProduction, trustProxyHops, corsRelaxed, settingWarnings, MAX_HOPS };
