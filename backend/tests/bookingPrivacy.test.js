"use strict";

// P0-C: booking privacy. Tests of the booking-key helper, the Booking model's privacy rule, and the REAL booking
// look-up and self-cancel routes over HTTP, with the Booking collection replaced by an in-memory stand-in.
// No MongoDB, made-up phone numbers and keys only.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

const bookingKey = require("../utils/bookingKey");
const Booking = require("../models/Booking");
const AddonBooking = require("../models/AddonBooking");
const Turf = require("../models/Turf");

const { readBookingKey, hashBookingKey, keyMatches, legacyPhoneAccess, visibleTo, mayAct } = bookingKey;

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const PHONE_1 = "9000000001";
const PHONE_2 = "9000000002";

// ---------- helper ----------
test("readBookingKey: accepts a 64-character hex key, ignores anything else", () => {
    assert.equal(readBookingKey({ headers: { "x-booking-key": KEY_A } }), KEY_A);
    assert.equal(readBookingKey({ headers: { "x-booking-key": KEY_A.toUpperCase() } }), KEY_A);
    assert.equal(readBookingKey({ headers: { "x-booking-key": ` ${KEY_A} ` } }), KEY_A);
    assert.equal(readBookingKey({ headers: { "x-booking-key": [KEY_B, KEY_A] } }), KEY_B);
    for (const bad of ["", "short", "g".repeat(64), KEY_A + "0", { a: 1 }, undefined, null]) {
        assert.equal(readBookingKey({ headers: { "x-booking-key": bad } }), "");
    }
    assert.equal(readBookingKey({ headers: {} }), "");
    assert.equal(readBookingKey({}), "");
});

test("hashBookingKey / keyMatches: only the same key matches; no key or no fingerprint never matches", () => {
    const h = hashBookingKey(KEY_A);
    assert.match(h, /^[a-f0-9]{64}$/);
    assert.notEqual(h, KEY_A);
    assert.equal(hashBookingKey(KEY_A), h);
    assert.equal(keyMatches(h, KEY_A), true);
    assert.equal(keyMatches(h, KEY_B), false);
    assert.equal(keyMatches(h, ""), false);
    assert.equal(keyMatches("", KEY_A), false);
    assert.equal(keyMatches(undefined, KEY_A), false);
    assert.equal(keyMatches("short", KEY_A), false);
});

test("legacyPhoneAccess is on unless BOOKING_LEGACY_PHONE_ACCESS=false", () => {
    assert.equal(legacyPhoneAccess({}), true);
    assert.equal(legacyPhoneAccess({ BOOKING_LEGACY_PHONE_ACCESS: "true" }), true);
    assert.equal(legacyPhoneAccess({ BOOKING_LEGACY_PHONE_ACCESS: "" }), true);
    assert.equal(legacyPhoneAccess({ BOOKING_LEGACY_PHONE_ACCESS: " FALSE " }), false);
});

test("visibleTo / mayAct follow the compatibility rules", () => {
    const contact = { contactPhone: PHONE_1 };
    assert.equal(visibleTo(contact, "", { BOOKING_LEGACY_PHONE_ACCESS: "false" }), null);
    const noKey = visibleTo(contact, "", {});
    assert.equal(noKey.$and[1].$or.length, 1); // only keyless bookings
    const withKey = visibleTo(contact, KEY_A, {});
    assert.equal(withKey.$and[1].$or.length, 2); // this key's bookings + keyless bookings
    assert.ok(JSON.stringify(withKey).includes(hashBookingKey(KEY_A)));
    assert.ok(!JSON.stringify(withKey).includes(KEY_A)); // the key itself is never put in a query

    const keyed = { bookingKeyHash: hashBookingKey(KEY_A) };
    assert.equal(mayAct(keyed, KEY_A, {}), true);
    assert.equal(mayAct(keyed, KEY_B, {}), false);
    assert.equal(mayAct(keyed, "", {}), false);
    assert.equal(mayAct({}, "", {}), true); // old booking, phone number alone, as before
    assert.equal(mayAct({ bookingKeyHash: "" }, "", {}), true);
    assert.equal(mayAct({}, KEY_A, { BOOKING_LEGACY_PHONE_ACCESS: "false" }), false);
    assert.equal(mayAct(keyed, KEY_A, { BOOKING_LEGACY_PHONE_ACCESS: "false" }), true);
});

