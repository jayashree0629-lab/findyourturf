const express = require("express");
const mongoose = require("mongoose");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const playerBlock = require("../utils/playerBlock");
const { safeMessage } = require("../utils/httpErrors");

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


// ==========================================
// INPUT CHECKS
// Only the fields listed here can ever be written from a request.
// ==========================================
const STATUSES = ["Pending", "Confirmed", "Cancelled"];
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

function check(body, fields) {
    const clean = {};
    for (const field of fields) clean[field] = CHECKS[field](body[field]);
    return clean;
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

        // Check whether event exists
        const existingEvent = await Event.findById(event);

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

        // Every new registration waits for an admin, whatever the request says.
        const registration = await Registration.create({ ...fields, event, status: "Pending" });

        // Increase registration count
        await Event.findByIdAndUpdate(
            event,
            {
                $inc: { registrationsCount: 1 }
            }
        );

        res.status(201).json({
            success: true,
            message: "Registration created successfully",
            registration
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
// GET ALL REGISTRATIONS - ADMIN
// GET /api/registrations
// ==========================================
router.get("/", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        const registrations = await Registration.find()
            .populate("event", "eventName sport eventDate")
            .sort({ createdAt: -1 });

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

        const registrations = await Registration.find({
            event: req.params.eventId
        })
            .populate("event", "eventName sport eventDate")
            .sort({ createdAt: -1 });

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
        if (Object.keys(changes).length === 0) throw new InputError("Nothing to update.");

        const registration = await Registration.findByIdAndUpdate(
            req.params.id,
            { $set: changes },
            {
                new: true,
                runValidators: true
            }
        );

        if (!registration) return notFound(res);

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

        // Decrease event registration count
        await Event.findByIdAndUpdate(
            registration.event,
            {
                $inc: { registrationsCount: -1 }
            }
        );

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


module.exports = router;
