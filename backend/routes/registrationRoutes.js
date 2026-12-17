const express = require("express");
const mongoose = require("mongoose");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const playerBlock = require("../utils/playerBlock");
const seats = require("../utils/registrationSeats");
const { safeMessage } = require("../utils/httpErrors");
const alerts = require("../utils/adminAlerts");

const router = express.Router();

// Staff (the lowest admin role) may only CONFIRM a registration: the request must contain nothing but status "Confirmed".
// Owners and managers may change anything (permission "registrations.edit"). Returns null when allowed.
function staffMayOnlyConfirm(req) {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const keys = Object.keys(body);
    if (keys.length === 1 && keys[0] === "status" && body.status === "Confirmed") return null;
    return "Staff can only confirm a registration. Please ask a manager or an owner to make other changes.";
}

// Registrations hold names, phone numbers and e-mail addresses. Submitting one
// is public (external forms post here); everything else needs an admin login.

// Statuses that close registration. Anything else (including the legacy
// "Active" value and the default "Upcoming") keeps registration open.
const REGISTRATION_CLOSED_STATUSES = ["Ongoing", "Completed", "Cancelled"];

function isRegistrationOpen(status) {
    return !REGISTRATION_CLOSED_STATUSES.includes(status);
}

// The deadline is a calendar day. Registration stays open through the END of that day in India (IST, UTC+5:30), so a team
// can still register on the deadline day itself. An event without a usable deadline date is never closed by this rule.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
function deadlinePassed(deadline, now = new Date()) {
    const d = deadline instanceof Date ? deadline : new Date(deadline);
    if (Number.isNaN(d.getTime())) return false;
    const istDay = new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
    const endOfDay = Date.parse(istDay + "T00:00:00.000Z") - IST_OFFSET_MS + 24 * 60 * 60 * 1000;
    return now.getTime() >= endOfDay;
}


// ==========================================
// INPUT CHECKS
// Only the fields listed here can ever be written from a request.
// ==========================================
const STATUSES = ["Pending", "Confirmed", "Cancelled", "Waitlisted"];
const PUBLIC_SOURCES = ["Google Form", "Website"];
const MAX_TEAM_SIZE = 100;
const MAX_PLAYERS = 100;

class InputError extends Error {}

// Text only (no objects or arrays), without control characters, trimmed.
function text(value, label, max) {
    if (typeof value !== "string") throw new InputError(`${label} must be text.`);
    const clean = value.replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
    if (!clean) throw new InputError(`${label} is required.`);
    if (clean.length > max) throw new InputError(`${label} is too long.`);
    return clean;
}

function phone(value, label) {
    const clean = text(typeof value === "number" ? String(value) : value, label, 20);
    if (!/^\+?[\d\s().-]+$/.test(clean) || clean.replace(/\D/g, "").length < 7) {
        throw new InputError(`${label} is not a valid phone number.`);
    }
    return clean;
}

const CHECKS = {
    teamName: (v) => text(v, "Team name", 100),
    captainName: (v) => text(v, "Captain name", 100),
    captainEmail: (v) => {
        const clean = text(v, "Captain email", 254).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new InputError("Captain email is not a valid address.");
        return clean;
    },
    captainPhone: (v) => phone(v, "Captain phone"),
    teamSize: (v) => {
        const size = typeof v === "string" && v.trim() ? Number(v) : v;
        if (!Number.isInteger(size) || size < 1 || size > MAX_TEAM_SIZE) {
            throw new InputError(`Team size must be a whole number from 1 to ${MAX_TEAM_SIZE}.`);
        }
        return size;
    },
    players: (v) => {
        if (!Array.isArray(v) || v.length > MAX_PLAYERS) throw new InputError("Players must be a list.");
        return v.map((player) => {
            if (!player || typeof player !== "object" || Array.isArray(player)) {
                throw new InputError("Each player must have a name or phone number.");
            }
            const clean = {};
            if (player.name !== undefined && player.name !== "") clean.name = text(player.name, "Player name", 100);
            if (player.phone !== undefined && player.phone !== "") clean.phone = phone(player.phone, "Player phone");
            return clean;
        });
    }
};
const REQUIRED = ["teamName", "captainName", "captainEmail", "captainPhone", "teamSize"];

