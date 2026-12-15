"use strict";

// P4 Step 7: read the admin ACTIVITY LOG.   Mounted at /api/admin/activity.   OWNER only (activity.view).
//
//   GET /          lines, newest first, paged and filtered
//   GET /summary   the last day (or up to a week) in numbers: how many succeeded, failed, were refused; who was refused what
//
// The log is append-only (models/AuditLog.js): there is no route here, or anywhere, that edits or deletes a line. Lines older than
// 12 months are removed by the database itself. A line holds: when, which admin (id, e-mail, role), the permission name (action),
// the route pattern, ids from the address, the outcome (success / failed / denied), the HTTP status, the NAMES of the fields that
// were sent (never the values), the amount for money actions, fixed-wording detail, a fixed-wording reason and a shortened IP.
// It never holds passwords, tokens, phone numbers or typed text, so there is nothing secret to show here.
// Viewing the log is itself written to the log (as "activity.view").

const express = require("express");
const AuditLog = require("../models/AuditLog");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const Q = require("../utils/reportQuery");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const OUTCOMES = ["success", "failed", "denied"];
const MAX_LIMIT = 50;
// The names under which routes keep an id from their address (see utils/audit.js targetsOf).
const TARGET_NAMES = ["id", "eventId", "matchId", "booking", "registration", "event", "admin", "player", "turf", "order"];

const entryView = (l) => ({
    id: String(l._id),
    at: l.at,
    admin: { id: l.adminId ? String(l.adminId) : null, email: l.adminEmail || "", role: l.adminRole || "" },
    action: l.action,
    method: l.method,
    route: l.route,
    targets: l.targets && typeof l.targets === "object" ? (l.targets instanceof Map ? Object.fromEntries(l.targets) : l.targets) : {},
    outcome: l.outcome,
    status: l.status,
    fields: l.fields || [],
    ...(l.amount !== undefined ? { amount: l.amount } : {}),
    detail: l.detail || "",
    reason: l.reason || "",
    ip: l.ip || ""
});

// GET /api/admin/activity?from&to&admin&action&outcome&target&page&limit
router.get("/", protect, requirePermission("activity.view", { audit: true }), async (req, res) => {
    try {
        const q = req.query;
        if (!Q.stringsOnly(q, ["from", "to", "admin", "action", "outcome", "target", "page", "limit"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const scope = Q.parseScope({ from: q.from, to: q.to }, { defaultRange: false });
        if (!scope.ok) return fail(res, 400, scope.message, "INVALID_QUERY");
        const filter = {};
        const range = Q.rangeOn(scope, "cash");
        if (range) filter.at = range;
        if (q.admin) { if (!Q.isId(q.admin)) return fail(res, 400, "Invalid admin id.", "INVALID_QUERY"); filter.adminId = Q.oid(q.admin); }
        if (q.action) {
            if (!/^[A-Za-z0-9._-]{1,60}$/.test(q.action)) return fail(res, 400, "Invalid action.", "INVALID_QUERY");
            filter.action = q.action;
        }
        if (q.outcome) { if (!OUTCOMES.includes(q.outcome)) return fail(res, 400, `outcome must be one of: ${OUTCOMES.join(", ")}.`, "INVALID_QUERY"); filter.outcome = q.outcome; }
        if (q.target) {
            if (!Q.isId(q.target)) return fail(res, 400, "Invalid target id.", "INVALID_QUERY");
            filter.$or = TARGET_NAMES.map((name) => ({ [`targets.${name}`]: q.target }));
        }
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20));
        const page = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));
        const [total, rows] = await Promise.all([
            AuditLog.countDocuments(filter),
            AuditLog.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean()
        ]);
        res.locals.auditDetail = "activity log viewed";
        res.json({ success: true, entries: rows.map(entryView), total, page, limit, hasMore: page * limit < total, retentionMonths: 12 });
    } catch (error) {
        console.error("[activity] list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// GET /api/admin/activity/summary?hours=24   (1 to 168)
router.get("/summary", protect, requirePermission("activity.view", { audit: true }), async (req, res) => {
    try {
        if (!Q.stringsOnly(req.query, ["hours"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        let hours = 24;
        if (req.query.hours !== undefined) {
            hours = Number(req.query.hours);
            if (!/^\d+$/.test(req.query.hours) || hours < 1 || hours > 168) return fail(res, 400, "hours must be a whole number from 1 to 168.", "INVALID_QUERY");
        }
        const since = new Date(Date.now() - hours * 3600000);
        const base = { at: { $gte: since } };
        const [success, failed, denied, deniedRows, loginFailed, locks] = await Promise.all([
            AuditLog.countDocuments({ ...base, outcome: "success" }),
            AuditLog.countDocuments({ ...base, outcome: "failed" }),
            AuditLog.countDocuments({ ...base, outcome: "denied" }),
            AuditLog.find({ ...base, outcome: "denied" }).sort({ at: -1 }).limit(500).lean(),
            AuditLog.countDocuments({ ...base, action: "auth.login", outcome: "failed" }),
            AuditLog.countDocuments({ ...base, action: "auth.lock" })
        ]);
        const byAction = new Map();
        for (const l of deniedRows) {
            const g = byAction.get(l.action) || { action: l.action, count: 0, admins: new Set() };
            g.count += 1; if (l.adminEmail) g.admins.add(l.adminEmail);
            byAction.set(l.action, g);
        }
        res.locals.auditDetail = "activity summary viewed";
        res.json({
            success: true, hours, since,
            totals: { success, failed, denied, failedSignIns: loginFailed, signInLocks: locks },
            deniedByAction: [...byAction.values()].map((g) => ({ action: g.action, count: g.count, admins: g.admins.size })).sort((a, b) => b.count - a.count).slice(0, 20),
            note: "deniedByAction looks at the 500 most recent refusals."
        });
    } catch (error) {
        console.error("[activity] summary failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
