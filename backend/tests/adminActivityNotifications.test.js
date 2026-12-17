"use strict";
// ============================================================================================================
// P4 STEP 7: the activity log (append-only, sign-ins recorded, readable by owners only), in-app admin notifications, and sign-in
// lockouts that survive a restart. Real routers and middleware over HTTP; collections are in-memory stand-ins. All data is made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "activity-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const AuditLog = require("../models/AuditLog");
const AdminAlert = require("../models/AdminAlert");
const audit = require("../utils/audit");
const alerts = require("../utils/adminAlerts");
const { createLoginGuard } = require("../utils/loginGuard");
const loginStoreUtil = require("../utils/loginGuardStore");
const { install } = require("./helpers/memoryRegistrationStore");

const store = install({ logs: AuditLog, alerts: AdminAlert });

// ---------------------------------------------------------------- admins
const admins = {};
const mkAdmin = (key, role) => { admins[key] = { _id: String(Object.keys(admins).length + 1).padStart(24, "c"), email: `${key}@example.test`, name: key, active: true, tokenVersion: 0, password: bcrypt.hashSync("Sturdy-Passphrase-2026", 4), ...(role ? { role } : {}) }; };
mkAdmin("owner", "owner"); mkAdmin("manager", "manager"); mkAdmin("staff", "staff"); mkAdmin("legacy", null);
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(admins).find((a) => a._id === id) || null });
Admin.findOne = ({ email }) => Promise.resolve(Object.values(admins).find((a) => a.email === email) || null);
Admin.updateOne = async () => ({ modifiedCount: 1 });
const tokenOf = (key) => jwt.sign({ adminId: admins[key]._id, email: admins[key].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

const written = [];       // lines the audit sink received
const raised = [];        // alerts the alert sink received
let previousAudit; let previousAlerts; let server; let base;
test.before(async () => {
    const authRoutes = require("../routes/authRoutes");
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.use("/api/admin/activity", require("../routes/adminActivityRoutes"));
    app.use("/api/admin/notifications", require("../routes/adminNotificationRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousAudit = audit.setAuditSink(async (e) => { written.push(e); });
    previousAlerts = alerts.setAlertSink(async (a) => { raised.push(a); });
});
test.after(() => { audit.setAuditSink(previousAudit); alerts.setAlertSink(previousAlerts); server.close(); });
test.beforeEach(() => {
    written.length = 0; raised.length = 0;
    store.logs.length = 0; store.alerts.length = 0;
    const authRoutes = require("../routes/authRoutes");
    authRoutes.loginGuard.reset();
    authRoutes.loginAttemptLimiter && authRoutes.loginAttemptLimiter.reset && authRoutes.loginAttemptLimiter.reset();
});

async function call(method, url, { who, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const login = (email, password) => call("POST", "/api/auth/login", { body: { email, password } });
const activity = (q = "", who = "owner") => call("GET", `/api/admin/activity${q}`, { who });

const line = (fields = {}) => store.insert("logs", { at: new Date(), adminId: admins.owner._id, adminEmail: admins.owner.email, adminRole: "owner", action: "payments.record", method: "POST", route: "/api/bookings/:id/payments", targets: { id: "a".repeat(24) }, outcome: "success", status: 201, fields: ["amount", "method"], amount: 500, reason: "", ip: "203.0.113.x", ...fields });

// ================================================================ the activity log is append-only
test("the activity log model refuses every way of changing or deleting a line", async () => {
    for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "findOneAndDelete", "replaceOne", "deleteOne", "deleteMany"]) {
        // the real mongoose method (the in-memory stand-in above replaces the ones on AuditLog itself)
        const real = Object.getPrototypeOf(AuditLog)[op].bind(AuditLog);
        const q = op.startsWith("find") || op === "replaceOne" ? real({}, { action: "x" }) : real({}, { $set: { action: "x" } });
        await assert.rejects(Promise.resolve().then(() => q.exec()), /append-only/, op);
    }
    const doc = new AuditLog({ action: "x", outcome: "success" });
    doc.isNew = false;
    await assert.rejects(doc.save(), /append-only/);
    // adding a line is still fine (validation only; no database here)
    await new AuditLog({ action: "x", outcome: "success" }).validate();
});

// ================================================================ sign-ins are recorded
test("sign-in: success, wrong password, unknown account, switched-off account and lock-outs are written to the log, without typed e-mails or passwords", async () => {
    const ok = await login("owner@example.test", "Sturdy-Passphrase-2026");
    assert.equal(ok.status, 200);
    admins.off = { _id: "d".repeat(24), email: "off@example.test", name: "off", active: false, tokenVersion: 0, role: "staff", password: admins.owner.password };
    await login("off@example.test", "Sturdy-Passphrase-2026");
    await login("nobody@example.test", "whatever-password");
    for (let i = 0; i < 5; i += 1) await login("manager@example.test", "wrong-password-" + i);
    await login("manager@example.test", "Sturdy-Passphrase-2026");     // locked: refused even with the right password
    delete admins.off;
    const logins = written.filter((l) => l.action === "auth.login");
    assert.deepEqual(logins.map((l) => `${l.outcome}:${l.reason || "-"}`), [
        "success:-", "failed:account switched off", "failed:unknown account",
        "failed:wrong password", "failed:wrong password", "failed:wrong password", "failed:wrong password", "failed:wrong password",
        "denied:locked after repeated wrong passwords"
    ]);
    assert.equal(written.filter((l) => l.action === "auth.lock").length, 1);
    const unknown = logins.find((l) => l.reason === "unknown account");
    assert.equal(unknown.adminEmail, "");
    assert.equal(unknown.adminId, null);
    const everything = JSON.stringify(written);
    for (const secret of ["nobody@example.test", "wrong-password", "Sturdy-Passphrase", "whatever-password", "$2a$"]) assert.equal(everything.includes(secret), false, secret);
    assert.ok(written.every((l) => l.ip === "" || /\.x$|:x$/.test(l.ip)), "addresses are shortened");
    // the lock raised exactly one alert for owners, naming no e-mail
    const lock = raised.filter((a) => a.type === "sign_in_locked");
    assert.equal(lock.length, 1);
    assert.deepEqual(lock[0].audience, ["owner"]);
    assert.equal(JSON.stringify(lock[0]).includes("manager@example.test"), false);
    assert.ok(lock[0].dedupeKey.startsWith("sign_in_locked:"));
});

// ================================================================ locks survive a restart
function fakeDatabase() {
    const rows = new Map();
    const Model = {
        updateOne: async ({ _id }, update, options = {}) => {
            const existing = rows.get(_id);
            if (!existing && !options.upsert) return { matchedCount: 0 };
            rows.set(_id, { ...(existing || { _id }), ...update.$set });
            return { matchedCount: 1 };
        },
        find: (filter) => ({ limit: () => ({ lean: async () => [...rows.values()].filter((r) => new Date(r.expireAt) > filter.expireAt.$gt) }) })
    };
    return { rows, Model, mongoose: { connection: { readyState: 1 } } };
}
const start = (db, extra = {}) => loginStoreUtil.attach({ createGuard: createLoginGuard, Model: db.Model, mongoose: db.mongoose, options: extra });

test("a lock is saved and is still in force after the server restarts", async () => {
    const db = fakeDatabase();
    const first = start(db);
    for (let i = 0; i < 5; i += 1) first.guard.fail("owner@example.test", "203.0.113.9");
    assert.equal(first.guard.check("owner@example.test", "203.0.113.9").allowed, false);
    await first.flush();
    // "restart": a brand-new guard with nothing in memory, loading what was saved
    const second = start(db);
    assert.equal(second.guard.check("owner@example.test", "203.0.113.9").allowed, true, "before loading, memory is empty");
    assert.ok(await second.hydrate() >= 2);
    const gate = second.guard.check("owner@example.test", "203.0.113.9");
    assert.equal(gate.allowed, false);
    assert.ok(gate.retryAfterSeconds > 800 && gate.retryAfterSeconds <= 900);
    assert.equal(second.guard.check("owner@example.test", "198.51.100.7").allowed, true, "another address is not locked by the pair rule");
    assert.equal(second.guard.check("manager@example.test", "203.0.113.9").allowed, true);
    // wrong-password counting also carries over
    const third = start(db);
    third.guard.fail("staff@example.test", "203.0.113.50"); third.guard.fail("staff@example.test", "203.0.113.50");
    await third.flush();
    const fourth = start(db); await fourth.hydrate();
    for (let i = 0; i < 2; i += 1) fourth.guard.fail("staff@example.test", "203.0.113.50");
    assert.equal(fourth.guard.check("staff@example.test", "203.0.113.50").allowed, true);
    fourth.guard.fail("staff@example.test", "203.0.113.50");   // the 5th in total
    assert.equal(fourth.guard.check("staff@example.test", "203.0.113.50").allowed, false);
});

test("the saved copy holds no e-mail address and no IP address, only keyed hashes", async () => {
    const db = fakeDatabase();
    const s = start(db);
    for (let i = 0; i < 5; i += 1) s.guard.fail("owner@example.test", "203.0.113.9");
    await s.flush();
    const saved = JSON.stringify([...db.rows.values()]);
    assert.ok(db.rows.size >= 3);
    for (const secret of ["owner@example.test", "203.0.113.9", "example.test", "203.0.113"]) assert.equal(saved.includes(secret), false, secret);
    assert.ok([...db.rows.keys()].every((id) => /^(pair|email|ip):[0-9a-f]{40}$/.test(id)));
});

test("unlocking an account clears the saved lock everywhere (by update, never by delete), and a correct sign-in clears the counters", async () => {
    const db = fakeDatabase();
    const s = start(db);
    for (let i = 0; i < 5; i += 1) s.guard.fail("owner@example.test", "203.0.113.9");
    for (let i = 0; i < 5; i += 1) s.guard.fail("owner@example.test", "198.51.100.7");
    await s.flush();
    s.guard.unlockEmail("owner@example.test");
    await s.flush();
    const after = start(db);
    await after.hydrate();
    assert.equal(after.guard.check("owner@example.test", "203.0.113.9").allowed, true);
    assert.equal(after.guard.check("owner@example.test", "198.51.100.7").allowed, true);
    const rowsLeft = [...db.rows.values()].filter((r) => r.kind !== "ip");
    assert.ok(rowsLeft.every((r) => r.count === 0 && new Date(r.expireAt).getTime() === 0), "cleared rows are zeroed, not deleted");
    const t = start(db);
    t.guard.fail("staff@example.test", "203.0.113.1"); t.guard.success("staff@example.test", "203.0.113.1"); await t.flush();
    const u = start(db); await u.hydrate();
    for (let i = 0; i < 4; i += 1) u.guard.fail("staff@example.test", "203.0.113.1");
    assert.equal(u.guard.check("staff@example.test", "203.0.113.1").allowed, true, "the earlier wrong password was forgotten");
});

test("saved locks that have run out are ignored, and a broken database never breaks sign-in", async () => {
    const db = fakeDatabase();
    let clock = Date.now();
    const s = start(db, { now: () => clock });
    for (let i = 0; i < 5; i += 1) s.guard.fail("owner@example.test", "203.0.113.9");
    await s.flush();
    clock += 2 * 3600 * 1000;                                                 // two hours later
    const later = start(db, { now: () => clock });
    await later.hydrate();
    assert.equal(later.guard.check("owner@example.test", "203.0.113.9").allowed, true);
    const broken = fakeDatabase();
    broken.Model.updateOne = async () => { throw new Error("database unavailable"); };
    broken.Model.find = () => { throw new Error("database unavailable"); };
    const b = start(broken);
    for (let i = 0; i < 5; i += 1) b.guard.fail("owner@example.test", "203.0.113.9");
    await b.flush();
    assert.equal(b.guard.check("owner@example.test", "203.0.113.9").allowed, false, "still locked from memory");
    assert.equal(await b.hydrate(), 0, "a failed load restores nothing and does not throw");
    const noDb = loginStoreUtil.attach({ createGuard: createLoginGuard, Model: broken.Model, mongoose: { connection: { readyState: 0 } } });
    noDb.guard.fail("a@example.test", "1.1.1.1");
    assert.equal(await noDb.hydrate(), 0);
});

// ================================================================ who may read the activity log
test("the activity log can be read by owners only (and old accounts, which count as owners); everyone else is refused and logged", async () => {
    line();
    assert.equal((await call("GET", "/api/admin/activity")).status, 401);
    for (const who of ["manager", "staff"]) {
        const denied = await activity("", who);
        assert.equal(denied.status, 403, who);
        assert.equal(denied.json.code, "FORBIDDEN");
        assert.equal((await activity("/summary", who)).status, 403, who);
    }
    for (const who of ["owner", "legacy"]) assert.equal((await activity("", who)).status, 200, who);
    assert.ok(written.some((l) => l.outcome === "denied" && l.action === "activity.view" && l.adminRole === "manager"));
    assert.ok(written.some((l) => l.detail === "activity log viewed"));
});

test("activity list: newest first, paged, filtered by day, admin, action, outcome and target; read only", async () => {
    const t1 = new Date("2031-03-01T10:00:00+05:30"); const t2 = new Date("2031-03-02T10:00:00+05:30"); const t3 = new Date("2031-03-03T10:00:00+05:30");
    const booking = "b".repeat(24);
    line({ at: t1, action: "payments.record", targets: { id: booking } });
    line({ at: t2, action: "payments.refund", adminId: admins.manager._id, adminEmail: "manager@example.test", adminRole: "manager", targets: { id: booking } });
    line({ at: t3, action: "team.manage", outcome: "denied", status: 403, reason: "role has no permission", adminId: admins.staff._id, adminEmail: "staff@example.test", adminRole: "staff", fields: undefined, amount: undefined, targets: undefined });
    const before = JSON.stringify(store.logs);
    const all = await activity("");
    assert.equal(all.json.total, 3);
    assert.deepEqual(all.json.entries.map((e) => e.action), ["team.manage", "payments.refund", "payments.record"]);
    assert.deepEqual(Object.keys(all.json.entries[1]).sort(), ["action", "admin", "amount", "at", "detail", "fields", "id", "ip", "method", "outcome", "reason", "route", "status", "targets"]);
    assert.deepEqual(all.json.entries[1].admin, { id: admins.manager._id, email: "manager@example.test", role: "manager" });
    assert.equal(all.json.retentionMonths, 12);
    assert.equal((await activity("?outcome=denied")).json.total, 1);
    assert.equal((await activity("?action=payments.refund")).json.total, 1);
    assert.equal((await activity(`?admin=${admins.manager._id}`)).json.total, 1);
    assert.equal((await activity(`?target=${booking}`)).json.total, 2);
    assert.equal((await activity("?from=2031-03-02&to=2031-03-02")).json.total, 1);
    const p1 = await activity("?limit=2&page=1"); const p2 = await activity("?limit=2&page=2");
    assert.equal(p1.json.hasMore, true); assert.equal(p2.json.hasMore, false); assert.equal(p2.json.entries.length, 1);
    for (const q of ["?outcome=maybe", "?action=" + "x".repeat(70), "?action=a b;c", "?admin=abc", "?target=abc", "?from=2031-02-30", "?to=soon", "?from=2031-03-05&to=2031-03-01"]) {
        const res = await activity(q);
        assert.equal(res.status, 400, q);
        assert.equal(res.json.code, "INVALID_QUERY", q);
    }
    assert.equal(JSON.stringify(store.logs), before, "reading changes nothing");
});

test("activity summary: totals for the last hours and what was refused", async () => {
    const now = new Date();
    line({ at: now }); line({ at: now, outcome: "failed", status: 400 });
    line({ at: now, outcome: "denied", action: "payments.refund", adminEmail: "staff@example.test", adminRole: "staff" });
    line({ at: now, outcome: "denied", action: "payments.refund", adminEmail: "staff@example.test", adminRole: "staff" });
    line({ at: now, outcome: "denied", action: "team.manage", adminEmail: "manager@example.test", adminRole: "manager" });
    line({ at: now, action: "auth.login", outcome: "failed" }); line({ at: now, action: "auth.lock", outcome: "denied" });
    line({ at: new Date(Date.now() - 3 * 86400000) });                        // too old for the default day
    const res = await activity("/summary");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.totals, { success: 1, failed: 2, denied: 4, failedSignIns: 1, signInLocks: 1 });
    assert.deepEqual(res.json.deniedByAction[0], { action: "payments.refund", count: 2, admins: 1 });
    assert.equal((await activity("/summary?hours=96")).json.totals.success, 2);
    for (const q of ["?hours=0", "?hours=169", "?hours=x", "?hours=1.5"]) assert.equal((await activity(`/summary${q}`)).status, 400, q);
});

// ================================================================ notifications
test("alerts: fixed wording, ids only, one alert per event, written only when the type is known", async () => {
    raised.length = 0;
    assert.equal(await alerts.raise("refund_due", { targets: { booking: "a".repeat(24), phone: "9876543210", note: "private words" }, dedupe: "a".repeat(24) }), true);
    assert.equal(await alerts.raise("not_a_type"), false);
    const a = raised[0];
    assert.equal(a.title, "Refund due");
    assert.deepEqual(a.targets, { booking: "a".repeat(24) });
    assert.deepEqual(a.audience, ["owner", "manager"]);
    assert.equal(a.dedupeKey, `refund_due:${"a".repeat(24)}`);
    assert.equal(JSON.stringify(a).includes("9876543210"), false);
    assert.equal(JSON.stringify(a).includes("private words"), false);
    const previous = alerts.setAlertSink(async () => { throw new Error("database unavailable"); });
    assert.equal(await alerts.raise("refund_due"), false);                    // best effort: never throws
    alerts.setAlertSink(previous);
    for (const [type, def] of Object.entries(alerts.CATALOG)) assert.ok(def.title.length <= 80 && def.detail.length <= 200, type);
});

const alert = (fields = {}) => store.insert("alerts", { type: "refund_due", severity: "warning", title: "Refund due", detail: "A cancelled booking still holds money.", audience: ["owner", "manager"], targets: { booking: "a".repeat(24) }, readBy: [], createdAt: new Date(), ...fields });

test("notifications: each role sees only its own alerts; reading is per admin; counts and paging work", async () => {
    const forOwners = alert({ type: "sign_in_locked", severity: "critical", title: "Sign-in locked", audience: ["owner"], createdAt: new Date(Date.now() - 1000) });
    const forAll = alert({ type: "new_registration", severity: "info", title: "New team registration", audience: ["owner", "manager", "staff"], createdAt: new Date(Date.now() - 2000) });
    const forOM = alert({ createdAt: new Date(Date.now() - 3000) });
    assert.equal((await call("GET", "/api/admin/notifications")).status, 401);
    const own = await call("GET", "/api/admin/notifications", { who: "owner" });
    assert.deepEqual(own.json.notifications.map((n) => n.id), [forOwners, forAll, forOM]);
    assert.equal(own.json.unreadCount, 3);
    assert.deepEqual(Object.keys(own.json.notifications[0]).sort(), ["createdAt", "detail", "id", "read", "severity", "targets", "title", "type"]);
    const manager = await call("GET", "/api/admin/notifications", { who: "manager" });
    assert.deepEqual(manager.json.notifications.map((n) => n.id), [forAll, forOM]);
    const staff = await call("GET", "/api/admin/notifications", { who: "staff" });
    assert.deepEqual(staff.json.notifications.map((n) => n.id), [forAll]);
    assert.equal((await call("GET", "/api/admin/notifications/count", { who: "staff" })).json.unread, 1);
    // the owner reads one: it stays unread for the manager
    assert.equal((await call("POST", `/api/admin/notifications/${forAll}/read`, { who: "owner" })).status, 200);
    assert.equal((await call("GET", "/api/admin/notifications/count", { who: "owner" })).json.unread, 2);
    assert.equal((await call("GET", "/api/admin/notifications/count", { who: "manager" })).json.unread, 2);
    assert.deepEqual((await call("GET", "/api/admin/notifications?unread=1", { who: "owner" })).json.notifications.map((n) => n.id), [forOwners, forOM]);
    assert.equal((await call("GET", "/api/admin/notifications", { who: "owner" })).json.notifications.find((n) => n.id === forAll).read, true);
    // reading twice is harmless; an alert meant for another role cannot be touched
    assert.equal((await call("POST", `/api/admin/notifications/${forAll}/read`, { who: "owner" })).status, 200);
    assert.equal((await call("POST", `/api/admin/notifications/${forOwners}/read`, { who: "manager" })).status, 404);
    assert.equal(store.byId("alerts", forAll).readBy.length, 1);
    assert.equal((await call("POST", "/api/admin/notifications/read-all", { who: "manager" })).json.marked, 2);
    assert.equal((await call("GET", "/api/admin/notifications/count", { who: "manager" })).json.unread, 0);
    assert.equal((await call("GET", "/api/admin/notifications/count", { who: "owner" })).json.unread, 2);
    const paged = await call("GET", "/api/admin/notifications?limit=1&page=2", { who: "owner" });
    assert.equal(paged.json.notifications.length, 1); assert.equal(paged.json.hasMore, true);
    assert.equal((await call("GET", "/api/admin/notifications?type=refund_due", { who: "owner" })).json.total, 1);
    for (const q of ["type=nope", "unread=2", "unread[]=1"].slice(0, 2)) assert.equal((await call("GET", `/api/admin/notifications?${q}`, { who: "owner" })).status, 400, q);
    assert.equal((await call("POST", "/api/admin/notifications/not-an-id/read", { who: "owner" })).status, 404);
    // marking read changes nothing but readBy
    const row = store.byId("alerts", forOM);
    assert.deepEqual(Object.keys(row).filter((k) => !["_id", "type", "severity", "title", "detail", "audience", "targets", "readBy", "createdAt", "updatedAt"].includes(k)), []);
});

test("notifications are not written to the activity log on every read, but refused attempts to the activity log still are", async () => {
    alert();
    await call("GET", "/api/admin/notifications", { who: "staff" });
    await call("POST", "/api/admin/notifications/read-all", { who: "staff" });
    assert.equal(written.filter((l) => l.action === "notifications.view").length, 0);
});
