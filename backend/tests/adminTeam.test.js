"use strict";
// ============================================================================================================
// P4 STEP 2: admin team management, temporary passwords, forced first password change, my-account endpoint.
// Real routers and middleware over HTTP; only the Admin collection is an in-memory stand-in (it understands exactly the
// filters and update operators the code uses). All names, e-mails and passwords are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "team-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
process.env.RATE_LIMIT_ADMIN_LOGIN_MAX = "100000";

const Admin = require("../models/Admin");
const authRoutes = require("../routes/authRoutes");
const adminRoutes = require("../routes/adminRoutes");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const audit = require("../utils/audit");
const { PERMISSION_NAMES, can } = require("../utils/adminPermissions");
const { generateTempPassword, ALPHABET, TEMP_PASSWORD_DAYS } = require("../utils/tempPassword");
const { checkPassword } = require("../utils/adminPolicy");

// ---------------------------------------------------------------- the in-memory Admin collection
let rows = [];
let seq = 0;
const clone = (o) => JSON.parse(JSON.stringify(o), (k, v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? new Date(v) : v));
const sameId = (a, b) => String(a) === String(b);
function matches(row, filter = {}) {
    return Object.entries(filter).every(([key, cond]) => {
        if (key === "$or") return cond.some((f) => matches(row, f));
        const value = row[key];
        if (key === "_id" && cond && typeof cond === "object" && "$ne" in cond) return !sameId(row._id, cond.$ne);
        if (key === "active" && cond && typeof cond === "object" && "$ne" in cond) return value !== cond.$ne;
        if (cond && typeof cond === "object" && "$exists" in cond) return (key in row) === cond.$exists;
        if (cond === null) return value === null || value === undefined;
        return key === "_id" ? sameId(value, cond) : value === cond;
    });
}
function wrap(row) {
    const doc = clone(row);
    Object.defineProperty(doc, "save", {
        enumerable: false,
        value: async () => {
            const stored = rows.find((r) => sameId(r._id, doc._id));
            for (const key of Object.keys(doc)) { if (doc[key] === undefined) delete stored[key]; else stored[key] = doc[key]; }
            return doc;
        }
    });
    return doc;
}
function query(get) {
    const q = {
        _lean: false, _sort: null,
        select(fields) { q._select = fields; return q; },
        sort(spec) { q._sort = spec; return q; },
        lean() { q._lean = true; return q; },
        then(res, rej) {
            return Promise.resolve().then(() => {
                let out = get();
                const shape = (r) => {
                    const copy = q._lean ? clone(r) : wrap(r);
                    if (typeof q._select === "string" && q._select.includes("-password")) delete copy.password;
                    return copy;
                };
                if (Array.isArray(out)) {
                    if (q._sort) out = [...out].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
                    return out.map(shape);
                }
                return out ? shape(out) : null;
            }).then(res, rej);
        }
    };
    return q;
}
function applyUpdate(row, update) {
    for (const [k, v] of Object.entries(update.$set || {})) row[k] = v instanceof Date ? v.toISOString() : v;
    for (const k of Object.keys(update.$unset || {})) delete row[k];
    for (const [k, v] of Object.entries(update.$inc || {})) row[k] = (row[k] || 0) + v;
}
Admin.findById = (id) => query(() => rows.find((r) => sameId(r._id, id)) || null);
Admin.findOne = (filter) => query(() => rows.find((r) => matches(r, filter)) || null);
Admin.find = () => query(() => rows);
Admin.countDocuments = async (filter) => rows.filter((r) => matches(r, filter)).length;
Admin.create = async (data) => {
    const draft = new Admin(data);
    const problem = draft.validateSync();
    if (problem) throw problem;
    if (rows.some((r) => r.email === draft.email)) { const e = new Error("duplicate"); e.code = 11000; throw e; }
    const row = clone({ ...draft.toObject(), _id: String(++seq).padStart(24, "0"), createdAt: new Date().toISOString() });
    row.password = data.password;
    rows.push(row);
    return wrap(row);
};
Admin.updateOne = async (filter, update) => {
    const row = rows.find((r) => matches(r, filter));
    if (!row) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(row, update);
    return { matchedCount: 1, modifiedCount: 1 };
};
Admin.findOneAndUpdate = async (filter, update) => {
    const row = rows.find((r) => matches(r, filter));
    if (!row) return null;
    applyUpdate(row, update);
    return wrap(row);
};