// A private note for the organisers; an empty string clears it.
function adminNote(value) {
    if (typeof value !== "string") throw new InputError("The note must be text.");
    const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ").trim();
    if (clean.length > 500) throw new InputError("The note is too long (500 characters at most).");
    return clean;
}

function check(body, fields) {
    const clean = {};
    for (const field of fields) clean[field] = CHECKS[field](body[field]);
    return clean;
}

// The reply to the person who registered: the same fields as before, without the internal ones.
function publicShape(registration) {
    const plain = registration.toObject ? registration.toObject() : registration;
    const { captainPhoneKey, teamNameKey, feeEntries, feeReceived, feeRefunded, feeNet, feeWaived, adminNote, ...rest } = plain;
    return rest;
}

function duplicateReply(res, duplicate) {
    return res.status(409).json({
        success: false,
        message: duplicate.sameTeam
            ? "A team with this name is already registered for this tournament. Please choose a different team name."
            : "This mobile number has already registered a team for this tournament.",
        code: "DUPLICATE_REGISTRATION",
        error: "Duplicate registration"
    });
}

// Optional ?status=&page=&limit= on the two older lists. Without page / limit the whole list is returned, as before.
function listOptions(query, base = {}) {
    const filter = { ...base };
    if (typeof query.status === "string" && STATUSES.includes(query.status)) filter.status = query.status;
    const paged = query.page !== undefined || query.limit !== undefined;
    return {
        filter,
        paging: paged ? {
            limit: Math.min(200, Math.max(1, parseInt(query.limit, 10) || 50)),
            page: Math.min(1000, Math.max(1, parseInt(query.page, 10) || 1))
        } : null
    };
}

const notFound = (res) => res.status(404).json({
    success: false,
    message: "Registration not found"
});


// ==========================================
// CREATE REGISTRATION - PUBLIC
// POST /api/registrations
// ==========================================
router.post("/", async (req, res) => {
    try {
        const body = req.body || {};
        const { event } = body;

        if (typeof event !== "string" || !mongoose.isValidObjectId(event)) {
            throw new InputError("Choose a valid event.");
        }

        const fields = check(body, REQUIRED);
        if (body.players !== undefined) Object.assign(fields, check(body, ["players"]));
        if (PUBLIC_SOURCES.includes(body.source)) fields.source = body.source;
        // A blocked player cannot make a NEW registration (existing ones are left as they are).
        if (await playerBlock.refuse(res, fields.captainPhone, "registration")) return;

        // Check whether event exists (an archived event counts as gone for the public)
        const existingEvent = await Event.findOne({ _id: event, deletedAt: null });

        if (!existingEvent) {
            return res.status(404).json({
                success: false,
                message: "Event not found"
            });
        }

        if (!isRegistrationOpen(existingEvent.status)) {
            return res.status(403).json({
                success: false,
                message: "Registration is closed for this tournament."
            });
        }

        if (deadlinePassed(existingEvent.registrationDeadline)) {
            return res.status(403).json({
                success: false,
                message: "The registration deadline for this tournament has passed.",
                code: "DEADLINE_PASSED"
            });
        }

        // One live registration per team name and per captain number in an event (a cancelled one does not count).
        const duplicate = await seats.findDuplicate(event, fields);
        if (duplicate) return duplicateReply(res, duplicate);

        // A seat is taken with one atomic update that also checks the limit. Full event: the team goes on the waiting list.
        await seats.syncCounter(existingEvent);
        const seatTaken = await seats.reserveSeat(existingEvent);
        let registration;
        try {
            // Every new registration waits for an admin, whatever the request says.
            registration = await Registration.create({
                ...fields, event, status: seatTaken ? "Pending" : "Waitlisted",
                teamNameKey: seats.nameKey(fields.teamName), captainPhoneKey: seats.phoneKey(fields.captainPhone)
            });
        } catch (error) {
            if (seatTaken) await seats.releaseSeat(event);
            throw error;
        }

        // Two identical requests at the same moment: the later one steps aside. Its own, just-made record is not erased; it is
        // kept as Cancelled with a note, so the history is complete and it cannot block anyone.
        const earlier = await seats.findDuplicate(event, fields, { beforeId: registration._id });
        if (earlier) {
            await Registration.updateOne({ _id: registration._id }, { $set: { status: "Cancelled", adminNote: "Duplicate of an earlier registration sent at the same moment (kept for the record)." } });
            if (seatTaken) await seats.releaseSeat(event);
            return duplicateReply(res, earlier);
        }

        const waitlisted = registration.status === "Waitlisted";
        alerts.raise(waitlisted ? "waitlisted_team" : "new_registration", { targets: { registration: String(registration._id), event: String(event._id) }, dedupe: String(registration._id) });
        res.status(201).json({
            success: true,
            message: waitlisted
                ? "This tournament is full. Your team is on the waiting list and will be contacted if a place opens up."
                : "Registration created successfully",
            waitlisted,
            registration: publicShape(registration)
        });

    } catch (error) {
        res.status(400).json({
            success: false,
            message: "Failed to create registration",
            error: error instanceof InputError ? error.message : "The registration could not be saved."
        });
    }
});


