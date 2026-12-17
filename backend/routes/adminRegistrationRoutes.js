"use strict";

// P4 Step 4: tournament registrations for the admin site.   Mounted at /api/admin/registrations.
//
//   GET  /                         paged, filtered list                     registrations.view
//   GET  /summary                  seats, counts and counter check per event registrations.view
//   GET  /:id                      one registration with fee lines          registrations.view
//   POST /:id/fees                 record an entry fee that was handed over registrations.fee        (all roles)
//   POST /:id/fee-refunds          record an entry fee given back           registrations.feeAdjust  (owner, manager)
//   POST /:id/fee-waiver           waive / un-waive the fee                 registrations.feeAdjust  (owner, manager)
//   POST /events/:eventId/promote-next   move the longest-waiting team off the waiting list   registrations.edit
//   POST /repair-counters          recount the seats taken (all events or one)               registrations.repair
//
// Status changes (confirm, cancel, waitlist) and edits keep using PUT /api/registrations/:id, which now keeps the seat count exact.
// Entry fees are RECORD-KEEPING only: no online payment is taken. Every fee line is append-only; the totals change in the same
// database operation as the line, and a payment can never take the total above the fee, nor a refund above what was received.
//
// Personal details: owners and managers see everything. Staff see the captain's phone and e-mail hidden in the LIST, in full in
// ONE registration (front-desk work), and the other team members' phone numbers hidden.

const express = require("express");
const mongoose = require("mongoose");
const Registration = require("../models/Registration");
const Event = require("../models/Event");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { can } = require("../utils/adminPermissions");
const { normalisePhone } = require("../utils/phone");
const { phoneFor, emailFor, canSeeContact, maskPhone } = require("../utils/playerPrivacy");
const L = require("../utils/paymentLedger");
const seats = require("../utils/registrationSeats");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, ...(code ? { code } : {}), ...extra });
const isId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const round2 = L.round2;
const STATUSES = ["Pending", "Confirmed", "Waitlisted", "Cancelled"];
const MAX_QUERY = 60;
const MAX_LIMIT = 50;
const EPS = 0.001;

// ---------------------------------------------------------------- shapes
// What the entry fee looks like for one registration (record-keeping: nothing is collected online).
function feeView(reg, event) {
    const fee = Number(event && event.entryFee) || 0;
    const received = round2(Number(reg.feeReceived) || 0);
    const refunded = round2(Number(reg.feeRefunded) || 0);
    const net = round2(received - refunded);
    const live = reg.status === "Pending" || reg.status === "Confirmed";
    let status;
    if (reg.feeWaived === true) status = "Waived";
    else if (reg.status === "Cancelled") status = net > 0 ? "Refund due" : received > 0 ? "Refunded" : "Cancelled";
    else if (fee <= 0) status = "No fee";
    else if (net >= fee) status = "Paid";
    else if (net > 0) status = "Partly paid";
    else status = "Unpaid";
    return { fee, received, refunded, net, due: live && reg.feeWaived !== true ? Math.max(0, round2(fee - net)) : 0, status, waived: reg.feeWaived === true };
}

function eventView(event) {
    if (!event || !event._id) return null;
    return { id: String(event._id), eventName: event.eventName, sport: event.sport, eventDate: event.eventDate, archived: !!event.deletedAt };
}

function listItem(reg, role) {
    return {
        id: String(reg._id),
        event: eventView(reg.event),
        teamName: reg.teamName,
        captainName: reg.captainName,
        captainPhone: phoneFor(role, reg.captainPhone),
        captainEmail: emailFor(role, reg.captainEmail),
        contactHidden: !canSeeContact(role),
        teamSize: reg.teamSize,
        playersListed: (reg.players || []).length,
        status: reg.status,
        source: reg.source,
        fee: feeView(reg, reg.event),
        createdAt: reg.createdAt,
        updatedAt: reg.updatedAt
    };
}

