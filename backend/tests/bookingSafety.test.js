"use strict";

// P1: booking safety. Rule tests, then the REAL create / availability / booked-slots / self-cancel routes over HTTP with
// the database replaced by an in-memory stand-in that behaves like MongoDB's unique "one active booking per slot"
// index. The stand-in waits between the first clash check and the insert, so simultaneous requests really do overlap.
// No MongoDB, made-up phone numbers only. (The real-database run is tests/integration/bookingSafety.integration.js.)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

const V = require("../utils/bookingValidation");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const User = require("../models/User");
const AddonBooking = require("../models/AddonBooking");
const ownerNotify = require("../utils/ownerNotify");
ownerNotify.notifyOwner = async () => {}; // nobody to notify in a test

const KEY_A = "a".repeat(64);
const PHONE = "9000000011";

// ---------- helpers ----------
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const NOW = Date.parse("2026-12-15T10:00:00Z");

// ---------- rule tests (no HTTP) ----------
test("parseDay: real calendar days only; a time of day is dropped", () => {
    assert.equal(V.parseDay("2026-12-20").iso, "2026-12-20");
    assert.equal(V.parseDay("2026-12-20").date.toISOString(), "2026-12-20T00:00:00.000Z");
    assert.equal(V.parseDay("2026-12-20T10:00:00.000Z").date.toISOString(), "2026-12-20T00:00:00.000Z");
    assert.equal(V.parseDay("2026-12-20T23:59:59+05:30").iso, "2026-12-20");
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "20-12-2026", "tomorrow", "", "2026-12", "1999-01-01", 20261220, null, undefined, {}, ["2026-12-20"]]) {
        assert.equal(V.parseDay(bad), null, String(bad));
    }
});

test("parseClock / toLabel: every spelling of a time is the same slot, impossible times are refused", () => {
    for (const same of ["6:00 PM", "06:00 PM", "6:00PM", "6:00 pm", " 6:00 PM ", "18:00"]) assert.equal(V.parseClock(same), 18 * 60, same);
    assert.equal(V.parseClock("12:00 AM"), 0);
    assert.equal(V.parseClock("12:30 PM"), 12 * 60 + 30);
    for (const bad of ["25:00", "24:00", "6:75 PM", "13:00 PM", "0:30 AM", "abc", "", "6", "6:0 PM", "18:00:00", null, undefined, 18, {}]) {
        assert.equal(V.parseClock(bad), null, String(bad));
    }
    assert.equal(V.toLabel(18 * 60), "6:00 PM");
    assert.equal(V.toLabel(0), "12:00 AM");
    assert.equal(V.toLabel(12 * 60), "12:00 PM");
    assert.equal(V.toLabel(1440), "12:00 AM");
    assert.equal(V.toLabel(6 * 60 + 5), "6:05 AM");
});

test("turfWindow follows the website: defaults 06:00-23:00 / 60 minutes, midnight closing counts", () => {
    assert.deepEqual(V.turfWindow({}), { open: 360, close: 1380, duration: 60 });
    assert.deepEqual(V.turfWindow(null), { open: 360, close: 1380, duration: 60 });
    assert.deepEqual(V.turfWindow({ openingTime: "05:30", closingTime: "22:30", slotDurationMinutes: 90 }), { open: 330, close: 1350, duration: 90 });
    assert.deepEqual(V.turfWindow({ openingTime: "06:00", closingTime: "00:00" }), { open: 360, close: 1440, duration: 60 });
    assert.deepEqual(V.turfWindow({ openingTime: "10:00", closingTime: "09:00" }), { open: 600, close: 660, duration: 60 }); // website guard
    assert.equal(V.turfWindow({ slotDurationMinutes: 5 }).duration, 60);
});

const turf = (extra = {}) => ({ _id: "c".repeat(24), status: "Active", available: true, openingTime: "06:00", closingTime: "23:00", slotDurationMinutes: 60, ...extra });
const ask = (body, extra, opts = {}) => V.validateSlotRequest(turf(extra), { bookingDate: day(3), startTime: "6:00 PM", endTime: "7:00 PM", ...body }, { now: NOW, env: {}, ...opts });
const futureDay = (n) => new Date(NOW + n * 86400000).toISOString().slice(0, 10);

