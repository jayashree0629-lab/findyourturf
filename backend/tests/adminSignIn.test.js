"use strict";

// Offline unit tests for the admin sign-in protection and the server-settings helpers (P0-B).
// No database, no network.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");

const { createProtect } = require("../middleware/authMiddleware");
const { createLoginGuard } = require("../utils/loginGuard");
const { normaliseEmail, checkPassword } = require("../utils/adminPolicy");
const { isProduction, trustProxyHops, corsRelaxed, settingWarnings } = require("../utils/runtimeSettings");
const { createOriginPolicy } = require("../utils/originPolicy");
const { securityHeaders } = require("../utils/securityHeaders");
const { safeMessage } = require("../utils/httpErrors");
const { redactPath } = require("../utils/logRedact");

const SECRET = "unit-test-secret-".padEnd(48, "x");
const ID = "a".repeat(24);
const OTHER_ID = "b".repeat(24);

function call(mw, req) {
    return new Promise((resolve) => {
        const res = {
            statusCode: 200, body: null, headers: {},
            status(c) { this.statusCode = c; return this; },
            set(k, v) { this.headers[k] = v; return this; },
            json(b) { this.body = b; resolve({ res: this, passed: false }); return this; }
        };
        Promise.resolve(mw(req, res, () => resolve({ res, passed: true, req })));
    });
}
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const sign = (payload, options = {}, secret = SECRET) => jwt.sign(payload, secret, { algorithm: "HS256", expiresIn: "1h", ...options });
const makeProtect = (admins) => createProtect({ findAdmin: async (id) => admins[id] || null, getSecret: () => SECRET });
const goodAdmin = { _id: ID, name: "A", email: "a@example.com", active: true, tokenVersion: 0 };

// ---------------- admin check ----------------
test("no token, wrong scheme or malformed header -> 401, and nothing else runs", async () => {
    const protect = makeProtect({ [ID]: goodAdmin });
    for (const headers of [{}, { authorization: "" }, { authorization: "Bearer" }, { authorization: "Basic abc" }, { authorization: "Bearer a b" }, { authorization: 42 }]) {
        const r = await call(protect, { headers });
        assert.equal(r.passed, false);
        assert.equal(r.res.statusCode, 401, JSON.stringify(headers));
    }
});

test("an existing admin's token (made before versions existed: no 'tv', account without the new fields) still passes", async () => {
    const legacyAccount = { _id: ID, name: "Old", email: "old@example.com" }; // no active / tokenVersion fields
    const protect = makeProtect({ [ID]: legacyAccount });
    const r = await call(protect, bearer(sign({ adminId: ID, email: "old@example.com" })));
    assert.equal(r.passed, true);
    assert.deepEqual(r.req.admin, { adminId: ID, email: "old@example.com", name: "Old", role: "owner", mustChangePassword: false });
});

test("a token signed with another secret, expired, unsigned, or another algorithm is refused", async () => {
    const protect = makeProtect({ [ID]: goodAdmin });
    const cases = {
        "wrong secret": sign({ adminId: ID }, {}, "some-other-secret-value-xxxxxxxxxxxxxxxxxxxxxx"),
        expired: sign({ adminId: ID }, { expiresIn: -10 }),
        "alg none": `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ adminId: ID })).toString("base64url")}.`,
        HS512: sign({ adminId: ID }, { algorithm: "HS512" }),
        garbage: "not-a-token"
    };
    for (const [name, token] of Object.entries(cases)) {
        const r = await call(protect, bearer(token));
        assert.equal(r.passed, false, name);
        assert.equal(r.res.statusCode, 401, name);
    }
});

test("a valid token for an admin who no longer exists is refused", async () => {
    const protect = makeProtect({ [ID]: goodAdmin });
    const r = await call(protect, bearer(sign({ adminId: OTHER_ID })));
    assert.equal(r.passed, false);
    assert.equal(r.res.statusCode, 401);
});

test("a switched-off admin's token is refused at once", async () => {
    const protect = makeProtect({ [ID]: { ...goodAdmin, active: false } });
    const r = await call(protect, bearer(sign({ adminId: ID, tv: 0 })));
    assert.equal(r.res.statusCode, 401);
});

