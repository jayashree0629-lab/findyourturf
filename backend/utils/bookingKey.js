"use strict";

// Booking keys (P0-C).
//
// The player site has no sign-in, so until now a phone number alone opened a player's bookings and could cancel
// them. A booking key fixes that for NEW bookings without a sign-in: the player's browser makes a long random
// secret once and sends it in the X-Booking-Key header. The server keeps only a fingerprint (SHA-256) of it with
// each booking made by that browser. Later, only the holder of the same key can list or cancel that booking.
//
// Compatibility rules (nothing existing breaks):
//   - A request without a key, or with a malformed one, is treated as "no key" and is never rejected for that.
//   - A booking without a stored fingerprint ("legacy": every booking made before this change, and any made by an
//     old browser tab) keeps working with the phone number alone, exactly as before. BOOKING_LEGACY_PHONE_ACCESS
//     =false switches that off later, when the owner decides to.
//   - The fingerprint is never sent back to anyone (see the model) and the key itself is never stored or logged.

const crypto = require("crypto");

const KEY_PATTERN = /^[a-f0-9]{64}$/;

// The key sent by the caller, or "" when there is none / it is not well formed.
function readBookingKey(req) {
    const raw = req && req.headers ? req.headers["x-booking-key"] : "";
    const value = Array.isArray(raw) ? raw[0] : raw;
    const key = String(value || "").trim().toLowerCase();
    return KEY_PATTERN.test(key) ? key : "";
}

function hashBookingKey(key) {
    return crypto.createHash("sha256").update(String(key)).digest("hex");
}

// True when `key` is the one that made a booking whose stored fingerprint is `storedHash`.
function keyMatches(storedHash, key) {
    if (!storedHash || !key) return false;
    const a = Buffer.from(String(storedHash), "utf8");
    const b = Buffer.from(hashBookingKey(key), "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Whether bookings without a key can still be reached with the phone number alone. On by default.
function legacyPhoneAccess(env = process.env) {
    return String(env.BOOKING_LEGACY_PHONE_ACCESS || "").trim().toLowerCase() !== "false";
}

// Mongo condition for "this booking has no key fingerprint" (field missing, empty or null).
const LEGACY_FILTER = { $or: [{ bookingKeyHash: { $exists: false } }, { bookingKeyHash: "" }, { bookingKeyHash: null }] };

// Narrows a "bookings that belong to this contact" filter to what this caller may see.
function visibleTo(contactFilter, key, env = process.env) {
    const allowed = [];
    if (key) allowed.push({ bookingKeyHash: hashBookingKey(key) });
    if (legacyPhoneAccess(env)) allowed.push(LEGACY_FILTER);
    if (!allowed.length) return null; // nothing this caller may see
    return { $and: [contactFilter, { $or: allowed }] };
}

// Whether the caller may act on one booking (already known to match the phone number).
function mayAct(booking, key, env = process.env) {
    const stored = booking && booking.bookingKeyHash;
    if (stored) return keyMatches(stored, key);
    return legacyPhoneAccess(env);
}

module.exports = { readBookingKey, hashBookingKey, keyMatches, legacyPhoneAccess, visibleTo, mayAct, LEGACY_FILTER };
