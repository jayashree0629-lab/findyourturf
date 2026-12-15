"use strict";

// Real-database run for P4 Step 5 (payment / refund history and add-on order management). NOT part of `npm test`: it needs a
// running backend connected to a SEPARATE TEST database and made-up test data. HTTP only. Never prints tokens, phone numbers
// or e-mail addresses.
//
//   FYT_BASE_URL=http://127.0.0.1:5014
//   FYT_TOKENS='{"owner":"..","manager":"..","staff":"..","legacy":".."}'   tokens of TEST admins
//   FYT_DATA='{...}'  made by the orchestrator: turf ids, service ids, made-up players, ready-made bookings / add-on orders
//   FYT_RUN=<label>
//   node tests/integration/adminPaymentsAddons.integration.js

const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const D = process.env.FYT_DATA ? JSON.parse(process.env.FYT_DATA) : null;
const RUN = (process.env.FYT_RUN || "run").toLowerCase();
if (!BASE || !TOKENS || !D) { console.error("Set FYT_BASE_URL, FYT_TOKENS and FYT_DATA."); process.exit(2); }

const results = [];
const hide = (t) => String(t).replace(/\d{10}/g, "[phone]").replace(/[\w.+-]+@[\w.-]+/g, "[email]").slice(0, 300);
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + hide(detail)}`); };

async function call(method, url, { who, body } = {}) {
    const res = await fetch(BASE + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${TOKENS[who]}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const pay = (id, amount, who = "owner", extra = {}) => call("POST", `/api/bookings/${id}/payments`, { who, body: { amount, method: "Cash", ...extra } });
const refund = (id, amount, who = "manager", extra = {}) => call("POST", `/api/bookings/${id}/refunds`, { who, body: { amount, method: "UPI", ...extra } });
const history = (q, who = "owner") => call("GET", `/api/admin/payments?turf=${D.turf}&${q}`, { who });
const orders = (q = "", who = "owner") => call("GET", `/api/admin/addon-orders?turf=${D.turf}${q ? "&" + q : ""}`, { who });
const act = (id, what, who, body) => call("POST", `/api/admin/addon-orders/${id}/${what}`, { who, body: body || {} });
const book = (slotDay, hour, who, extra = {}) => {
    const h12 = ((hour + 11) % 12) + 1; const ap = hour < 12 ? "AM" : "PM";
    const next = hour + 1; const n12 = ((next + 11) % 12) + 1; const nap = next < 12 ? "AM" : "PM";
    return call("POST", "/api/bookings", { body: { turf: D.turf, bookingDate: day(slotDay), startTime: `${h12}:00 ${ap}`, endTime: `${n12}:00 ${nap}`, contact: { name: who.name, phone: who.phone }, players: 4, paymentMethod: "Venue", paymentPlan: "full", ...extra } });
};

(async () => {
    console.log(`Run ${RUN}`);
    const A = D.players.a, B = D.players.b;

    // 1. who may use the new routes
    const open = await Promise.all(["/api/admin/payments", "/api/admin/payments/totals", "/api/admin/payments/refunds-due", "/api/admin/payments/claims", "/api/admin/payments/unverified", "/api/admin/payments/reconcile", "/api/admin/addon-orders", `/api/admin/addon-orders/${D.orders.today1}`].map((u) => call("GET", u)));
    check("1  signed out: every new GET route answers 401", open.every((r) => r.status === 401), open.map((r) => r.status));
    const sRoutes = await Promise.all(["/api/admin/payments/totals", "/api/admin/payments/refunds-due", "/api/admin/payments/unverified", "/api/admin/payments/reconcile"].map((u) => call("GET", u, { who: "staff" })));
    check("1b staff: totals, refunds due, unverified and the ledger check are refused (403 FORBIDDEN); history, claims and add-on orders are open", sRoutes.every((r) => r.status === 403 && r.json.code === "FORBIDDEN") && (await call("GET", "/api/admin/payments", { who: "staff" })).status === 200 && (await call("GET", "/api/admin/payments/claims", { who: "staff" })).status === 200 && (await orders("", "staff")).status === 200, sRoutes.map((r) => r.status));

    // 2. bookings made through the real booking route, with add-ons (backward compatibility)
    const bp = await book(3, 6, A, { addons: [{ serviceId: D.services.photographer, quantity: 1 }] });
    const bq = await book(3, 7, B);
    const bc = await book(4, 6, A, { addons: [{ serviceId: D.services.photographer, quantity: 1 }] });
    const bd = await book(4, 8, B);
    const ids = { bp: bp.json.booking && bp.json.booking._id, bq: bq.json.booking && bq.json.booking._id, bc: bc.json.booking && bc.json.booking._id, bd: bd.json.booking && bd.json.booking._id };
    check("2  a booking with an add-on is still created as before (201, one add-on line, price includes it); bookings without add-ons too", [bp, bq, bc, bd].every((r) => r.status === 201) && bp.json.addons.length === 1 && bp.json.booking.addonsAmount === 1500 && bq.json.addons.length === 0, bp.text);
    const orderOf = async (bookingId) => (await orders(`booking=${bookingId}`)).json.orders[0];
    const op = await orderOf(ids.bp);
    check("2b the add-on order shows up in the new list: Confirmed, right service, price, booking payment status Unpaid", op && op.status === "Confirmed" && op.serviceName && op.lineTotal === 1500 && op.booking.paymentStatus === "Unpaid", JSON.stringify(op));

    // 3. payments and refunds still follow the P2 rules; the history shows them
    const p1 = await pay(ids.bp, 1500, "owner", { reference: `${RUN}-p1`, requestId: `${RUN}-pay-01` });
    const p2 = await pay(ids.bq, 400, "staff", { method: "UPI", reference: `${RUN}-p2` });
    const p3 = await pay(ids.bc, 1000, "manager", { reference: `${RUN}-p3` });
    const p4 = await pay(ids.bd, 800, "owner", { reference: `${RUN}-p4` });
    check("3  payments are recorded as before (201): owner, staff and manager", [p1, p2, p3, p4].every((r) => r.status === 201), [p1, p2, p3, p4].map((r) => r.status));
    const over = await pay(ids.bq, 9999, "owner");
    check("3b the P2 cap still holds: more than the booking price is refused (409)", over.status === 409 && over.json.code, over.text);
    // four refunds of 300 at the same moment on a booking that holds 800: exactly two can succeed (a third would be 900)
    const refunds = await Promise.all([1, 2, 3, 4].map((i) => refund(ids.bd, 300, "manager", { requestId: `${RUN}-ref-${i}-aaaa` })));
    const okRefunds = refunds.filter((r) => r.status === 201).length;
    const bdPay = await call("GET", `/api/bookings/${ids.bd}/payments`, { who: "owner" });
    check("3c four refunds of 300 at the same moment on 800 received: exactly two are recorded, the others refused (OVER_REFUND); the ledger still adds up", okRefunds === 2 && refunds.filter((r) => r.status === 409 && r.json.code === "OVER_REFUND").length === 2 && bdPay.json.consistent === true && bdPay.json.payment.amountPaid === 200, refunds.map((r) => r.status));

    // 4. the history list, on the real database aggregation
    const all = await history("limit=50&sort=oldest");
    const amounts = all.json.entries.map((e) => `${e.kind[0]}${e.amount}`).sort();
    check("4  history for this turf: 6 lines (4 payments, 2 refunds); totals payments 3700, refunds 600, net 3100", all.status === 200 && all.json.total === 6 && JSON.stringify(all.json.totals) === JSON.stringify({ payments: 3700, paymentCount: 4, refunds: 600, refundCount: 2, net: 3100 }), JSON.stringify(all.json.totals) + amounts.join());
    const tot = all.json.totals;
    const sumLines = all.json.entries.reduce((s, e) => s + (e.kind === "payment" ? e.amount : -e.amount), 0);
    check("4b the totals equal the sum of the lines shown; every line names who recorded it and the booking", tot && tot.net === sumLines && all.json.entries.every((e) => e.recordedBy && e.booking && e.booking.id), JSON.stringify(tot) + sumLines);
    const byBooking = await history(`booking=${ids.bd}`);
    const byKind = await history("kind=refund");
    const byAmount = await history("minAmount=1000&maxAmount=1500&kind=payment");
    const byText = await history(`q=${RUN}-p2`);
    const bySort = await history("sort=amount&limit=1");
    check("4c booking filter: 1 payment + 2 refunds; kind=refund: 2; amount range 1000-1500: 2 payments; text finds a reference; sort=amount puts the biggest first", byBooking.json.total === 3 && byKind.json.total === 2 && byAmount.json.total === 2 && byText.json.total === 1 && bySort.json.entries[0].amount === 1500, JSON.stringify([byBooking.json.total, byKind.json.total, byAmount.json.total, byText.json.total, bySort.json.entries && bySort.json.entries[0] && bySort.json.entries[0].amount]));
    const range = await history(`from=${today}&to=${today}`);
    const future = await history(`from=${day(2)}`);
    check("4e date range uses the Coimbatore day: today finds every line, a later start finds none", range.json.total === all.json.total && future.json.total === 0, `${range.json.total}/${all.json.total}/${future.json.total}`);
    const staffH = await history("limit=50", "staff");
    check("4f staff history: only the line staff recorded (400 on the 2nd booking), numbers masked, no totals", staffH.status === 200 && staffH.json.scope === "own" && staffH.json.total === 1 && staffH.json.entries[0].amount === 400 && staffH.json.totals === null && !staffH.text.includes(A.phone) && !staffH.text.includes(B.phone), staffH.text);
    const page1 = await history("limit=3&page=1&sort=oldest"); const page2 = await history("limit=3&page=2&sort=oldest");
    check("4g paging: 3 + 3 lines, no line twice, hasMore correct", page1.json.hasMore === true && page2.json.hasMore === false && new Set([...page1.json.entries, ...page2.json.entries].map((e) => e.id)).size === 6, "");
    check("4h bad searches are refused (400 INVALID_QUERY)", (await Promise.all(["kind=x", "from=2031-02-30", "minAmount=-1", "turf=abc"].map((q) => call("GET", `/api/admin/payments?${q}`, { who: "owner" })))).every((r) => r.status === 400 && r.json.code === "INVALID_QUERY"), "");
    const t1 = await call("GET", `/api/admin/payments/totals?turf=${D.turf}&groupBy=method&from=${today}&to=${today}`, { who: "manager" });
    const t2 = await call("GET", `/api/admin/payments/totals?turf=${D.turf}&groupBy=day&from=${today}&to=${today}`, { who: "owner" });
    check("5  totals on the real database: by method adds up to the history totals; by day gives today's single row", t1.status === 200 && t1.json.totals.net === tot.net && t1.json.groups.length >= 2 && t2.json.groups.length === 1 && t2.json.groups[0].key === today && t2.json.groups[0].net === tot.net, JSON.stringify(t1.json.totals));

    // 6. refunds due, unverified, claims, ledger check
    await call("PUT", `/api/bookings/${ids.bc}/cancel`, { who: "owner" });
    const due = await call("GET", `/api/admin/payments/refunds-due?turf=${D.turf}`, { who: "manager" });
    check("6  cancelling a paid booking lists it under refunds due (1000); the fully handled one (bd) is not listed", due.status === 200 && due.json.bookings.some((b) => b.id === ids.bc && b.refundDue === 1000) && !due.json.bookings.some((b) => b.id === ids.bd) && due.json.totalRefundDue >= 1000, due.text);
    await refund(ids.bc, 1000, "manager");
    check("6b after the refund is recorded it leaves the list", !((await call("GET", `/api/admin/payments/refunds-due?turf=${D.turf}`, { who: "owner" })).json.bookings || []).some((b) => b.id === ids.bc), "");
    const unv = await call("GET", `/api/admin/payments/unverified?turf=${D.turf2}`, { who: "owner" });
    check("6c an older booking (no payment record, shown as paid) is listed as unverified; accepting it makes it real money and removes it from the list", unv.status === 200 && unv.json.bookings.some((b) => b.id === D.legacy && b.shownAsPaid === 600), unv.text);
    const acc = await call("POST", `/api/bookings/${D.legacy}/payments/accept-legacy`, { who: "owner", body: {} });
    const unv2 = await call("GET", `/api/admin/payments/unverified?turf=${D.turf2}`, { who: "owner" });
    const legacyHist = await call("GET", `/api/admin/payments?turf=${D.turf2}&source=legacy-import`, { who: "owner" });
    check("6d after accepting: 201, no longer unverified, and the history shows one 'legacy-import' line of 600", acc.status === 201 && !unv2.json.bookings.some((b) => b.id === D.legacy) && legacyHist.json.total === 1 && legacyHist.json.entries[0].amount === 600, acc.text);
    const claims = await call("GET", "/api/admin/payments/claims", { who: "staff" });
    check("6e claims list answers 200 for staff, with masked numbers", claims.status === 200 && Array.isArray(claims.json.claims) && !/\b9\d{9}\b/.test(claims.text), claims.text);
    const rec = await call("GET", "/api/admin/payments/reconcile", { who: "owner" });
    check("6f the ledger check runs over the real data; none of this run's bookings disagree with their lines", rec.status === 200 && rec.json.checked >= 4 && !rec.json.bookings.some((b) => Object.values(ids).includes(b.booking) || b.booking === D.legacy), JSON.stringify({ checked: rec.json.checked, inconsistent: rec.json.inconsistent }));

    // 7. add-on orders
    const list = await orders("", "owner");
    check("7  list of add-on orders for this turf: paged, with status counts; staff see numbers masked and only the payment status", list.status === 200 && list.json.total >= 7 && list.json.statusCounts.Confirmed >= 5 && (await orders("", "staff")).json.orders.every((o) => /^\*{6}\d{4}$/.test(o.contactPhone) && !("amountPaid" in o.booking)), JSON.stringify(list.json.statusCounts));
    check("7b filters: type, status, service, dates, text, booking", (await orders("type=photography")).json.total >= 3 && (await orders("type=equipment")).json.total >= 1 && (await orders("status=Cancelled")).json.orders.every((o) => o.status === "Cancelled") && (await orders(`service=${D.services.equipment}`)).json.orders.every((o) => o.type === "equipment") && (await orders(`from=${day(3)}&to=${day(3)}`)).json.orders.every((o) => o.bookingDate.slice(0, 10) === day(3)) && (await orders(`booking=${ids.bp}`)).json.total === 1 && (await orders("q=" + encodeURIComponent(A.name.split(" ")[0]))).json.total >= 2, "");
    check("7c bad searches are refused (400 INVALID_QUERY)", (await Promise.all(["status=Done", "type=magic", "from=2031-02-30", "turf=abc"].map((q) => call("GET", `/api/admin/addon-orders?${q}`, { who: "owner" })))).every((r) => r.status === 400 && r.json.code === "INVALID_QUERY"), "");
    const detail = await call("GET", `/api/admin/addon-orders/${op.id}`, { who: "staff" });
    check("7d one order opened by staff: contact in full (front desk), no private note, no money block", detail.status === 200 && detail.json.order.contactPhone === A.phone && !("adminNote" in detail.json.order) && !("money" in detail.json.order), detail.text);

    // complete
    const tooEarly = await act(op.id, "complete", "staff");
    const doneToday = await act(D.orders.today1, "complete", "staff", { reason: `${RUN} delivered` });
    const doneAgain = await act(D.orders.today1, "complete", "manager");
    check("7e delivering: a later day is refused (409 TOO_EARLY); staff mark a today order Completed; pressing again changes nothing", tooEarly.status === 409 && tooEarly.json.code === "TOO_EARLY" && doneToday.status === 200 && doneToday.json.order.status === "Completed" && doneAgain.json.unchanged === true, tooEarly.text + doneToday.text);
    // cancel one add-on: no price change, no payment change
    const before = (await call("GET", `/api/bookings/${ids.bp}/payments`, { who: "owner" })).json;
    const staffCancel = await act(op.id, "cancel", "staff");
    const cancelled = await act(op.id, "cancel", "manager", { reason: `${RUN} photographer ill` });
    const after = (await call("GET", `/api/bookings/${ids.bp}/payments`, { who: "owner" })).json;
    check("7f cancelling one add-on: staff refused (403); a manager cancels it; the booking's price and payments are exactly the same; the answer points to the refund route and caps the suggestion at what the booking holds (1500)", staffCancel.status === 403 && cancelled.status === 200 && cancelled.json.money.priceChanged === false && cancelled.json.money.suggestedRefundUpTo === 1500 && after.totalAmount === before.totalAmount && JSON.stringify(after.payment) === JSON.stringify(before.payment) && after.entries.length === before.entries.length, cancelled.text);
    const slotFree = await call("GET", `/api/addons/availability?serviceId=${D.services.photographer}&date=${day(3)}&startTime=${encodeURIComponent("6:00 AM")}`);
    check("7g the cancelled add-on's slot is free again for other players", slotFree.status === 200 && slotFree.json.available === true, slotFree.text);
    const refunded = await refund(ids.bp, 1500, "manager");
    check("7h the money for it goes back through the normal refund route (201) and the ledger rule still caps it (a second 1500 refund is refused)", refunded.status === 201 && (await refund(ids.bp, 1500, "manager")).status === 409, refunded.text);
    const back = await act(op.id, "reinstate", "owner");
    const slotTaken = await call("GET", `/api/addons/availability?serviceId=${D.services.photographer}&date=${day(3)}&startTime=${encodeURIComponent("6:00 AM")}`);
    check("7i bringing it back: Confirmed again, slot taken again; history has 2 lines (cancel, back)", back.status === 200 && back.json.order.status === "Confirmed" && slotTaken.json.available === false && (await call("GET", `/api/admin/addon-orders/${op.id}`, { who: "owner" })).json.order.history.length === 2, back.text);
    const noteOk = await act(op.id, "note", "manager", { text: `${RUN} note` });
    check("7j private note: manager saves it (200); staff refused (403); too long refused (400)", noteOk.status === 200 && (await act(op.id, "note", "staff", { text: "x" })).status === 403 && (await act(op.id, "note", "owner", { text: "x".repeat(301) })).status === 400, "");

    // a booking cancelled after an add-on was delivered keeps it Completed
    await call("PUT", `/api/bookings/${D.bookings.today1}/cancel`, { who: "owner" });
    const afterBookingCancel = await call("GET", `/api/admin/addon-orders/${D.orders.today1}`, { who: "owner" });
    const cancelledBookingOrder = await call("GET", `/api/admin/addon-orders/${(await orderOf(ids.bc)).id}`, { who: "owner" });
    check("7k cancelling a whole booking: its add-on that was already delivered stays Completed; one still to come becomes Cancelled (with a history line)", afterBookingCancel.json.order.status === "Completed" && cancelledBookingOrder.json.order.status === "Cancelled" && cancelledBookingOrder.json.order.history.length === 1, afterBookingCancel.text);

    // races
    const race = [];
    for (const id of D.orders.race) race.push(await Promise.all([act(id, "complete", "staff"), act(id, "cancel", "owner")]));
    const raceFinal = await Promise.all(D.orders.race.map((id) => call("GET", `/api/admin/addon-orders/${id}`, { who: "owner" })));
    check("8  deliver and cancel at the same moment (4 orders): each ends Completed or Cancelled, exactly one request changed it, one history line each", race.every(([done, canc], i) => raceFinal[i].json.order.history.length === 1 && ((raceFinal[i].json.order.status === "Completed" && done.status === 200 && canc.json.code === "ALREADY_COMPLETED") || (raceFinal[i].json.order.status === "Cancelled" && canc.status === 200 && done.status === 409))), JSON.stringify(race.map((r) => r.map((x) => x.status))));
    const pairs = [];
    for (const [a, b] of D.orders.pairs) pairs.push(await Promise.all([act(a, "reinstate", "owner"), act(b, "reinstate", "manager")]));
    const pairFinal = await Promise.all(D.orders.pairs.map(async ([a, b]) => [(await call("GET", `/api/admin/addon-orders/${a}`, { who: "owner" })).json.order, (await call("GET", `/api/admin/addon-orders/${b}`, { who: "owner" })).json.order]));
    check("8b two cancelled orders asking for the last unit of equipment at the same moment (3 pairs): never both come back; a refused one stays Cancelled", pairFinal.every(([x, y]) => [x, y].filter((o) => o.status === "Confirmed").length <= 1), JSON.stringify(pairFinal.map(([x, y]) => [x.status, y.status])));

    // the old list
    const oldList = await call("GET", "/api/addons/bookings", { who: "staff" });
    check("9  the old add-on bookings list is still an array; staff get masked numbers", oldList.status === 200 && Array.isArray(oldList.json) && oldList.json.length > 0 && oldList.json.every((o) => !/\b9\d{9}\b/.test(String(o.contactPhone || ""))), oldList.text.slice(0, 200));

    const failed = results.filter((r) => !r.ok);
    console.log(`\nINTEGRATION: ${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("INTEGRATION FAILED:", hide(e.stack || e.message)); process.exit(3); });