test("raising the account's token version cancels older tokens; newer tokens pass", async () => {
    const protect = makeProtect({ [ID]: { ...goodAdmin, tokenVersion: 2 } });
    assert.equal((await call(protect, bearer(sign({ adminId: ID, tv: 1 })))).res.statusCode, 401);
    assert.equal((await call(protect, bearer(sign({ adminId: ID })))).res.statusCode, 401);
    assert.equal((await call(protect, bearer(sign({ adminId: ID, tv: 2 })))).passed, true);
});

test("the admin id inside the token must be a plain 24-character id (no objects, no operators)", async () => {
    const protect = makeProtect({ [ID]: goodAdmin });
    for (const adminId of [{ $gt: "" }, ["a"], 42, "short", "z".repeat(24), null, undefined]) {
        const r = await call(protect, bearer(sign({ adminId })));
        assert.equal(r.res.statusCode, 401, JSON.stringify(adminId));
    }
});

test("a database failure while checking is a 503, not a pass and not a 401", async () => {
    const protect = createProtect({ findAdmin: async () => { throw new Error("connection lost"); }, getSecret: () => SECRET });
    const r = await call(protect, bearer(sign({ adminId: ID })));
    assert.equal(r.passed, false);
    assert.equal(r.res.statusCode, 503);
    assert.doesNotMatch(JSON.stringify(r.res.body), /connection lost/);
});

test("every refusal says the same thing, so callers learn nothing about why", async () => {
    const protect = makeProtect({ [ID]: { ...goodAdmin, active: false } });
    const texts = new Set();
    for (const token of [sign({ adminId: ID }), sign({ adminId: OTHER_ID }), sign({ adminId: ID }, {}, "other-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"), "junk"]) {
        texts.add((await call(protect, bearer(token))).res.body.message);
    }
    assert.deepEqual([...texts], ["Invalid or expired token"]);
});

test("the real middleware is exported as a guard and keeps the old export shape", () => {
    const protect = require("../middleware/authMiddleware");
    assert.equal(typeof protect, "function");
    assert.equal(protect.isAdminGuard, true);
});

// ---------------- login lock ----------------
test("5 wrong passwords lock that e-mail + address pair for 15 minutes; another address is unaffected", () => {
    let t = 1_000_000;
    const g = createLoginGuard({ now: () => t });
    for (let i = 0; i < 4; i += 1) { assert.equal(g.check("a@x.com", "1.1.1.1").allowed, true); g.fail("a@x.com", "1.1.1.1"); }
    g.fail("a@x.com", "1.1.1.1");
    const locked = g.check("a@x.com", "1.1.1.1");
    assert.equal(locked.allowed, false);
    assert.ok(locked.retryAfterSeconds > 14 * 60 && locked.retryAfterSeconds <= 15 * 60);
    assert.equal(g.check("a@x.com", "2.2.2.2").allowed, true);
    assert.equal(g.check("b@x.com", "1.1.1.1").allowed, true);
    t += 15 * 60 * 1000 + 1;
    assert.equal(g.check("a@x.com", "1.1.1.1").allowed, true);
});

test("a correct password clears the pair's counter", () => {
    const g = createLoginGuard();
    for (let i = 0; i < 4; i += 1) g.fail("a@x.com", "1.1.1.1");
    g.success("a@x.com", "1.1.1.1");
    for (let i = 0; i < 4; i += 1) g.fail("a@x.com", "1.1.1.1");
    assert.equal(g.check("a@x.com", "1.1.1.1").allowed, true);
});

test("one account tried from many addresses is blocked after 30 wrong passwords; one address trying many accounts after 60", () => {
    const g = createLoginGuard();
    for (let i = 0; i < 30; i += 1) g.fail("victim@x.com", `10.0.0.${i}`);
    assert.equal(g.check("victim@x.com", "99.9.9.9").allowed, false);
    const h = createLoginGuard();
    for (let i = 0; i < 60; i += 1) h.fail(`user${i}@x.com`, "7.7.7.7");
    assert.equal(h.check("fresh@x.com", "7.7.7.7").allowed, false);
    assert.equal(h.check("fresh@x.com", "8.8.8.8").allowed, true);
});

