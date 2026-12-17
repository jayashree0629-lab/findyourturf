"use strict";

// Payment ledger rules (P2). Pure functions, no database.
//
// Money is only ever counted when an admin records it. Every booking made after this change ("ledger booking")
// carries an append-only list of payments and refunds plus two running totals that are changed in the SAME database
// operation that appends the entry, so the totals can never disagree with the list:
//   receivedTotal   money received so far (sum of payment entries)
//   refundedTotal   money given back so far (sum of refund entries)
//   net money held = receivedTotal - refundedTotal
// Bookings made before this change ("legacy bookings") have no ledger. What they appear to have paid is UNVERIFIED:
// it is shown, but not counted as revenue, until an admin accepts it.

const METHODS = Object.freeze(["Cash", "UPI", "Card", "Other"]);
const MAX_AMOUNT = 1000000;

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Whole rupees or paise only, positive, sane size. Returns { ok, value } or { ok:false, message }.
function parseAmount(raw) {
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean" || typeof raw === "object") {
        return { ok: false, message: "Enter the amount in rupees." };
    }
    const n = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (!Number.isFinite(n) || n <= 0) return { ok: false, message: "The amount must be more than zero." };
    if (n > MAX_AMOUNT) return { ok: false, message: "That amount is too large." };
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { ok: false, message: "Use at most two decimal places." };
    return { ok: true, value: round2(n) };
}

function cleanText(raw, max) {
    if (raw === undefined || raw === null) return "";
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    return text.length > max ? null : text;
}

// requestId: a client-made label that makes retries safe (the same request can never be recorded twice).
function parseRequestId(raw) {
    if (raw === undefined || raw === null || raw === "") return { ok: true, value: "" };
    if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{6,64}$/.test(raw)) {
        return { ok: false, message: "requestId must be 6-64 letters, digits, - or _." };
    }
    return { ok: true, value: raw };
}

// Validates the body of "record a payment" / "record a refund". Returns { ok, entry } or { ok:false, message }.
function parseEntryBody(body, { kind }) {
    const b = body && typeof body === "object" ? body : {};
    const amount = parseAmount(b.amount);
    if (!amount.ok) return amount;

    const method = b.method === undefined || b.method === null || b.method === "" ? "Cash" : b.method;
    if (!METHODS.includes(method)) return { ok: false, message: `Payment method must be one of: ${METHODS.join(", ")}.` };

    const reference = cleanText(b.reference, 80);
    if (reference === null) return { ok: false, message: "The reference is too long (80 characters at most)." };
    const note = cleanText(b.note, 200);
    if (note === null) return { ok: false, message: "The note is too long (200 characters at most)." };
    const payerName = cleanText(b.payerName, 80);
    if (payerName === null) return { ok: false, message: "The payer name is too long (80 characters at most)." };
    const requestId = parseRequestId(b.requestId);
    if (!requestId.ok) return requestId;

    return {
        ok: true,
        entry: { kind, amount: amount.value, method, reference, note, payerName, requestId: requestId.value }
    };
}

const netHeld = (b) => round2((Number(b && b.receivedTotal) || 0) - (Number(b && b.refundedTotal) || 0));
const isLedger = (b) => !!b && b.paymentModel === "ledger";

// Does the list of entries add up to the booking's running totals? (Used by the history view and the tests.)
function reconcile(booking, entries) {
    const list = Array.isArray(entries) ? entries : [];
    const payments = round2(list.filter((e) => e.kind === "payment").reduce((s, e) => s + (Number(e.amount) || 0), 0));
    const refunds = round2(list.filter((e) => e.kind === "refund").reduce((s, e) => s + (Number(e.amount) || 0), 0));
    const received = round2(Number(booking && booking.receivedTotal) || 0);
    const refunded = round2(Number(booking && booking.refundedTotal) || 0);
    return {
        consistent: payments === received && refunds === refunded && refunded <= received,
        payments, refunds, receivedTotal: received, refundedTotal: refunded
    };
}

// MongoDB expression: money actually held for one booking = received - refunded (never below 0), counted only for
// ledger bookings. Older bookings count 0 until an admin accepts them. Used by every revenue figure.
const HELD_EXPR = {
    $cond: [
        { $eq: ["$paymentModel", "ledger"] },
        { $max: [0, { $subtract: [{ $ifNull: ["$receivedTotal", 0] }, { $ifNull: ["$refundedTotal", 0] }] }] },
        0
    ]
};

module.exports = { HELD_EXPR, METHODS, MAX_AMOUNT, round2, parseAmount, parseEntryBody, parseRequestId, netHeld, isLedger, reconcile };
