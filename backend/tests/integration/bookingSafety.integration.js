"use strict";

// Real-database booking safety run (P1). NOT part of `npm test`: it needs a running backend that is connected to a
// SEPARATE TEST database, plus four test turfs. It talks to the backend over HTTP only, with made-up players.
//
//   FYT_BASE_URL=http://127.0.0.1:5011 \
//   FYT_TURFS='{"A":"<id>","INACTIVE":"<id>","NINETY":"<id>","NOHOURS":"<id>"}' \
//   FYT_LEGACY='{"phone":"9000...","id":"<id>","day":"YYYY-MM-DD"}'   (optional: an older booking with no slot key / key)
//   node tests/integration/bookingSafety.integration.js
//
// Turf A: open 06:00-23:00, 60-minute slots. INACTIVE: switched off. NINETY: 06:00-21:00, 90-minute slots.
// NOHOURS: no opening/closing time set (website default window). Every booking it makes is cancelled at the end.
// Exit code 0 only when every check passed. It never prints keys.

const crypto = require("node:crypto");

const BASE = process.env.FYT_BASE_URL;
const TURFS = JSON.parse(process.env.FYT_TURFS || "{}");
const LEGACY = process.env.FYT_LEGACY ? JSON.parse(process.env.FYT_LEGACY) : null;
const STALE = process.env.FYT_STALE ? JSON.parse(process.env.FYT_STALE) : null; // { day, startTime }: a CANCELLED booking that still holds its slot key
if (!BASE || !TURFS.A) { console.error("Set FYT_BASE_URL and FYT_TURFS."); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + detail}`); };
const runId = crypto.randomBytes(3).toString("hex");
const base = 40 + (parseInt(runId, 16) % 250); // a day offset far from earlier runs
const day = (n) => new Date(Date.now() + (base + n) * 86400000).toISOString().slice(0, 10);
const label = (m) => { m = ((m % 1440) + 1440) % 1440; let h = Math.floor(m / 60); const mm = m % 60; const p = h >= 12 ? "PM" : "AM"; h %= 12; if (h === 0) h = 12; return `${h}:${String(mm).padStart(2, "0")} ${p}`; };
let phoneSeq = 0;
const phone = () => `9000${String(parseInt(runId, 16) % 1000).padStart(3, "0")}${String(++phoneSeq).padStart(3, "0")}`; // 10 digits, made up

const created = []; // { id, phone, key } for the clean-up
async function call(method, url, { body, key } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}) };
    if (key) headers["X-Booking-Key"] = key;
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const newKey = () => crypto.randomBytes(32).toString("hex");
async function book(over = {}, { key, track = true } = {}) {
    const startTime = over.startTime ?? "6:00 PM";
    const start = (() => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(startTime)); return m ? ((Number(m[1]) % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(m[2]) : null; })();
    const p = over.contact ? over.contact.phone : phone();
    const body = { turf: TURFS.A, bookingDate: day(0), startTime, endTime: start === null ? "7:00 PM" : label(start + 60), players: 10, contact: { name: "P1 Test", phone: p, email: "" }, paymentMethod: "Venue", paymentPlan: "full", ...over };
    const k = key === undefined ? newKey() : key;
    const r = await call("POST", "/api/bookings", { body, key: k || undefined });
    if (track && r.status === 201) created.push({ id: r.json.booking._id, phone: body.contact.phone, key: k });
    r.phone = body.contact.phone; r.key = k;
    return r;
}
const count = (rs, code) => rs.filter((r) => r.status === code).length;

(async () => {
    const A = TURFS.A;
    console.log(`Run ${runId}: base day ${day(0)} (turf ids are not printed)`);

    // 1. One normal booking, like the website sends it
    const one = await book({ bookingDate: day(0), startTime: "6:00 PM" });
    check("1  normal booking is created (201) with the usual reply", one.status === 201 && one.json.message === "Booking created successfully" && one.json.booking && !one.text.includes("slotKey") && !one.text.includes("bookingKeyHash"), one.status + one.text.slice(0, 120));
    check("1b reply stores the slot in canonical form", one.json.booking && one.json.booking.startTime === "6:00 PM" && one.json.booking.endTime === "7:00 PM" && String(one.json.booking.bookingDate).startsWith(`${day(0)}T00:00:00`), JSON.stringify(one.json.booking || {}).slice(0, 160));

    // 2. Same slot again
    const dup = await book({ bookingDate: day(0), startTime: "6:00 PM" });
    check("2  second booking of the same slot is refused (409, original message)", dup.status === 409 && dup.json.message === "This slot was just booked by someone else. Please pick another time.", dup.status + dup.text.slice(0, 120));

    // 3. Race: 25 simultaneous requests for one slot
    const race1 = await Promise.all(Array.from({ length: 25 }, () => book({ bookingDate: day(1), startTime: "7:00 PM" })));
    check("3  25 simultaneous requests for one slot: exactly one booking (201), 24 refused (409)", count(race1, 201) === 1 && count(race1, 409) === 24, race1.map((r) => r.status).join());

    // 4. Race: same slot written in different ways at the same instant
    const variants = [{ startTime: "8:00 PM" }, { startTime: "08:00 PM" }, { startTime: "8:00PM" }, { startTime: "20:00" }, { startTime: "8:00 pm" },
        { startTime: "8:00 PM", bookingDate: `${day(2)}T10:00:00.000Z` }, { startTime: "8:00 PM", bookingDate: `${day(2)}T23:30:00Z` }, { startTime: "20:00", bookingDate: `${day(2)}T05:00:00+05:30` }];
    const race2 = await Promise.all(variants.map((v) => book({ bookingDate: day(2), ...v })));
    check("4  8 simultaneous spellings / times-of-day of one slot: exactly one booking", count(race2, 201) === 1 && count(race2, 409) === 7, race2.map((r) => r.status).join());

    // 5. Race: different slots at once
    const slotTimes = ["6:00 AM", "7:00 AM", "8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM"];
    const race3 = await Promise.all(slotTimes.flatMap((t) => Array.from({ length: 5 }, () => book({ bookingDate: day(3), startTime: t }).then((r) => [t, r.status]))));
    const perSlotOk = slotTimes.every((t) => { const c = race3.filter(([tt]) => tt === t).map(([, s]) => s); return c.filter((s) => s === 201).length === 1 && c.filter((s) => s === 409).length === 4; });
    check("5  6 slots x 5 simultaneous requests: exactly one winner per slot", perSlotOk, JSON.stringify(race3));

    // 6. Time-of-day / spelling tricks, one after another
    const t1 = await book({ bookingDate: `${day(4)}T10:00:00.000Z`, startTime: "6:00 PM" });
    const t2 = await book({ bookingDate: day(4), startTime: "6:00 PM" });
    const t3 = await book({ bookingDate: day(4), startTime: "18:00" });
    const t4 = await book({ bookingDate: `${day(4)}T23:59:00Z`, startTime: "06:00 pm" });
    check("6  date-with-time, then plain date, 24-hour and lower-case spellings all hit the same slot", t1.status === 201 && [t2, t3, t4].every((r) => r.status === 409), [t1, t2, t3, t4].map((r) => r.status).join());
    const slots = await call("GET", `/api/bookings/booked-slots?turf=${A}&date=${encodeURIComponent(day(4) + "T20:00:00Z")}`);
    check("6b booked-slots finds it even when asked with a time of day", slots.status === 200 && slots.json.bookedSlots.includes("6:00 PM"), slots.text.slice(0, 120));

    // 7. Validation
    const bad = async (name, over, expect = 400) => { const r = await book(over, { track: false }); check(`7  ${name} -> ${expect}`, r.status === expect, r.status + " " + r.text.slice(0, 100)); return r; };
    await bad("yesterday", { bookingDate: new Date(Date.now() - 86400000).toISOString().slice(0, 10) });
    await bad("last year", { bookingDate: "2020-01-01" });
    await bad("impossible date 2027-02-30", { bookingDate: "2027-02-30" });
    await bad("date written as words", { bookingDate: "next friday" });
    await bad("date far in the future", { bookingDate: "2090-01-01" });
    await bad("start time 25:00", { bookingDate: day(5), startTime: "25:00" });
    await bad("start time 6:75 PM", { bookingDate: day(5), startTime: "6:75 PM" });
    await bad("start time not a time", { bookingDate: day(5), startTime: "evening" });
    await bad("end time not a time", { bookingDate: day(5), endTime: "banana" });
    await bad("off the slot grid (6:30 PM)", { bookingDate: day(5), startTime: "6:30 PM" });
    await bad("before opening (5:00 AM)", { bookingDate: day(5), startTime: "5:00 AM" });
    await bad("after closing (11:00 PM)", { bookingDate: day(5), startTime: "11:00 PM" });
    await bad("midnight (12:00 AM)", { bookingDate: day(5), startTime: "12:00 AM" });
    for (const p of ["12345", "5000000000", "abcdefghij", "", "90000000112"]) await bad(`phone "${p}"`, { bookingDate: day(5), contact: { name: "P1 Test", phone: p, email: "" } });
    await bad("teammate with a bad phone", { bookingDate: day(5), players: 3, paymentPlan: "split", splitMembers: [{ name: "A", phone: "123" }, { name: "B", phone: "9000000013" }] });
    const off = await book({ turf: TURFS.INACTIVE, bookingDate: day(5) }, { track: false });
    check("7  switched-off turf -> 409 turfUnavailable", off.status === 409 && off.json.turfUnavailable === true, off.status + off.text.slice(0, 100));
    await bad("unknown turf id", { turf: "e".repeat(24), bookingDate: day(5) }, 404);
    await bad("malformed turf id", { turf: "nope", bookingDate: day(5) }, 404);
    const stray = await call("GET", `/api/bookings/booked-slots?turf=${A}&date=${day(5)}`);
    check("7b none of the refused requests left a booking behind", stray.status === 200 && stray.json.bookedSlots.length === 0, JSON.stringify(stray.json.bookedSlots));
    const okLast = await book({ bookingDate: day(5), startTime: "10:00 PM" });
    check("7c the last slot of the day (10:00 PM) is bookable", okLast.status === 201, okLast.status + okLast.text.slice(0, 100));
    const stretched = await book({ bookingDate: day(5), startTime: "6:00 AM", endTime: "11:00 PM" });
    check("7d a caller cannot stretch the slot: end time is worked out by the server", stretched.status === 201 && stretched.json.booking.endTime === "7:00 AM", stretched.status + JSON.stringify(stretched.json.booking && stretched.json.booking.endTime));

    // 8. Other hours
    if (TURFS.NINETY) {
        const n1 = await book({ turf: TURFS.NINETY, bookingDate: day(6), startTime: "7:30 AM" });
        const n2 = await book({ turf: TURFS.NINETY, bookingDate: day(6), startTime: "8:00 AM" }, { track: false });
        const n3 = await book({ turf: TURFS.NINETY, bookingDate: day(6), startTime: "9:00 AM" });
        check("8  90-minute turf: grid 6:00, 7:30, 9:00 ...; 8:00 is refused; 7:30 ends 9:00", n1.status === 201 && n1.json.booking.endTime === "9:00 AM" && n2.status === 400 && n3.status === 201, [n1.status, n2.status, n3.status].join());
        const n4 = await book({ turf: TURFS.NINETY, bookingDate: day(6), startTime: "9:00 PM" }, { track: false });
        check("8b 90-minute turf: slot ending after 9:00 PM closing is refused", n4.status === 400, String(n4.status));
    }
    if (TURFS.NOHOURS) {
        const h1 = await book({ turf: TURFS.NOHOURS, bookingDate: day(6), startTime: "6:00 AM" });
        const h2 = await book({ turf: TURFS.NOHOURS, bookingDate: day(6), startTime: "11:00 PM" }, { track: false });
        check("8c turf with no hours uses the website's 6 AM - 11 PM window", h1.status === 201 && h2.status === 400, [h1.status, h2.status].join());
    }

    // 9. Cancel then rebook
    const c1 = await book({ bookingDate: day(7), startTime: "6:00 PM" });
    const c1dup = await book({ bookingDate: day(7), startTime: "6:00 PM" }, { track: false });
    const cancel = await call("PUT", `/api/bookings/${c1.json.booking._id}/cancel-mine`, { body: { phone: c1.phone }, key: c1.key });
    const cancelTwice = await call("PUT", `/api/bookings/${c1.json.booking._id}/cancel-mine`, { body: { phone: c1.phone }, key: c1.key });
    check("9  cancel by the player works once, a second cancel is refused", c1.status === 201 && c1dup.status === 409 && cancel.status === 200 && cancelTwice.status === 400, [c1.status, c1dup.status, cancel.status, cancelTwice.status].join());
    const freed = await call("GET", `/api/bookings/booked-slots?turf=${A}&date=${day(7)}`);
    check("9b the cancelled slot is listed as free again", freed.status === 200 && !freed.json.bookedSlots.includes("6:00 PM"), JSON.stringify(freed.json.bookedSlots));
    const rebook = await Promise.all(Array.from({ length: 10 }, () => book({ bookingDate: day(7), startTime: "6:00 PM" })));
    check("9c cancel, then 10 simultaneous rebook attempts: exactly one wins", count(rebook, 201) === 1 && count(rebook, 409) === 9, rebook.map((r) => r.status).join());
    const winner = rebook.find((r) => r.status === 201);
    const again = await book({ bookingDate: day(7), startTime: "6:00 PM" }, { track: false });
    check("9d and the new booking is protected as well", again.status === 409, String(again.status));
    // same player rebooks their own cancelled slot
    const own = phone(); const k = newKey();
    const o1 = await book({ bookingDate: day(8), startTime: "6:00 PM", contact: { name: "P1 Test", phone: own, email: "" } }, { key: k });
    await call("PUT", `/api/bookings/${o1.json.booking._id}/cancel-mine`, { body: { phone: own }, key: k });
    const o2 = await book({ bookingDate: day(8), startTime: "6:00 PM", contact: { name: "P1 Test", phone: own, email: "" } }, { key: k });
    check("9e the same player can rebook their own cancelled slot", o1.status === 201 && o2.status === 201, [o1.status, o2.status].join());

    // 10. Booking-key protection preserved
    const keyed = await book({ bookingDate: day(9), startTime: "6:00 PM" });
    const noKeyLook = await call("GET", `/api/bookings/mine?phone=${keyed.phone}`);
    const keyLook = await call("GET", `/api/bookings/mine?phone=${keyed.phone}`, { key: keyed.key });
    const noKeyCancel = await call("PUT", `/api/bookings/${keyed.json.booking._id}/cancel-mine`, { body: { phone: keyed.phone } });
    check("10 booking made with a key: invisible and uncancellable without it, visible with it", keyed.status === 201 && (noKeyLook.json.bookings || []).length === 0 && (keyLook.json.bookings || []).length === 1 && noKeyCancel.status === 404, [noKeyLook.status, (noKeyLook.json.bookings || []).length, (keyLook.json.bookings || []).length, noKeyCancel.status].join());
    check("10b look-up answers show neither the key fingerprint nor the slot key", !keyLook.text.includes("bookingKeyHash") && !keyLook.text.includes("slotKey"), "leak");

    // 11. Older bookings (no slot key, no booking key) keep working
    if (LEGACY) {
        const look = await call("GET", `/api/bookings/mine?phone=${LEGACY.phone}`);
        const found = (look.json.bookings || []).some((b) => String(b._id) === LEGACY.id);
        check("11 an older booking (no key) is still found by phone number alone", look.status === 200 && found, look.status + " found=" + found);
        const clash = await book({ bookingDate: LEGACY.day, startTime: LEGACY.startTime || "6:00 PM", turf: LEGACY.turf || A }, { track: false });
        check("11b a new booking cannot take the slot of an older booking", clash.status === 409, String(clash.status));
        const del = await call("PUT", `/api/bookings/${LEGACY.id}/cancel-mine`, { body: { phone: LEGACY.phone } });
        check("11c the older booking can still be cancelled with the phone number alone", del.status === 200, del.status + del.text.slice(0, 100));
        const after = await book({ bookingDate: LEGACY.day, startTime: LEGACY.startTime || "6:00 PM", turf: LEGACY.turf || A });
        check("11d once cancelled, its slot can be booked", after.status === 201, String(after.status));
    }

    // 12. A cancelled booking that still holds its slot key (cancelled by something that did not release it)
    if (STALE) {
        const s1 = await book({ bookingDate: STALE.day, startTime: STALE.startTime });
        const s2 = await book({ bookingDate: STALE.day, startTime: STALE.startTime }, { track: false });
        check("12 a stale key held by a cancelled booking does not block the slot; the new booking is protected", s1.status === 201 && s2.status === 409, [s1.status, s2.status].join());
    }

    // Clean-up: cancel everything this run created (nothing is deleted)
    let cancelled = 0;
    for (const b of created) {
        const r = await call("PUT", `/api/bookings/${b.id}/cancel-mine`, { body: { phone: b.phone }, key: b.key });
        if (r.status === 200) cancelled++;
    }
    console.log(`clean-up: cancelled ${cancelled} of ${created.length} bookings made by this run`);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("RUN FAILED:", e && e.message); process.exit(3); });