// ---------- model ----------
test("Booking model: the fingerprint is not loaded by default and never leaves in JSON", () => {
    assert.equal(Booking.schema.path("bookingKeyHash").options.select, false);
    const doc = new Booking({ bookingKeyHash: hashBookingKey(KEY_A), contactPhone: PHONE_1 });
    assert.equal(doc.bookingKeyHash, hashBookingKey(KEY_A)); // the server can still read it when it asked for it
    assert.equal("bookingKeyHash" in doc.toJSON(), false);
    assert.equal("bookingKeyHash" in doc.toObject(), false);
    assert.equal(JSON.stringify(doc).includes(hashBookingKey(KEY_A)), false);
    assert.equal(JSON.stringify({ ...doc.toObject() }).includes("bookingKeyHash"), false);
});

test("Booking model: saving still stores the fingerprint (Mongoose skips the JSON transform when it saves)", () => {
    // The privacy rule above hides the fingerprint from API answers only. If a Mongoose upgrade ever applied that
    // transform when saving, new bookings would be stored without it and silently lose their protection.
    const { internalToObjectOptions } = require("mongoose/lib/options");
    assert.equal(internalToObjectOptions.transform, false);
    const doc = new Booking({ bookingKeyHash: hashBookingKey(KEY_A) });
    assert.equal(doc.toObject(internalToObjectOptions).bookingKeyHash, hashBookingKey(KEY_A));
});

// ---------- in-memory stand-in for the Booking collection ----------
const rows = new Map();
const FUTURE = new Date("2099-06-15T00:00:00.000Z");
let seq = 1;
const newId = () => (seq++).toString(16).padStart(24, "0");

function matches(doc, filter) {
    return Object.entries(filter).every(([k, v]) => {
        if (k === "$and") return v.every((f) => matches(doc, f));
        if (k === "$or") return v.some((f) => matches(doc, f));
        const actual = doc[k];
        if (v && typeof v === "object" && !(v instanceof Date)) {
            if ("$in" in v) return v.$in.includes(actual);
            if ("$exists" in v) return (actual !== undefined) === v.$exists;
            if ("$ne" in v) return actual !== v.$ne;
        }
        return actual === v;
    });
}
// What a stored booking looks like when the route reads it.
function present(row, withHash) {
    const copy = { ...row };
    if (!withHash) delete copy.bookingKeyHash; // select: false
    Object.defineProperty(copy, "toObject", { enumerable: false, value: () => { const { bookingKeyHash, ...rest } = copy; return rest; } });
    // A real Mongoose document drops the fingerprint when it becomes JSON (see the model test above).
    Object.defineProperty(copy, "toJSON", { enumerable: false, value: () => { const { bookingKeyHash, ...rest } = copy; return rest; } });
    Object.defineProperty(copy, "save", {
        enumerable: false,
        value: async () => { rows.get(String(copy._id)).status = copy.status; return copy; }
    });
    return copy;
}
Booking.find = (filter) => {
    const q = {
        populate() { return q; },
        sort() { return q; },
        then(resolve, reject) {
            return Promise.resolve([...rows.values()].filter((r) => matches(r, filter)).map((r) => present(r, false))).then(resolve, reject);
        }
    };
    return q;
};
Booking.findById = (id) => {
    let withHash = false;
    const q = {
        select(fields) { if (/\+bookingKeyHash/.test(String(fields))) withHash = true; return q; },
        then(resolve, reject) {
            const r = rows.get(String(id));
            return Promise.resolve(r ? present(r, withHash) : null).then(resolve, reject);
        }
    };
    return q;
};
AddonBooking.find = () => ({ lean: async () => [] });
AddonBooking.updateMany = async () => ({ modifiedCount: 0 });
require("../models/PaymentOrder").updateMany = async () => ({ modifiedCount: 0 }); // the cancel path closes open Razorpay orders
require("../utils/onlinePayments").expireHolds = async () => 0; // no real database here
Turf.findById = async () => null; // no venue record: nobody to notify