async function detail(reg, role) {
    const event = reg.event && reg.event._id ? reg.event : await Event.findById(reg.event).lean();
    const item = listItem({ ...reg, event }, role);
    let waitlistPosition = null;
    if (reg.status === "Waitlisted") {
        waitlistPosition = 1 + await Registration.countDocuments({
            event: event ? event._id : reg.event, status: "Waitlisted",
            $or: [{ createdAt: { $lt: reg.createdAt } }, { createdAt: reg.createdAt, _id: { $lt: reg._id } }]
        });
    }
    return {
        ...item,
        // front desk may need the captain's number: shown in full in the single view
        captainPhone: reg.captainPhone,
        captainEmail: reg.captainEmail,
        contactHidden: false,
        players: (reg.players || []).map((p) => ({ name: p.name || "", phone: canSeeContact(role) ? p.phone || "" : maskPhone(p.phone) })),
        waitlistPosition,
        fee: { ...item.fee, entries: (reg.feeEntries || []).map((e) => ({ id: String(e._id), kind: e.kind, amount: e.amount, method: e.method, reference: e.reference, note: e.note, by: e.recordedBy && e.recordedBy.email ? e.recordedBy.email : null, at: e.recordedAt })) },
        ...(can(role, "registrations.edit") ? { adminNote: reg.adminNote || "" } : {})
    };
}

const POPULATE = "eventName sport eventDate entryFee deletedAt maxTeams";