test("validateSlotRequest: a good slot is accepted and written in canonical form", () => {
    const r = V.validateSlotRequest(turf(), { bookingDate: futureDay(3), startTime: "06:00 pm", endTime: "whatever 7" .replace("whatever 7", "7:00 PM") }, { now: NOW, env: {} });
    assert.equal(r.ok, true);
    assert.equal(r.startLabel, "6:00 PM");
    assert.equal(r.endLabel, "7:00 PM");
    assert.equal(r.slotKey, `${"c".repeat(24)}|${futureDay(3)}|1080`);
    assert.equal(r.day.toISOString(), `${futureDay(3)}T00:00:00.000Z`);
});

test("validateSlotRequest: refuses bad dates, times, hours, past and far-future slots, and switched-off turfs", () => {
    const at = (b, t, o) => V.validateSlotRequest(turf(t), { bookingDate: futureDay(3), startTime: "6:00 PM", endTime: "7:00 PM", ...b }, { now: NOW, env: {}, ...o });
    assert.equal(at({ bookingDate: "2026-02-30" }).status, 400);
    assert.equal(at({ startTime: "25:00" }).status, 400);
    assert.equal(at({ endTime: "banana" }).status, 400);
    assert.equal(at({ startTime: "6:30 PM" }).status, 400, "off the slot grid");
    assert.equal(at({ startTime: "5:00 AM" }).status, 400, "before opening");
    assert.equal(at({ startTime: "11:00 PM" }).status, 400, "ends after closing");
    assert.equal(at({ startTime: "10:00 PM" }).ok, true, "last slot of the day");
    assert.equal(at({ bookingDate: futureDay(-1) }).status, 400, "yesterday");
    assert.equal(at({ bookingDate: futureDay(0), startTime: "7:00 AM" }).status, 400, "today but already started"); // NOW is 15:30 IST
    assert.equal(at({ bookingDate: futureDay(0), startTime: "9:00 PM" }).ok, true, "later today");
    assert.equal(at({ bookingDate: futureDay(400) }).status, 400, "beyond the booking window");
    assert.equal(at({ bookingDate: futureDay(400) }, {}, { env: { BOOKING_MAX_DAYS_AHEAD: "500" } }).ok, true);
    assert.equal(at({}, { status: "Inactive" }).status, 409);
    assert.equal(at({}, { available: false }).turfUnavailable, true);
    assert.equal(at({ endTime: "" }).ok, true, "end time is worked out by the server");
    assert.equal(at({ endTime: "9:00 PM" }).endLabel, "7:00 PM", "a caller cannot stretch the slot");
    assert.equal(at({ startTime: "6:30 PM" }, { openingTime: "06:30", slotDurationMinutes: 60 }).ok, true, "grid follows the opening time");
    assert.equal(at({ startTime: "7:30 PM" }, { openingTime: "06:30", closingTime: "00:00" }).ok, true);
    assert.equal(at({ startTime: "11:00 PM" }, { closingTime: "00:00" }).ok, true, "midnight closing allows the last hour");
    assert.equal(at({ startTime: "6:00 PM" }, { openingTime: null, closingTime: null }).ok, true, "no hours: website default window");
});

test("bookingOverlaps: compares minutes, whatever form the stored times use", () => {
    const six = { startTime: "6:00 PM", endTime: "7:00 PM" };
    assert.equal(V.bookingOverlaps(six, 1080, 1140), true);
    assert.equal(V.bookingOverlaps(six, 1140, 1200), false, "back to back is fine");
    assert.equal(V.bookingOverlaps(six, 1020, 1080), false);
    assert.equal(V.bookingOverlaps({ startTime: "18:00", endTime: "19:00" }, 1080, 1140), true);
    assert.equal(V.bookingOverlaps({ startTime: "17:30", endTime: "18:30" }, 1080, 1140), true, "half-overlap");
    assert.equal(V.bookingOverlaps({ startTime: "6:00 PM" }, 1080, 1140), true, "no end time: one slot from its start");
    assert.equal(V.bookingOverlaps({ startTime: "garbage" }, 1080, 1140), false);
});

test("validPhone: Indian mobile numbers only", () => {
    assert.equal(V.validPhone("9000000011"), "9000000011");
    assert.equal(V.validPhone("+91 90000 00011"), "9000000011");
    assert.equal(V.validPhone("919000000011"), "9000000011");
    for (const bad of ["12345", "5000000000", "abcdefghij", "", "90000000112", null, undefined]) assert.equal(V.validPhone(bad), null, String(bad));
});