const addBooking = (extra) => {
    const row = {
        _id: newId(), turf: null, bookingDate: FUTURE, startTime: "6:00 PM", endTime: "7:00 PM",
        totalAmount: 1000, status: "Confirmed", paymentPlan: "full", splitMembers: [], couponCode: "",
        contactName: "Test Player", contactPhone: PHONE_1, contactEmail: "player1@example.test", ...extra
    };
    rows.set(row._id, row);
    return row;
};

// ---------- real routes over HTTP ----------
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

async function call(method, url, { body, key, forwardedFor } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}) };
    if (key !== undefined) headers["X-Booking-Key"] = key;
    if (forwardedFor) headers["X-Forwarded-For"] = forwardedFor;
    const res = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const ids = (r) => (r.json.bookings || []).map((b) => String(b._id)).sort();

function seed() {
    rows.clear();
    const legacy = addBooking({ contactPhone: PHONE_1, contactEmail: "player1@example.test" });                       // made before keys existed
    const keyedA = addBooking({ contactPhone: PHONE_1, contactEmail: "player1@example.test", bookingKeyHash: hashBookingKey(KEY_A) });
    const keyedB = addBooking({ contactPhone: PHONE_2, contactEmail: "player2@example.test", bookingKeyHash: hashBookingKey(KEY_B) });
    return { legacy, keyedA, keyedB };
}

test("look-up: an old booking is still found by phone number alone (old website, old app)", async () => {
    const { legacy } = seed();
    const r = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`);
    assert.equal(r.status, 200);
    assert.deepEqual(ids(r), [legacy._id]);
    assert.equal(r.json.bookings[0].canCancel, true);
    assert.ok(r.json.bookings[0].payment); // reply shape unchanged
    assert.equal(r.json.cancelWindowHours, 2);
});

test("look-up: a booking made with a key is hidden from a caller without that key", async () => {
    const { legacy, keyedA } = seed();
    for (const key of [undefined, "", "not-a-key", KEY_B]) {
        const r = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`, { key });
        assert.equal(r.status, 200, `key=${key}`);
        assert.deepEqual(ids(r), [legacy._id], `key=${key}`);
        assert.ok(!ids(r).includes(keyedA._id));
    }
});

test("look-up: the holder of the key sees the keyed booking plus the old ones", async () => {
    const { legacy, keyedA } = seed();
    const r = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`, { key: KEY_A });
    assert.deepEqual(ids(r), [legacy._id, keyedA._id].sort());
});

test("look-up: the right key does not open someone else's phone number or e-mail", async () => {
    const { keyedB } = seed();
    const byPhone = await call("GET", `/api/bookings/mine?phone=${PHONE_2}`, { key: KEY_A });
    assert.deepEqual(ids(byPhone), []);
    const byEmail = await call("GET", `/api/bookings/mine?email=player2@example.test`, { key: KEY_A });
    assert.deepEqual(ids(byEmail), []);
    const owner = await call("GET", `/api/bookings/mine?email=player2@example.test`, { key: KEY_B });
    assert.deepEqual(ids(owner), [keyedB._id]);
    // knowing a phone number with a +91 prefix changes nothing
    const prefixed = await call("GET", `/api/bookings/mine?phone=${encodeURIComponent("+91" + PHONE_2)}`);
    assert.deepEqual(ids(prefixed), []);
});

test("look-up answers never contain the key or its fingerprint", async () => {
    seed();
    const r = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`, { key: KEY_A });
    assert.ok(!r.text.includes(hashBookingKey(KEY_A)));
    assert.ok(!r.text.includes(KEY_A));
    assert.ok(!r.text.includes("bookingKeyHash"));
});

