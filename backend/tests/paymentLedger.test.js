"use strict";

// P2: payments and revenue. Rule tests, then the REAL payment / refund / split / cancel routes over HTTP with the
// database replaced by an in-memory stand-in. The stand-in applies each single-booking update in one step (as MongoDB
// does) and understands the exact filter and update operators the payment code uses, including the "$expr" limits that
// stop overpayment. No MongoDB, made-up phone numbers only. (The real-database run is
// tests/integration/paymentLedger.integration.js.)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret-for-unit-tests";

const L = require("../utils/paymentLedger");
const { paymentSummary } = require("../utils/payments");
const Guard = require("../utils/bookingIndexGuard");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const Admin = require("../models/Admin");
const User = require("../models/User");
const AddonBooking = require("../models/AddonBooking");
const ownerNotify = require("../utils/ownerNotify");
const notices = [];
ownerNotify.notifyOwner = async (kind) => { notices.push(kind); };

const PHONE = "9000000011";
const MATE1 = "9000000022";
const MATE2 = "9000000033";

// ---------- pure rules ----------
test("parseAmount: positive rupees with at most two decimals", () => {
    assert.deepEqual(L.parseAmount(500), { ok: true, value: 500 });
    assert.deepEqual(L.parseAmount("250.50"), { ok: true, value: 250.5 });
    for (const bad of [0, -5, "0", "abc", "", null, undefined, NaN, Infinity, true, {}, [], "1.234", 1e9, "1e9"]) {
        assert.equal(L.parseAmount(bad).ok, false, String(bad));
    }
});

test("parseEntryBody: method list, text limits, requestId shape", () => {
    assert.equal(L.parseEntryBody({ amount: 100 }, { kind: "payment" }).entry.method, "Cash");
    assert.equal(L.parseEntryBody({ amount: 100, method: "Bitcoin" }, { kind: "payment" }).ok, false);
    assert.equal(L.parseEntryBody({ amount: 100, note: "x".repeat(201) }, { kind: "payment" }).ok, false);
    assert.equal(L.parseEntryBody({ amount: 100, reference: { $gt: "" } }, { kind: "payment" }).ok, false, "objects are refused, not stored");
    assert.equal(L.parseEntryBody({ amount: 100, requestId: "has space" }, { kind: "payment" }).ok, false);
    assert.equal(L.parseEntryBody({ amount: 100, requestId: "abc-123_XYZ" }, { kind: "payment" }).ok, true);
    assert.equal(L.parseEntryBody(null, { kind: "payment" }).ok, false);
});

test("paymentSummary: legacy bookings are shown but never counted as verified money", () => {
    const base = { totalAmount: 1000, perPersonAmount: 250, paymentPlan: "full", status: "Confirmed", paymentMethod: "UPI" };
    const paid = paymentSummary(base);
    assert.equal(paid.amountPaid, 0);
    assert.equal(paid.unverifiedPaid, 1000);
    assert.equal(paid.amountPending, 0, "the old 'nothing to collect' is kept so the screens do not show a false debt");
    assert.equal(paid.verified, false);
    assert.equal(paid.paymentStatus, "Unverified");
    const venue = paymentSummary({ ...base, paymentMethod: "Venue" });
    assert.equal(venue.amountPending, 1000);
    assert.equal(venue.mode, "venue");
    assert.equal(paymentSummary({ ...base, status: "Cancelled" }).mode, "cancelled");
});

test("paymentSummary: ledger bookings count only recorded money, net of refunds", () => {
    const b = { totalAmount: 1000, paymentModel: "ledger", status: "Pending", paymentMethod: "UPI", receivedTotal: 0, refundedTotal: 0 };
    assert.equal(paymentSummary(b).amountPaid, 0, "choosing UPI at checkout is not money");
    assert.equal(paymentSummary(b).paymentStatus, "Unpaid");
    assert.equal(paymentSummary({ ...b, receivedTotal: 400 }).paymentStatus, "Partially paid");
    assert.equal(paymentSummary({ ...b, receivedTotal: 1000, status: "Confirmed" }).paymentStatus, "Paid");
    const refunded = paymentSummary({ ...b, receivedTotal: 1000, refundedTotal: 200, status: "Confirmed" });
    assert.equal(refunded.amountPaid, 800);
    assert.equal(refunded.amountPending, 200);
    const cancelled = paymentSummary({ ...b, receivedTotal: 1000, refundedTotal: 300, status: "Cancelled" });
    assert.equal(cancelled.paymentStatus, "Refund due");
    assert.equal(cancelled.refundDue, 700);
    assert.equal(cancelled.amountPending, 0);
    assert.equal(paymentSummary({ ...b, receivedTotal: 1000, refundedTotal: 1000, status: "Cancelled" }).paymentStatus, "Refunded");
    assert.equal(paymentSummary({ ...b, status: "Cancelled" }).paymentStatus, "Cancelled");
});

