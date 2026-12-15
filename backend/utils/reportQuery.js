"use strict";

// Small shared helpers for the admin REPORTS and EXPORTS (P4 Step 6): reading a date range and filters from the query string
// safely. Everything here is plain: a bad value is refused with a clear message, never guessed at, and typed text is never
// used as a pattern.

const mongoose = require("mongoose");

const DAY = 86400000;
const OFFSET = "+05:30";             // Coimbatore
const IST_SHIFT = 5.5 * 3600000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;

const isId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v) && mongoose.Types.ObjectId.isValid(v);
const oid = (v) => new mongoose.Types.ObjectId(v);

// "2031-02-03" -> midnight of that day in Coimbatore, or null when it is not a real calendar date.
function dayStart(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const d = new Date(`${text}T00:00:00${OFFSET}`);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getTime() + IST_SHIFT).toISOString().slice(0, 10) === text ? d : null;
}

// The Coimbatore calendar day of a moment, as "YYYY-MM-DD".
const istDay = (date) => new Date(new Date(date).getTime() + IST_SHIFT).toISOString().slice(0, 10);

// A booking's day is stored as midnight UTC of its Coimbatore date.
const bookingDay = (text) => new Date(`${text}T00:00:00.000Z`);

function stringsOnly(q, keys) {
    return keys.every((k) => q[k] === undefined || typeof q[k] === "string");
}

const todayText = () => istDay(new Date());
const addDays = (text, n) => istDay(new Date(dayStart(text).getTime() + n * DAY));

// Reads ?from=&to=&turf= . Both days are inclusive. With neither, the last DEFAULT_RANGE_DAYS days up to today are used
// (defaultRange:false keeps "no range" for exports of everything).
//   ok:true  -> { from, to (day texts), startAt, endAt (moments in Coimbatore: [startAt, endAt) ), bookingFrom, bookingToExcl (booking-day dates), turf }
function parseScope(q, { defaultRange = true } = {}) {
    const bad = (message) => ({ ok: false, message });
    if (!stringsOnly(q, ["from", "to", "turf"])) return bad("Invalid search.");
    let from = q.from || null;
    let to = q.to || null;
    if (from && !dayStart(from)) return bad("from must be a date like 2031-02-03.");
    if (to && !dayStart(to)) return bad("to must be a date like 2031-02-03.");
    if (!from && !to && defaultRange) { to = todayText(); from = addDays(to, -(DEFAULT_RANGE_DAYS - 1)); }
    else if (from && !to && defaultRange) { to = addDays(from, DEFAULT_RANGE_DAYS - 1); }
    else if (!from && to && defaultRange) { from = addDays(to, -(DEFAULT_RANGE_DAYS - 1)); }
    if (from && to) {
        if (dayStart(to) < dayStart(from)) return bad("to must not be before from.");
        if ((dayStart(to) - dayStart(from)) / DAY + 1 > MAX_RANGE_DAYS) return bad(`The date range can be at most ${MAX_RANGE_DAYS} days.`);
    }
    let turf;
    if (q.turf) { if (!isId(q.turf)) return bad("Invalid turf id."); turf = q.turf; }
    return {
        ok: true,
        from, to, turf,
        startAt: from ? dayStart(from) : null,
        endAt: to ? new Date(dayStart(to).getTime() + DAY) : null,
        bookingFrom: from ? bookingDay(from) : null,
        bookingToExcl: to ? new Date(bookingDay(to).getTime() + DAY) : null
    };
}

// A Mongo range on one field from a scope: { $gte, $lt } or undefined.
function rangeOn(scope, kind) {
    const lo = kind === "booking" ? scope.bookingFrom : scope.startAt;
    const hi = kind === "booking" ? scope.bookingToExcl : scope.endAt;
    if (!lo && !hi) return undefined;
    const out = {};
    if (lo) out.$gte = lo;
    if (hi) out.$lt = hi;
    return out;
}

module.exports = { DAY, MAX_RANGE_DAYS, DEFAULT_RANGE_DAYS, isId, oid, dayStart, istDay, bookingDay, stringsOnly, todayText, addDays, parseScope, rangeOn };
