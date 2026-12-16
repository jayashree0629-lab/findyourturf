"use strict";

// Verifies a Google ID token ("credential") on OUR server. Used by the player website (Google Identity Services) and the
// mobile app (expo-auth-session). Nothing the client says about the person is trusted: only the signed token is.
//
// What is checked, in order:
//   1. the token is a JWT signed with RS256 by a key that Google publishes (https://www.googleapis.com/oauth2/v3/certs),
//      selected by the token's "kid" (the signature is checked here, not by a third-party endpoint);
//   2. audience = one of OUR OAuth client ids (web, Android, iOS);
//   3. issuer = accounts.google.com;
//   4. not expired (and not issued in the future);
//   5. a subject (the stable Google account id) and an e-mail that Google itself marks as verified.
//
// Configuration (all optional; without at least one client id the Google button is not offered):
//   GOOGLE_CLIENT_ID          the "Web application" client id (also VITE_GOOGLE_CLIENT_ID on the player site)
//   GOOGLE_ANDROID_CLIENT_ID  the Android client id used by the mobile app (EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID)
//   GOOGLE_IOS_CLIENT_ID      the iOS client id used by the mobile app
//   Each may hold several ids separated by commas.

const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const CLOCK_TOLERANCE_SECONDS = 30;

function allowedAudiences(env = process.env) {
    return ["GOOGLE_CLIENT_ID", "GOOGLE_ANDROID_CLIENT_ID", "GOOGLE_IOS_CLIENT_ID"]
        .flatMap((k) => String(env[k] || "").split(","))
        .map((s) => s.trim())
        .filter(Boolean);
}

function googleConfigured(env = process.env) {
    return allowedAudiences(env).length > 0;
}

class GoogleAuthError extends Error {
    constructor(status, message) {
        super(message);
        this.publicMessage = message;
        this.name = "GoogleAuthError";
        this.status = status;
    }
}
const refuse = (status, message) => new GoogleAuthError(status, message);

// Google's public keys, cached for as long as Google says (Cache-Control max-age), at least a minute, at most a day.
let cache = { keys: null, expires: 0 };
async function fetchGoogleKeys({ force = false, fetchImpl = fetch, now = Date.now } = {}) {
    if (!force && cache.keys && cache.expires > now()) return cache.keys;
    const res = await fetchImpl(CERTS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`certs ${res.status}`);
    const body = await res.json();
    if (!body || !Array.isArray(body.keys) || !body.keys.length) throw new Error("no keys");
    const maxAge = /max-age=(\d+)/i.exec((res.headers && res.headers.get && res.headers.get("cache-control")) || "");
    const ttl = Math.min(86400, Math.max(60, maxAge ? Number(maxAge[1]) : 3600));
    cache = { keys: body.keys, expires: now() + ttl * 1000 };
    return cache.keys;
}

function pemFor(jwk) {
    return crypto.createPublicKey({ key: jwk, format: "jwk" }).export({ type: "spki", format: "pem" });
}

// fetchKeys({ force }) -> array of JWKs; replaceable in tests. now() -> milliseconds.
async function verifyGoogleCredential(credential, { fetchKeys = fetchGoogleKeys, now = Date.now, env = process.env, nonce } = {}) {
    const audiences = allowedAudiences(env);
    if (!audiences.length) throw refuse(503, "Google sign-in isn't set up on this server yet.");
    if (!credential || typeof credential !== "string" || credential.length > 4096) throw refuse(400, "Google sign-in failed. Please try again.");
    const invalid = () => refuse(401, "This Google sign-in isn't valid. Please try again.");

    const decoded = jwt.decode(credential, { complete: true });
    if (!decoded || !decoded.header || decoded.header.alg !== "RS256" || typeof decoded.header.kid !== "string") throw invalid();

    let keys;
    try {
        keys = await fetchKeys({ force: false });
        if (!keys.some((k) => k.kid === decoded.header.kid)) keys = await fetchKeys({ force: true }); // Google rotated its keys
    } catch {
        throw refuse(503, "We couldn't verify your Google account right now. Please try again in a moment.");
    }
    const jwk = keys.find((k) => k.kid === decoded.header.kid && k.kty === "RSA");
    if (!jwk) throw invalid();

    let claims;
    try {
        claims = jwt.verify(credential, pemFor(jwk), {
            algorithms: ["RS256"],
            audience: audiences,
            issuer: ISSUERS,
            clockTimestamp: Math.floor(now() / 1000),
            clockTolerance: CLOCK_TOLERANCE_SECONDS
        });
    } catch {
        throw invalid(); // wrong audience, wrong issuer, expired, bad signature: all the same answer
    }

    const emailVerified = claims.email_verified === true || claims.email_verified === "true";
    if (typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || !claims.email.includes("@") || !emailVerified) throw invalid();
    if (nonce !== undefined && claims.nonce !== nonce) throw invalid();

    return {
        googleId: claims.sub,
        email: claims.email.toLowerCase(),
        name: String(claims.name || claims.given_name || "").trim().slice(0, 100),
        picture: /^https:\/\//.test(String(claims.picture || "")) ? String(claims.picture).slice(0, 500) : ""
    };
}

// { status, body } for a failed verification (our own wording only; nothing from the token or the network).
const googleFailure = (error) => ({ status: error.status, body: { success: false, message: String(error.publicMessage) } });

module.exports = { googleFailure, verifyGoogleCredential, googleConfigured, allowedAudiences, GoogleAuthError, fetchGoogleKeys, _resetKeyCache: () => { cache = { keys: null, expires: 0 }; } };
