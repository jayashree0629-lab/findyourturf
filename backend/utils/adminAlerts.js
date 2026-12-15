"use strict";

// Raises in-app admin alerts (P4 Step 7). Best-effort by design: if an alert cannot be saved, the thing that caused it (a booking
// cancelled, a team registered...) is NOT undone and the page does not break. Nothing is sent outside the server.
//
// Wording is fixed here. Callers pass only ids; no phone number, name, e-mail or typed text ever goes into an alert.

const CATALOG = Object.freeze({
    refund_due: { severity: "warning", title: "Refund due", detail: "A cancelled booking still holds money that should be refunded.", audience: ["owner", "manager"] },
    payment_claim: { severity: "info", title: "Payment claim waiting", detail: "A teammate says they have paid. Check it and record the payment.", audience: ["owner", "manager", "staff"] },
    new_registration: { severity: "info", title: "New team registration", detail: "A team registered for an event.", audience: ["owner", "manager", "staff"] },
    waitlisted_team: { severity: "info", title: "Team on the waiting list", detail: "An event is full, so a team joined the waiting list.", audience: ["owner", "manager", "staff"] },
    sign_in_locked: { severity: "critical", title: "Sign-in locked", detail: "An admin sign-in was locked after repeated wrong passwords.", audience: ["owner"] },
    ledger_mismatch: { severity: "critical", title: "Payment totals do not match", detail: "A booking's running totals disagree with its payment lines. Ask a developer to check.", audience: ["owner", "manager"] }
});

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// The place alerts are written to. Replaced in tests.
let sink = async (alert) => {
    const mongoose = require("mongoose");
    if (mongoose.connection.readyState !== 1) return;
    const AdminAlert = require("../models/AdminAlert");
    if (alert.dedupeKey) {
        // one alert per event: the first one wins, later identical events change nothing
        await AdminAlert.updateOne({ dedupeKey: alert.dedupeKey }, { $setOnInsert: alert }, { upsert: true });
    } else {
        await AdminAlert.create(alert);
    }
};

function setAlertSink(fn) {
    const previous = sink;
    sink = fn;
    return previous;
}

// type: a key of CATALOG.  targets: { booking: "<24-char id>", ... } (anything that is not an id is dropped).
// dedupe: any short string that is the same for the same event (for example the booking id).
async function raise(type, { targets, dedupe } = {}) {
    try {
        const base = CATALOG[type];
        if (!base) return false;
        const clean = {};
        for (const [name, value] of Object.entries(targets || {})) if (typeof value === "string" && OBJECT_ID.test(value)) clean[name] = value;
        await sink({
            type, severity: base.severity, title: base.title, detail: base.detail, audience: [...base.audience],
            ...(Object.keys(clean).length ? { targets: clean } : {}),
            ...(dedupe ? { dedupeKey: `${type}:${String(dedupe).slice(0, 80)}` } : {}),
            readBy: [], createdAt: new Date()
        });
        return true;
    } catch (error) {
        console.error("[alerts] could not raise an alert:", (error && error.name) || "Error");
        return false;
    }
}

module.exports = { raise, setAlertSink, CATALOG };
