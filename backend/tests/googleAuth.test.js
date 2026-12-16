"use strict";
// Google ID-token checks: signature (against a key we generate here), audience, issuer, expiry, verified e-mail, key rotation.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { verifyGoogleCredential, googleConfigured, allowedAudiences } = require("../utils/google");

const A = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const B = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwkOf = (pair, kid) => ({ ...pair.publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" });
const KEYS = [jwkOf(A, "kidA")];
const ENV = { GOOGLE_CLIENT_ID: "web-client.apps.googleusercontent.com", GOOGLE_ANDROID_CLIENT_ID: "android-client.apps.googleusercontent.com, ios-client.apps.googleusercontent.com" };
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const base = () => ({ iss: "https://accounts.google.com", aud: ENV.GOOGLE_CLIENT_ID, sub: "1234567890", email: "Player@Example.com", email_verified: true, name: "Pat Player", picture: "https://lh3.googleusercontent.com/a", iat: NOW / 1000 - 10, exp: NOW / 1000 + 3000 });
const sign = (claims, { pair = A, kid = "kidA", alg = "RS256" } = {}) => jwt.sign(claims, pair.privateKey, { algorithm: alg, keyid: kid, noTimestamp: true });
const run = (token, extra = {}) => verifyGoogleCredential(token, { env: ENV, now: () => NOW, fetchKeys: async () => KEYS, ...extra });
const fails = async (token, status, extra) => { await assert.rejects(() => run(token, extra), (e) => e.name === "GoogleAuthError" && e.status === status); };

test("a good token gives the Google id, a lower-cased e-mail and the name", async () => {
    const p = await run(sign(base()));
    assert.deepEqual(p, { googleId: "1234567890", email: "player@example.com", name: "Pat Player", picture: "https://lh3.googleusercontent.com/a" });
});

test("all three client ids (web, Android, iOS) are accepted; any other is refused", async () => {
    assert.deepEqual(allowedAudiences(ENV).length, 3);
    for (const aud of ["android-client.apps.googleusercontent.com", "ios-client.apps.googleusercontent.com"]) await run(sign({ ...base(), aud }));
    await fails(sign({ ...base(), aud: "someone-elses-app.apps.googleusercontent.com" }), 401);
});

test("issuer must be Google (both spellings are fine, anything else is not)", async () => {
    await run(sign({ ...base(), iss: "accounts.google.com" }));
    await fails(sign({ ...base(), iss: "https://evil.example.com" }), 401);
});

test("expired tokens are refused (a few seconds of clock difference are allowed)", async () => {
    await fails(sign({ ...base(), exp: NOW / 1000 - 120 }), 401);
    await run(sign({ ...base(), exp: NOW / 1000 - 5 }));
});

test("the e-mail must be verified by Google, and an id and an e-mail must exist", async () => {
    await fails(sign({ ...base(), email_verified: false }), 401);
    await run(sign({ ...base(), email_verified: "true" }));
    const noEmail = base(); delete noEmail.email; await fails(sign(noEmail), 401);
    const noSub = base(); delete noSub.sub; await fails(sign(noSub), 401);
});

test("a token signed with a different key, a forged key id, HS256 or 'none' is refused", async () => {
    await fails(sign(base(), { pair: B }), 401);                       // right kid, wrong key
    await fails(sign(base(), { pair: B, kid: "kidB" }), 401, { fetchKeys: async () => KEYS }); // unknown kid
    const hs = jwt.sign(base(), "secret", { algorithm: "HS256", keyid: "kidA", noTimestamp: true });
    await fails(hs, 401);
    const none = `${Buffer.from('{"alg":"none","kid":"kidA"}').toString("base64url")}.${Buffer.from(JSON.stringify(base())).toString("base64url")}.`;
    await fails(none, 401);
});

test("when Google rotates its keys the new key is fetched once and used", async () => {
    let calls = [];
    const fetchKeys = async ({ force }) => { calls.push(force); return force ? [...KEYS, jwkOf(B, "kidB")] : KEYS; };
    const p = await run(sign(base(), { pair: B, kid: "kidB" }), { fetchKeys });
    assert.equal(p.googleId, "1234567890");
    assert.deepEqual(calls, [false, true]);
});

test("not configured -> 503; empty, huge or non-string input -> 400; Google keys unreachable -> 503", async () => {
    assert.equal(googleConfigured({}), false);
    await assert.rejects(() => verifyGoogleCredential(sign(base()), { env: {} }), (e) => e.status === 503);
    for (const bad of ["", null, undefined, 42, "x".repeat(5000)]) await fails(bad, 400);
    await fails("not.a.jwt", 401);
    await assert.rejects(() => run(sign(base()), { fetchKeys: async () => { throw new Error("offline"); } }), (e) => e.status === 503);
});

test("a nonce is checked when one was asked for", async () => {
    await run(sign({ ...base(), nonce: "abc" }), { nonce: "abc" });
    await fails(sign({ ...base(), nonce: "abc" }), 401, { nonce: "other" });
});

test("the picture is kept only when it is an https link", async () => {
    const p = await run(sign({ ...base(), picture: "javascript:alert(1)" }));
    assert.equal(p.picture, "");
});