test("the lock never grows without bound", () => {
    const g = createLoginGuard({ maxEntries: 50 });
    for (let i = 0; i < 500; i += 1) g.fail(`u${i}@x.com`, `ip${i}`);
    assert.equal(g.check("u1@x.com", "ip1").allowed, true);
});

// ---------------- password / e-mail rules ----------------
test("password rules: short, common, repeated, containing the e-mail or the name are refused; a sturdy one passes", () => {
    for (const bad of ["short", "admin@123", "aaaaaaaaaaaaaaaa", "jaya.admin.2026!", "x".repeat(80)]) {
        assert.equal(checkPassword(bad, { email: "jaya.admin@example.com", name: "Jayashree R" }).ok, false, bad);
    }
    assert.equal(checkPassword("Sturdy-Passphrase-2026", { email: "jaya@example.com", name: "Jayashree" }).ok, true);
    assert.equal(normaliseEmail(" Admin@Example.COM "), "admin@example.com");
    assert.equal(normaliseEmail({ $gt: "" }), null);
});

// ---------------- proxy / CORS / production settings ----------------
test("production = NODE_ENV=production or running on Render; trust-proxy is 1 there, 0 on a developer machine", () => {
    assert.equal(isProduction({ NODE_ENV: "production" }), true);
    assert.equal(isProduction({ RENDER: "true" }), true);
    assert.equal(isProduction({}), false);
    assert.equal(isProduction({ NODE_ENV: "development" }), false);
    assert.equal(trustProxyHops({ RENDER: "true" }), 1);
    assert.equal(trustProxyHops({}), 0);
});

test("TRUST_PROXY_HOPS overrides the number only when it is a whole number from 0 to 5", () => {
    assert.equal(trustProxyHops({ RENDER: "true", TRUST_PROXY_HOPS: "2" }), 2);
    assert.equal(trustProxyHops({ RENDER: "true", TRUST_PROXY_HOPS: "0" }), 0);
    for (const bad of ["abc", "-1", "9", "1.5", " "]) assert.equal(trustProxyHops({ RENDER: "true", TRUST_PROXY_HOPS: bad }), 1, bad);
});

test("developer machines may call the API in production only when CORS_ALLOW_LOCALHOST=true is set on purpose", () => {
    assert.equal(corsRelaxed({}), true);
    assert.equal(corsRelaxed({ RENDER: "true" }), false);
    assert.equal(corsRelaxed({ RENDER: "true", CORS_ALLOW_LOCALHOST: "true" }), true);
    assert.equal(corsRelaxed({ NODE_ENV: "production", CORS_ALLOW_LOCALHOST: "yes" }), false);
});

test("start-up warnings are plain sentences and never contain a secret value", () => {
    const secret = "super-secret-value-that-must-not-leak-1234567890";
    const w = settingWarnings({ RENDER: "true", JWT_SECRET: "short", CLIENT_ORIGINS: "" });
    assert.equal(w.length, 2);
    assert.deepEqual(settingWarnings({ RENDER: "true", JWT_SECRET: secret, CLIENT_ORIGINS: "https://a.example" }), []);
    assert.doesNotMatch(JSON.stringify(settingWarnings({ RENDER: "true", JWT_SECRET: secret })), /super-secret/);
    assert.deepEqual(settingWarnings({ JWT_SECRET: "x" }), []); // not production: stays quiet
});

test("CORS in production: only the configured websites (trailing slashes tolerated); no Origin header (apps, tools) is allowed", () => {
    const allowed = createOriginPolicy({ relaxed: false, configured: "https://admin.example.app/, https://www.example.app" });
    assert.equal(allowed("https://admin.example.app"), true);
    assert.equal(allowed("https://www.example.app"), true);
    assert.equal(allowed("https://evil.example"), false);
    assert.equal(allowed("http://localhost:5173"), false);
    assert.equal(allowed("http://192.168.1.50:3000"), false);
    assert.equal(allowed("https://admin.example.app.evil.example"), false);
    assert.equal(allowed(undefined), true);
});

