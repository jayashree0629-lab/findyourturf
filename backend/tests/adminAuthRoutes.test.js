"use strict";

// End-to-end tests of the REAL admin sign-in routes and the REAL admin check over HTTP, with the Admin model replaced
// by an in-memory stand-in. No MongoDB, no network beyond localhost.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "route-test-secret-".padEnd(48, "z");
const Admin = require("../models/Admin");
const protect = require("../middleware/authMiddleware");
const authRoutes = require("../routes/authRoutes");

// ---------- in-memory stand-in for the Admin collection ----------
const store = new Map();
let seq = 1;
const newId = () => (seq++).toString(16).padStart(24, "0");
const plain = (d) => (d ? JSON.parse(JSON.stringify(d)) : d);
const attach = (d) => {
    if (!d) return d;
    const copy = { ...d };
    Object.defineProperty(copy, "save", {
        enumerable: false,
        value: async function save() { const { save, ...rest } = this; store.set(String(this._id), { ...rest }); return this; }
    });
    return copy;
};
const query = (getResult) => {
    const q = {
        _lean: false,
        select() { return q; }, lean() { q._lean = true; return q; },
        then(resolve, reject) {
            return Promise.resolve(getResult()).then((r) => (q._lean ? plain(r) : attach(r))).then(resolve, reject);
        }
    };
    return q;
};
Admin.findOne = ({ email }) => query(() => [...store.values()].find((a) => a.email === email) || null);
Admin.findById = (id) => query(() => store.get(String(id)) || null);
Admin.updateOne = async ({ _id }, update) => { const d = store.get(String(_id)); if (d) Object.assign(d, update.$set || {}); return { modifiedCount: d ? 1 : 0 }; };

const PW = "Sturdy-Passphrase-2026";
const hash = bcrypt.hashSync(PW, 4);
// A made-up "old" account: exactly the fields that existed before this change (no active / tokenVersion).
const addAdmin = (email, extra = {}) => {
    const d = { _id: newId(), name: "Person", email, password: hash, ...extra };
    store.set(d._id, d);
    return d;
};

// ---------- two small servers: one that trusts one proxy (like Render), one that does not ----------
let trusted; let untrusted; let urlTrusted; let urlUntrusted;
function makeServer(trustProxy) {
    const app = express();
    app.set("trust proxy", trustProxy);
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.get("/api/private", protect, (req, res) => res.json({ adminId: req.admin.adminId }));
    const server = http.createServer(app);
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
before(async () => {
    ({ server: trusted, url: urlTrusted } = await makeServer(1));
    ({ server: untrusted, url: urlUntrusted } = await makeServer(false));
});
after(() => Promise.all([trusted, untrusted].map((s) => new Promise((r) => s.close(r)))));
beforeEach(() => {
    store.clear();
    authRoutes.loginGuard.reset();
    authRoutes.loginAttemptLimiter.reset();
    delete process.env.RATE_LIMIT_ADMIN_LOGIN_MAX;
});

async function api(base, method, path, { body, token, ip } = {}) {
    const res = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ip ? { "X-Forwarded-For": ip } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    return { status: res.status, body: json, headers: res.headers };
}
const login = (email, password = PW, ip, base = urlTrusted) => api(base, "POST", "/api/auth/login", { body: { email, password }, ip });
const privateWith = (token, base = urlTrusted) => api(base, "GET", "/api/private", { token });

// ---------- existing admins keep working ----------
test("an old-style admin (no active / tokenVersion fields) signs in; the reply has the same shape as before", async () => {
    const a = addAdmin("old@example.com");
    const r = await login("old@example.com");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body), ["success", "message", "token", "admin"]);
    assert.deepEqual(r.body.admin, { id: a._id, name: "Person", email: "old@example.com", role: "owner" });
    const claims = jwt.verify(r.body.token, process.env.JWT_SECRET);
    assert.equal(claims.adminId, a._id);
    assert.equal(claims.exp - claims.iat, 24 * 60 * 60);
    assert.equal((await privateWith(r.body.token)).status, 200);
});

test("a token made the OLD way (adminId + email only) is still accepted for an existing admin", async () => {
    const a = addAdmin("old@example.com");
    const oldToken = jwt.sign({ adminId: a._id, email: a.email }, process.env.JWT_SECRET, { expiresIn: "1d" });
    assert.equal((await privateWith(oldToken)).status, 200);
});