test("paymentSummary: split bookings report the teammates' progress from the ledger", () => {
    const b = {
        totalAmount: 1000, perPersonAmount: 250, paymentPlan: "split", paymentModel: "ledger", status: "Pending",
        receivedTotal: 500, refundedTotal: 0, splitMembers: [{ phone: MATE1, paid: true }, { phone: MATE2, paid: false }, { phone: "9000000044", paid: false }]
    };
    const s = paymentSummary(b);
    assert.equal(s.mode, "split");
    assert.equal(s.amountPending, 500);
    assert.equal(s.membersPaid, 1);
    assert.equal(s.membersTotal, 3);
    assert.equal(s.share, 250);
});

test("reconcile: the totals must equal the lines", () => {
    const entries = [{ kind: "payment", amount: 600 }, { kind: "payment", amount: 400 }, { kind: "refund", amount: 100 }];
    assert.equal(L.reconcile({ receivedTotal: 1000, refundedTotal: 100 }, entries).consistent, true);
    assert.equal(L.reconcile({ receivedTotal: 900, refundedTotal: 100 }, entries).consistent, false);
    assert.equal(L.reconcile({ receivedTotal: 0, refundedTotal: 0 }, []).consistent, true);
});

// ---------- start-up index guard ----------
function fakeCollection({ indexes = [], clashes = [], failCreate = false, failList = false, failAggregate = false, missing = false } = {}) {
    const calls = { created: [], aggregates: 0, writes: 0 };
    const list = [...indexes];
    return {
        calls,
        async indexes() {
            if (failList) throw new Error("not authorized to execute command { listIndexes } on mongodb+srv://user:secret@host/db");
            if (missing && list.length === 0) throw Object.assign(new Error("ns does not exist"), { code: 26 });
            return [...list];
        },
        aggregate() { calls.aggregates += 1; return { toArray: async () => { if (failAggregate) throw new Error("boom"); return clashes; } }; },
        async createIndex(key, opts) {
            if (failCreate) throw new Error("not authorized to execute command { createIndexes }");
            calls.created.push({ key, opts });
            list.push({ key, name: opts.name, unique: opts.unique, partialFilterExpression: opts.partialFilterExpression });
            return opts.name;
        }
    };
}
const GOOD = { key: { slotKey: 1 }, name: "unique_active_slot", unique: true, partialFilterExpression: { slotKey: { $type: "string" } } };
const quiet = { log() {}, error() {} };

test("index guard: an existing correct index is only checked, nothing is created or changed", async () => {
    const c = fakeCollection({ indexes: [{ key: { _id: 1 }, name: "_id_" }, GOOD] });
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, true);
    assert.equal(r.state, "present");
    assert.equal(c.calls.created.length, 0);
    assert.equal(c.calls.aggregates, 0, "no need to look for conflicts when the index is already there");
});

test("index guard: missing index is created after a clean conflict check, then verified", async () => {
    const c = fakeCollection({ indexes: [{ key: { _id: 1 }, name: "_id_" }] });
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, true);
    assert.equal(r.state, "created");
    assert.equal(c.calls.aggregates, 1, "conflicts are looked for first");
    assert.deepEqual(c.calls.created[0].key, { slotKey: 1 });
    assert.equal(c.calls.created[0].opts.unique, true);
    assert.deepEqual(c.calls.created[0].opts.partialFilterExpression, { slotKey: { $type: "string" } });
    assert.equal(c.calls.created[0].opts.name, "unique_active_slot");
});

test("index guard: a missing collection (fresh database) is fine and the index is created", async () => {
    const c = fakeCollection({ missing: true });
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, true);
    assert.equal(r.state, "created");
});

test("index guard: existing conflicts stop it, nothing is created, nothing is changed", async () => {
    const c = fakeCollection({ clashes: [{ _id: "x|2026-12-20|1080", n: 2 }, { _id: "y|2026-12-21|600", n: 2 }] });
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, false);
    assert.equal(r.state, "conflicts");
    assert.equal(r.conflicts, 2);
    assert.equal(c.calls.created.length, 0);
    assert.match(r.message, /No booking was changed/);
    assert.doesNotMatch(r.message, /x\|2026/, "no booking data in the message");
});