test("CORS in development: local machines are allowed too", () => {
    const allowed = createOriginPolicy({ relaxed: true, configured: "" });
    assert.equal(allowed("http://localhost:5173"), true);
    assert.equal(allowed("http://192.168.1.50:3000"), true);
    assert.equal(allowed("https://evil.example"), false);
});

// ---------------- headers / errors / logs ----------------
test("security headers are set on every API answer; personal-data routes are never cached; HSTS only in production", () => {
    function run(opts, url) {
        const h = {};
        securityHeaders(opts)({ originalUrl: url }, { setHeader: (k, v) => { h[k] = v; } }, () => {});
        return h;
    }
    const prod = run({ production: true }, "/api/bookings/mine?phone=1");
    assert.equal(prod["X-Content-Type-Options"], "nosniff");
    assert.equal(prod["X-Frame-Options"], "DENY");
    assert.match(prod["Content-Security-Policy"], /default-src 'none'/);
    assert.equal(prod["Referrer-Policy"], "no-referrer");
    assert.ok(prod["Strict-Transport-Security"]);
    assert.equal(prod["Cache-Control"], "no-store");
    assert.equal(run({ production: false }, "/api/turfs")["Strict-Transport-Security"], undefined);
    assert.equal(run({ production: true }, "/api/turfs")["Cache-Control"], undefined);
    assert.equal(run({ production: true }, "/api/live-matches/live")["Cache-Control"], undefined);
});

test("safe error text: database and library details are never returned; deliberate 4xx messages are", () => {
    const quiet = console.error; console.error = () => {};
    try {
        assert.equal(safeMessage(new Error("E11000 duplicate key collection: turfhub.secrets index: _id_")), "Something went wrong. Please try again.");
        assert.equal(safeMessage(Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:27017"), { name: "MongoNetworkError" }), "Failed to load"), "Failed to load");
        assert.equal(safeMessage({ name: "MongoServerError", code: 11000, message: "E11000 dup key {email: 'x'}" }), "That already exists.");
        assert.match(safeMessage({ name: "ValidationError", errors: { pricePerHour: {}, name: {} }, message: "Turf validation failed: ..." }), /^Some details are missing or invalid: pricePerHour, name\.$/);
        assert.equal(safeMessage({ name: "CastError", path: "_id", message: 'Cast to ObjectId failed for value "x"' }), "Invalid value for _id.");
        assert.equal(safeMessage(Object.assign(new Error("That slot is taken."), { status: 409 })), "That slot is taken.");
        assert.equal(safeMessage(Object.assign(new Error("secret internals"), { status: 502 })), "Something went wrong. Please try again.");
        assert.equal(safeMessage(null), "Something went wrong. Please try again.");
    } finally { console.error = quiet; }
});

test("log lines hide secret path parts (owner links, long tokens) but keep ordinary paths readable", () => {
    assert.equal(redactPath("/api/owner-portal/abcdef0123456789abcdef0123456789"), "/api/owner-portal/:token");
    assert.equal(redactPath("/api/bookings/6b2156847c167de30cc73c94"), "/api/bookings/6b2156847c167de30cc73c94");
    assert.equal(redactPath("/api/turfs"), "/api/turfs");
    assert.equal(redactPath(`/x/${"a1".repeat(20)}/y`), "/x/:token/y");
});

// ---------------- wiring: nobody can remove the protections unnoticed ----------------
test("server.js is wired to the protections and no longer sends raw error text", () => {
    const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    for (const needle of ['app.set("trust proxy", trustProxyHops', "securityHeaders(", "createOriginPolicy(", "redactPath(", "settingWarnings("]) {
        assert.ok(server.includes(needle), `server.js should contain ${needle}`);
    }
    assert.ok(!server.includes("localOrigins"), "the old always-on localhost allowance must be gone");
});

test("route files never put error.message into an answer (live-match controller is outside this change)", () => {
    const dir = path.join(__dirname, "..", "routes");
    const offenders = [];
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
        fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/).forEach((line, i) => {
            if (/(message|error): (error|err|e)\.message/.test(line) && !/CouponError|InputError/.test(line)) offenders.push(`${f}:${i + 1}`);
        });
    }
    assert.deepEqual(offenders, []);
});