test("e-mail is matched the way the account was saved (spaces and capitals do not matter); unusual addresses still work", async () => {
    addAdmin("admin@localhost");
    addAdmin("mixed@example.com");
    assert.equal((await login("  Mixed@Example.COM ")).status, 200);
    assert.equal((await login("admin@localhost")).status, 200);
});

test("signing in records the time, and nothing else about the account changes", async () => {
    const a = addAdmin("old@example.com");
    await login("old@example.com");
    const saved = store.get(a._id);
    assert.ok(saved.lastLoginAt instanceof Date);
    assert.equal(saved.password, hash);
    assert.equal(saved.tokenVersion, undefined);
});

// ---------- wrong credentials ----------
test("wrong password, unknown e-mail, switched-off account: all give the same 401 text", async () => {
    addAdmin("a@example.com");
    addAdmin("off@example.com", { active: false });
    const texts = new Set();
    for (const [email, pw] of [["a@example.com", "wrong"], ["nobody@example.com", PW], ["off@example.com", PW]]) {
        const r = await login(email, pw);
        assert.equal(r.status, 401);
        texts.add(r.body.message);
    }
    assert.deepEqual([...texts], ["Invalid email or password"]);
});

test("odd input is refused without an error: missing fields, objects instead of text, enormous password", async () => {
    addAdmin("a@example.com");
    assert.equal((await api(urlTrusted, "POST", "/api/auth/login", { body: {} })).status, 400);
    assert.equal((await api(urlTrusted, "POST", "/api/auth/login", { body: { email: { $gt: "" }, password: { $gt: "" } } })).status, 400);
    assert.equal((await api(urlTrusted, "POST", "/api/auth/login", { body: { email: "a@example.com", password: { $ne: 1 } } })).status, 400);
    assert.equal((await login("a@example.com", "x".repeat(5000))).status, 401);
    assert.equal((await api(urlTrusted, "POST", "/api/auth/login", { body: [] })).status, 400);
});

// ---------- the lock ----------
test("5 wrong passwords lock that account from that address - even the right password is refused - while another address still signs in", async () => {
    addAdmin("a@example.com");
    for (let i = 0; i < 5; i += 1) assert.equal((await login("a@example.com", "wrong", "5.5.5.5")).status, 401);
    const locked = await login("a@example.com", PW, "5.5.5.5");
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) > 0);
    assert.equal((await login("a@example.com", PW, "6.6.6.6")).status, 200);
});

test("a locked-out sign-in does not say whether the e-mail exists (unknown e-mails lock too)", async () => {
    for (let i = 0; i < 5; i += 1) await login("ghost@example.com", "wrong", "5.5.5.5");
    const r = await login("ghost@example.com", PW, "5.5.5.5");
    assert.equal(r.status, 429);
    assert.doesNotMatch(JSON.stringify(r.body), /exist|unknown|no such/i);
});

test("a visitor cannot dodge the lock by inventing an address: the address the proxy added counts, not the one the visitor sent", async () => {
    addAdmin("a@example.com");
    for (let i = 0; i < 5; i += 1) await login("a@example.com", "wrong", `${i}.${i}.${i}.${i}, 5.5.5.5`);
    assert.equal((await login("a@example.com", PW, "9.9.9.9, 5.5.5.5")).status, 429);
});

test("WITHOUT trust-proxy every visitor looks like the same address, so wrong guesses lock the real admin out (why the setting is needed)", async () => {
    addAdmin("a@example.com");
    for (let i = 0; i < 5; i += 1) await login("a@example.com", "wrong", `66.66.66.${i}`, urlUntrusted);
    const realAdminFromElsewhere = await login("a@example.com", PW, "77.77.77.77", urlUntrusted);
    assert.equal(realAdminFromElsewhere.status, 429);
    // and with the proxy trusted (what server.js sets on Render) the same real admin gets in
    const trustedCase = await login("a@example.com", PW, "77.77.77.77", urlTrusted);
    assert.equal(trustedCase.status, 200);
});

test("a correct password before the limit clears the count", async () => {
    addAdmin("a@example.com");
    for (let i = 0; i < 4; i += 1) await login("a@example.com", "wrong", "5.5.5.5");
    assert.equal((await login("a@example.com", PW, "5.5.5.5")).status, 200);
    for (let i = 0; i < 4; i += 1) await login("a@example.com", "wrong", "5.5.5.5");
    assert.equal((await login("a@example.com", PW, "5.5.5.5")).status, 200);
});