test("index guard: a wrong index on slotKey is reported and left alone", async () => {
    const c = fakeCollection({ indexes: [{ key: { slotKey: 1 }, name: "slotKey_1", unique: false }] });
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, false);
    assert.equal(r.state, "wrong-definition");
    assert.equal(c.calls.created.length, 0);
    const c2 = fakeCollection({ indexes: [{ key: { slotKey: 1 }, name: "unique_active_slot", unique: true }] }); // unique but not partial
    assert.equal((await Guard.ensureSlotIndex(c2)).state, "wrong-definition");
});

test("index guard: failures to read, check or create all fail safely with a clear message and no secrets", async () => {
    for (const [opts, state] of [[{ failList: true }, "cannot-read"], [{ failAggregate: true }, "cannot-check"], [{ failCreate: true }, "create-failed"]]) {
        const r = await Guard.ensureSlotIndex(fakeCollection(opts));
        assert.equal(r.ok, false, state);
        assert.equal(r.state, state);
        assert.ok(r.message.length > 20);
        assert.doesNotMatch(r.message, /secret|mongodb\+srv|user:/i, "connection details are never repeated");
    }
});

test("index guard: creation that cannot be verified afterwards is reported, not trusted", async () => {
    const c = fakeCollection();
    c.createIndex = async () => "unique_active_slot"; // says yes but nothing appears
    const r = await Guard.ensureSlotIndex(c);
    assert.equal(r.ok, false);
    assert.equal(r.state, "not-verified");
});

test("index guard: booking is switched off until the check passes, then switches on by itself", async () => {
    const c = fakeCollection({ failCreate: true });
    const guard = Guard.createBookingIndexGuard({ getCollection: () => c, env: {}, log: quiet, retryMs: 20 });
    assert.equal(guard.isReady(), false, "off before the first check");
    await guard.start();
    assert.equal(guard.isReady(), false);
    assert.equal(guard.status().state, "create-failed");
    // someone creates the index by hand in Atlas
    c.createIndex = async (key, opts) => { c.calls.created.push({ key, opts }); return opts.name; };
    c.indexes = async () => [GOOD];
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(guard.isReady(), true, "booking switched back on without a restart");
    guard.stop();
});

test("index guard: the test-only skip needs BOTH switches, so a stray setting cannot disable it in production", async () => {
    assert.equal(Guard.skippedForTests({ BOOKING_INDEX_GUARD: "off" }), false);
    assert.equal(Guard.skippedForTests({ FYT_TEST_MODE: "1" }), false);
    assert.equal(Guard.skippedForTests({ BOOKING_INDEX_GUARD: "off", FYT_TEST_MODE: "1" }), true);
    assert.equal(Guard.skippedForTests({ BOOKING_INDEX_GUARD: "off", FYT_TEST_MODE: "1", NODE_ENV: "production" }), false, "never on a production host");
    assert.equal(Guard.skippedForTests({ BOOKING_INDEX_GUARD: "off", FYT_TEST_MODE: "1", RENDER: "true" }), false);
});

test("index guard: nothing it does ever writes to bookings (no update/delete is even available to it)", async () => {
    const c = fakeCollection({ clashes: [{ _id: "k", n: 2 }] });
    const names = Object.keys(c).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(c)));
    assert.deepEqual(names.filter((n) => /update|delete|insert|remove|drop/i.test(n)), []);
    await Guard.ensureSlotIndex(c);
    assert.equal(c.calls.writes, 0);
});

test("requireBookingReady: 503 while paused, passes when ready or when there is no guard", () => {
    const run = (guard) => {
        let out = { next: false };
        const res = { set() {}, status(s) { out.status = s; return res; }, json(b) { out.body = b; return res; } };
        Guard.requireBookingReady({ app: { get: () => guard } }, res, () => { out.next = true; });
        return out;
    };
    assert.equal(run(null).next, true);
    assert.equal(run({ isReady: () => true }).next, true);
    const paused = run({ isReady: () => false });
    assert.equal(paused.next, false);
    assert.equal(paused.status, 503);
    assert.equal(paused.body.code, "BOOKING_PAUSED");
});

// ---------- in-memory stand-in for the Booking collection ----------
const rows = new Map();
let seq = 1;
const newId = () => (seq++).toString(16).padStart(24, "0");
const INTERNAL = { transform: false, depopulate: true, virtuals: false, getters: false, flattenObjectIds: false };