// ---------------------------------------------------------------- the app
let server;
let base;
const lines = [];
let previousSink;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.use("/api/admin", adminRoutes);
    app.get("/api/test/bookings", protect, requirePermission("bookings.view"), (req, res) => res.json({ ok: true }));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });

const PW = "A-Long-Passphrase-For-Tests-1";
async function seedAdmin(key, role, extra = {}) {
    const row = { _id: String(++seq).padStart(24, "0"), name: `Person ${key}`, email: `${key}@example.test`, password: await bcrypt.hash(PW, 4), active: true, tokenVersion: 0, createdAt: new Date(Date.now() - 1000 * (100 - seq)).toISOString(), ...(role ? { role } : {}), ...extra };
    rows.push(row);
    return row;
}
const tokenOf = (row, tv = row.tokenVersion || 0) => jwt.sign({ adminId: row._id, email: row.email, tv }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });
async function call(method, url, { token, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const login = (email, password) => call("POST", "/api/auth/login", { body: { email, password } });

let owner; let manager; let staff; let legacy;
test.beforeEach(async () => {
    rows = []; seq = 0; lines.length = 0;
    authRoutes.loginGuard.reset();
    owner = await seedAdmin("owner", "owner");
    manager = await seedAdmin("manager", "manager");
    staff = await seedAdmin("staff", "staff");
    legacy = await seedAdmin("legacy", null);
});
const asOwner = () => tokenOf(owner);
const activeOwnerRows = () => rows.filter((r) => r.active !== false && (r.role === "owner" || !r.role));

// ---------------------------------------------------------------- temporary password generator
test("temporary passwords: 16 characters in 4 groups, no look-alike characters, always acceptable to the password rules, never repeated", () => {
    const seen = new Set();
    for (let i = 0; i < 3000; i += 1) {
        const p = generateTempPassword();
        assert.match(p, /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
        assert.equal(/[0O1lI]/.test(p), false, p);
        assert.equal(checkPassword(p, { email: "someone@example.test", name: "Some One" }).ok, true, p);
        seen.add(p);
    }
    assert.equal(seen.size, 3000);
    assert.equal(ALPHABET.length, 55);
    assert.equal(TEMP_PASSWORD_DAYS, 7);
});

test("temporary passwords come from the secure random generator (every position uses crypto.randomInt)", () => {
    const calls = [];
    const p = generateTempPassword((lo, hi) => { calls.push([lo, hi]); return calls.length % hi; });
    assert.equal(calls.length, 16);
    assert.ok(calls.every(([lo, hi]) => lo === 0 && hi === 55));
    assert.equal(p.length, 19);
    assert.equal(require("fs").readFileSync(require("path").join(__dirname, "..", "utils", "tempPassword.js"), "utf8").includes("Math.random("), false);
});

// ---------------------------------------------------------------- only owners
test("every team route is closed to manager, staff and signed-out visitors; owners (and the old no-role account) may use them", async () => {
    const routes = [["GET", "/api/admin/team"], ["POST", "/api/admin/team", { name: "New Person", email: "np@example.test", role: "staff" }], ["PUT", `/api/admin/team/${staff._id}`, { name: "Renamed" }],
        ["POST", `/api/admin/team/${staff._id}/deactivate`], ["POST", `/api/admin/team/${staff._id}/activate`], ["POST", `/api/admin/team/${staff._id}/reset-password`], ["POST", `/api/admin/team/${staff._id}/unlock`]];
    for (const [method, url, body] of routes) {
        assert.equal((await call(method, url, { body })).status, 401, `${method} ${url} signed out`);
        for (const who of [manager, staff]) {
            const r = await call(method, url, { token: tokenOf(who), body });
            assert.equal(r.status, 403, `${method} ${url} as ${who.email}`);
            assert.equal(r.json.code, "FORBIDDEN");
        }
    }
    assert.equal(rows.length, 4, "nothing was created by the refused requests");
    assert.equal((await call("GET", "/api/admin/team", { token: tokenOf(legacy) })).status, 200, "an older account with no role counts as owner");
});

// ---------------------------------------------------------------- add an admin
test("owner adds an admin: server-made temporary password shown once, stored only as a hash, must be changed, never cached", async () => {
    const r = await call("POST", "/api/admin/team", { token: asOwner(), body: { name: "  Nina   New ", email: "  Nina.New@Example.TEST ", role: "manager" } });
    assert.equal(r.status, 201, r.text);
    assert.match(r.json.temporaryPassword, /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.json.admin.name, "Nina New");
    assert.equal(r.json.admin.email, "nina.new@example.test");
    assert.equal(r.json.admin.role, "manager");
    assert.equal(r.json.admin.mustChangePassword, true);
    assert.equal(r.json.admin.createdBy, "owner@example.test");
    assert.ok(Math.abs(new Date(r.json.temporaryPasswordExpiresAt) - (Date.now() + 7 * 86400000)) < 60000);
    assert.equal("password" in r.json.admin, false);
    const stored = rows.find((x) => x.email === "nina.new@example.test");
    assert.notEqual(stored.password, r.json.temporaryPassword);
    assert.equal(await bcrypt.compare(r.json.temporaryPassword, stored.password), true);
    assert.equal(stored.mustChangePassword, true);
    assert.equal(stored.role, "manager");
    // it cannot be looked up again anywhere
    const list = await call("GET", "/api/admin/team", { token: asOwner() });
    assert.equal(list.text.includes(r.json.temporaryPassword), false);
    assert.equal(/"password"|\$2[aby]\$/.test(list.text), false, "no password or hash in the team list");
    assert.equal(list.json.admins.find((a) => a.email === "nina.new@example.test").mustChangePassword, true);
});

test("the person cannot choose their own password or role at creation: only name, e-mail and role are read", async () => {
    const r = await call("POST", "/api/admin/team", { token: asOwner(), body: { name: "Pat", email: "pat@example.test", role: "staff", password: "ChosenPassword-1234", active: false, mustChangePassword: false, tokenVersion: 99, createdBy: "x" } });
    assert.equal(r.status, 201);
    const stored = rows.find((x) => x.email === "pat@example.test");
    assert.equal(await bcrypt.compare("ChosenPassword-1234", stored.password), false);
    assert.equal(stored.active, true);
    assert.equal(stored.mustChangePassword, true);
    assert.equal(stored.tokenVersion || 0, 0);
});

test("add: bad name, e-mail or role, duplicate e-mail (any capitals) and odd bodies are refused and create nothing", async () => {
    const good = { name: "Valid Name", email: "valid@example.test", role: "staff" };
    const bad = [
        [{ ...good, name: "x" }, 400, "INVALID_NAME"], [{ ...good, name: "" }, 400, "INVALID_NAME"], [{ ...good, name: 5 }, 400, "INVALID_NAME"], [{ ...good, name: "a".repeat(81) }, 400, "INVALID_NAME"],
        [{ ...good, email: "nope" }, 400, "INVALID_EMAIL"], [{ ...good, email: ["a@b.co"] }, 400, "INVALID_EMAIL"],
        [{ ...good, role: undefined }, 400, "INVALID_ROLE"], [{ ...good, role: "superadmin" }, 400, "INVALID_ROLE"], [{ ...good, role: "OWNER" }, 400, "INVALID_ROLE"], [{ ...good, role: ["owner"] }, 400, "INVALID_ROLE"],
        [{ ...good, email: "STAFF@example.test" }, 409, "EMAIL_TAKEN"]
    ];
    for (const [body, status, code] of bad) {
        const r = await call("POST", "/api/admin/team", { token: asOwner(), body });
        assert.equal(r.status, status, JSON.stringify(body));
        assert.equal(r.json.code, code, JSON.stringify(body));
    }
    assert.equal((await call("POST", "/api/admin/team", { token: asOwner(), body: [1, 2] })).status, 400);
    assert.equal(rows.length, 4);
});

test("an owner may add another owner; they appear in the list with the real role", async () => {
    const r = await call("POST", "/api/admin/team", { token: asOwner(), body: { name: "Second Owner", email: "second@example.test", role: "owner" } });
    assert.equal(r.status, 201);
    const list = (await call("GET", "/api/admin/team", { token: asOwner() })).json;
    assert.equal(list.activeOwners, 3, "owner, the older no-role account and the new owner");
    assert.deepEqual(list.roles, ["owner", "manager", "staff"]);
    const old = list.admins.find((a) => a.email === "legacy@example.test");
    assert.equal(old.role, "owner");
    assert.equal(old.roleSaved, false, "an older account shows that its role is only implied");
});

// ---------------------------------------------------------------- first sign-in with the temporary password
async function newMember(role = "staff") {
    const r = await call("POST", "/api/admin/team", { token: asOwner(), body: { name: "Tara Temp", email: `tara.${role}@example.test`, role } });
    assert.equal(r.status, 201);
    return { email: r.json.admin.email, temp: r.json.temporaryPassword, id: r.json.admin.id };
}

test("first sign-in: the temporary password works only to reach 'change password' and nothing else", async () => {
    const m = await newMember("manager");
    const l = await login(m.email, m.temp);
    assert.equal(l.status, 200);
    assert.equal(l.json.admin.mustChangePassword, true);
    assert.equal(l.json.admin.role, "manager");
    const t = l.json.token;
    assert.equal((await call("GET", "/api/auth/me", { token: t })).json.admin.mustChangePassword, true);
    const me = await call("GET", "/api/admin/me", { token: t });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json.permissions, ["account.self"], "while the password is temporary the only permission is the account itself");
    for (const [method, url] of [["GET", "/api/test/bookings"], ["GET", "/api/admin/team"], ["POST", "/api/admin/team"]]) {
        const r = await call(method, url, { token: t, body: method === "POST" ? {} : undefined });
        assert.equal(r.status, 403, url);
        assert.equal(r.json.code, "PASSWORD_CHANGE_REQUIRED", url);
    }
});

test("choosing a new password ends the temporary state: the temporary password and the old token stop working, access opens up", async () => {
    const m = await newMember("staff");
    const l = await login(m.email, m.temp);
    const weak = await call("POST", "/api/auth/change-password", { token: l.json.token, body: { currentPassword: m.temp, newPassword: "short" } });
    assert.equal(weak.status, 400);
    const same = await call("POST", "/api/auth/change-password", { token: l.json.token, body: { currentPassword: m.temp, newPassword: m.temp } });
    assert.equal(same.status, 400, "the temporary password cannot be kept as the new one");
    assert.equal((await call("GET", "/api/test/bookings", { token: l.json.token })).status, 403, "still locked after refused attempts");
    const wrong = await call("POST", "/api/auth/change-password", { token: l.json.token, body: { currentPassword: "not-the-temp", newPassword: "Brand-New-Long-Passphrase-9" } });
    assert.equal(wrong.status, 401);

    const ok = await call("POST", "/api/auth/change-password", { token: l.json.token, body: { currentPassword: m.temp, newPassword: "Brand-New-Long-Passphrase-9" } });
    assert.equal(ok.status, 200, ok.text);
    const row = rows.find((r) => r.email === m.email);
    assert.equal(row.mustChangePassword, undefined);
    assert.equal(row.tempPasswordExpiresAt, undefined);
    assert.ok(row.passwordChangedAt);
    assert.equal(await bcrypt.compare(m.temp, row.password), false, "the temporary password no longer matches");
    assert.equal((await call("GET", "/api/auth/me", { token: l.json.token })).status, 401, "the token from the temporary sign-in is dead");
    assert.equal((await login(m.email, m.temp)).status, 401, "the temporary password cannot sign in again");
    const again = await login(m.email, "Brand-New-Long-Passphrase-9");
    assert.equal(again.status, 200);
    assert.equal("mustChangePassword" in again.json.admin, false, "the reply is back to its normal shape");
    assert.equal((await call("GET", "/api/test/bookings", { token: again.json.token })).status, 200);
    assert.equal((await call("GET", "/api/test/bookings", { token: ok.json.token })).status, 200, "the fresh token returned by the change works at once");
    assert.equal((await call("GET", "/api/admin/me", { token: ok.json.token })).json.permissions.includes("bookings.view"), true);
});

test("an unused temporary password expires after 7 days: refused after the right password, with a clear message; an owner reset fixes it", async () => {
    const m = await newMember("staff");
    rows.find((r) => r.email === m.email).tempPasswordExpiresAt = new Date(Date.now() - 1000).toISOString();
    const wrong = await login(m.email, "wrong-password-entirely");
    assert.equal(wrong.status, 401, "a wrong password still gets the plain refusal");
    assert.equal(wrong.json.message, "Invalid email or password");
    const late = await login(m.email, m.temp);
    assert.equal(late.status, 403);
    assert.equal(late.json.code, "TEMP_PASSWORD_EXPIRED");
    assert.equal(late.json.token, undefined);
    const reset = await call("POST", `/api/admin/team/${m.id}/reset-password`, { token: asOwner() });
    assert.equal(reset.status, 200);
    assert.equal((await login(m.email, m.temp)).status, 401, "the old temporary password is dead");
    assert.equal((await login(m.email, reset.json.temporaryPassword)).status, 200);
});

test("the first owner's configured password (a temporary password with no expiry) is forced to change but does not expire", async () => {
    const first = await seedAdmin("first", "owner", { mustChangePassword: true });
    const l = await login(first.email, PW);
    assert.equal(l.status, 200);
    assert.equal(l.json.admin.mustChangePassword, true);
    assert.equal((await call("GET", "/api/admin/team", { token: l.json.token })).status, 403);
});

// ---------------------------------------------------------------- reset / unlock / switch off
test("reset password: new temporary password shown once, every session of that account ends, the lock is lifted, own account refused", async () => {
    const token = tokenOf(staff);
    assert.equal((await call("GET", "/api/test/bookings", { token })).status, 200);
    for (let i = 0; i < 5; i += 1) await login(staff.email, "wrong");
    assert.equal((await login(staff.email, PW)).status, 429, "locked after 5 wrong passwords");
    const r = await call("POST", `/api/admin/team/${staff._id}/reset-password`, { token: asOwner() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.match(r.json.temporaryPassword, /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
    assert.equal((await call("GET", "/api/test/bookings", { token })).status, 401, "the old session is signed out");
    assert.equal((await login(staff.email, PW)).status, 401, "the old password is dead");
    const l = await login(staff.email, r.json.temporaryPassword);
    assert.equal(l.status, 200, "the lock was lifted and the temporary password works");
    assert.equal(l.json.admin.mustChangePassword, true);
    assert.equal((await call("POST", `/api/admin/team/${owner._id}/reset-password`, { token: asOwner() })).json.code, "USE_CHANGE_PASSWORD");
    assert.equal((await call("POST", `/api/admin/team/${"f".repeat(24)}/reset-password`, { token: asOwner() })).status, 404);
    assert.equal((await call("POST", "/api/admin/team/not-an-id/reset-password", { token: asOwner() })).status, 404);
});

test("unlock lifts the sign-in lock for that account only", async () => {
    for (let i = 0; i < 5; i += 1) { await login(staff.email, "wrong"); await login(manager.email, "wrong"); }
    assert.equal((await login(staff.email, PW)).status, 429);
    assert.equal((await login(manager.email, PW)).status, 429);
    assert.equal((await call("POST", `/api/admin/team/${staff._id}/unlock`, { token: asOwner() })).status, 200);
    assert.equal((await login(staff.email, PW)).status, 200);
    assert.equal((await login(manager.email, PW)).status, 429, "the other account is still locked");
    assert.equal((await call("POST", `/api/admin/team/${"f".repeat(24)}/unlock`, { token: asOwner() })).status, 404);
});

test("switch off: signed out at once, cannot sign in, can be switched back on; own account refused; repeat is harmless", async () => {
    const token = tokenOf(staff);
    const off = await call("POST", `/api/admin/team/${staff._id}/deactivate`, { token: asOwner() });
    assert.equal(off.status, 200);
    assert.equal(off.json.admin.active, false);
    assert.equal(off.json.admin.disabledBy, "owner@example.test");
    assert.equal((await call("GET", "/api/test/bookings", { token })).status, 401);
    assert.equal((await login(staff.email, PW)).status, 401);
    assert.equal((await call("POST", `/api/admin/team/${staff._id}/deactivate`, { token: asOwner() })).status, 200);
    assert.equal((await call("POST", `/api/admin/team/${owner._id}/deactivate`, { token: asOwner() })).json.code, "CANNOT_DISABLE_SELF");
    const on = await call("POST", `/api/admin/team/${staff._id}/activate`, { token: asOwner() });
    assert.equal(on.json.admin.active, true);
    assert.equal(on.json.admin.disabledBy, null);
    assert.equal((await login(staff.email, PW)).status, 200);
    assert.equal((await call("POST", `/api/admin/team/${staff._id}/activate`, { token: asOwner() })).status, 200);
});

// ---------------------------------------------------------------- roles
test("change role / name: takes effect at once with the same token; own role cannot be changed; bad input changes nothing", async () => {
    const token = tokenOf(staff);
    assert.equal((await call("GET", "/api/admin/me", { token })).json.admin.role, "staff");
    const up = await call("PUT", `/api/admin/team/${staff._id}`, { token: asOwner(), body: { role: "manager", name: "Sam Senior" } });
    assert.equal(up.status, 200, up.text);
    assert.equal(up.json.admin.role, "manager");
    assert.equal(up.json.admin.name, "Sam Senior");
    assert.equal((await call("GET", "/api/admin/me", { token })).json.admin.role, "manager", "same token, new role");
    assert.equal((await call("PUT", `/api/admin/team/${owner._id}`, { token: asOwner(), body: { role: "manager" } })).json.code, "CANNOT_CHANGE_OWN_ROLE");
    assert.equal(rows.find((r) => r._id === owner._id).role, "owner");
    assert.equal((await call("PUT", `/api/admin/team/${owner._id}`, { token: asOwner(), body: { name: "Olive The Owner" } })).status, 200, "own name may be changed");
    for (const body of [{}, { role: "boss" }, { role: 7 }, { name: "x" }, { role: "manager" }]) {
        const r = await call("PUT", `/api/admin/team/${staff._id}`, { token: asOwner(), body });
        assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await call("PUT", `/api/admin/team/${"f".repeat(24)}`, { token: asOwner(), body: { role: "staff" } })).status, 404);
});

test("an older no-role account can be given a real, saved role; demoting an owner is allowed while another active owner exists", async () => {
    const r = await call("PUT", `/api/admin/team/${legacy._id}`, { token: asOwner(), body: { role: "owner" } });
    assert.equal(r.status, 200, "saving the role it already counts as");
    assert.equal(rows.find((x) => x._id === legacy._id).role, "owner");
    const d = await call("PUT", `/api/admin/team/${legacy._id}`, { token: asOwner(), body: { role: "staff" } });
    assert.equal(d.status, 200);
    assert.equal(d.json.admin.role, "staff");
});

test("LAST OWNER: the last active owner cannot be demoted or switched off (even if the count says no other owner exists)", async () => {
    const real = Admin.countDocuments;
    try {
        for (const [method, url, body] of [["PUT", `/api/admin/team/${legacy._id}`, { role: "staff" }], ["POST", `/api/admin/team/${legacy._id}/deactivate`, undefined]]) {
            Admin.countDocuments = async () => 0; // "nobody else is an active owner"
            const r = await call(method, url, { token: asOwner(), body });
            assert.equal(r.status, 409, url);
            assert.equal(r.json.code, "LAST_OWNER");
        }
    } finally {
        Admin.countDocuments = real;
    }
    assert.equal(rows.find((x) => x._id === legacy._id).active, true);
    assert.equal(rows.find((x) => x._id === legacy._id).role, undefined);
});

test("LAST OWNER, second server: if another server removed the other owner at the same moment, the change is put back", async () => {
    const real = Admin.countDocuments;
    let calls = 0;
    try {
        Admin.countDocuments = async () => { calls += 1; return calls === 1 ? 1 : 0; }; // first check passes, the re-check finds nobody
        const r = await call("PUT", `/api/admin/team/${legacy._id}`, { token: asOwner(), body: { role: "manager" } });
        assert.equal(r.status, 409);
        assert.equal(r.json.code, "LAST_OWNER");
        calls = 0;
        const d = await call("POST", `/api/admin/team/${legacy._id}/deactivate`, { token: asOwner() });
        assert.equal(d.status, 409);
    } finally {
        Admin.countDocuments = real;
    }
    const back = rows.find((x) => x._id === legacy._id);
    assert.equal(back.active, true, "switched back on");
    assert.equal(back.role, undefined, "role put back exactly as it was (none saved)");
    assert.equal(back.disabledAt, undefined);
});

test("LAST OWNER, real race: two owners demote each other at the same moment: exactly one succeeds and an owner remains", async () => {
    const second = await seedAdmin("second", "owner");
    rows.find((r) => r._id === legacy._id).active = false; // so only `owner` and `second` are owners
    const [a, b] = await Promise.all([
        call("PUT", `/api/admin/team/${second._id}`, { token: tokenOf(owner), body: { role: "manager" } }),
        call("PUT", `/api/admin/team/${owner._id}`, { token: tokenOf(second), body: { role: "manager" } })
    ]);
    // one request wins; the other is refused (403 because its sender was already demoted, or 409 LAST_OWNER)
    assert.equal([a.status, b.status].filter((s) => s === 200).length, 1);
    assert.ok([a.status, b.status].filter((s) => s !== 200).every((s) => s === 403 || s === 409), `${a.status} ${b.status}`);
    assert.equal(activeOwnerRows().length, 1, "exactly one active owner is left");
});

test("two owners switching each other off at the same moment: one wins, the other is refused, one active owner remains", async () => {
    const second = await seedAdmin("second", "owner");
    rows.find((r) => r._id === legacy._id).active = false;
    const [a, b] = await Promise.all([
        call("POST", `/api/admin/team/${second._id}/deactivate`, { token: tokenOf(owner) }),
        call("POST", `/api/admin/team/${owner._id}/deactivate`, { token: tokenOf(second) })
    ]);
    assert.equal([a.status, b.status].filter((s) => s === 200).length, 1);
    assert.ok([a.status, b.status].filter((s) => s !== 200).every((s) => s === 401 || s === 409), `${a.status} ${b.status}`); // 401: the sender was already switched off
    assert.equal(activeOwnerRows().length, 1);
});

// ---------------------------------------------------------------- my account
test("/api/admin/me lists exactly the permissions of the role; sign-out-everywhere cancels other sessions and returns a working token", async () => {
    for (const [who, role] of [[owner, "owner"], [manager, "manager"], [staff, "staff"], [legacy, "owner"]]) {
        const r = await call("GET", "/api/admin/me", { token: tokenOf(who) });
        assert.equal(r.status, 200);
        assert.equal(r.json.admin.role, role);
        assert.deepEqual(r.json.permissions, PERMISSION_NAMES.filter((p) => can(role, p)));
        assert.equal("password" in r.json.admin, false);
    }
    assert.equal((await call("GET", "/api/admin/me", { token: tokenOf(staff) })).json.permissions.includes("payments.refund"), false);
    assert.equal((await call("GET", "/api/admin/me")).status, 401);
    const other = tokenOf(manager);
    const r = await call("POST", "/api/admin/me/sign-out-everywhere", { token: other });
    assert.equal(r.status, 200);
    assert.equal((await call("GET", "/api/admin/me", { token: other })).status, 401, "the old session is gone");
    assert.equal((await call("GET", "/api/admin/me", { token: r.json.token })).status, 200, "the returned token works");
});

// ---------------------------------------------------------------- activity log and secrets
test("team changes are written to the activity log (who, what, which account) without any password, hash or typed value", async () => {
    const consoleLines = [];
    const saved = { log: console.log, warn: console.warn, error: console.error };
    for (const k of Object.keys(saved)) console[k] = (...a) => consoleLines.push(a.join(" "));
    let temp1; let temp2;
    try {
        await call("POST", "/api/admin/team", { token: tokenOf(staff), body: { name: "Hack", email: "hack@example.test", role: "owner" } });
        const add = await call("POST", "/api/admin/team", { token: asOwner(), body: { name: "Log Test Person", email: "logtest@example.test", role: "staff" } });
        temp1 = add.json.temporaryPassword;
        await call("PUT", `/api/admin/team/${staff._id}`, { token: asOwner(), body: { role: "manager" } });
        await call("POST", `/api/admin/team/${manager._id}/deactivate`, { token: asOwner() });
        const reset = await call("POST", `/api/admin/team/${staff._id}/reset-password`, { token: asOwner() });
        temp2 = reset.json.temporaryPassword;
        await call("POST", `/api/admin/team/${manager._id}/unlock`, { token: asOwner() });
    } finally {
        Object.assign(console, saved);
    }
    const mine = lines.filter((l) => l.action === "team.manage");
    assert.equal(mine.length, 6, "five successful changes and one refusal");
    assert.deepEqual(mine.map((l) => [l.outcome, l.detail || ""]), [["denied", ""], ["success", "created staff account"], ["success", "role staff -> manager"], ["success", "account switched off"], ["success", "temporary password issued"], ["success", "sign-in lock lifted"]]);
    assert.ok(mine.slice(1).every((l) => l.adminEmail === "owner@example.test" && l.adminRole === "owner" && l.targets && l.targets.admin));
    const everything = JSON.stringify(lines) + consoleLines.join("\n");
    for (const secret of [temp1, temp2, PW, "$2a$", "$2b$", "logtest@example.test", "hack@example.test"]) assert.equal(everything.includes(secret), false, `must not appear in the log or console: ${secret.slice(0, 6)}...`);
    assert.deepEqual([...mine[1].fields].sort(), ["email", "name", "role"]);
});

test("the admin model: new fields are optional, an old account saved again is not changed", () => {
    const a = new Admin({ name: "A", email: "a@example.test", password: "x" });
    assert.equal(a.mustChangePassword, undefined);
    assert.equal(a.tempPasswordExpiresAt, undefined);
    assert.equal(a.role, undefined);
    assert.equal(a.validateSync(), undefined);
});
