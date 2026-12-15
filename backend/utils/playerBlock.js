"use strict";

// A blocked player cannot make NEW bookings, posts, comments, chat messages, game requests or tournament registrations.
// Anything that already exists (bookings, registrations, earlier posts) is left exactly as it is, and a blocked player can
// still sign in, look at their bookings and cancel their own.
//
// The player app has no login: a player is identified by their mobile number, so the block is kept on the player's
// record (Visitor) and looked up by number.

const mongoose = require("mongoose");
const { normalisePhone } = require("./phone");

const MESSAGES = {
    booking: "We can't take new bookings from this number right now. Please contact the venue.",
    post: "This number can't post right now. Please contact the venue.",
    registration: "We can't take new registrations from this number right now. Please contact the venue."
};

// The place the "is this number blocked?" question is answered. Replaced in tests.
let lookup = async (phone) => {
    if (mongoose.connection.readyState !== 1) return false; // no database connection (unit tests): nothing to look in
    const Visitor = require("../models/Visitor");
    const found = await Visitor.findOne({ phone, blockedAt: { $type: "date" } }).select("_id").lean();
    return !!found;
};

function setLookup(fn) {
    const previous = lookup;
    lookup = fn;
    return previous;
}

async function isBlocked(rawPhone) {
    const phone = normalisePhone(rawPhone);
    if (!phone) return false; // not a usable number: the route's own checks refuse it
    return !!(await lookup(phone));
}

// Use inside a route's try block, after the phone number has been validated:
//   if (await playerBlock.refuse(res, phone, "booking")) return;
async function refuse(res, rawPhone, kind = "booking") {
    if (!(await isBlocked(rawPhone))) return false;
    res.status(403).json({ success: false, message: MESSAGES[kind] || MESSAGES.post, code: "PLAYER_BLOCKED" });
    return true;
}

module.exports = { isBlocked, refuse, setLookup, MESSAGES };