// ---------- in-memory stand-in for the Booking collection (with the unique slot index) ----------
const rows = new Map();
let seq = 1;
let enforceUnique = true;
const newId = () => (seq++).toString(16).padStart(24, "0");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INTERNAL = { transform: false, depopulate: true, virtuals: false, getters: false, flattenObjectIds: false };

function matches(doc, filter) {
    return Object.entries(filter).every(([k, v]) => {
        if (k === "$and") return v.every((f) => matches(doc, f));
        if (k === "$or") return v.some((f) => matches(doc, f));
        const actual = doc[k];
        if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof mongooseId)) {
            if ("$in" in v) return v.$in.includes(actual);
            if ("$exists" in v) return (actual !== undefined) === v.$exists;
            if ("$ne" in v) return actual !== v.$ne;
            if ("$gte" in v || "$lt" in v) {
                const t = new Date(actual).getTime();
                return ("$gte" in v ? t >= v.$gte.getTime() : true) && ("$lt" in v ? t < v.$lt.getTime() : true);
            }
        }
        return String(actual) === String(v);
    });
}
const mongooseId = require("mongoose").Types.ObjectId;

function asDoc(row) {
    const doc = Booking.hydrate({ ...row });
    doc.populate = async () => doc;
    doc.save = async () => {
        const stored = doc.toObject(INTERNAL);
        if (stored.slotKey === undefined) delete stored.slotKey;
        rows.set(String(doc._id), stored);
        return doc;
    };
    return doc;
}
Booking.find = (filter) => {
    const q = {
        select() { return q; }, populate() { return q; }, sort() { return q; },
        then(resolve, reject) {
            return sleep(15) // the gap in which a simultaneous request can pass the same check
                .then(() => [...rows.values()].filter((r) => matches(r, filter)).map((r) => ({ ...r, toObject: () => ({ ...r }) })))
                .then(resolve, reject);
        }
    };
    return q;
};
Booking.findById = (id) => {
    const q = { select() { return q; }, then(resolve, reject) { const r = rows.get(String(id)); return Promise.resolve(r ? asDoc(r) : null).then(resolve, reject); } };
    return q;
};
Booking.create = async (fields) => {
    const doc = new Booking(fields);
    const err = doc.validateSync();
    if (err) throw err;
    await sleep(5);
    const stored = doc.toObject(INTERNAL);
    if (stored.slotKey === undefined) delete stored.slotKey;
    // The database index: one active booking per slot key, checked and inserted in one step.
    if (enforceUnique && stored.slotKey && [...rows.values()].some((r) => r.slotKey === stored.slotKey)) {
        throw Object.assign(new Error("E11000 duplicate key error collection: bookings index: unique_active_slot dup key"), { code: 11000, keyPattern: { slotKey: 1 } });
    }
    rows.set(String(stored._id), stored);
    return asDoc(stored);
};
Booking.findOne = (filter) => {
    const q = { select() { return q; }, then(resolve, reject) { const r = [...rows.values()].find((x) => matches(x, filter)); return Promise.resolve(r ? { ...r } : null).then(resolve, reject); } };
    return q;
};
Booking.updateOne = async (filter, update) => {
    const r = [...rows.values()].find((x) => matches(x, filter));
    if (r && update.$unset) for (const k of Object.keys(update.$unset)) delete r[k];
    return { modifiedCount: r ? 1 : 0 };
};
Booking.deleteOne = async ({ _id }) => { rows.delete(String(_id)); return { deletedCount: 1 }; };
AddonBooking.find = () => ({ lean: async () => [], select: async () => [] });
AddonBooking.updateMany = async () => ({ modifiedCount: 0 });
require("../models/PaymentOrder").updateMany = async () => ({ modifiedCount: 0 }); // the cancel path closes open Razorpay orders
require("../utils/onlinePayments").expireHolds = async () => 0; // no real database here
AddonBooking.deleteMany = async () => ({ deletedCount: 0 });
User.findOne = async () => null;
User.findById = async () => null;

const TURF_ID = "c".repeat(24);
const OTHER_TURF_ID = "d".repeat(24);
const turfs = new Map();
Turf.findById = (id) => {
    const q = { select() { return q; }, then(resolve, reject) { return Promise.resolve(turfs.get(String(id)) || null).then(resolve, reject); } };
    return q;
};
const baseTurf = (id, extra = {}) => ({
    _id: id, name: "Test Turf", pricePerHour: 800, openingTime: "06:00", closingTime: "23:00", slotDurationMinutes: 60,
    status: "Active", available: true, contactNumber: "", floodlightChargePerHour: null, ...extra
});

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
beforeEach(() => {
    rows.clear();
    enforceUnique = true;
    turfs.clear();
    turfs.set(TURF_ID, baseTurf(TURF_ID));
    turfs.set(OTHER_TURF_ID, baseTurf(OTHER_TURF_ID, { name: "Other Turf" }));
    process.env.RATE_LIMITS_DISABLED = "";
});