// ==========================================
// POST /api/registrations/status   { event, captainPhone }
// Public: "where is my team?" Only the team name and its status come back (never other people's details). The phone number
// travels in the body, not the address, so it is not written to access logs.
// ==========================================
router.post("/status", async (req, res) => {
    try {
        const body = req.body || {};
        if (typeof body.event !== "string" || !mongoose.isValidObjectId(body.event)) throw new InputError("Choose a valid event.");
        const captainPhone = phone(body.captainPhone, "Captain phone");
        const key = seats.phoneKey(captainPhone);
        const rows = await Registration.find({
            event: body.event,
            status: { $ne: "Cancelled" },
            $or: [{ captainPhoneKey: key }, { captainPhone: { $in: seats.phoneForms(captainPhone) } }]
        }).select("teamName status").sort({ _id: 1 }).limit(10).lean();
        const registrations = [];
        for (const row of rows) {
            let waitingListPosition = null;
            if (row.status === "Waitlisted") {
                waitingListPosition = 1 + await Registration.countDocuments({ event: body.event, status: "Waitlisted", _id: { $lt: row._id } });
            }
            registrations.push({ teamName: row.teamName, status: row.status, waitingListPosition });
        }
        res.json({ success: true, registrations });
    } catch (error) {
        const clean = error instanceof InputError;
        res.status(clean ? 400 : 500).json({ success: false, message: clean ? error.message : "Could not look up your registration right now." });
    }
});


// ==========================================
// GET ALL REGISTRATIONS - ADMIN
// GET /api/registrations
// ==========================================
router.get("/", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        const { filter, paging } = listOptions(req.query);
        let query = Registration.find(filter).populate("event", "eventName sport eventDate").sort({ createdAt: -1, _id: 1 });
        if (paging) {
            query = query.skip((paging.page - 1) * paging.limit).limit(paging.limit);
            res.set("X-Total-Count", String(await Registration.countDocuments(filter)));
        }
        const registrations = await query;

        res.status(200).json({
            success: true,
            count: registrations.length,
            registrations
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Failed to fetch registrations",
            error: safeMessage(error)
        });
    }
});


// ==========================================
// GET REGISTRATIONS FOR ONE EVENT - ADMIN
// GET /api/registrations/event/:eventId
// ==========================================
router.get("/event/:eventId", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.eventId)) {
            return res.status(404).json({ success: false, message: "Event not found" });
        }

        const { filter, paging } = listOptions(req.query, { event: req.params.eventId });
        let query = Registration.find(filter).populate("event", "eventName sport eventDate").sort({ createdAt: -1, _id: 1 });
        if (paging) {
            query = query.skip((paging.page - 1) * paging.limit).limit(paging.limit);
            res.set("X-Total-Count", String(await Registration.countDocuments(filter)));
        }
        const registrations = await query;

        res.status(200).json({
            success: true,
            count: registrations.length,
            registrations
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Failed to fetch event registrations",
            error: safeMessage(error)
        });
    }
});