test("look-up with nothing to search for still answers an empty list", async () => {
    seed();
    const r = await call("GET", "/api/bookings/mine");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { bookings: [] });
});

test("self-cancel: a booking made with a key cannot be cancelled with the phone number alone", async () => {
    const { keyedA } = seed();
    for (const key of [undefined, "", "junk", KEY_B]) {
        const r = await call("PUT", `/api/bookings/${keyedA._id}/cancel-mine`, { body: { phone: PHONE_1 }, key });
        assert.equal(r.status, 404, `key=${key}`);
        assert.equal(r.json.message, "Booking not found for this mobile number.");
    }
    assert.equal(rows.get(keyedA._id).status, "Confirmed");
});

test("self-cancel: the same refusal for 'not found', 'wrong phone' and 'wrong key' (nothing to probe)", async () => {
    const { keyedA } = seed();
    const missing = await call("PUT", `/api/bookings/${"f".repeat(24)}/cancel-mine`, { body: { phone: PHONE_1 }, key: KEY_A });
    const wrongPhone = await call("PUT", `/api/bookings/${keyedA._id}/cancel-mine`, { body: { phone: PHONE_2 }, key: KEY_A });
    const wrongKey = await call("PUT", `/api/bookings/${keyedA._id}/cancel-mine`, { body: { phone: PHONE_1 }, key: KEY_B });
    for (const r of [missing, wrongPhone, wrongKey]) assert.equal(r.status, 404);
    assert.equal(missing.text, wrongPhone.text);
    assert.equal(missing.text, wrongKey.text);
});

test("self-cancel: the holder of the key can cancel; the answer has no fingerprint", async () => {
    const { keyedA } = seed();
    const r = await call("PUT", `/api/bookings/${keyedA._id}/cancel-mine`, { body: { phone: PHONE_1 }, key: KEY_A });
    assert.equal(r.status, 200);
    assert.equal(r.json.booking.status, "Cancelled");
    assert.equal(rows.get(keyedA._id).status, "Cancelled");
    assert.ok(!r.text.includes("bookingKeyHash"));
    assert.ok(!r.text.includes(hashBookingKey(KEY_A)));
});

test("self-cancel: an old booking is still cancelled with the phone number alone (old clients keep working)", async () => {
    const { legacy } = seed();
    const r = await call("PUT", `/api/bookings/${legacy._id}/cancel-mine`, { body: { phone: PHONE_1 } });
    assert.equal(r.status, 200);
    assert.equal(rows.get(legacy._id).status, "Cancelled");
});

test("self-cancel: existing rules are unchanged (phone required, past slot, already cancelled)", async () => {
    const { legacy } = seed();
    const noPhone = await call("PUT", `/api/bookings/${legacy._id}/cancel-mine`, { body: {} });
    assert.equal(noPhone.status, 400);
    const badId = await call("PUT", `/api/bookings/nope/cancel-mine`, { body: { phone: PHONE_1 } });
    assert.equal(badId.status, 404);
    const past = addBooking({ bookingDate: new Date("2020-01-01T00:00:00.000Z") });
    const rPast = await call("PUT", `/api/bookings/${past._id}/cancel-mine`, { body: { phone: PHONE_1 } });
    assert.equal(rPast.status, 400);
    assert.match(rPast.json.message, /past/);
    const done = addBooking({ status: "Cancelled" });
    const rDone = await call("PUT", `/api/bookings/${done._id}/cancel-mine`, { body: { phone: PHONE_1 } });
    assert.equal(rDone.status, 400);
    assert.match(rDone.json.message, /already cancelled/);
});