// The few "$expr" operators the payment code uses.
function ev(expr, doc) {
    if (typeof expr === "string") return expr.startsWith("$") ? doc[expr.slice(1)] : expr;
    if (typeof expr === "number") return expr;
    const [op, args] = Object.entries(expr)[0];
    const a = Array.isArray(args) ? args.map((x) => ev(x, doc)) : [ev(args, doc)];
    switch (op) {
        case "$lte": return a[0] <= a[1];
        case "$add": return a.reduce((x, y) => x + y, 0);
        case "$subtract": return a[0] - a[1];
        case "$ifNull": return a[0] === undefined || a[0] === null ? a[1] : a[0];
        case "$round": return Math.round(a[0] * 10 ** (a[1] || 0)) / 10 ** (a[1] || 0);
        default: throw new Error("stand-in does not know " + op);
    }
}
function matches(doc, filter) {
    return Object.entries(filter).every(([k, v]) => {
        if (k === "$expr") return ev(v, doc) === true;
        if (k === "payments.requestId") return !(doc.payments || []).some((p) => p.requestId === v.$ne);
        const actual = doc[k];
        if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId)) {
            if ("$ne" in v) return actual !== v.$ne;
            if ("$in" in v) return v.$in.includes(actual);
        }
        return String(actual) === String(v);
    });
}
function asDoc(row) {
    const doc = Booking.hydrate(JSON.parse(JSON.stringify(row)));
    doc.populate = async () => doc;
    doc.save = async () => { rows.set(String(doc._id), doc.toObject(INTERNAL)); return doc; };
    return doc;
}
const settle = () => new Promise((r) => setImmediate(r));
Booking.findById = (id) => {
    const q = { select() { return q; }, then(resolve, reject) { const r = rows.get(String(id)); return settle().then(() => (r ? asDoc(r) : null)).then(resolve, reject); } };
    return q;
};
Booking.updateOne = async (filter, update, options = {}) => {
    await settle(); // other requests may run here, but the find-and-change below is one step
    const row = [...rows.values()].find((x) => matches(x, filter));
    if (!row) return { matchedCount: 0, modifiedCount: 0 };
    for (const [k, v] of Object.entries(update.$set || {})) {
        if (k.includes("$[m].")) {
            const field = k.split("$[m].")[1];
            const af = (options.arrayFilters || [])[0] || {};
            (row.splitMembers || []).forEach((m) => {
                const ok = (af["m.phone"] === undefined || m.phone === af["m.phone"]) && (af["m.paid"] === undefined || !!m.paid === af["m.paid"]) && (af["m.claimedAt"] === undefined || (m.claimedAt || null) === af["m.claimedAt"]);
                if (ok) m[field] = v;
            });
        } else row[k] = v;
    }
    for (const [k, v] of Object.entries(update.$inc || {})) row[k] = (row[k] || 0) + v;
    for (const [k, v] of Object.entries(update.$push || {})) row[k] = [...(row[k] || []), { _id: newId(), ...v }];
    for (const k of Object.keys(update.$unset || {})) delete row[k];
    return { matchedCount: 1, modifiedCount: 1 };
};
Booking.create = async (fields) => { const d = new Booking(fields); const stored = d.toObject(INTERNAL); rows.set(String(stored._id), stored); return asDoc(stored); };
Booking.find = () => ({ select() { return this; }, populate() { return this; }, sort() { return this; }, then(res, rej) { return Promise.resolve([...rows.values()].map(asDoc)).then(res, rej); } });
AddonBooking.find = () => ({ lean: async () => [], select: async () => [] });
AddonBooking.updateMany = async () => ({ modifiedCount: 0 });
require("../models/PaymentOrder").updateMany = async () => ({ modifiedCount: 0 }); // the cancel path closes open Razorpay orders
require("../utils/onlinePayments").expireHolds = async () => 0; // no real database here
User.findOne = async () => null;
User.findById = async () => null;
const TURF_ID = "c".repeat(24);
Turf.findById = () => ({ select() { return this; }, then(res, rej) { return Promise.resolve({ _id: TURF_ID, name: "Test Turf", contactNumber: "" }).then(res, rej); } });
const ADMIN_ID = "a1".repeat(12);
Admin.findById = () => ({ select() { return this; }, lean: async () => ({ _id: ADMIN_ID, email: "admin@example.test", name: "Test Admin", active: true, tokenVersion: 0 }) });
const TOKEN = jwt.sign({ adminId: ADMIN_ID, email: "admin@example.test", tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

const bookingRoutes = require("../routes/bookingRoutes");
let server; let base;
before(async () => {
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use("/api/bookings", bookingRoutes);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));
beforeEach(() => { rows.clear(); notices.length = 0; });

const api = async (method, url, body, { auth = true, headers = {} } = {}) => {
    const res = await fetch(base + url, {
        method,
        headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let json = null; try { json = await res.json(); } catch { /* none */ }
    return { status: res.status, body: json };
};

function seed(extra = {}) {
    const doc = new Booking({
        turf: TURF_ID, bookingDate: new Date("2026-12-20T00:00:00Z"), startTime: "6:00 PM", endTime: "7:00 PM", contactName: "Asha", contactPhone: PHONE,
        players: 4, totalAmount: 1000, perPersonAmount: 250, status: "Pending", paymentMethod: "UPI", paymentPlan: "full",
        paymentModel: "ledger", receivedTotal: 0, refundedTotal: 0, ...extra
    });
    const stored = doc.toObject(INTERNAL);
    rows.set(String(stored._id), stored);
    return String(stored._id);
}
const seedSplit = (extra = {}) => seed({
    paymentPlan: "split", splitPaymentStatus: "Pending", paymentMethod: "UPI",
    splitMembers: [{ name: "Ben", phone: MATE1, paid: false }, { name: "Cy", phone: MATE2, paid: false }, { name: "Di", phone: "9000000044", paid: false }], ...extra
});
const stored = (id) => rows.get(String(id));
const pay = (id, body) => api("POST", `/api/bookings/${id}/payments`, body);

// ---------- normal ----------
test("pay at venue: an admin records the money and the booking shows paid", async () => {
    const id = seed({ paymentMethod: "Venue" });
    const r = await pay(id, { amount: 1000, method: "Cash", reference: "counter", requestId: "req-venue-1" });
    assert.equal(r.status, 201);
    assert.equal(r.body.payment.paymentStatus, "Paid");
    assert.equal(r.body.payment.amountPaid, 1000);
    assert.equal(stored(id).receivedTotal, 1000);
    assert.equal(stored(id).payments.length, 1);
    assert.equal(stored(id).payments[0].recordedBy.email, "admin@example.test", "who recorded it is kept");
    assert.equal(r.body.booking.payments, undefined, "the ledger lines are not part of the booking JSON");
    assert.equal(r.body.booking.bookingKeyHash, undefined);
});

test("part payments add up and the history matches the totals", async () => {
    const id = seed();
    assert.equal((await pay(id, { amount: 300 })).body.payment.paymentStatus, "Partially paid");
    const second = await pay(id, { amount: 700, method: "UPI", reference: "UPI-123" });
    assert.equal(second.body.payment.paymentStatus, "Paid");
    const h = await api("GET", `/api/bookings/${id}/payments`);
    assert.equal(h.status, 200);
    assert.equal(h.body.entries.length, 2);
    assert.equal(h.body.consistent, true);
    assert.equal(h.body.entries[1].recordedBy, "admin@example.test");
    assert.equal(h.body.entries.map((e) => e.amount).reduce((a, b) => a + b), 1000);
});

// ---------- failed ----------
test("failed requests record nothing", async () => {
    const id = seed();
    for (const body of [{}, { amount: 0 }, { amount: -1 }, { amount: "abc" }, { amount: 100, method: "Bitcoin" }, { amount: 100, payerPhone: "123" }]) {
        const r = await pay(id, body);
        assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await pay("not-an-id", { amount: 100 })).status, 404);
    assert.equal((await pay("f".repeat(24), { amount: 100 })).status, 404);
    assert.equal(stored(id).receivedTotal, 0);
    assert.equal((stored(id).payments || []).length, 0);
});

test("only a signed-in admin can record, refund or read payments", async () => {
    const id = seed();
    for (const [m, u, b] of [["POST", `/${id}/payments`, { amount: 100 }], ["POST", `/${id}/refunds`, { amount: 100 }], ["GET", `/${id}/payments`], ["POST", `/${id}/payments/accept-legacy`, {}], ["PUT", `/${id}/split/${MATE1}/paid`, {}]]) {
        assert.equal((await api(m, `/api/bookings${u}`, b, { auth: false })).status, 401, m + u);
    }
    assert.equal(stored(id).receivedTotal, 0);
});

// ---------- excessive and duplicate ----------
test("a payment above the price, or above what is still due, is refused with the maximum allowed", async () => {
    const id = seed();
    const over = await pay(id, { amount: 1000.01 });
    assert.equal(over.status, 409);
    assert.equal(over.body.code, "OVERPAYMENT");
    assert.equal(over.body.maxAllowed, 1000);
    await pay(id, { amount: 800 });
    const over2 = await pay(id, { amount: 300 });
    assert.equal(over2.status, 409);
    assert.equal(over2.body.maxAllowed, 200);
    assert.equal((await pay(id, { amount: 200 })).status, 201);
    const done = await pay(id, { amount: 1 });
    assert.equal(done.status, 409);
    assert.equal(done.body.code, "ALREADY_PAID");
    assert.equal(stored(id).receivedTotal, 1000);
});

test("the same request sent twice (double click, retry) is recorded once", async () => {
    const id = seed();
    const first = await pay(id, { amount: 400, requestId: "dup-req-0001" });
    const again = await pay(id, { amount: 400, requestId: "dup-req-0001" });
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(stored(id).receivedTotal, 400);
    assert.equal(stored(id).payments.length, 1);
});

test("two admins paying the full amount at the same moment: exactly one goes through", async () => {
    const id = seed();
    const results = await Promise.all(Array.from({ length: 8 }, () => pay(id, { amount: 1000 })));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 7);
    assert.equal(stored(id).receivedTotal, 1000);
    assert.equal(stored(id).payments.length, 1);
});

test("many simultaneous part payments never pass the price", async () => {
    const id = seed();
    const results = await Promise.all(Array.from({ length: 12 }, () => pay(id, { amount: 150 })));
    const ok = results.filter((r) => r.status === 201).length;
    assert.equal(ok, 6, "6 x 150 = 900 fits, a 7th (1050) does not");
    assert.equal(stored(id).receivedTotal, 900);
    assert.equal(stored(id).payments.length, 6);
    const h = await api("GET", `/api/bookings/${id}/payments`);
    assert.equal(h.body.consistent, true);
});

test("the same requestId sent at the same moment is still recorded once", async () => {
    const id = seed();
    const results = await Promise.all(Array.from({ length: 6 }, () => pay(id, { amount: 100, requestId: "same-req-0002" })));
    assert.equal(stored(id).payments.length, 1);
    assert.equal(stored(id).receivedTotal, 100);
    assert.ok(results.every((r) => [200, 201].includes(r.status)));
});

// ---------- cancelled and refunds ----------
test("no payment can be recorded on a cancelled booking", async () => {
    const id = seed({ status: "Cancelled" });
    const r = await pay(id, { amount: 100 });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "BOOKING_CANCELLED");
    assert.equal(stored(id).receivedTotal, 0);
});

test("cancelling a paid booking reports the refund due; refunds are recorded one by one and cannot exceed what was received", async () => {
    const id = seed({ status: "Confirmed" });
    await pay(id, { amount: 1000 });
    const cancel = await api("PUT", `/api/bookings/${id}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.refundDue, 1000);
    assert.equal(cancel.body.payment.paymentStatus, "Refund due");
    assert.equal(stored(id).receivedTotal, 1000, "cancelling alone moves no money");

    const tooMuch = await api("POST", `/api/bookings/${id}/refunds`, { amount: 1000.5 });
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.body.code, "OVER_REFUND");
    assert.equal(tooMuch.body.maxAllowed, 1000);

    const part = await api("POST", `/api/bookings/${id}/refunds`, { amount: 600, method: "UPI", requestId: "refund-req-01" });
    assert.equal(part.status, 201);
    assert.equal(part.body.payment.refundDue, 400);
    const dup = await api("POST", `/api/bookings/${id}/refunds`, { amount: 600, method: "UPI", requestId: "refund-req-01" });
    assert.equal(dup.body.duplicate, true);
    assert.equal(stored(id).refundedTotal, 600);

    const last = await api("POST", `/api/bookings/${id}/refunds`, { amount: 400 });
    assert.equal(last.body.payment.paymentStatus, "Refunded");
    const none = await api("POST", `/api/bookings/${id}/refunds`, { amount: 1 });
    assert.equal(none.status, 409);
    assert.equal(stored(id).refundedTotal, 1000);
    const h = await api("GET", `/api/bookings/${id}/payments`);
    assert.equal(h.body.consistent, true);
    assert.deepEqual(h.body.entries.map((e) => e.kind), ["payment", "refund", "refund"]);
});

test("simultaneous refunds cannot refund more than was received", async () => {
    const id = seed({ status: "Cancelled", receivedTotal: 500, payments: [{ kind: "payment", amount: 500, method: "Cash" }] });
    const results = await Promise.all(Array.from({ length: 6 }, () => api("POST", `/api/bookings/${id}/refunds`, { amount: 200 })));
    assert.equal(results.filter((r) => r.status === 201).length, 2);
    assert.equal(stored(id).refundedTotal, 400);
});

test("a cancelled booking never counts as money held for revenue purposes", () => {
    const b = { totalAmount: 1000, paymentModel: "ledger", receivedTotal: 1000, refundedTotal: 0, status: "Cancelled" };
    const s = paymentSummary(b);
    assert.equal(s.amountPending, 0);
    assert.equal(s.refundDue, 1000);
});

// ---------- split payments ----------
test("a teammate saying 'I paid' on the public page is only a claim: no money, no status change", async () => {
    const id = seedSplit();
    const r = await api("POST", `/api/bookings/${id}/split-payments`, { phone: MATE1 }, { auth: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.claimed, true);
    const row = stored(id);
    assert.equal(row.receivedTotal, 0);
    assert.equal(row.status, "Pending");
    assert.equal(row.splitMembers[0].paid, false);
    assert.ok(row.splitMembers[0].claimedAt, "the claim is remembered so the admin can see it");
    assert.equal(paymentSummary(asDoc(row)).amountPaid, 0);
    const h = await api("GET", `/api/bookings/${id}/payments`);
    assert.equal(h.body.claims.length, 1);
    assert.equal(h.body.claims[0].phone, MATE1);
});

test("claims cannot name strangers, cancelled bookings or non-split bookings", async () => {
    const id = seedSplit();
    assert.equal((await api("POST", `/api/bookings/${id}/split-payments`, { phone: "9111111111" }, { auth: false })).status, 404);
    assert.equal((await api("POST", `/api/bookings/${id}/split-payments`, {}, { auth: false })).status, 400);
    assert.equal((await api("POST", `/api/bookings/${seed()}/split-payments`, { phone: MATE1 }, { auth: false })).status, 400);
    assert.equal((await api("POST", `/api/bookings/${seedSplit({ status: "Cancelled" })}/split-payments`, { phone: MATE1 }, { auth: false })).status, 400);
});

test("admin 'Mark paid' for a teammate records the share as money; the booking confirms only when the full price is in", async () => {
    const id = seedSplit();
    const a = await api("PUT", `/api/bookings/${id}/split/${MATE1}/paid`, {});
    assert.equal(a.status, 201);
    assert.equal(stored(id).receivedTotal, 250);
    assert.equal(stored(id).splitMembers[0].paid, true);
    assert.equal(stored(id).status, "Pending");
    assert.equal(stored(id).payments[0].source, "split-share");
    assert.equal(stored(id).payments[0].payerPhone, MATE1);

    const again = await api("PUT", `/api/bookings/${id}/split/${MATE1}/paid`, {});
    assert.equal(again.status, 400, "the same teammate cannot be paid twice");
    assert.equal(stored(id).receivedTotal, 250);

    await api("PUT", `/api/bookings/${id}/split/${MATE2}/paid`, {});
    assert.equal(stored(id).status, "Pending");
    // the organiser's share and the last teammate
    const organiser = await pay(id, { amount: 250, payerPhone: PHONE });
    assert.equal(organiser.status, 201);
    assert.equal(stored(id).status, "Pending", "750 of 1000 received");
    const last = await api("PUT", `/api/bookings/${id}/split/9000000044/paid`, {});
    assert.equal(last.status, 201);
    assert.equal(stored(id).receivedTotal, 1000);
    assert.equal(stored(id).status, "Confirmed");
    assert.equal(stored(id).splitPaymentStatus, "Completed");
    assert.ok(notices.includes("PAYMENT_COMPLETE"));
    assert.equal(paymentSummary(asDoc(stored(id))).paymentStatus, "Paid");
});

test("split: two admins marking the same teammate at once records one share", async () => {
    const id = seedSplit();
    const results = await Promise.all(Array.from({ length: 5 }, () => api("PUT", `/api/bookings/${id}/split/${MATE1}/paid`, {})));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(stored(id).receivedTotal, 250, "the teammate's share is recorded once, not five times");
    assert.equal(stored(id).payments.length, 1);
    assert.equal(stored(id).splitMembers.filter((m) => m.phone === MATE1 && m.paid).length, 1);
});

test("split: a payment by a stranger's phone number is refused", async () => {
    const id = seedSplit();
    assert.equal((await pay(id, { amount: 250, payerPhone: "9222222222" })).status, 400);
    assert.equal(stored(id).receivedTotal, 0);
});

test("split: refunding a teammate's share un-ticks them and drops the booking back from Completed", async () => {
    const id = seedSplit();
    await pay(id, { amount: 250, payerPhone: MATE1 });
    assert.equal(stored(id).splitMembers[0].paid, true);
    const refund = await api("POST", `/api/bookings/${id}/refunds`, { amount: 250, payerPhone: MATE1 });
    assert.equal(refund.status, 201);
    assert.equal(stored(id).splitMembers[0].paid, false);
    assert.equal(stored(id).receivedTotal - stored(id).refundedTotal, 0);
    // the teammate can pay again after a refund
    const again = await api("PUT", `/api/bookings/${id}/split/${MATE1}/paid`, {});
    assert.equal(again.status, 201);
    assert.equal(stored(id).receivedTotal - stored(id).refundedTotal, 250);
    assert.equal(stored(id).splitMembers[0].paid, true);
});

// ---------- older (legacy) bookings ----------
test("old bookings: unverified, can be accepted once, then behave like the rest", async () => {
    const id = seed({ paymentModel: undefined, receivedTotal: undefined, refundedTotal: undefined, status: "Confirmed", paymentMethod: "UPI" });
    const before = paymentSummary(asDoc(stored(id)));
    assert.equal(before.paymentStatus, "Unverified");
    assert.equal(before.amountPaid, 0);
    const r = await api("POST", `/api/bookings/${id}/payments/accept-legacy`, { note: "Checked bank statement" });
    assert.equal(r.status, 201);
    assert.equal(r.body.payment.amountPaid, 1000);
    assert.equal(stored(id).payments[0].source, "legacy-import");
    const twice = await api("POST", `/api/bookings/${id}/payments/accept-legacy`, {});
    assert.equal(twice.status, 409);
    assert.equal(stored(id).receivedTotal, 1000);
    // nothing shown as paid -> nothing to accept
    const venue = seed({ paymentModel: undefined, receivedTotal: undefined, refundedTotal: undefined, paymentMethod: "Venue", status: "Confirmed" });
    assert.equal((await api("POST", `/api/bookings/${venue}/payments/accept-legacy`, {})).body.code, "NOTHING_TO_ACCEPT");
    // a payment recorded on an old venue booking turns it into a ledger booking
    const rec = await pay(venue, { amount: 1000 });
    assert.equal(rec.status, 201);
    assert.equal(stored(venue).paymentModel, "ledger");
    assert.equal(rec.body.payment.verified, true);
});

test("old split bookings keep working: the admin tick marks the teammate without inventing money", async () => {
    const id = seedSplit({ paymentModel: undefined, receivedTotal: undefined, refundedTotal: undefined });
    const r = await api("PUT", `/api/bookings/${id}/split/${MATE1}/paid`, {});
    assert.equal(r.status, 200);
    assert.equal(stored(id).splitMembers[0].paid, true);
    assert.equal(stored(id).receivedTotal, undefined);
});

// ---------- safety status ----------
test("safety-status is admin only", async () => {
    assert.equal((await api("GET", "/api/bookings/safety-status", undefined, { auth: false })).status, 401);
    assert.equal((await api("GET", "/api/bookings/safety-status")).status, 200);
});

// ---------- revenue ----------
test("revenue rule: only recorded money, net of refunds, on bookings that are not cancelled", () => {
    // The same arithmetic the database uses (HELD_EXPR), checked against the rules in plain code.
    const held = (b) => (b.paymentModel === "ledger" ? Math.max(0, (b.receivedTotal || 0) - (b.refundedTotal || 0)) : 0);
    const all = [
        { paymentModel: "ledger", receivedTotal: 1000, refundedTotal: 0, status: "Confirmed", totalAmount: 1000 },
        { paymentModel: "ledger", receivedTotal: 0, refundedTotal: 0, status: "Confirmed", totalAmount: 800 },
        { paymentModel: "ledger", receivedTotal: 400, refundedTotal: 100, status: "Pending", totalAmount: 900 },
        { paymentModel: "ledger", receivedTotal: 600, refundedTotal: 0, status: "Cancelled", totalAmount: 600 },
        { status: "Confirmed", totalAmount: 700, paymentMethod: "UPI" }
    ];
    const revenue = all.filter((b) => b.status !== "Cancelled").reduce((s, b) => s + held(b), 0);
    assert.equal(revenue, 1300);
    assert.equal(L.HELD_EXPR.$cond[0].$eq[1], "ledger");
});