let phoneSeq = 0;
const nextPhone = () => `90000${String(20000 + ++phoneSeq)}`;
async function call(method, url, { body, key } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}) };
    if (key) headers["X-Booking-Key"] = key;
    const res = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
// Like the website: the end time sent is the label one hour after the start (the server works out the real one).
const payload = (over = {}) => {
    const startTime = over.startTime ?? "6:00 PM";
    const start = V.parseClock(typeof startTime === "string" ? startTime : "");
    return {
        turf: TURF_ID, bookingDate: day(5), startTime, endTime: start === null ? "7:00 PM" : V.toLabel(start + 60), players: 10,
        contact: { name: "Test Player", phone: nextPhone(), email: "" }, paymentMethod: "Venue", paymentPlan: "full", ...over
    };
};
const book = (over, key) => call("POST", "/api/bookings", { body: payload(over), key });
const active = () => [...rows.values()].filter((r) => r.status !== "Cancelled");

test("create: a normal website booking works; the reply has the same shape and no slot key", async () => {
    const r = await book();
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.json).sort(), ["addons", "booking", "message"]);
    assert.equal(r.json.message, "Booking created successfully");
    assert.equal(r.json.booking.startTime, "6:00 PM");
    assert.equal(r.json.booking.endTime, "7:00 PM");
    assert.ok(!r.text.includes("slotKey") && !r.text.includes("bookingKeyHash"));
    const stored = [...rows.values()][0];
    assert.equal(stored.bookingDate.toISOString(), `${day(5)}T00:00:00.000Z`);
    assert.equal(stored.slotKey, `${TURF_ID}|${day(5)}|1080`);
});

test("create: the same turf, day and time cannot be booked twice (409, same message as before)", async () => {
    assert.equal((await book()).status, 201);
    const second = await book();
    assert.equal(second.status, 409);
    assert.equal(second.json.message, "This slot was just booked by someone else. Please pick another time.");
    assert.equal(active().length, 1);
});

test("create: different turf, different day or back-to-back slot are all fine", async () => {
    assert.equal((await book()).status, 201);
    assert.equal((await book({ turf: OTHER_TURF_ID })).status, 201);
    assert.equal((await book({ bookingDate: day(6) })).status, 201);
    assert.equal((await book({ startTime: "7:00 PM", endTime: "8:00 PM" })).status, 201);
    assert.equal((await book({ startTime: "5:00 PM", endTime: "6:00 PM" })).status, 201);
    assert.equal(active().length, 5);
});

test("race: 15 simultaneous requests for one slot -> exactly one booking, the rest 409", async () => {
    const results = await Promise.all(Array.from({ length: 15 }, () => book()));
    const codes = results.map((r) => r.status).sort();
    assert.equal(codes.filter((c) => c === 201).length, 1, codes.join());
    assert.equal(codes.filter((c) => c === 409).length, 14, codes.join());
    assert.equal(active().length, 1);
});

test("race: simultaneous requests for different slots all succeed; only same-slot ones collide", async () => {
    const times = ["6:00 AM", "7:00 AM", "8:00 AM", "9:00 AM", "10:00 AM"];
    const reqs = [];
    for (const t of times) for (let i = 0; i < 4; i++) reqs.push(book({ startTime: t }).then((r) => [t, r.status]));
    const out = await Promise.all(reqs);
    for (const t of times) {
        const c = out.filter(([tt]) => tt === t).map(([, s]) => s).sort();
        assert.deepEqual(c, [201, 409, 409, 409], t);
    }
    assert.equal(active().length, 5);
});

test("race: the first check alone is not enough; the unique slot index is what stops simultaneous requests", async () => {
    enforceUnique = false; // the same stand-in without the database index
    const results = await Promise.all(Array.from({ length: 6 }, () => book()));
    assert.ok(results.filter((r) => r.status === 201).length > 1, "without the index the race window is real, which is why the index exists");
});

