"use strict";

// P4 Step 7: in-app admin NOTIFICATIONS.   Mounted at /api/admin/notifications.   Every admin role (notifications.view): each
// admin sees the alerts meant for their role. There is no e-mail, SMS or push (no outside provider yet): the admin site shows these
// in a bell / list and may poll GET /count every minute or so.
//
//   GET /            the alerts for my role, newest first, paged; `read` says whether I have read each one
//   GET /count       how many unread alerts I have
//   POST /read-all   mark every alert for my role as read (for me only)
//   POST /:id/read   mark one alert as read (for me only)
//
// Alerts are raised by the server (utils/adminAlerts.js) in fixed wording with ids only. The only change an admin can make is to
// mark them read, which adds their own id to the alert's readBy list (one admin's reading never hides it from another).

const express = require("express");
const AdminAlert = require("../models/AdminAlert");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const Q = require("../utils/reportQuery");

const router = express.Router();

const SERVER_ERROR = { success: false, message: "Something went wrong. Please try again." };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, ...(code ? { code } : {}) });
const TYPES = ["refund_due", "payment_claim", "new_registration", "waitlisted_team", "sign_in_locked", "ledger_mismatch"];
const MAX_LIMIT = 50;

const view = (a, me) => ({
    id: String(a._id),
    type: a.type,
    severity: a.severity,
    title: a.title,
    detail: a.detail || "",
    targets: a.targets && typeof a.targets === "object" ? (a.targets instanceof Map ? Object.fromEntries(a.targets) : a.targets) : {},
    read: (a.readBy || []).some((id) => String(id) === String(me)),
    createdAt: a.createdAt
});

// GET /api/admin/notifications?unread=1&type=&page=&limit=
router.get("/", protect, requirePermission("notifications.view"), async (req, res) => {
    try {
        const q = req.query;
        if (!Q.stringsOnly(q, ["unread", "type", "page", "limit"])) return fail(res, 400, "Invalid search.", "INVALID_QUERY");
        const me = req.admin.adminId;
        const filter = { audience: req.admin.role };
        if (q.type) { if (!TYPES.includes(q.type)) return fail(res, 400, `type must be one of: ${TYPES.join(", ")}.`, "INVALID_QUERY"); filter.type = q.type; }
        if (q.unread !== undefined) {
            if (!["0", "1"].includes(q.unread)) return fail(res, 400, "unread must be 0 or 1.", "INVALID_QUERY");
            if (q.unread === "1") filter.readBy = { $ne: Q.oid(me) };
        }
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(q.limit, 10) || 20));
        const page = Math.min(1000, Math.max(1, parseInt(q.page, 10) || 1));
        const [total, unreadCount, rows] = await Promise.all([
            AdminAlert.countDocuments(filter),
            AdminAlert.countDocuments({ audience: req.admin.role, readBy: { $ne: Q.oid(me) } }),
            AdminAlert.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean()
        ]);
        res.json({ success: true, notifications: rows.map((a) => view(a, me)), total, unreadCount, page, limit, hasMore: page * limit < total });
    } catch (error) {
        console.error("[notifications] list failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// GET /api/admin/notifications/count
router.get("/count", protect, requirePermission("notifications.view"), async (req, res) => {
    try {
        const unread = await AdminAlert.countDocuments({ audience: req.admin.role, readBy: { $ne: Q.oid(req.admin.adminId) } });
        res.json({ success: true, unread });
    } catch (error) {
        console.error("[notifications] count failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/notifications/read-all
router.post("/read-all", protect, requirePermission("notifications.view", { audit: false }), async (req, res) => {
    try {
        const me = Q.oid(req.admin.adminId);
        const result = await AdminAlert.updateMany({ audience: req.admin.role, readBy: { $ne: me } }, { $addToSet: { readBy: me } });
        res.json({ success: true, marked: (result && (result.modifiedCount ?? result.nModified)) || 0 });
    } catch (error) {
        console.error("[notifications] read-all failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

// POST /api/admin/notifications/:id/read
router.post("/:id/read", protect, requirePermission("notifications.view", { audit: false }), async (req, res) => {
    try {
        if (!Q.isId(req.params.id)) return fail(res, 404, "Notification not found.");
        const me = Q.oid(req.admin.adminId);
        const result = await AdminAlert.updateOne({ _id: Q.oid(req.params.id), audience: req.admin.role }, { $addToSet: { readBy: me } });
        if (!result || !result.matchedCount) return fail(res, 404, "Notification not found.");
        res.json({ success: true });
    } catch (error) {
        console.error("[notifications] read failed:", error && error.name);
        res.status(500).json(SERVER_ERROR);
    }
});

module.exports = router;