// ==========================================
// GET SINGLE REGISTRATION - ADMIN
// GET /api/registrations/:id
// ==========================================
router.get("/:id", protect, requirePermission("registrations.view"), async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);

        const registration = await Registration.findById(req.params.id)
            .populate("event", "eventName sport eventDate");

        if (!registration) return notFound(res);

        res.status(200).json({
            success: true,
            registration
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Failed to fetch registration",
            error: safeMessage(error)
        });
    }
});


// ==========================================
// UPDATE REGISTRATION - ADMIN
// PUT /api/registrations/:id
// ==========================================
router.put("/:id", protect, requirePermission("registrations.confirm", { scope: { unless: "registrations.edit", check: staffMayOnlyConfirm } }), async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);

        const body = req.body || {};
        const changes = check(body, [...REQUIRED, "players"].filter((field) => body[field] !== undefined));
        if (body.status !== undefined) {
            if (!STATUSES.includes(body.status)) throw new InputError(`Status must be one of: ${STATUSES.join(", ")}.`);
            changes.status = body.status;
        }
        if (body.adminNote !== undefined) changes.adminNote = adminNote(body.adminNote);
        if (Object.keys(changes).length === 0) throw new InputError("Nothing to update.");

        const existing = await Registration.findById(req.params.id).select("+captainPhoneKey +teamNameKey");
        if (!existing) return notFound(res);

        // Renaming the team or changing the captain's number must not clash with another live registration of the event.
        if (changes.teamName !== undefined || changes.captainPhone !== undefined) {
            const teamName = changes.teamName !== undefined ? changes.teamName : existing.teamName;
            const captainPhone = changes.captainPhone !== undefined ? changes.captainPhone : existing.captainPhone;
            changes.teamNameKey = seats.nameKey(teamName);
            changes.captainPhoneKey = seats.phoneKey(captainPhone);
            const stays = (changes.status || existing.status) !== "Cancelled";
            const duplicate = stays ? await seats.findDuplicate(existing.event, { teamName, captainPhone }, { excludeId: existing._id }) : null;
            if (duplicate) return duplicateReply(res, duplicate);
        }

        // The seat count follows the status: Pending / Confirmed hold a seat, Waitlisted / Cancelled do not.
        const { status: wantedStatus, ...otherChanges } = changes;
        const outcome = await seats.changeStatus(existing, wantedStatus || existing.status, otherChanges);
        if (!outcome.ok) return res.status(outcome.status).json({ success: false, message: outcome.message, code: outcome.code });
        const registration = outcome.registration;
        if (wantedStatus && wantedStatus !== existing.status) res.locals.auditDetail = `status ${existing.status} -> ${wantedStatus}`;

        res.status(200).json({
            success: true,
            message: "Registration updated successfully",
            registration
        });

    } catch (error) {
        res.status(400).json({
            success: false,
            message: "Failed to update registration",
            error: safeMessage(error)
        });
    }
});


// ==========================================
// DELETE REGISTRATION - ADMIN
// DELETE /api/registrations/:id
// ==========================================
router.delete("/:id", protect, requirePermission("registrations.delete"), async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);

        const registration = await Registration.findById(
            req.params.id
        );

        if (!registration) return notFound(res);

        await Registration.findByIdAndDelete(req.params.id);

        // Give the seat back (only a Pending / Confirmed registration holds one)
        if (seats.holdsSeat(registration.status)) await seats.releaseSeat(registration.event);
        res.locals.auditDetail = `registration deleted (was ${registration.status})`;

        res.status(200).json({
            success: true,
            message: "Registration deleted successfully"
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: "Failed to delete registration",
            error: safeMessage(error)
        });
    }
});


router.deadlinePassed = deadlinePassed;
module.exports = router;
