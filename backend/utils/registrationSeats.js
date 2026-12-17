"use strict";

// Seats, waiting list, duplicates and the registration counter for tournament events (P4 Step 4).
//
// Rules
//   * A registration in status Pending or Confirmed HOLDS one seat. Waitlisted and Cancelled hold none.
//   * event.registrationsCount is the number of held seats. It is changed with ONE atomic database update that also checks
//     the limit ("add one only while the count is below maxTeams"), so two people registering at the same moment cannot
//     take the last seat twice.
//   * When the event is full a new registration is saved as Waitlisted (first come, first served). A seat that frees up
//     (cancel, delete, edit to Waitlisted) is NOT given to the waiting list automatically: an owner / manager promotes the
//     next team on purpose (nobody is moved without an admin deciding it).
//   * A team (same name, any capitals) or a captain (same mobile number) can have only one LIVE registration (Pending,
//     Confirmed or Waitlisted) in an event. A cancelled one does not block registering again.
//   * Older events have a counter that was never kept exact (cancelled teams were still counted). The counter is checked
//     against the real number of seats on every new registration and repaired when it is off.
//
// Nothing here deletes a registration.

const { normalisePhone } = require("./phone");

const SEAT_STATUSES = ["Pending", "Confirmed"];
const LIVE_STATUSES = ["Pending", "Confirmed", "Waitlisted"];
const holdsSeat = (status) => SEAT_STATUSES.includes(status);

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const nameKey = (teamName) => String(teamName || "").replace(/\s+/g, " ").trim().toLowerCase();
const phoneKey = (phone) => normalisePhone(phone) || String(phone || "").replace(/\D/g, "") || String(phone || "").trim();

// The ways the same number may be stored on older registrations.
function phoneForms(phone) {
    const key = normalisePhone(phone);
    return key ? [key, `+91${key}`, `91${key}`, `0${key}`] : [String(phone || "").trim()];
}

function models() {
    return { Event: require("../models/Event"), Registration: require("../models/Registration") };
}

// Another LIVE registration for this event with the same team name or the same captain number. `beforeId` limits the search
// to registrations created earlier (used right after saving, to settle two identical requests that arrived together).
async function findDuplicate(eventId, { teamName, captainPhone }, { beforeId, excludeId } = {}) {
    const { Registration } = models();
    const filter = {
        event: eventId,
        status: { $in: LIVE_STATUSES },
        $or: [
            { teamNameKey: nameKey(teamName) },
            { teamName: new RegExp(`^\\s*${String(teamName).trim().split(/\s+/).map(escapeRegex).join("\\s+")}\\s*$`, "i") },
            { captainPhoneKey: phoneKey(captainPhone) },
            { captainPhone: { $in: phoneForms(captainPhone) } }
        ]
    };
    if (beforeId) filter._id = { $lt: beforeId };
    else if (excludeId) filter._id = { $ne: excludeId };
    const found = await Registration.findOne(filter).select("teamName captainPhone teamNameKey captainPhoneKey").lean();
    if (!found) return null;
    const sameTeam = found.teamNameKey === nameKey(teamName) || nameKey(found.teamName) === nameKey(teamName);
    return { sameTeam, id: String(found._id) };
}

async function seatsInUse(eventId) {
    const { Registration } = models();
    return Registration.countDocuments({ event: eventId, status: { $in: SEAT_STATUSES } });
}

// If the stored counter is not the real number of held seats, set it right. Returns the real number. Never throws.
async function syncCounter(event) {
    const { Event } = models();
    try {
        const actual = await seatsInUse(event._id);
        if ((event.registrationsCount || 0) !== actual) {
            await Event.updateOne({ _id: event._id, registrationsCount: event.registrationsCount }, { $set: { registrationsCount: actual } });
            event.registrationsCount = actual;
        }
        return actual;
    } catch (error) {
        console.error("Seat counter check failed:", error && error.name);
        return event.registrationsCount || 0;
    }
}

// Takes one seat if one is free. Atomic. Returns true / false.
async function reserveSeat(event) {
    const { Event } = models();
    const taken = await Event.findOneAndUpdate(
        { _id: event._id, registrationsCount: { $lt: event.maxTeams } },
        { $inc: { registrationsCount: 1 } }
    );
    return !!taken;
}

// Gives one seat back (never below 0).
async function releaseSeat(eventId) {
    const { Event } = models();
    await Event.updateOne({ _id: eventId, registrationsCount: { $gt: 0 } }, { $inc: { registrationsCount: -1 } });
}

// Moves one registration to a new status and keeps the seat count exact. `extra` = other fields changed in the same update.
// Returns { ok:true, registration } or { ok:false, status, code, message }.
async function changeStatus(registration, to, extra = {}) {
    const { Event, Registration } = models();
    const from = registration.status;
    const gain = !holdsSeat(from) && holdsSeat(to);
    const lose = holdsSeat(from) && !holdsSeat(to);
    const event = gain || lose ? await Event.findById(registration.event).select("maxTeams registrationsCount") : null;

    if (gain && event) {
        await syncCounter(event);
        if (!(await reserveSeat(event))) {
            return { ok: false, status: 409, code: "EVENT_FULL", message: "This tournament is full. Make room first, or raise the number of teams allowed." };
        }
    }
    const updated = await Registration.findOneAndUpdate(
        { _id: registration._id, status: from },
        { $set: { ...extra, status: to } },
        { new: true, runValidators: true }
    );
    if (!updated) {
        if (gain && event) await releaseSeat(registration.event);
        return { ok: false, status: 409, code: "CHANGED", message: "Someone else just changed this registration. Reload and try again." };
    }
    if (lose && event) await releaseSeat(registration.event);
    return { ok: true, registration: updated };
}

// The team that has waited longest, moved to Pending if a seat is free.
async function promoteNext(eventId) {
    const { Event, Registration } = models();
    const event = await Event.findById(eventId).select("maxTeams registrationsCount");
    if (!event) return { ok: false, status: 404, code: "NOT_FOUND", message: "Event not found." };
    const next = await Registration.findOne({ event: eventId, status: "Waitlisted" }).sort({ createdAt: 1, _id: 1 }).lean();
    if (!next) return { ok: false, status: 409, code: "NO_WAITLIST", message: "Nobody is on the waiting list." };
    return changeStatus(next, "Pending");
}

// Sets the counter to the real number of held seats. Returns { before, after }.
async function repairCounter(eventId) {
    const { Event } = models();
    const event = await Event.findById(eventId).select("registrationsCount");
    if (!event) return null;
    const actual = await seatsInUse(eventId);
    const before = event.registrationsCount || 0;
    if (before !== actual) await Event.updateOne({ _id: eventId }, { $set: { registrationsCount: actual } });
    return { before, after: actual, changed: before !== actual };
}

module.exports = {
    SEAT_STATUSES, LIVE_STATUSES, holdsSeat, nameKey, phoneKey, phoneForms,
    findDuplicate, seatsInUse, syncCounter, reserveSeat, releaseSeat, changeStatus, promoteNext, repairCounter
};