test("BOOKING_LEGACY_PHONE_ACCESS=false closes old bookings to phone-only callers, keyed bookings still work", async () => {
    const { legacy, keyedA } = seed();
    process.env.BOOKING_LEGACY_PHONE_ACCESS = "false";
    try {
        const noKey = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`);
        assert.deepEqual(ids(noKey), []);
        const withKey = await call("GET", `/api/bookings/mine?phone=${PHONE_1}`, { key: KEY_A });
        assert.deepEqual(ids(withKey), [keyedA._id]);
        const cancelOld = await call("PUT", `/api/bookings/${legacy._id}/cancel-mine`, { body: { phone: PHONE_1 }, key: KEY_A });
        assert.equal(cancelOld.status, 404);
        assert.equal(rows.get(legacy._id).status, "Confirmed");
        const cancelKeyed = await call("PUT", `/api/bookings/${keyedA._id}/cancel-mine`, { body: { phone: PHONE_1 }, key: KEY_A });
        assert.equal(cancelKeyed.status, 200);
    } finally {
        delete process.env.BOOKING_LEGACY_PHONE_ACCESS;
    }
});

test("limits: look-ups and cancellations are counted per address; an invented address does not help", async () => {
    seed();
    process.env.RATE_LIMIT_BOOKING_LOOKUP_MAX = "2";
    process.env.RATE_LIMIT_BOOKING_CANCEL_MAX = "2";
    try {
        const look = (xff) => call("GET", `/api/bookings/mine?phone=${PHONE_1}`, { forwardedFor: xff });
        assert.equal((await look("10.1.1.1")).status, 200);
        assert.equal((await look("10.1.1.1")).status, 200);
        const blocked = await look("10.1.1.1");
        assert.equal(blocked.status, 429);
        assert.equal(blocked.json.code, "RATE_LIMITED");
        assert.ok(Number(blocked.json.retryAfterSeconds) >= 1);
        // Render adds the real address last; an address the caller makes up in front of it is ignored.
        assert.equal((await look("1.2.3.4, 10.1.1.1")).status, 429);
        // A different visitor is not affected.
        assert.equal((await look("10.9.9.9")).status, 200);

        const cancel = (xff) => call("PUT", `/api/bookings/${"f".repeat(24)}/cancel-mine`, { body: { phone: PHONE_1 }, forwardedFor: xff });
        assert.equal((await cancel("10.5.5.5")).status, 404);
        assert.equal((await cancel("10.5.5.5")).status, 404);
        assert.equal((await cancel("10.5.5.5")).status, 429);
        assert.equal((await cancel("10.6.6.6")).status, 404);
    } finally {
        delete process.env.RATE_LIMIT_BOOKING_LOOKUP_MAX;
        delete process.env.RATE_LIMIT_BOOKING_CANCEL_MAX;
    }
});

// ---------- wiring (so the protection cannot be removed silently) ----------
test("wiring: server allows the X-Booking-Key header for browsers and sockets", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
    assert.equal(source.split('"X-Booking-Key"').length - 1, 2);
});

test("wiring: bookings made through the API store only a fingerprint of the key", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "routes", "bookingRoutes.js"), "utf8");
    assert.match(source, /bookingKeyHash:\s*readBookingKey\(req\)\s*\?\s*hashBookingKey\(readBookingKey\(req\)\)\s*:\s*""/);
    assert.match(source, /router\.get\("\/mine", bookingLookupLimiter/);
    assert.match(source, /router\.put\("\/:id\/cancel-mine", bookingCancelLimiter/);
    assert.match(source, /select\("\+bookingKeyHash"\)/);
    assert.doesNotMatch(source, /console\.log\([^)]*(readBookingKey|x-booking-key)/i);
});

test("wiring: the player website sends its booking key on create, look-up (two calls), cancel and the four online-payment calls", () => {
    const api = fs.readFileSync(path.join(__dirname, "..", "..", "turf", "src", "services", "api.js"), "utf8");
    assert.equal(api.split("bookingHeaders()").length - 1, 8); // create, 2 look-ups, cancel + order, verify, status, payment history
    assert.match(api, /import \{ bookingHeaders \} from "\.\/bookingKey"/);
});