test("race: 8 simultaneous requests arriving as different spellings of one slot and with a time of day -> one booking", async () => {
    const variants = [
        { startTime: "6:00 PM" }, { startTime: "06:00 PM" }, { startTime: "6:00PM" }, { startTime: "18:00" },
        { startTime: "6:00 pm" }, { bookingDate: `${day(5)}T10:00:00.000Z` }, { bookingDate: `${day(5)}T23:30:00Z` }, { bookingDate: `${day(5)}T00:00:00.000Z` }
    ];
    const results = await Promise.all(variants.map((v) => book(v)));
    assert.equal(results.filter((r) => r.status === 201).length, 1, results.map((r) => r.status).join());
    assert.equal(active().length, 1);
    assert.equal([...rows.values()][0].bookingDate.toISOString(), `${day(5)}T00:00:00.000Z`);
});

test("time-of-day and spelling tricks cannot dodge a clash, in either order", async () => {
    assert.equal((await book({ bookingDate: `${day(5)}T10:00:00.000Z` })).status, 201);
    assert.equal((await book()).status, 409, "plain date after a date-with-time");
    assert.equal((await book({ startTime: "06:00 PM" })).status, 409);
    assert.equal((await book({ startTime: "18:00" })).status, 409);
    assert.equal((await book({ bookingDate: `${day(5)}T23:59:00Z` })).status, 409);
    assert.equal(active().length, 1);
    const stored = [...rows.values()][0];
    assert.equal(stored.bookingDate.toISOString(), `${day(5)}T00:00:00.000Z`, "always stored at midnight");
    assert.equal(stored.startTime, "6:00 PM", "always stored in one form");
});

test("an older booking saved in another form, or a half-overlapping one, still blocks the slot", async () => {
    const old = (extra) => {
        const row = { _id: newId(), turf: TURF_ID, bookingDate: new Date(`${day(5)}T00:00:00.000Z`), status: "Confirmed", contactPhone: "9000000099", ...extra };
        rows.set(row._id, row);
    };
    old({ startTime: "18:00", endTime: "19:00" }); // no slot key, 24-hour form
    assert.equal((await book()).status, 409);
    old({ startTime: "9:30 AM", endTime: "10:30 AM", bookingDate: new Date(`${day(5)}T08:15:00.000Z`) }); // odd time of day, off-grid
    assert.equal((await book({ startTime: "9:00 AM" })).status, 409);
    assert.equal((await book({ startTime: "10:00 AM" })).status, 409);
    assert.equal((await book({ startTime: "11:00 AM" })).status, 201);
});

test("past, impossible and far-future dates are refused", async () => {
    const cases = [
        [day(-1), "yesterday"], [day(-400), "long ago"], [day(900), "far future"], ["2026-02-30", "not a day"],
        ["20-12-2026", "wrong format"], ["tomorrow", "words"], [12345, "number"], [{ a: 1 }, "object"], [["2026-12-20"], "array"]
    ];
    for (const [bookingDate, label] of cases) {
        const r = await book({ bookingDate });
        assert.equal(r.status, 400, label);
        assert.ok(r.json.message, label);
    }
    assert.equal(rows.size, 0);
});

test("a slot that already started today is refused, a later one is accepted", async () => {
    // Work out an IST hour that has certainly started / has not started yet, from the real clock.
    const istMinutes = Math.floor((Date.now() + 330 * 60000) / 60000) % 1440;
    const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const hourStart = Math.floor(istMinutes / 60) * 60;
    if (hourStart >= 6 * 60 && hourStart < 22 * 60) {
        assert.equal((await book({ bookingDate: istToday, startTime: V.toLabel(hourStart) })).status, 400, "this hour already started");
        assert.equal((await book({ bookingDate: istToday, startTime: V.toLabel(hourStart + 60) })).status, 201, "next hour is still ahead");
    }
});

test("invalid or impossible times are refused", async () => {
    for (const startTime of ["25:00", "6:75 PM", "13:00 PM", "abc", "6", "6:30 PM", "5:00 AM", "11:00 PM", "12:00 AM", 1800, { a: 1 }]) {
        const r = await book({ startTime });
        assert.equal(r.status, 400, String(JSON.stringify(startTime)));
    }
    assert.equal((await book({ endTime: "banana" })).status, 400);
    assert.equal(rows.size, 0);
    assert.equal((await book({ startTime: "10:00 PM", endTime: "11:00 PM" })).status, 201, "the last slot of the day is bookable");
});

