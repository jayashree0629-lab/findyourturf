"use strict";

// Writes the admin activity log. Best-effort by design: if the log cannot be written, the admin's action is NOT undone and
// the page does not break (the failure is printed in the server log without any secret). Nothing here reads the database.

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const MAX_FIELDS = 30;

// "203.0.113.57" -> "203.0.113.x";  "2001:db8:1:2:3:4:5:6" -> "2001:db8:1:x". Enough to see a pattern, not a person.
function shortenIp(value) {
    const ip = String(value || "").replace(/^::ffff:/i, "");
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.replace(/\.\d{1,3}$/, ".x");
    if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + ":x";
    return "";
}

// Names of the fields in a request body. Never the values. Anything that looks like a secret is left out.
function fieldNames(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
    return Object.keys(body)
        .filter((key) => !/pass|token|secret|key|otp/i.test(key))
        .slice(0, MAX_FIELDS)
        .map((key) => String(key).slice(0, 40));
}

// Only 24-character ids from the address, under the names the route gave them. Phone numbers, owner links and other
// free-text parts of an address are not kept.
function targetsOf(params) {
    const out = {};
    for (const [name, value] of Object.entries(params || {})) {
        if (typeof value === "string" && OBJECT_ID.test(value)) out[name] = value;
    }
    return Object.keys(out).length ? out : undefined;
}

// Builds the stored line for one finished request.
function buildEntry(req, res, { action, outcome, reason = "", withAmount = false }) {
    const admin = req.admin || {};
    const entry = {
        at: new Date(),
        adminId: /^[a-f0-9]{24}$/i.test(admin.adminId || "") ? admin.adminId : null,
        adminEmail: admin.email || "",
        adminRole: admin.role || "",
        action,
        method: req.method,
        route: `${req.baseUrl || ""}${(req.route && req.route.path) || ""}`.slice(0, 200),
        targets: targetsOf(req.params),
        outcome,
        status: res.statusCode,
        fields: ["POST", "PUT", "PATCH"].includes(req.method) ? fieldNames(req.body) : undefined,
        reason,
        ip: shortenIp(req.ip)
    };
    // A handler may add what it did, in fixed wording (never a typed value): res.locals.auditDetail = "role staff -> manager",
    // res.locals.auditTargets = { admin: "<24-character id>" }.
    const locals = (res && res.locals) || {};
    if (typeof locals.auditDetail === "string") entry.detail = locals.auditDetail.replace(/[\u0000-\u001F]/g, " ").slice(0, 200);
    const extra = targetsOf(locals.auditTargets);
    if (extra) entry.targets = { ...(entry.targets || {}), ...extra };
    if (withAmount) {
        const amount = Number(req.body && req.body.amount);
        if (Number.isFinite(amount) && amount >= 0 && amount < 1e9) entry.amount = amount;
    }
    return entry;
}

// A line for something that is not an authorised admin route: a sign-in. `admin` is the account when it is known (never a typed
// e-mail for an unknown account). The reason is fixed wording.
function buildEvent(req, { action, outcome, status, reason = "", admin = null, detail }) {
    const entry = {
        at: new Date(),
        adminId: admin && /^[a-f0-9]{24}$/i.test(String(admin._id || "")) ? String(admin._id) : null,
        adminEmail: (admin && admin.email) || "",
        adminRole: (admin && admin.role) || "",
        action,
        method: req.method,
        route: `${req.baseUrl || ""}${(req.route && req.route.path) || ""}`.slice(0, 200),
        outcome,
        status,
        reason: String(reason).slice(0, 120),
        ip: shortenIp(req.ip)
    };
    if (detail) entry.detail = String(detail).replace(/[\u0000-\u001F]/g, " ").slice(0, 200);
    return entry;
}

// The place lines are written to. Replaced in tests.
let sink = async (entry) => {
    const mongoose = require("mongoose");
    if (mongoose.connection.readyState !== 1) return; // no database connection (unit tests): nothing to write to
    await require("../models/AuditLog").create(entry);
};

function setAuditSink(fn) {
    const previous = sink;
    sink = fn;
    return previous;
}

async function record(entry) {
    try {
        await sink(entry);
    } catch (error) {
        console.error("[audit] could not write a log line:", (error && error.name) || "Error");
    }
}

module.exports = { record, buildEntry, buildEvent, setAuditSink, shortenIp, fieldNames, targetsOf };
