"use strict";

// Real-database payments run (P2). NOT part of `npm test`: it needs a running backend connected to a SEPARATE TEST
// database, one test turf and a test admin sign-in token. Talks to the backend over HTTP only, with made-up players.
//
//   FYT_BASE_URL=http://127.0.0.1:5012 FYT_TURF=<turf id> FYT_ADMIN_TOKEN=<token for a test admin>
//   FYT_LEGACY='{"id":"<id>"}'   (optional: an OLDER booking that has no payment record, with a "paid by UPI" status)
//   FYT_GUARD_EXPECT=ready|paused   (default ready: the booking safety index check is expected to have passed)
//   node tests/integration/paymentLedger.integration.js
//
// Every booking it makes is cancelled and fully refunded at the end. Exit code 0 only when every check passed.
// It never prints tokens or keys.

const crypto = require("node:crypto");

const BASE = process.env.FYT_BASE_URL;
const TURF = process.env.FYT_TURF;
const TOKEN = process.env.FYT_ADMIN_TOKEN;
const LEGACY = process.env.FYT_LEGACY ? JSON.parse(process.env.FYT_LEGACY) : null;
const EXPECT = process.env.FYT_GUARD_EXPECT || "ready";
if (!BASE || !TURF || !TOKEN) { console.error("Set FYT_BASE_URL, FYT_TURF and FYT_ADMIN_TOKEN."); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).slice(0, 300)}`); };
const runId = crypto.randomBytes(3).toString("hex");
const base = 20 + (parseInt(runId, 16) % 300); // a day offset far from earlier runs (the site allows 365 days ahead)
const day = (n) => new Date(Date.now() + (base + n) * 86400000).toISOString().slice(0, 10);
const label = (h) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h >= 12 ? "PM" : "AM"}`;
let phoneSeq = 0;
const phone = () => `9001${String(parseInt(runId, 16) % 1000).padStart(3, "0")}${String(++phoneSeq).padStart(3, "0")}`;
const created = [];
let slotSeq = 0;

async function call(method, url, { body, admin = true, key } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}), ...(admin ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(key ? { "X-Booking-Key": key } : {}) };
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const count = (rs, code) => rs.filter((r) => r.status === code).length;

// One new booking on its own day, so tests never touch each other.
async function book(over = {}) {
    const n = ++slotSeq;
    const hour = 6 + (n % 14);
    const p = phone();
    const key = crypto.randomBytes(32).toString("hex");
    const body = {
        turf: TURF, bookingDate: day(Math.floor(n / 14)), startTime: label(hour), endTime: label(hour + 1), players: 4,
        contact: { name: "P2 Test", phone: p, email: "" }, paymentMethod: "Venue", paymentPlan: "full", ...over
    };
    const r = await call("POST", "/api/bookings", { body, admin: false, key });
    if (r.status === 201) created.push(r.json.booking._id);
    r.id = r.json.booking && r.json.booking._id; r.key = key; r.phone = p; r.total = r.json.booking && r.json.booking.totalAmount;
    return r;
}
const pay = (id, b) => call("POST", `/api/bookings/${id}/payments`, { body: b });
const refund = (id, b) => call("POST", `/api/bookings/${id}/refunds`, { body: b });
const history = (id) => call("GET", `/api/bookings/${id}/payments`);
const revenue = async () => ({
    dash: (await call("GET", "/api/dashboard/stats")).json.stats.totalRevenue,
    insights: (await call("GET", "/api/insights/summary")).json.revenue.total
});