test("the end time comes from the turf's slot length, not from the caller", async () => {
    const r = await book({ endTime: "11:00 PM" });
    assert.equal(r.status, 201);
    assert.equal(r.json.booking.endTime, "7:00 PM");
    turfs.set(TURF_ID, baseTurf(TURF_ID, { slotDurationMinutes: 90, openingTime: "06:00", closingTime: "21:00" }));
    const ninety = await book({ bookingDate: day(6), startTime: "7:30 AM" });
    assert.equal(ninety.json.booking.endTime, "9:00 AM");
    assert.equal((await book({ bookingDate: day(6), startTime: "8:00 AM" })).status, 400, "off the 90-minute grid");
    assert.equal((await book({ bookingDate: day(6), startTime: "9:00 AM" })).status, 201, "back to back with the 7:30-9:00 booking");
});

test("opening hours: turf hours decide what can be booked; no hours means the website's 6 AM to 11 PM", async () => {
    turfs.set(TURF_ID, baseTurf(TURF_ID, { openingTime: "08:00", closingTime: "20:00" }));
    assert.equal((await book({ startTime: "7:00 AM" })).status, 400);
    assert.equal((await book({ startTime: "8:00 AM" })).status, 201);
    assert.equal((await book({ startTime: "7:00 PM" })).status, 201);
    assert.equal((await book({ startTime: "8:00 PM" })).status, 400);
    turfs.set(TURF_ID, baseTurf(TURF_ID, { openingTime: null, closingTime: null }));
    assert.equal((await book({ startTime: "6:00 AM" })).status, 201);
    assert.equal((await book({ startTime: "10:00 PM" })).status, 201);
    assert.equal((await book({ startTime: "11:00 PM" })).status, 400);
    turfs.set(TURF_ID, baseTurf(TURF_ID, { closingTime: "00:00" }));
    assert.equal((await book({ startTime: "11:00 PM", bookingDate: day(7) })).status, 201, "midnight closing");
});

test("turf availability: switched-off, unknown and malformed turfs are refused", async () => {
    turfs.set(TURF_ID, baseTurf(TURF_ID, { status: "Inactive" }));
    const off = await book();
    assert.equal(off.status, 409);
    assert.equal(off.json.turfUnavailable, true);
    turfs.set(TURF_ID, baseTurf(TURF_ID, { available: false }));
    assert.equal((await book()).status, 409);
    assert.equal((await book({ turf: "e".repeat(24) })).status, 404);
    assert.equal((await book({ turf: "not-an-id" })).status, 404);
    assert.equal((await book({ turf: { $ne: 1 } })).status, 404);
    turfs.set(TURF_ID, baseTurf(TURF_ID, { pricePerHour: 0 }));
    assert.equal((await book()).json.pricingUnavailable, true, "existing message kept");
    assert.equal(rows.size, 0);
});

test("phone numbers: invalid ones are refused, valid spellings are stored as 10 digits", async () => {
    for (const phone of ["12345", "5000000000", "abcdefghij", "", "90000000112", "+91 12345 67890", null, 9000000011.5]) {
        const r = await book({ contact: { name: "T", phone, email: "" } });
        assert.equal(r.status, 400, String(phone));
    }
    assert.equal((await book({ contact: { name: "", phone: "9000000011" } })).status, 400);
    assert.equal((await book({ contact: { name: "x".repeat(81), phone: "9000000011" } })).status, 400);
    assert.equal(rows.size, 0);
    const good = await book({ contact: { name: "T", phone: "+91 90000 00011", email: "" } });
    assert.equal(good.status, 201);
    assert.equal(good.json.booking.contactPhone, "9000000011");
});

test("split payments: every teammate needs a valid phone number too", async () => {
    const split = (members) => book({ players: 3, paymentPlan: "split", splitMembers: members });
    assert.equal((await split([{ name: "A", phone: "12345" }, { name: "B", phone: "9000000013" }])).status, 400);
    assert.equal(rows.size, 0);
    assert.equal((await split([{ name: "A", phone: "9000000012" }, { name: "B", phone: "9000000013" }])).status, 201);
});