// ---------------------------------------------------------------- list
// GET /api/admin/registrations?event=&status=&fee=&q=&archived=&sort=&page=&limit=
router.get("/", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        for (const key of ["event", "status", "fee", "q", "archived", "sort", "page", "limit"]) {
            if (q[key] !== undefined && typeof q[key] !== "string") return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        }
        const role = req.admin.role;
        const contact = canSeeContact(role);
        const filter = {};
        if (q.event) { if (!isId(q.event)) return fail(res, 400, "Invalid event id.", "INVALID_QUERY"); filter.event = q.event; }
        if (q.status) { if (!STATUSES.includes(q.status)) return fail(res, 400, `status must be one of: ${STATUSES.join(", ")}.`, "INVALID_QUERY"); filter.status = q.status; }
        if (q.fee) {
            const fee = {
                unpaid: { feeWaived: { $ne: true }, status: { $in: ["Pending", "Confirmed"] }, feeNet: { $not: { $gt: 0 } } },
                received: { feeNet: { $gt: 0 } },
                waived: { feeWaived: true },
                refund_due: { status: "Cancelled", feeNet: { $gt: 0 } }
            }[q.fee];
            if (!fee) return fail(res, 400, "fee must be unpaid, received, waived or refund_due.", "INVALID_QUERY");
            Object.assign(filter, fee);
        }
        if (q.archived !== undefined && q.archived !== "") {
            if (!["true", "false"].includes(q.archived)) return fail(res, 400, "archived must be true or false.", "INVALID_QUERY");
            const archivedIds = (await Event.find({ deletedAt: { $type: "date" } }).select("_id").lean()).map((e) => e._id);
            if (filter.event) {
                const isArchived = archivedIds.some((id) => String(id) === String(filter.event));
                if ((q.archived === "true") !== isArchived) filter.event = { $in: [] };
            } else filter.event = q.archived === "true" ? { $in: archivedIds } : { $nin: archivedIds };
        }
        const text = (q.q || "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
        if (text.length > MAX_QUERY) return fail(res, 400, `Search text is too long (${MAX_QUERY} characters at most).`, "INVALID_QUERY");
        if (text) {
            const re = new RegExp(escapeRegex(text), "i");
            const clauses = [{ teamName: re }, { captainName: re }];
            const exact = normalisePhone(text);
            if (exact) clauses.push({ captainPhone: { $in: [exact, `+91${exact}`, `91${exact}`, `0${exact}`] } }, { captainPhoneKey: exact });
            if (contact) {
                const digits = text.replace(/\D/g, "");
                if (/^[\d\s+()-]+$/.test(text) && digits.length >= 3) clauses.push({ captainPhone: new RegExp(escapeRegex(digits)) });
                if (/[@.a-z]/i.test(text)) clauses.push({ captainEmail: new RegExp(escapeRegex(text.toLowerCase())) });
            }
            filter.$or = clauses;
        }
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20));
        const page = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));
        const sort = q.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: 1 };

        const [rows, total] = await Promise.all([
            Registration.find(filter).populate("event", POPULATE).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
            Registration.countDocuments(filter)
        ]);
        res.json({ success: true, registrations: rows.map((r) => listItem(r, role)), total, page, limit, hasMore: page * limit < total, contactHidden: !contact });
    } catch (error) {
        console.error("Registration list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- summary per event
// GET /api/admin/registrations/summary?event=&archived=exclude|include|only&page=&limit=
router.get("/summary", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        for (const key of ["event", "archived", "page", "limit"]) if (q[key] !== undefined && typeof q[key] !== "string") return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const role = req.admin.role;
        const filter = {};
        if (q.event) { if (!isId(q.event)) return fail(res, 400, "Invalid event id.", "INVALID_QUERY"); filter._id = q.event; }
        const mode = q.archived || "exclude";
        if (!["exclude", "include", "only"].includes(mode)) return fail(res, 400, "archived must be exclude, include or only.", "INVALID_QUERY");
        if (mode === "exclude") filter.deletedAt = null; else if (mode === "only") filter.deletedAt = { $type: "date" };
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20));
        const page = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));

        const [events, total] = await Promise.all([
            Event.find(filter).sort({ eventDate: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Event.countDocuments(filter)
        ]);
        const regs = events.length
            ? await Registration.find({ event: { $in: events.map((e) => e._id) } }).select("event status feeReceived feeRefunded feeNet feeWaived").lean()
            : [];
        const money = can(role, "finance.view");
        const out = events.map((event) => {
            const mine = regs.filter((r) => String(r.event) === String(event._id));
            const count = (status) => mine.filter((r) => r.status === status).length;
            const taken = count("Pending") + count("Confirmed");
            const max = event.maxTeams || 0;
            const received = round2(mine.reduce((s, r) => s + (Number(r.feeReceived) || 0), 0));
            const refunded = round2(mine.reduce((s, r) => s + (Number(r.feeRefunded) || 0), 0));
            return {
                event: { id: String(event._id), eventName: event.eventName, sport: event.sport, eventDate: event.eventDate, status: event.status, entryFee: event.entryFee || 0, archived: !!event.deletedAt, archivedAt: event.deletedAt || null },
                seats: { max, taken, free: Math.max(0, max - taken), full: taken >= max },
                counts: { pending: count("Pending"), confirmed: count("Confirmed"), waitlisted: count("Waitlisted"), cancelled: count("Cancelled"), total: mine.length },
                counter: { stored: event.registrationsCount || 0, actual: taken, drift: (event.registrationsCount || 0) !== taken },
                fees: money ? { received, refunded, held: round2(received - refunded), waived: mine.filter((r) => r.feeWaived === true).length } : { received: null, refunded: null, held: null, waived: null, financialsHidden: true }
            };
        });
        res.json({ success: true, events: out, total, page, limit, hasMore: page * limit < total });
    } catch (error) {
        console.error("Registration summary failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- counter repair and waiting list
// POST /api/admin/registrations/repair-counters   { "eventId": "…" (optional: all events), "dryRun": false, "confirm": "apply-repair" }
// By default this is a DRY RUN (it only reports). Changes are written only when the request says dryRun:false AND confirm:"apply-repair".
router.post("/repair-counters", protect, requirePermission("registrations.repair"), async (req, res) => {
    try {
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        if (body.eventId !== undefined && !isId(body.eventId)) return fail(res, 400, "Invalid event id.", "INVALID_QUERY");
        if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") return fail(res, 400, "dryRun must be true or false.", "INVALID_QUERY");
        const dry = body.dryRun !== false; // a dry run unless the request clearly says otherwise
        if (!dry && body.confirm !== "apply-repair") {
            return fail(res, 400, 'To change the counters, send dryRun:false together with confirm:"apply-repair". Nothing was changed.', "CONFIRMATION_REQUIRED");
        }
        const events = await Event.find(body.eventId ? { _id: body.eventId } : {}).select("eventName registrationsCount").limit(1000).lean();
        if (body.eventId && !events.length) return fail(res, 404, "Event not found.");
        const changes = [];
        for (const event of events) {
            const actual = await seats.seatsInUse(event._id);
            const before = event.registrationsCount || 0;
            if (before === actual) continue;
            if (!dry) await Event.updateOne({ _id: event._id }, { $set: { registrationsCount: actual } });
            changes.push({ eventId: String(event._id), eventName: event.eventName, before, after: actual });
        }
        res.locals.auditDetail = `${dry ? "checked" : "repaired"} seat counters: ${changes.length} of ${events.length} event(s) ${dry ? "need" : "needed"} a fix`;
        res.json({ success: true, dryRun: dry, checked: events.length, changed: changes.length, events: changes, message: dry ? "Nothing was changed (dry run)." : `${changes.length} event(s) corrected.` });
    } catch (error) {
        console.error("Counter repair failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/registrations/events/:eventId/promote-next
router.post("/events/:eventId/promote-next", protect, requirePermission("registrations.edit"), async (req, res) => {
    try {
        if (!isId(req.params.eventId)) return fail(res, 404, "Event not found.");
        const outcome = await seats.promoteNext(req.params.eventId);
        if (!outcome.ok) return fail(res, outcome.status, outcome.message, outcome.code);
        res.locals.auditDetail = "status Waitlisted -> Pending (promoted from the waiting list)";
        res.locals.auditTargets = { registration: String(outcome.registration._id) };
        res.json({ success: true, message: "The next team on the waiting list now holds a seat (Pending).", registration: await detail(outcome.registration.toObject(), req.admin.role) });
    } catch (error) {
        console.error("Promote failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- one registration
router.get("/:id", protect, requirePermission("registrations.view", { audit: true }), async (req, res) => {
    try {
        if (!isId(req.params.id)) return fail(res, 404, "Registration not found.");
        const reg = await Registration.findById(req.params.id).populate("event", POPULATE).lean();
        if (!reg) return fail(res, 404, "Registration not found.");
        res.json({ success: true, registration: await detail(reg, req.admin.role) });
    } catch (error) {
        console.error("Registration detail failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// ---------------------------------------------------------------- entry fee record-keeping
const lineFor = (entry, admin) => ({
    kind: entry.kind, amount: entry.amount || 0, method: entry.method || "", reference: entry.reference || "", note: entry.note || "", requestId: entry.requestId || "",
    recordedBy: { adminId: admin && mongoose.Types.ObjectId.isValid(admin.adminId) ? admin.adminId : null, email: (admin && admin.email) || "" },
    recordedAt: new Date()
});

async function loadForFee(req, res) {
    if (!isId(req.params.id)) { fail(res, 404, "Registration not found."); return null; }
    const reg = await Registration.findById(req.params.id).lean();
    if (!reg) { fail(res, 404, "Registration not found."); return null; }
    const event = await Event.findById(reg.event).select(POPULATE).lean();
    return { reg, event, fee: Number(event && event.entryFee) || 0 };
}

async function replyWith(res, id, role, message, status = 200, extra = {}) {
    const fresh = await Registration.findById(id).populate("event", POPULATE).lean();
    return res.status(status).json({ success: true, message, ...extra, registration: await detail(fresh, role) });
}

// POST /api/admin/registrations/:id/fees   { amount, method?, reference?, note?, requestId? }
router.post("/:id/fees", protect, requirePermission("registrations.fee", { amount: true }), async (req, res) => {
    try {
        const loaded = await loadForFee(req, res);
        if (!loaded) return;
        const { reg, fee } = loaded;
        const parsed = L.parseEntryBody(req.body, { kind: "payment" });
        if (!parsed.ok) return fail(res, 400, parsed.message, "INVALID_AMOUNT");
        const entry = parsed.entry;
        if (fee <= 0) return fail(res, 409, "This tournament has no entry fee.", "NO_FEE");

        const filter = {
            _id: reg._id, status: { $in: ["Pending", "Confirmed"] }, feeWaived: { $ne: true },
            $and: [{ $or: [{ feeNet: { $exists: false } }, { feeNet: null }, { feeNet: { $lte: round2(fee - entry.amount) + EPS } }] }]
        };
        if (entry.requestId) filter["feeEntries.requestId"] = { $ne: entry.requestId };
        const result = await Registration.updateOne(filter, { $push: { feeEntries: lineFor(entry, req.admin) }, $inc: { feeReceived: entry.amount, feeNet: entry.amount } });
        if (result.matchedCount === 1 || result.modifiedCount === 1) {
            res.locals.auditDetail = "entry fee payment recorded";
            return replyWith(res, reg._id, req.admin.role, "Entry fee recorded.", 201);
        }
        // Nothing changed: say why.
        const now = await Registration.findById(reg._id).lean();
        if (!now) return fail(res, 404, "Registration not found.");
        if (entry.requestId && (now.feeEntries || []).some((e) => e.requestId === entry.requestId)) return replyWith(res, reg._id, req.admin.role, "This entry fee was already recorded.", 200, { duplicate: true });
        if (now.feeWaived === true) return fail(res, 409, "The entry fee is waived for this team. Remove the waiver first.", "FEE_WAIVED");
        if (!["Pending", "Confirmed"].includes(now.status)) return fail(res, 409, now.status === "Cancelled" ? "This registration is cancelled, so a fee cannot be recorded." : "This team is on the waiting list, so a fee cannot be recorded yet.", "NOT_ACTIVE");
        const maxAllowed = Math.max(0, round2(fee - round2(Number(now.feeNet) || 0)));
        return fail(res, 409, maxAllowed > 0 ? `That is more than the fee still to receive (₹${maxAllowed}).` : "The entry fee is already fully received.", maxAllowed > 0 ? "OVER_FEE" : "FEE_PAID", { maxAllowed });
    } catch (error) {
        console.error("Fee record failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/registrations/:id/fee-refunds   { amount, method?, reference?, note?, requestId? }
router.post("/:id/fee-refunds", protect, requirePermission("registrations.feeAdjust", { amount: true }), async (req, res) => {
    try {
        const loaded = await loadForFee(req, res);
        if (!loaded) return;
        const { reg } = loaded;
        const parsed = L.parseEntryBody(req.body, { kind: "refund" });
        if (!parsed.ok) return fail(res, 400, parsed.message, "INVALID_AMOUNT");
        const entry = parsed.entry;
        const filter = { _id: reg._id, feeNet: { $gte: round2(entry.amount) - EPS } };
        if (entry.requestId) filter["feeEntries.requestId"] = { $ne: entry.requestId };
        const result = await Registration.updateOne(filter, { $push: { feeEntries: lineFor(entry, req.admin) }, $inc: { feeRefunded: entry.amount, feeNet: -entry.amount } });
        if (result.matchedCount === 1 || result.modifiedCount === 1) {
            res.locals.auditDetail = "entry fee refund recorded";
            return replyWith(res, reg._id, req.admin.role, "Refund recorded.", 201);
        }
        const now = await Registration.findById(reg._id).lean();
        if (!now) return fail(res, 404, "Registration not found.");
        if (entry.requestId && (now.feeEntries || []).some((e) => e.requestId === entry.requestId)) return replyWith(res, reg._id, req.admin.role, "This refund was already recorded.", 200, { duplicate: true });
        const maxAllowed = Math.max(0, round2(Number(now.feeNet) || 0));
        return fail(res, 409, maxAllowed > 0 ? `You can give back at most ₹${maxAllowed}.` : "There is no entry fee left to give back for this team.", "OVER_REFUND", { maxAllowed });
    } catch (error) {
        console.error("Fee refund failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/registrations/:id/fee-waiver   { waived: true | false, note? }
router.post("/:id/fee-waiver", protect, requirePermission("registrations.feeAdjust"), async (req, res) => {
    try {
        const loaded = await loadForFee(req, res);
        if (!loaded) return;
        const { reg } = loaded;
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        if (typeof body.waived !== "boolean") return fail(res, 400, "Send waived: true or false.", "INVALID_WAIVER");
        const note = body.note === undefined || body.note === null || body.note === "" ? "" : typeof body.note === "string" && body.note.trim().length <= 200 ? body.note.trim() : null;
        if (note === null) return fail(res, 400, "The note is too long (200 characters at most).", "INVALID_WAIVER");
        if (body.waived) {
            if (reg.feeWaived === true) { res.locals.auditDetail = "already waived (no change)"; return replyWith(res, reg._id, req.admin.role, "The fee is already waived."); }
            const result = await Registration.updateOne(
                { _id: reg._id, feeWaived: { $ne: true }, feeNet: { $not: { $gt: EPS } } },
                { $set: { feeWaived: true }, $push: { feeEntries: lineFor({ kind: "waiver", note }, req.admin) } }
            );
            if (!(result.matchedCount === 1 || result.modifiedCount === 1)) return fail(res, 409, "Money was received for this team. Give it back first (or keep the fee).", "MONEY_HELD");
            res.locals.auditDetail = "entry fee waived";
            return replyWith(res, reg._id, req.admin.role, "Entry fee waived.");
        }
        if (reg.feeWaived !== true) { res.locals.auditDetail = "not waived (no change)"; return replyWith(res, reg._id, req.admin.role, "The fee is not waived."); }
        await Registration.updateOne({ _id: reg._id, feeWaived: true }, { $set: { feeWaived: false }, $push: { feeEntries: lineFor({ kind: "waiver-removed", note }, req.admin) } });
        res.locals.auditDetail = "entry fee waiver removed";
        return replyWith(res, reg._id, req.admin.role, "Waiver removed.");
    } catch (error) {
        console.error("Fee waiver failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