test("every attempt from one address counts toward a separate cap (slow password checks cannot be used to keep the server busy)", async () => {
    process.env.RATE_LIMIT_ADMIN_LOGIN_MAX = "3";
    addAdmin("a@example.com");
    for (let i = 0; i < 3; i += 1) assert.equal((await login("a@example.com", PW, "8.8.8.8")).status, 200);
    const r = await login("a@example.com", PW, "8.8.8.8");
    assert.equal(r.status, 429);
    assert.equal(r.body.code, "RATE_LIMITED");
    assert.equal((await login("a@example.com", PW, "8.8.4.4")).status, 200);
});

// ---------- the admin check on a real route ----------
test("an admin removed from the database loses access immediately, even with an unexpired token", async () => {
    const a = addAdmin("a@example.com");
    const token = (await login("a@example.com")).body.token;
    assert.equal((await privateWith(token)).status, 200);
    store.delete(a._id);
    assert.equal((await privateWith(token)).status, 401);
});

test("an admin switched off loses access immediately and cannot sign in again", async () => {
    const a = addAdmin("a@example.com");
    const token = (await login("a@example.com")).body.token;
    store.get(a._id).active = false;
    assert.equal((await privateWith(token)).status, 401);
    assert.equal((await login("a@example.com")).status, 401);
});

test("no token, a token for a different secret, and a made-up admin id are all refused", async () => {
    addAdmin("a@example.com");
    assert.equal((await privateWith(undefined)).status, 401);
    assert.equal((await privateWith(jwt.sign({ adminId: newId() }, "another-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"))).status, 401);
    assert.equal((await privateWith(jwt.sign({ adminId: "f".repeat(24), email: "x@x.x" }, process.env.JWT_SECRET))).status, 401);
});

// ---------- who am I / change password ----------
test("/me shows the signed-in admin and needs a login", async () => {
    addAdmin("a@example.com");
    const token = (await login("a@example.com")).body.token;
    const me = await api(urlTrusted, "GET", "/api/auth/me", { token });
    assert.equal(me.status, 200);
    assert.equal(me.body.admin.email, "a@example.com");
    assert.equal(me.body.admin.password, undefined);
    assert.equal((await api(urlTrusted, "GET", "/api/auth/me")).status, 401);
});

test("change password: wrong current password and weak new passwords are refused and change nothing", async () => {
    const a = addAdmin("a@example.com");
    const token = (await login("a@example.com")).body.token;
    const change = (body) => api(urlTrusted, "POST", "/api/auth/change-password", { token, body });
    assert.equal((await change({ currentPassword: "nope", newPassword: "A-Very-Long-New-Passphrase-1" })).status, 401);
    assert.equal((await change({ currentPassword: PW, newPassword: "short" })).status, 400);
    assert.equal((await change({ currentPassword: PW, newPassword: "admin@123" })).status, 400);
    assert.equal((await change({ currentPassword: PW, newPassword: PW })).status, 400);
    assert.equal((await change({ currentPassword: PW, newPassword: { $ne: 1 } })).status, 400);
    assert.equal(store.get(a._id).password, hash);
    assert.equal((await privateWith(token)).status, 200);
});

test("change password: succeeds, signs every OTHER session out, and returns a working new token", async () => {
    addAdmin("a@example.com");
    const other = addAdmin("b@example.com");
    const t1 = (await login("a@example.com")).body.token;
    const t2 = (await login("a@example.com")).body.token; // a second session of the same admin
    const tOther = (await login("b@example.com")).body.token;
    const r = await api(urlTrusted, "POST", "/api/auth/change-password", { token: t1, body: { currentPassword: PW, newPassword: "A-Very-Long-New-Passphrase-1" } });
    assert.equal(r.status, 200);
    assert.equal((await privateWith(t1)).status, 401);
    assert.equal((await privateWith(t2)).status, 401);
    assert.equal((await privateWith(r.body.token)).status, 200);
    assert.equal((await privateWith(tOther)).status, 200);
    assert.equal(store.get(other._id).tokenVersion, undefined);
    assert.equal((await login("a@example.com", PW)).status, 401);
    assert.equal((await login("a@example.com", "A-Very-Long-New-Passphrase-1")).status, 200);
});

test("there is still no public way to create an admin", async () => {
    for (const path of ["/api/auth/register", "/api/auth/admins"]) {
        const r = await api(urlTrusted, "POST", path, { body: { name: "S", email: "s@example.com", password: "Stranger-Pass-1234!" } });
        assert.ok([401, 404].includes(r.status), `${path} answered ${r.status}`);
    }
    assert.equal([...store.values()].length, 0);
});