test("cancel then rebook: a cancelled slot is free again, and a second cancel is refused", async () => {
    const phone = "9000000031";
    const first = await book({ contact: { name: "P", phone, email: "" } });
    assert.equal(first.status, 201);
    const id = first.json.booking._id;
    assert.equal((await book()).status, 409, "taken while active");

    const cancel = await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone } });
    assert.equal(cancel.status, 200);
    assert.equal(rows.get(id).status, "Cancelled");
    assert.equal("slotKey" in rows.get(id), false, "the slot key is released");
    assert.equal((await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone } })).status, 400, "already cancelled");

    const slots = await call("GET", `/api/bookings/booked-slots?turf=${TURF_ID}&date=${day(5)}`);
    assert.deepEqual(slots.json.bookedSlots, [], "no longer listed as taken");

    const again = await book();
    assert.equal(again.status, 201, "someone else can book the freed slot");
    assert.equal((await book()).status, 409, "and it is protected again");
    assert.equal(active().length, 1);
    assert.equal(rows.size, 2, "the cancelled booking is kept");
});

test("cancel then 6 simultaneous rebook attempts -> exactly one wins", async () => {
    const phone = "9000000032";
    const id = (await book({ contact: { name: "P", phone, email: "" } })).json.booking._id;
    await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone } });
    const results = await Promise.all(Array.from({ length: 6 }, () => book()));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(active().length, 1);
});

test("the same player can rebook their own cancelled slot", async () => {
    const phone = "9000000033";
    const mine = { contact: { name: "P", phone, email: "" } };
    const id = (await book(mine)).json.booking._id;
    await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone } });
    assert.equal((await book(mine)).status, 201);
});

test("booking-key protection is preserved on bookings made through the new rules", async () => {
    const phone = "9000000041";
    const keyed = await book({ contact: { name: "P", phone, email: "" } }, KEY_A);
    assert.equal(keyed.status, 201);
    assert.ok(!keyed.text.includes(KEY_A));
    const id = keyed.json.booking._id;
    assert.equal((await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone } })).status, 404, "phone alone cannot cancel it");
    assert.equal(rows.get(id).status, "Confirmed");
    assert.equal((await call("PUT", `/api/bookings/${id}/cancel-mine`, { body: { phone }, key: KEY_A })).status, 200);
    assert.equal("slotKey" in rows.get(id), false);
    assert.equal((await book()).status, 201);
});

test("booked-slots: lists taken slots in the website's form and validates its input", async () => {
    await book({ startTime: "6:00 PM" });
    await book({ startTime: "8:00 PM" });
    const ok = await call("GET", `/api/bookings/booked-slots?turf=${TURF_ID}&date=${day(5)}`);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.bookedSlots.sort(), ["6:00 PM", "8:00 PM"]);
    assert.ok(Array.isArray(ok.json.bookings));
    // asking with a time of day gives the same day, not a shifted window
    const shifted = await call("GET", `/api/bookings/booked-slots?turf=${TURF_ID}&date=${encodeURIComponent(day(5) + "T23:00:00Z")}`);
    assert.deepEqual(shifted.json.bookedSlots.sort(), ["6:00 PM", "8:00 PM"]);
    assert.equal((await call("GET", `/api/bookings/booked-slots?turf=${TURF_ID}&date=nonsense`)).status, 400);
    assert.equal((await call("GET", `/api/bookings/booked-slots?turf=nope&date=${day(5)}`)).status, 400);
    assert.equal((await call("GET", `/api/bookings/booked-slots?date=${day(5)}`)).status, 400);
    // an older, half-overlapping booking greys out every slot it touches
    rows.set("f".repeat(24), { _id: "f".repeat(24), turf: TURF_ID, bookingDate: new Date(`${day(5)}T00:00:00.000Z`), startTime: "10:30", endTime: "11:30", status: "Confirmed" });
    const legacy = await call("GET", `/api/bookings/booked-slots?turf=${TURF_ID}&date=${day(5)}`);
    for (const label of ["10:30 AM", "10:00 AM", "11:00 AM"]) assert.ok(legacy.json.bookedSlots.includes(label), label);
});

test("availability answers agree with the booking rules", async () => {
    const q = (extra = "") => `/api/bookings/availability?turf=${TURF_ID}&bookingDate=${day(5)}&startTime=${encodeURIComponent("6:00 PM")}&endTime=${encodeURIComponent("7:00 PM")}${extra}`;
    assert.equal((await call("GET", q())).json.available, true);
    await book();
    assert.equal((await call("GET", q())).json.available, false);
    const withTime = `/api/bookings/availability?turf=${TURF_ID}&bookingDate=${encodeURIComponent(day(5) + "T12:00:00Z")}&startTime=${encodeURIComponent("18:00")}&endTime=x`;
    assert.equal((await call("GET", withTime)).json.available, false, "time of day and 24-hour form do not dodge it");
    assert.equal((await call("GET", `/api/bookings/availability?turf=${TURF_ID}&bookingDate=bad&startTime=6&endTime=7`)).status, 400);
    assert.equal((await call("GET", `/api/bookings/availability?turf=${TURF_ID}&bookingDate=${day(5)}`)).status, 400, "existing 'required' rule kept");
});