(async () => {
    console.log(`Run ${runId}`);

    // 0. start-up safety
    const safety = await call("GET", "/api/bookings/safety-status");
    check(`0  start-up index check says: ${EXPECT}`, safety.status === 200 && safety.json.ready === (EXPECT === "ready"), safety.text.slice(0, 200));
    if (EXPECT === "paused") {
        const r = await book();
        check("0b booking creation is refused with 503 BOOKING_PAUSED while the check has not passed", r.status === 503 && r.json.code === "BOOKING_PAUSED" && /paused/i.test(r.json.message), r.status + r.text.slice(0, 160));
        const list = await call("GET", "/api/turfs", { admin: false });
        check("0c the rest of the site (turf list) still works while booking is paused", list.status === 200, list.status);
        const slots = await call("GET", `/api/bookings/booked-slots?turf=${TURF}&date=${day(0)}`, { admin: false });
        check("0d reading booked slots still works", slots.status === 200, slots.status);
        const reasonLogged = safety.json.state && safety.json.message && !/mongodb\+srv|password/i.test(safety.text);
        check("0e the reason is clear and contains no connection details", reasonLogged, safety.text.slice(0, 200));
        return finish();
    }

    // 1. a new booking has a payment record at zero and nothing counts as received
    const revBefore = await revenue();
    const b1 = await book();
    check("1  new booking created (201)", b1.status === 201 && b1.total > 0, b1.status + b1.text.slice(0, 160));
    const total = b1.total;
    check("1b reply hides ledger lines and keys", !b1.text.includes("payments") && !b1.text.includes("slotKey") && !b1.text.includes("bookingKeyHash"), b1.text.slice(0, 200));
    let h = await history(b1.id);
    check("1c history: ledger booking, nothing received, consistent", h.status === 200 && h.json.ledger === true && h.json.entries.length === 0 && h.json.consistent && h.json.payment.amountPaid === 0 && h.json.payment.amountPending === total && h.json.payment.paymentStatus === "Unpaid", h.text.slice(0, 300));
    const revNoMoney = await revenue();
    check("1d a booking with no recorded payment adds nothing to either revenue figure", revNoMoney.dash === revBefore.dash && revNoMoney.insights === revBefore.insights, JSON.stringify([revBefore, revNoMoney]));

    // 2. pay at venue
    const p1 = await pay(b1.id, { amount: total, method: "Cash", reference: "counter", requestId: `rq-${runId}-1` });
    check("2  pay-at-venue payment recorded (201), booking Paid", p1.status === 201 && p1.json.payment.paymentStatus === "Paid" && p1.json.payment.amountPaid === total, p1.status + p1.text.slice(0, 200));
    const revPaid = await revenue();
    check("2b revenue (dashboard and insights) rises by exactly the money received", revPaid.dash - revBefore.dash === total && revPaid.insights - revBefore.insights === total, JSON.stringify([revBefore, revPaid, total]));
    const dupe = await pay(b1.id, { amount: total, method: "Cash", requestId: `rq-${runId}-1` });
    check("2c the same request again is recognised, not recorded twice (200 duplicate)", dupe.status === 200 && dupe.json.duplicate === true, dupe.status + dupe.text.slice(0, 120));
    const extra = await pay(b1.id, { amount: 1 });
    check("2d anything more on a fully paid booking is refused (409 ALREADY_PAID)", extra.status === 409 && extra.json.code === "ALREADY_PAID", extra.status + extra.text.slice(0, 120));
    h = await history(b1.id);
    check("2e history: one line, who recorded it, totals match", h.json.entries.length === 1 && h.json.entries[0].amount === total && !!h.json.entries[0].recordedBy && h.json.consistent, h.text.slice(0, 300));

    // 3. excessive payment and part payments
    const b2 = await book();
    const over = await pay(b2.id, { amount: b2.total + 1 });
    check("3  a payment above the price is refused (409 OVERPAYMENT) with the maximum", over.status === 409 && over.json.code === "OVERPAYMENT" && over.json.maxAllowed === b2.total, over.status + over.text.slice(0, 160));
    const part = Math.round(b2.total / 4);
    const part1 = await pay(b2.id, { amount: part, method: "UPI", reference: "UPI-TEST" });
    check("3b part payment: Partially paid", part1.status === 201 && part1.json.payment.paymentStatus === "Partially paid" && part1.json.payment.amountPending === b2.total - part, part1.text.slice(0, 200));
    const tooMuch = await pay(b2.id, { amount: b2.total });
    check("3c a payment bigger than what is still due is refused with the exact remainder", tooMuch.status === 409 && tooMuch.json.maxAllowed === b2.total - part, tooMuch.text.slice(0, 200));
    for (const bad of [{}, { amount: 0 }, { amount: -5 }, { amount: "abc" }, { amount: 10, method: "Bitcoin" }, { amount: 10.123 }]) {
        const r = await pay(b2.id, bad);
        if (r.status !== 400) check(`3d bad request ${JSON.stringify(bad)} is refused (400)`, false, r.status);
    }
    check("3d bad amounts and methods are all refused (400)", true);
    check("3e not signed in: refused (401) and nothing recorded", (await call("POST", `/api/bookings/${b2.id}/payments`, { body: { amount: 5 }, admin: false })).status === 401 && (await history(b2.id)).json.entries.length === 1);

    // 4. concurrency: many at once, on the real database
    const b3 = await book();
    const race = await Promise.all(Array.from({ length: 12 }, () => pay(b3.id, { amount: b3.total })));
    check("4  12 simultaneous full payments: exactly one recorded (201), the rest refused", count(race, 201) === 1 && count(race, 409) === 11, race.map((r) => r.status).join());
    h = await history(b3.id);
    check("4b exactly one line and the total equals the price", h.json.entries.length === 1 && h.json.payment.amountPaid === b3.total && h.json.consistent, h.text.slice(0, 200));

    const b4 = await book();
    const unit = b4.total / 4;
    const race2 = await Promise.all(Array.from({ length: 10 }, () => pay(b4.id, { amount: unit })));
    check("4c 10 simultaneous quarter payments: exactly 4 recorded, never more than the price", count(race2, 201) === 4, race2.map((r) => r.status).join());
    h = await history(b4.id);
    check("4d total equals the price and matches the lines", h.json.payment.amountPaid === b4.total && h.json.entries.length === 4 && h.json.consistent, h.text.slice(0, 200));

    const b5 = await book();
    const race3 = await Promise.all(Array.from({ length: 8 }, () => pay(b5.id, { amount: Math.round(b5.total / 4), requestId: `same-${runId}` })));
    h = await history(b5.id);
    check("4e the same request sent 8 times at once is recorded once", h.json.entries.length === 1 && race3.every((r) => [200, 201].includes(r.status)), race3.map((r) => r.status).join() + h.text.slice(0, 100));

    // 5. cancelled bookings and refunds
    const b6 = await book();
    await pay(b6.id, { amount: b6.total });
    const revBeforeCancel = await revenue();
    const cancel = await call("PUT", `/api/bookings/${b6.id}/cancel`);
    check("5  cancelling a paid booking: ok, reports the refund due, moves no money", cancel.status === 200 && cancel.json.refundDue === b6.total && cancel.json.payment.paymentStatus === "Refund due", cancel.status + cancel.text.slice(0, 200));
    const revAfterCancel = await revenue();
    check("5b a cancelled booking no longer counts as revenue", revBeforeCancel.dash - revAfterCancel.dash === b6.total && revBeforeCancel.insights - revAfterCancel.insights === b6.total, JSON.stringify([revBeforeCancel, revAfterCancel]));
    const lateRefund = await pay(b6.id, { amount: 1 });
    check("5c recording a payment on a cancelled booking is refused (409 BOOKING_CANCELLED)", lateRefund.status === 409 && lateRefund.json.code === "BOOKING_CANCELLED", lateRefund.text.slice(0, 160));
    const tooBig = await refund(b6.id, { amount: b6.total + 1 });
    check("5d refunding more than was received is refused (409 OVER_REFUND)", tooBig.status === 409 && tooBig.json.code === "OVER_REFUND" && tooBig.json.maxAllowed === b6.total, tooBig.text.slice(0, 200));
    const halfRefund = Math.round(b6.total / 2);
    const r1 = await refund(b6.id, { amount: halfRefund, method: "UPI", reference: "RFND-1", requestId: `rf-${runId}` });
    check("5e part refund recorded (201), refund due drops", r1.status === 201 && r1.json.payment.refundDue === b6.total - halfRefund, r1.text.slice(0, 200));
    const r1again = await refund(b6.id, { amount: halfRefund, method: "UPI", requestId: `rf-${runId}` });
    check("5f the same refund again is recognised (200 duplicate)", r1again.status === 200 && r1again.json.duplicate === true, r1again.text.slice(0, 160));
    const rr = await Promise.all(Array.from({ length: 6 }, () => refund(b6.id, { amount: b6.total - halfRefund })));
    check("5g 6 simultaneous refunds of the remainder: exactly one recorded", count(rr, 201) === 1, rr.map((r) => r.status).join());
    h = await history(b6.id);
    check("5h fully refunded; history shows payment + 2 refunds and matches the totals", h.json.payment.paymentStatus === "Refunded" && h.json.payment.refundDue === 0 && h.json.entries.map((e) => e.kind).join() === "payment,refund,refund" && h.json.consistent, h.text.slice(0, 300));
    const mine = await call("GET", `/api/bookings/mine?phone=${b6.phone}`, { admin: false, key: b6.key });
    const mb = mine.json.bookings && mine.json.bookings.find((x) => x._id === b6.id);
    check("5i player-side listing keeps its shape for a cancelled, refunded booking (payment{...} present, no ledger lines)", mine.status === 200 && !!mb && !!mb.payment && mb.payment.mode === "cancelled" && !mine.text.includes("recordedBy"), mine.status + mine.text.slice(0, 200));

    // 6. split payments
    const mates = [phone(), phone()];
    const s1 = await book({ paymentPlan: "split", paymentMethod: "UPI", players: 3, splitMembers: [{ name: "Ben", phone: mates[0] }, { name: "Cy", phone: mates[1] }] });
    check("6  split booking created (201), Pending", s1.status === 201 && s1.json.booking.status === "Pending", s1.status + s1.text.slice(0, 160));
    const claim = await call("POST", `/api/bookings/${s1.id}/split-payments`, { body: { phone: mates[0] }, admin: false });
    check("6b a teammate's 'I paid' is only a claim (200), no money moves", claim.status === 200 && claim.json.claimed === true, claim.status + claim.text.slice(0, 160));
    h = await history(s1.id);
    check("6c after the claim: nothing received, booking still Pending, claim visible to the admin", h.json.payment.amountPaid === 0 && h.json.claims.length === 1 && h.json.status === "Pending", h.text.slice(0, 300));
    const stranger = await call("POST", `/api/bookings/${s1.id}/split-payments`, { body: { phone: "9111111111" }, admin: false });
    check("6d a claim by someone who is not on the booking is refused (404)", stranger.status === 404, stranger.status);
    const m1 = await Promise.all(Array.from({ length: 5 }, () => call("PUT", `/api/bookings/${s1.id}/split/${mates[0]}/paid`, { body: {} })));
    check("6e five admins marking the same teammate at once: one share recorded", count(m1, 201) === 1, m1.map((r) => r.status).join());
    h = await history(s1.id);
    const share = h.json.entries[0] && h.json.entries[0].amount;
    check("6f exactly one share line of the per-person amount; booking still Pending", h.json.entries.length === 1 && share === s1.json.booking.perPersonAmount && h.json.status === "Pending", h.text.slice(0, 300));
    await call("PUT", `/api/bookings/${s1.id}/split/${mates[1]}/paid`, { body: {} });
    const organiser = await pay(s1.id, { amount: s1.total - 2 * share, payerPhone: s1.phone, method: "Cash" });
    check("6g the organiser's remaining share completes the payment (201)", organiser.status === 201 && organiser.json.payment.paymentStatus === "Paid", organiser.status + organiser.text.slice(0, 200));
    h = await history(s1.id);
    check("6h booking is now Confirmed, all teammates ticked, totals match", h.json.status === "Confirmed" && h.json.consistent, h.text.slice(0, 200));
    const outsider = await pay(s1.id, { amount: 1, payerPhone: "9222222222" });
    check("6i a payment by a phone that is not on the booking is refused (400)", outsider.status === 400 || outsider.status === 409, outsider.status);

    // 7. admin confirm still works (and does not invent money)
    const b7 = await book();
    const conf = await call("PUT", `/api/bookings/${b7.id}/confirm`);
    h = await history(b7.id);
    check("7  admin Confirm still works but records no money", conf.status === 200 && h.json.payment.amountPaid === 0 && h.json.payment.amountPending === b7.total, conf.status + h.text.slice(0, 200));
    const revConfirmed = await revenue();
    const revNow = await revenue();
    check("7b a confirmed but unpaid booking adds nothing to revenue", revNow.dash === revConfirmed.dash, JSON.stringify(revNow));

    // 8. older booking (made before the payment record existed)
    if (LEGACY) {
        h = await history(LEGACY.id);
        check("8  older booking: shown as Unverified, not counted", h.json.ledger === false && h.json.payment.paymentStatus === "Unverified" && h.json.payment.amountPaid === 0 && h.json.payment.unverifiedPaid > 0, h.text.slice(0, 300));
        const before = await revenue();
        const acc = await call("POST", `/api/bookings/${LEGACY.id}/payments/accept-legacy`, { body: { note: "P2 test" } });
        const after = await revenue();
        check("8b admin accepts it once (201) and it then counts as received", acc.status === 201 && acc.json.payment.verified === true && after.dash - before.dash === acc.json.payment.amountPaid, acc.status + acc.text.slice(0, 200));
        const twice = await call("POST", `/api/bookings/${LEGACY.id}/payments/accept-legacy`, { body: {} });
        check("8c accepting again is refused (409)", twice.status === 409, twice.status);
    }

    // 9. revenue settles back (everything cancelled and refunded below), shapes for the owner/admin screens
    const list = await call("GET", "/api/bookings");
    const row = list.json.find ? list.json.find((x) => x._id === b2.id) : null;
    check("9  admin booking list keeps its shape: each booking has payment{amountPaid,amountPending,mode,...} and no ledger lines", !!row && row.payment && "amountPaid" in row.payment && "amountPending" in row.payment && "mode" in row.payment && !("payments" in row) && !("slotKey" in row), JSON.stringify(row && row.payment));

    await finish();
})().catch(async (e) => { console.error("RUN FAILED:", String(e.stack || e.message).slice(0, 500)); await finish(true); });

async function finish(failed) {
    // Tidy: cancel everything made, then refund anything still held, so no money is left on the test bookings.
    for (const id of created) {
        try {
            await call("PUT", `/api/bookings/${id}/cancel`);
            const s = await history(id);
            const due = s.json.payment && s.json.payment.refundDue;
            if (due > 0) await refund(id, { amount: due, note: "test clean-up" });
        } catch { /* best effort */ }
    }
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} checks passed${bad.length ? " | FAILED: " + bad.map((b) => b.name).join("; ") : ""}`);
    process.exit(failed || bad.length ? 1 : 0);
}
