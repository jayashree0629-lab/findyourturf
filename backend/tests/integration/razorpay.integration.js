"use strict";

// Real-database Razorpay run (TEST MODE, fake gateway). NOT part of `npm test`: it needs a running backend connected to a
// SEPARATE TEST database, started with the fake gateway switched on (FYT_TEST_MODE=1, RAZORPAY_MOCK=1, BOOKING_HOLD_SECONDS=10),
// one test turf and a test admin token. Talks to the backend over HTTP only, with made-up players. No real Razorpay call,
// no real money, never the main database.
//
//   FYT_BASE_URL=http://127.0.0.1:5021 FYT_ADMIN_TOKEN=<token> FYT_WEBHOOK_SECRET=<webhook secret> FYT_KEY_SECRET=<key secret>
//   FYT_HOLD_SECONDS=10 node tests/integration/razorpay.integration.js
//
// Every booking it makes is cancelled at the end. Exit code 0 only when every check passed. It never prints tokens or secrets.
const crypto = require("node:crypto");

const BASE = process.env.FYT_BASE_URL;
const TOKEN = process.env.FYT_ADMIN_TOKEN;
const WH = process.env.FYT_WEBHOOK_SECRET;
const KEYSECRET = process.env.FYT_KEY_SECRET;
const HOLD = Number(process.env.FYT_HOLD_SECONDS || 10);
if (!BASE || !TOKEN || !WH || !KEYSECRET || /onrender\.com/.test(BASE)) { console.error("Set FYT_BASE_URL (a TEST backend), FYT_ADMIN_TOKEN, FYT_WEBHOOK_SECRET, FYT_KEY_SECRET."); process.exit(2); }

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).slice(0, 700)}`); };
const runId = crypto.randomBytes(3).toString("hex");
const dayBase = 20 + (parseInt(runId, 16) % 300);
let dayNo = 0, phoneSeq = 0;
const day = () => new Date(Date.now() + (dayBase + ++dayNo) * 86400000).toISOString().slice(0, 10);
const phone = () => `9002${String(parseInt(runId, 16) % 1000).padStart(3, "0")}${String(++phoneSeq).padStart(3, "0")}`;
const everything = []; // every response text, scanned for leaked secrets at the end
const created = [];
const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

async function call(method, url, { body, admin = false, key, raw, headers = {} } = {}) {
    const h = { ...(body && !raw ? { "Content-Type": "application/json" } : {}), ...(admin ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(key ? { "X-Booking-Key": key } : {}), ...headers };
    const res = await fetch(BASE + url, { method, headers: h, body: raw !== undefined ? raw : body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    everything.push(text);
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json };
}
const mock = async (path, body) => (await call("POST", `/api/payments/razorpay/_mock/${path}`, { body })).json;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function webhook(event, payload, { id, secret = WH } = {}) {
    const raw = JSON.stringify({ event, payload });
    return call("POST", "/api/payments/razorpay/webhook", { raw, headers: { "Content-Type": "application/json", "X-Razorpay-Signature": hmac(secret, raw), "X-Razorpay-Event-Id": id || `evt_${crypto.randomBytes(8).toString("hex")}` } });
}

(async () => {
    const turfs = await call("GET", "/api/turfs");
    const turf = (turfs.json || []).find((t) => t.pricePerHour > 0 && t.openingTime && t.closingTime && t.status !== "Inactive" && t.available !== false) || (turfs.json || [])[0];
    if (!turf) { console.error("no test turf"); process.exit(2); }

    await mock("refund-outcome", { status: "processed" });
    await mock("fail-next", { clear: true });

    // One online booking; returns everything the player's phone would hold.
    async function bookOnline({ players = 1, split = null, addons = [], coupon } = {}) {
        const key = crypto.randomBytes(32).toString("hex");
        const p = phone();
        const d = day();
        const body = { turf: turf._id, bookingDate: d, startTime: "7:00 PM", endTime: "8:00 PM", players, useFloodlight: false, equipment: [], addons, paymentMethod: "Online", paymentPlan: split ? "split" : "full", splitMembers: split || [], contact: { name: "RzpTest " + runId, phone: p, email: "" }, ...(coupon ? { couponCode: coupon } : {}) };
        let r = await call("POST", "/api/bookings", { body, key });
        for (let tries = 0; r.status === 409 && tries < 5; tries += 1) { body.bookingDate = day(); r = await call("POST", "/api/bookings", { body, key }); } // a date used by an earlier run
        if (r.json.booking && r.json.booking._id) created.push({ id: r.json.booking._id, key, phone: p });
        return { r, key, phone: p, day: body.bookingDate, id: r.json.booking && r.json.booking._id, booking: r.json.booking };
    }
    const mine = async (b) => ((await call("GET", `/api/bookings/mine?phone=${b.phone}`, { key: b.key })).json.bookings || []).find((x) => x._id === b.id);
    const ledger = async (id) => (await call("GET", `/api/bookings/${id}/payments`, { admin: true })).json;
    const order = (b, extra = {}) => call("POST", "/api/payments/razorpay/order", { key: b.key, body: { bookingId: b.id, phone: b.phone, ...extra } });
    const verify = (b, orderId, pay, extra = {}) => call("POST", "/api/payments/razorpay/verify", { key: b.key, body: { orderId, paymentId: pay.id, signature: pay.signature, phone: b.phone, ...extra } });
    const status = (b, orderId) => call("GET", `/api/payments/razorpay/status?orderId=${orderId}&phone=${b.phone}`, { key: b.key });

    // ---------- configuration ----------
    const cfg = await call("GET", "/api/payments/razorpay/config");
    check("config: online payment is on in test mode, with a public key id and no secret", cfg.status === 200 && cfg.json.enabled === true && /^rzp_test_/.test(cfg.json.keyId) && cfg.json.mode === "mock" && cfg.json.holdSeconds === HOLD && !("secret" in cfg.json), JSON.stringify(cfg.json));

    // two bookings made now so their windows run out while the rest of the run goes on
    const expiring = await bookOnline();
    const lateOrderRes = await order(expiring);

    // ---------- booking creation ----------
    const full = await bookOnline();
    check("online booking: created as Pending with a payment window, method Online", full.r.status === 201 && full.booking.status === "Pending" && full.booking.paymentMethod === "Online" && !!full.booking.holdExpiresAt, full.r.status + JSON.stringify(full.r.json).slice(0, 120));
    const m0 = await mine(full);
    check("my bookings shows the countdown for an unpaid online booking", m0 && m0.holdRemainingSeconds > 0 && m0.holdRemainingSeconds <= HOLD && m0.payment.amountPaid === 0, JSON.stringify(m0 && { r: m0.holdRemainingSeconds, p: m0.payment }));
    const rival = await call("POST", "/api/bookings", { key: crypto.randomBytes(32).toString("hex"), body: { turf: turf._id, bookingDate: full.day, startTime: "7:00 PM", endTime: "8:00 PM", players: 1, paymentMethod: "Venue", contact: { name: "Rival", phone: phone(), email: "" } } });
    check("the held slot is locked: a second booking for it is refused (409)", rival.status === 409, rival.status);
    const venueDay = day();
    const venue = await call("POST", "/api/bookings", { key: crypto.randomBytes(32).toString("hex"), body: { turf: turf._id, bookingDate: venueDay, startTime: "7:00 PM", endTime: "8:00 PM", players: 1, paymentMethod: "Venue", contact: { name: "VenueTest " + runId, phone: phone(), email: "" } } });
    if (venue.json.booking) created.push({ id: venue.json.booking._id, key: "", phone: "" });
    check("pay at turf is unchanged: confirmed at once, no payment window", venue.status === 201 && venue.json.booking.status === "Confirmed" && !venue.json.booking.holdExpiresAt, venue.status);
    const adminConfirm = await call("PUT", `/api/bookings/${full.id}/confirm`, { admin: true });
    check("an unpaid online booking cannot be confirmed by hand", adminConfirm.status === 409 && adminConfirm.json.code === "AWAITING_PAYMENT", adminConfirm.status);

    // ---------- order: server-made amount, ownership, reuse ----------
    const total = full.booking.totalAmount;
    const wrongPhone = await call("POST", "/api/payments/razorpay/order", { key: full.key, body: { bookingId: full.id, phone: phone() } });
    const noKey = await call("POST", "/api/payments/razorpay/order", { body: { bookingId: full.id, phone: full.phone } });
    check("order: another phone, or no booking key, is refused (404)", wrongPhone.status === 404 && noKey.status === 404, `${wrongPhone.status} ${noKey.status}`);
    const o1 = await order(full, { amount: 1, currency: "USD", total: 1 });
    check("order: amount is the server's price in paise, whatever the caller sends", o1.status === 201 && o1.json.amount === Math.round(total * 100) && o1.json.currency === "INR" && /^order_/.test(o1.json.orderId) && /^rzp_test_/.test(o1.json.keyId) && o1.json.hold.remainingSeconds > 0, JSON.stringify(o1.json));
    const o1b = await order(full);
    check("order: asking again reuses the same open order (retry / refresh safe)", o1b.status === 200 && o1b.json.reused === true && o1b.json.orderId === o1.json.orderId, JSON.stringify(o1b.json));
    const venueOrder = await call("POST", "/api/payments/razorpay/order", { body: { bookingId: venue.json.booking._id, phone: "9000000000" } });
    check("order: a pay-at-turf booking cannot be paid online (404 for a stranger)", venueOrder.status === 404, venueOrder.status);

    // ---------- failed, cancelled and interrupted payments ----------
    const bad = await mock("pay", { orderId: o1.json.orderId, outcome: "failed", errorCode: "BAD_REQUEST_ERROR", errorDescription: "Your card was declined" });
    const st1 = await status(full, o1.json.orderId);
    check("failed payment: reported as failed with Razorpay's reason, nothing counted, booking still waiting", st1.json.state === "failed" && st1.json.payment.error.description === "Your card was declined" && st1.json.booking.status === "Pending" && st1.json.booking.payment.amountPaid === 0, JSON.stringify(st1.json).slice(0, 200));
    const forged = await verify(full, o1.json.orderId, { id: bad.id, signature: "0".repeat(64) });
    check("verify: a wrong signature is refused and nothing is confirmed", forged.status === 400 && forged.json.code === "SIGNATURE_INVALID", forged.status);
    const idStatusDismiss = await status(full, o1.json.orderId);
    check("dismissed checkout: status stays failed/pending, never paid", ["failed", "pending"].includes(idStatusDismiss.json.state), idStatusDismiss.json.state);

    // tampered amount: Razorpay's own record says a different amount than we asked for
    const t1 = await mock("pay", { orderId: o1.json.orderId, outcome: "captured" });
    await mock("tamper", { paymentId: t1.id, amount: 100 });
    const tampered = await verify(full, o1.json.orderId, t1);
    const afterTamper = await ledger(full.id);
    check("a payment whose amount does not match the order is refused and not counted", tampered.status === 409 && tampered.json.code === "PAYMENT_MISMATCH" && afterTamper.entries.length === 0, `${tampered.status} ${JSON.stringify(tampered.json).slice(0, 100)}`);

    // authorised only (capture temporarily fails): not money; then retry succeeds
    const o2 = await bookOnline();
    const oo2 = await order(o2);
    const authPay = await mock("pay", { orderId: oo2.json.orderId, outcome: "authorized" });
    await mock("fail-next", { status: 500, code: "SERVER_ERROR" });
    const v2a = await verify(o2, oo2.json.orderId, authPay);
    const l2a = await ledger(o2.id);
    check("authorised-but-not-captured is not money: not counted, booking not confirmed", l2a.entries.length === 0 && (await mine(o2)).status === "Pending", `${v2a.status} ${JSON.stringify(v2a.json).slice(0, 120)}`);
    const v2b = await verify(o2, oo2.json.orderId, authPay);
    check("retry after the gateway recovers: captured, counted and confirmed", v2b.json.state === "paid" && v2b.json.booking.status === "Confirmed", JSON.stringify(v2b.json).slice(0, 160));

    // ---------- success + idempotency ----------
    const good = await mock("pay", { orderId: o1.json.orderId, outcome: "captured" });
    const okv = await verify(full, o1.json.orderId, good);
    check("verified captured payment: booking Confirmed, ledger holds the full price, window cleared", okv.json.state === "paid" && okv.json.booking.status === "Confirmed" && okv.json.booking.payment.amountPaid === total && !okv.json.booking.holdExpiresAt && okv.json.payment.counted === true, JSON.stringify(okv.json).slice(0, 200));
    const again = await verify(full, o1.json.orderId, good);
    const lg = await ledger(full.id);
    check("verifying the same payment again (double click / retry) counts it only once", again.json.state === "paid" && lg.entries.length === 1 && lg.entries[0].source === "razorpay" && lg.entries[0].method === "Online" && lg.entries[0].amount === total, JSON.stringify(lg.entries));
    const orderAfter = await order(full);
    check("a fully paid booking cannot be paid again (409)", orderAfter.status === 409 && orderAfter.json.code === "ALREADY_PAID", orderAfter.status);
    const receipts = await call("GET", `/api/payments/razorpay/booking/${full.id}/payments?phone=${full.phone}`, { key: full.key });
    check("payment history / receipt for the player: captured payment with receipt number, failed attempts listed", receipts.json.payments.some((p) => p.status === "captured" && /^FYT-/.test(p.receiptNo) && p.counted) && receipts.json.payments.some((p) => p.status === "failed"), JSON.stringify(receipts.json).slice(0, 160));

    // ---------- webhooks ----------
    const w = await bookOnline();
    const ow = await order(w);
    const payW = await mock("pay", { orderId: ow.json.orderId, outcome: "captured" });
    const evt = `evt_${crypto.randomBytes(8).toString("hex")}`;
    const hookPayload = { payment: { entity: { id: payW.id, order_id: ow.json.orderId, amount: 1 } } }; // the body's own numbers are never used
    const bad1 = await webhook("payment.captured", hookPayload, { secret: "wrong-secret" });
    check("webhook: a wrong signature is refused (400) and changes nothing", bad1.status === 400 && (await ledger(w.id)).entries.length === 0, bad1.status);
    const h1 = await webhook("payment.captured", hookPayload, { id: evt });
    const mw = await mine(w);
    check("webhook payment.captured: an interrupted checkout is completed from Razorpay's own record", h1.status === 200 && mw.status === "Confirmed" && mw.payment.amountPaid === w.booking.totalAmount, `${h1.status} ${JSON.stringify(h1.json)}`);
    const h2 = await webhook("payment.captured", hookPayload, { id: evt });
    const h3 = await webhook("order.paid", { order: { entity: { id: ow.json.orderId } } });
    check("webhook: the same delivery again is acknowledged and ignored; order.paid for a paid order changes nothing", h2.status === 200 && h2.json.duplicate === true && h3.status === 200 && (await ledger(w.id)).entries.length === 1, `${JSON.stringify(h2.json)} ${h3.status}`);
    const f = await bookOnline();
    const of = await order(f);
    await mock("pay", { orderId: of.json.orderId, outcome: "failed", errorDescription: "Bank declined" });
    const hf = await webhook("payment.failed", { payment: { entity: { id: "pay_ignored", order_id: of.json.orderId } } });
    const adminList = await call("GET", "/api/admin/online-payments?status=failed&limit=50", { admin: true });
    check("webhook payment.failed: recorded as a failed attempt with details; booking not confirmed", hf.status === 200 && (await mine(f)).status === "Pending" && adminList.json.payments.some((p) => p.orderId === of.json.orderId && p.failure && p.failure.description === "Bank declined"), JSON.stringify(adminList.json).slice(0, 160));
    const foreign = await webhook("payment.captured", { payment: { entity: { id: "pay_x", order_id: "order_notours123" } } });
    check("webhook for an order this server never made is acknowledged and ignored", foreign.status === 200 && foreign.json.result === "unknown order", JSON.stringify(foreign.json));
    const noId = await call("POST", "/api/payments/razorpay/webhook", { raw: "{}", headers: { "X-Razorpay-Signature": hmac(WH, "{}") } });
    check("webhook without an event id is refused", noId.status === 400, noId.status);

    // ---------- split: one share online ----------
    const mate = phone();
    const sp = await bookOnline({ players: 2, split: [{ name: "Mate", phone: mate }] });
    const osp = await order(sp);
    const share = sp.booking.perPersonAmount;
    check("split booking: the online order is exactly one share", osp.status === 201 && osp.json.amount === Math.round(share * 100), `${osp.status} ${osp.json.amount} vs ${share}`);
    const psp = await mock("pay", { orderId: osp.json.orderId, outcome: "captured" });
    const vsp = await verify(sp, osp.json.orderId, psp);
    check("split booking: a paid share counts as money but the booking waits for the other shares", vsp.json.state === "paid" && vsp.json.booking.status === "Pending" && vsp.json.booking.payment.amountPaid === share && !vsp.json.booking.holdExpiresAt, JSON.stringify(vsp.json.booking && vsp.json.booking.payment));

    // ---------- payment window ----------
    await sleep(Math.max(0, HOLD * 1000 + 1500 - 0));
    const slots = await call("GET", `/api/bookings/booked-slots?turf=${turf._id}&date=${expiring.day}`);
    const gone = await mine(expiring);
    check("the payment window ends: unpaid online booking is cancelled (PaymentHoldExpired) and its slot opens again", gone && gone.status === "Cancelled" && gone.cancelReason === "PaymentHoldExpired" && !(slots.json.bookedSlots || []).includes("7:00 PM"), JSON.stringify(gone && { s: gone.status, r: gone.cancelReason }));
    const lateOrder = await order(expiring);
    check("an order for an expired booking is refused (410)", lateOrder.status === 410 && lateOrder.json.code === "HOLD_EXPIRED", lateOrder.status);
    const latePay = await mock("pay", { orderId: lateOrderRes.json.orderId, outcome: "captured" });
    const lateV = await verify(expiring, lateOrderRes.json.orderId, latePay);
    const lateLedger = await ledger(expiring.id);
    check("money that arrives after the window: captured at Razorpay but NOT counted, flagged as needing a refund", lateV.json.state === "unapplied" && lateLedger.entries.length === 0 && lateV.json.payment.needsRefund === true, JSON.stringify(lateV.json).slice(0, 200));
    const lateRefund = await call("POST", `/api/admin/online-payments/${latePay.id}/refund`, { admin: true, body: { requestId: `late_${runId}_1`, reason: "Payment window ended" } });
    check("that late payment is refunded through Razorpay; the ledger is untouched", lateRefund.status === 201 && lateRefund.json.refund.status === "processed" && (await ledger(expiring.id)).entries.length === 0, `${lateRefund.status} ${JSON.stringify(lateRefund.json).slice(0, 160)}`);

    // ---------- admin: list, summary, refunds ----------
    const detail = await call("GET", `/api/admin/online-payments/${good.id}`, { admin: true });
    check("admin: one payment shows Razorpay ids, status, booking link and turf", detail.status === 200 && detail.json.payment.paymentId === good.id && detail.json.payment.orderId === o1.json.orderId && detail.json.payment.counted === true && detail.json.payment.booking.id === full.id && !!detail.json.payment.booking.turf, JSON.stringify(detail.json).slice(0, 160));
    const summary = await call("GET", "/api/admin/online-payments/summary", { admin: true });
    check("admin: money by channel separates online (verified) from pay-at-turf; attention counters present", summary.status === 200 && summary.json.online.received >= total && typeof summary.json.payAtTurf.received === "number" && typeof summary.json.attention.failedAttempts === "number", JSON.stringify(summary.json).slice(0, 200));
    const search = await call("GET", `/api/admin/online-payments?q=${good.id}`, { admin: true });
    const badSearch = await call("GET", "/api/admin/online-payments?q=%24where", { admin: true });
    check("admin: search by payment id works; odd input is refused", search.json.total === 1 && badSearch.status === 400, `${search.json.total} ${badSearch.status}`);
    const noToken = await call("GET", "/api/admin/online-payments");
    check("admin routes need a sign-in", noToken.status === 401, noToken.status);

    const r1 = await call("POST", `/api/admin/online-payments/${good.id}/refund`, { admin: true, body: { amount: Math.floor(total / 2), requestId: `part_${runId}_1`, reason: "Partial test" } });
    const lgR = await ledger(full.id);
    check("partial refund: Razorpay confirmed it, so it is in the ledger as a refund", r1.status === 201 && r1.json.refund.status === "processed" && lgR.entries.filter((e) => e.kind === "refund").length === 1 && lgR.payment.refunded === Math.floor(total / 2), `${r1.status} ${JSON.stringify(r1.json).slice(0, 160)}`);
    const r1dup = await call("POST", `/api/admin/online-payments/${good.id}/refund`, { admin: true, body: { amount: Math.floor(total / 2), requestId: `part_${runId}_1` } });
    check("the same refund request sent twice makes only one refund", r1dup.status === 200 && r1dup.json.duplicate === true && (await ledger(full.id)).entries.filter((e) => e.kind === "refund").length === 1, `${r1dup.status} ${JSON.stringify(r1dup.json).slice(0, 100)}`);
    const over = await call("POST", `/api/admin/online-payments/${good.id}/refund`, { admin: true, body: { amount: total, requestId: `over_${runId}_1` } });
    check("refunding more than is left is refused (409 OVER_REFUND)", over.status === 409 && over.json.code === "OVER_REFUND", `${over.status} ${JSON.stringify(over.json)}`);
    // two refunds started at the same moment: together they may not exceed what is left
    const left = total - Math.floor(total / 2);
    const [ra, rb] = await Promise.all([1, 2].map((n) => call("POST", `/api/admin/online-payments/${good.id}/refund`, { admin: true, body: { amount: left, requestId: `race_${runId}_${n}` } })));
    const okCount = [ra, rb].filter((x) => x.status === 201).length;
    check("two simultaneous refunds for the remaining amount: exactly one succeeds", okCount === 1 && [ra, rb].some((x) => x.status === 409), `${ra.status} ${rb.status}`);
    const lgDone = await ledger(full.id);
    check("after refunds the ledger shows the money fully given back and never more than was received", lgDone.payment.refunded === total && lgDone.payment.amountPaid === 0, JSON.stringify(lgDone.payment));
    const refundStaffless = await call("POST", `/api/admin/online-payments/${good.id}/refund`, { body: { requestId: "x".repeat(8) } });
    check("refund without sign-in is refused", refundStaffless.status === 401, refundStaffless.status);

    // pending refund: never counted before Razorpay confirms; then confirmed by "check with Razorpay"
    const pr = await bookOnline(); const opr = await order(pr); const ppr = await mock("pay", { orderId: opr.json.orderId, outcome: "captured" }); const vpr = await verify(pr, opr.json.orderId, ppr); if (vpr.json.state !== "paid") console.log("DEBUG pending-refund setup:", vpr.status, JSON.stringify(vpr.json).slice(0, 300), JSON.stringify(opr.json).slice(0, 200));
    await mock("refund-outcome", { status: "pending" });
    const rp = await call("POST", `/api/admin/online-payments/${ppr.id}/refund`, { admin: true, body: { requestId: `pend_${runId}_1`, reason: "Pending test" } });
    const lgP = await ledger(pr.id);
    check("refund that Razorpay has not finished: shown as pending and NOT counted as refunded", rp.status === 201 && rp.json.refund.status === "pending" && lgP.payment.refunded === 0, `${rp.status} ${JSON.stringify(rp.json.refund)}`);
    await mock("settle-refund", { refundId: rp.json.refund.refundId, status: "processed" });
    const syncd = await call("POST", `/api/admin/online-payments/${ppr.id}/refunds/${rp.json.refund.id}/sync`, { admin: true });
    const lgP2 = await ledger(pr.id);
    check("'Check with Razorpay': once Razorpay says processed, the refund is counted (once)", syncd.json.refund.status === "processed" && lgP2.payment.refunded === pr.booking.totalAmount && lgP2.entries.filter((e) => e.kind === "refund").length === 1, JSON.stringify(syncd.json).slice(0, 160));
    const syncd2 = await call("POST", `/api/admin/online-payments/${ppr.id}/refunds/${rp.json.refund.id}/sync`, { admin: true });
    check("checking again does not count it twice", syncd2.json.refund.status === "processed" && (await ledger(pr.id)).entries.filter((e) => e.kind === "refund").length === 1, JSON.stringify(syncd2.json).slice(0, 100));
    // refund webhook for the same refund is harmless
    const hr = await webhook("refund.processed", { refund: { entity: { id: rp.json.refund.refundId, payment_id: ppr.id } } });
    check("webhook refund.processed for an already counted refund changes nothing", hr.status === 200 && (await ledger(pr.id)).entries.filter((e) => e.kind === "refund").length === 1, hr.status);
    // failed refund releases the amount
    await mock("refund-outcome", { status: "failed" });
    const fr = await bookOnline(); const ofr = await order(fr); const pfr = await mock("pay", { orderId: ofr.json.orderId, outcome: "captured" }); await verify(fr, ofr.json.orderId, pfr);
    const rf = await call("POST", `/api/admin/online-payments/${pfr.id}/refund`, { admin: true, body: { requestId: `fail_${runId}_1` } });
    await mock("refund-outcome", { status: "processed" });
    const rf2 = await call("POST", `/api/admin/online-payments/${pfr.id}/refund`, { admin: true, body: { requestId: `fail_${runId}_2` } });
    check("a refund Razorpay reports as failed is not counted and can be tried again", rf.json.refund && rf.json.refund.status === "failed" && rf2.json.refund.status === "processed" && (await ledger(fr.id)).payment.refunded === fr.booking.totalAmount, `${JSON.stringify(rf.json).slice(0, 100)} | ${JSON.stringify(rf2.json).slice(0, 100)}`);

    // player cancels a paid online booking -> refund due -> online refund clears it
    const cx = await bookOnline(); const ocx = await order(cx); const pcx = await mock("pay", { orderId: ocx.json.orderId, outcome: "captured" }); await verify(cx, ocx.json.orderId, pcx);
    const cancelled = await call("PUT", `/api/bookings/${cx.id}/cancel-mine`, { key: cx.key, body: { phone: cx.phone } });
    check("player cancels a paid online booking: the refund due is shown", cancelled.status === 200 && cancelled.json.refundDue === cx.booking.totalAmount, `${cancelled.status} ${JSON.stringify(cancelled.json).slice(0, 120)}`);
    const rdue = await call("GET", "/api/admin/payments/refunds-due?limit=100", { admin: true });
    check("admin 'refunds due' lists it", (rdue.json.items || rdue.json.bookings || rdue.json.refunds || []).some((b) => String(b.id || b._id) === cx.id) || JSON.stringify(rdue.json).includes(cx.id), rdue.status);
    const rcx = await call("POST", `/api/admin/online-payments/${pcx.id}/refund`, { admin: true, body: { requestId: `canc_${runId}_1`, reason: "Booking cancelled" } });
    check("online refund of the cancelled booking clears the refund due", rcx.status === 201 && (await mine(cx)).payment.refundDue === 0, `${rcx.status}`);

    // ---------- secrets ----------
    const leaked = everything.some((t) => t.includes(KEYSECRET) || t.includes(WH) || /BEGIN [A-Z ]*PRIVATE KEY/.test(t));
    check("no response ever contained the key secret or the webhook secret", !leaked);

    // ---------- cleanup: every booking made here is cancelled (slots freed) ----------
    for (const b of created) {
        if (b.key) await call("PUT", `/api/bookings/${b.id}/cancel-mine`, { key: b.key, body: { phone: b.phone } });
        else await call("PUT", `/api/bookings/${b.id}/cancel`, { admin: true });
    }
    console.log(`\nRAZORPAY INTEGRATION: ${pass}/${pass + fail} checks passed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("run failed:", String(e && e.message).slice(0, 300)); process.exit(1); });
