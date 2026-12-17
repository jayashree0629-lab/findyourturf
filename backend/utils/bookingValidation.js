"use strict";

// Booking safety rules (P1). Pure functions, no database: the routes call these before anything is written.
//
// What they guarantee for a NEW booking:
//   - the date is a real calendar day; any time-of-day sent with it is dropped, so a booking is always stored on
//     the day's UTC midnight and a clash can never be dodged by sending "…T10:00:00Z";
//   - the start time is a real clock time and is written in one canonical form ("6:00 PM"), so "06:00 pm",
//     "6:00PM" and "18:00" are the same slot;
//   - the start time falls on the turf's slot grid inside its opening hours, and the end time is worked out by the
//     server from the turf's slot length (a caller cannot book a longer or shifted slot);
//   - the slot has not started yet and is not absurdly far ahead;
//   - the phone number is a real Indian mobile number.
// The grid, window and defaults are the same ones the player website uses to draw its slots
// (turf/src/services/slots.js), so every slot the website shows is accepted.

const { slotStartMs } = require("./turfPricing");
const { normalisePhone } = require("./phone");

const DEFAULT_OPEN = 6 * 60;   // website fallback when a turf has no opening time
const DEFAULT_CLOSE = 23 * 60; // website fallback when a turf has no closing time
const DEFAULT_STEP = 60;
const MAX_DAYS_AHEAD_DEFAULT = 365;

function maxDaysAhead(env = process.env) {
    const n = Number(env.BOOKING_MAX_DAYS_AHEAD);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : MAX_DAYS_AHEAD_DEFAULT;
}

// "YYYY-MM-DD", optionally followed by a time ("…T10:00:00Z"). Returns { date: UTC midnight, iso } or null.
function parseDay(input) {
    if (typeof input !== "string") return null;
    const m = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (year < 2000 || year > 2200) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return { date, iso: `${m[1]}-${m[2]}-${m[3]}` };
}

// "6:00 PM", "06:00 pm", "6:00PM" or 24-hour "18:00" -> minutes since midnight, or null when it is not a real time.
function parseClock(input) {
    if (typeof input !== "string") return null;
    const s = input.trim().toUpperCase();
    const twelve = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
    if (twelve) {
        const h = Number(twelve[1]);
        const min = Number(twelve[2]);
        if (h < 1 || h > 12 || min > 59) return null;
        return (h % 12 + (twelve[3] === "PM" ? 12 : 0)) * 60 + min;
    }
    const twentyFour = s.match(/^(\d{1,2}):(\d{2})$/);
    if (twentyFour) {
        const h = Number(twentyFour[1]);
        const min = Number(twentyFour[2]);
        if (h > 23 || min > 59) return null;
        return h * 60 + min;
    }
    return null;
}

// The one written form of a time of day, the same the website uses for its slots: "6:00 PM", "12:30 AM".
function toLabel(minutes) {
    const wrapped = ((minutes % 1440) + 1440) % 1440;
    let h = Math.floor(wrapped / 60);
    const m = wrapped % 60;
    const period = h >= 12 ? "PM" : "AM";
    h = h % 12;
    if (h === 0) h = 12;
    return `${h}:${String(m).padStart(2, "0")} ${period}`;
}

// The turf's bookable window and slot length, worked out exactly as the website works it out.
// A closing time of "00:00" means midnight (the website would otherwise show a single slot for such a turf).
function turfWindow(turf) {
    const open = parseClock(turf && turf.openingTime) ?? DEFAULT_OPEN;
    let close = parseClock(turf && turf.closingTime) ?? DEFAULT_CLOSE;
    const duration = turf && Number(turf.slotDurationMinutes) >= 15 ? Math.floor(Number(turf.slotDurationMinutes)) : DEFAULT_STEP;
    if (close === 0 && open > 0) close = 1440;
    if (close <= open) close = open + duration; // same guard as the website
    return { open, close, duration };
}

// A turf the admin has switched off cannot be booked.
function turfBookable(turf) {
    return !!turf && turf.status !== "Inactive" && turf.available !== false;
}

function slotKeyFor(turfId, iso, startMinutes) {
    return `${String(turfId)}|${iso}|${startMinutes}`;
}

function fail(status, message, extra = {}) {
    return { ok: false, status, message, ...extra };
}

// Validates the day, start time and (optional) end time of a booking request against a turf.
// Returns { ok: true, day, iso, startMinutes, endMinutes, startLabel, endLabel, slotKey } or { ok: false, status, message }.
function validateSlotRequest(turf, { bookingDate, startTime, endTime }, { now = Date.now(), env = process.env } = {}) {
    if (!turfBookable(turf)) {
        return fail(409, "This turf is not taking bookings right now.", { turfUnavailable: true });
    }

    const parsedDay = parseDay(bookingDate);
    if (!parsedDay) return fail(400, "Please choose a valid booking date.");

    const start = parseClock(startTime);
    if (start === null) return fail(400, "Please choose a valid start time.");
    if (endTime !== undefined && endTime !== null && endTime !== "" && parseClock(endTime) === null) {
        return fail(400, "Please choose a valid end time.");
    }

    const { open, close, duration } = turfWindow(turf);
    const end = start + duration;
    if (start < open || end > close || (start - open) % duration !== 0) {
        return fail(400, `That time is not one of this turf's booking slots (open ${toLabel(open)} to ${toLabel(close % 1440 === 0 ? 0 : close)}).`);
    }

    const startMs = slotStartMs({ bookingDate: parsedDay.date, startTime: toLabel(start) });
    if (!(startMs > now)) return fail(400, "That time has already passed. Please pick a later slot.");
    if (startMs > now + maxDaysAhead(env) * 86400000) {
        return fail(400, `Bookings can be made up to ${maxDaysAhead(env)} days ahead.`);
    }

    return {
        ok: true,
        day: parsedDay.date,
        iso: parsedDay.iso,
        startMinutes: start,
        endMinutes: end,
        startLabel: toLabel(start),
        endLabel: toLabel(end),
        slotKey: slotKeyFor(turf._id, parsedDay.iso, start)
    };
}

// The day as a [start, next start) range, for finding every booking stored on that day.
function dayRange(day) {
    return { $gte: day, $lt: new Date(day.getTime() + 86400000) };
}

// Does an existing booking overlap [start, end)? Works on the minutes of its stored start/end labels, whatever
// form they were saved in. A booking whose times cannot be read is treated as a one-slot booking from its start.
function bookingOverlaps(existing, start, end, fallbackDuration = DEFAULT_STEP) {
    const s = parseClock(existing && existing.startTime);
    if (s === null) return false;
    let e = parseClock(existing && existing.endTime);
    if (e === null || e <= s) e = s + fallbackDuration;
    return s < end && start < e;
}

// Phone: a real Indian mobile number, or null.
function validPhone(raw) {
    return normalisePhone(raw);
}

module.exports = {
    parseDay, parseClock, toLabel, turfWindow, turfBookable, slotKeyFor, validateSlotRequest,
    dayRange, bookingOverlaps, validPhone, maxDaysAhead
};