test("a cancelled booking that still holds its slot key (cancelled by something else) does not block the slot", async () => {
    const staleId = newId();
    rows.set(staleId, { _id: staleId, turf: TURF_ID, bookingDate: new Date(`${day(5)}T00:00:00.000Z`), startTime: "6:00 PM", endTime: "7:00 PM", status: "Cancelled", slotKey: `${TURF_ID}|${day(5)}|1080`, contactPhone: "9000000077" });
    const r = await book();
    assert.equal(r.status, 201, "the stale key is cleared and the slot is booked");
    assert.equal("slotKey" in rows.get(staleId), false);
    assert.equal(active().length, 1);
    assert.equal((await book()).status, 409, "and the new booking is protected");
});

test("a LIVE booking's slot key is never cleared, even under 12 simultaneous requests", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => book()));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(active().length, 1);
    assert.equal([...rows.values()].filter((r) => typeof r.slotKey === "string").length, 1);
});

test("a failed attempt (conflict) leaves no booking, no slot key and no stray rows", async () => {
    await book();
    const before = rows.size;
    for (let i = 0; i < 5; i++) assert.equal((await book()).status, 409);
    assert.equal(rows.size, before);
});

// ---------- model + wiring ----------
test("model: the unique partial index exists under the name the test database uses, and slotKey never leaves in JSON", () => {
    const idx = Booking.schema.indexes().find(([, opts]) => opts && opts.name === "unique_active_slot");
    assert.ok(idx, "unique_active_slot is declared");
    assert.deepEqual(idx[0], { slotKey: 1 });
    assert.equal(idx[1].unique, true);
    assert.deepEqual(idx[1].partialFilterExpression, { slotKey: { $type: "string" } });
    const doc = new Booking({ slotKey: "x|y|1" });
    assert.equal(doc.slotKey, "x|y|1");
    assert.equal("slotKey" in doc.toJSON(), false);
    assert.equal("slotKey" in doc.toObject(), false);
    assert.equal(doc.toObject(require("mongoose/lib/options").internalToObjectOptions).slotKey, "x|y|1", "saving keeps it");
});

test("wiring: cancelling releases the slot key, creating holds it", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "routes", "bookingRoutes.js"), "utf8");
    assert.match(source, /booking\.slotKey = undefined/);
    assert.match(source, /slotKey: slot\.slotKey/);
    assert.match(source, /isSlotTaken\(createErr\)/);
    assert.doesNotMatch(source, /new Date\(bookingDate\)/);
});

// ---------- P4 step 3: a blocked player cannot make a NEW booking; existing bookings are never touched ----------
test("blocked player: a new booking is refused (403 PLAYER_BLOCKED) and nothing is created; the earlier booking stays exactly as it was; other numbers are unaffected", async () => {
    const playerBlock = require("../utils/playerBlock");
    const who = nextPhone();
    const before = await book({ contact: { name: "Test Player", phone: who, email: "" }, startTime: "6:00 PM", endTime: "7:00 PM" });
    assert.equal(before.status, 201);
    const stored = JSON.stringify([...rows.values()]);
    const previous = playerBlock.setLookup(async (phone) => phone === who);
    try {
        const refused = await book({ contact: { name: "Test Player", phone: "+91 " + who, email: "" }, startTime: "8:00 PM", endTime: "9:00 PM" });
        assert.equal(refused.status, 403);
        assert.equal(refused.json.code, "PLAYER_BLOCKED");
        assert.match(refused.json.message, /new bookings/);
        assert.equal(active().length, 1, "no second booking was created");
        assert.equal(JSON.stringify([...rows.values()]), stored, "the existing booking is unchanged");
        assert.equal((await book({ startTime: "9:00 PM", endTime: "10:00 PM" })).status, 201, "someone else can still book");
    } finally {
        playerBlock.setLookup(previous);
    }
    assert.equal((await book({ contact: { name: "Test Player", phone: who, email: "" }, startTime: "8:00 PM", endTime: "9:00 PM" })).status, 201, "after unblocking the same number can book again");
});
