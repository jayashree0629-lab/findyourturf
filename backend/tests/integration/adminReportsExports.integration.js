"use strict";

// Real-database run for P4 Step 6 (reports and CSV exports). NOT part of `npm test`: it needs a running backend connected to a
// SEPARATE TEST database and made-up test data (made by the orchestrator). HTTP only. Never prints tokens, phone numbers or e-mails.
//
//   FYT_BASE_URL=http://127.0.0.1:5014   FYT_TOKENS='{"owner":"..","manager":"..","staff":"..","legacy":".."}'
//   FYT_DATA='{...}'   FYT_RUN=<label>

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
    let json = {}; try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, json, text, headers: res.headers };
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
const pay = (id, amount, who = "owner", extra = {}) => call("POST", `/api/bookings/${id}/payments`, { who, body: { amount, method: "Cash", ...extra } });
const refund = (id, amount, who = "manager", extra = {}) => call("POST", `/api/bookings/${id}/refunds`, { who, body: { amount, method: "UPI", ...extra } });
const book = (slotDay, hour, who, extra = {}) => {
    const h12 = ((hour + 11) % 12) + 1; const ap = hour < 12 ? "AM" : "PM";
    const next = hour + 1; const n12 = ((next + 11) % 12) + 1; const nap = next < 12 ? "AM" : "PM";
    return call("POST", "/api/bookings", { body: { turf: D.turf, bookingDate: day(slotDay), startTime: `${h12}:00 ${ap}`, endTime: `${n12}:00 ${nap}`, contact: { name: who.name, phone: who.phone }, players: 4, paymentMethod: "Venue", paymentPlan: "full", ...extra } });
};
const R = (p, who = "owner") => call("GET", `/api/admin/reports${p}`, { who });
const X = (p, who = "owner") => call("GET", `/api/admin/exports${p}`, { who });
const scope = `from=${day(-1)}&to=${day(10)}&turf=${D.turf}`;
const cashScope = `from=${today}&to=${today}&turf=${D.turf}`;
const rowsOf = (csv) => csv.replace(/^﻿/, "").trim().split("\r\n");

(async () => {
    console.log(`Run ${RUN}`);
    const A = D.players.a, B = D.players.b;
    const open = await Promise.all(["/api/admin/reports/overview", "/api/admin/exports/bookings.csv"].map((u) => call("GET", u)));
    check("1  signed out: reports and exports answer 401", open.every((r) => r.status === 401), open.map((r) => r.status));
    const stf = await Promise.all(["/overview", "/revenue", "/payments", "/refunds", "/bookings", "/registrations", "/addons"].map((p) => R(p, "staff")));
    const stx = await Promise.all(["/bookings.csv", "/payments.csv", "/refunds.csv", "/registrations.csv", "/addon-orders.csv"].map((p) => X(p, "staff")));
    check("1b staff: every report and export is refused (403 FORBIDDEN)", [...stf, ...stx].every((r) => r.status === 403 && r.json.code === "FORBIDDEN"), [...stf, ...stx].map((r) => r.status));

    // made through the real booking route
    const b1 = await book(2, 6, A, { addons: [{ serviceId: D.services.photographer, quantity: 1 }] });
    const b2 = await book(2, 7, B);
    const b3 = await book(3, 6, A);
    const id = { b1: b1.json.booking && b1.json.booking._id, b2: b2.json.booking && b2.json.booking._id, b3: b3.json.booking && b3.json.booking._id };
    check("2  three bookings made through the normal booking route (201)", [b1, b2, b3].every((r) => r.status === 201), [b1, b2, b3].map((r) => r.status));
    const total1 = b1.json.booking.totalAmount; const total2 = b2.json.booking.totalAmount;
    await pay(id.b1, total1, "owner", { method: "UPI", reference: `${RUN}-r1` });
    await pay(id.b2, total2, "staff");
    await refund(id.b2, 200, "manager");
    await call("PUT", `/api/bookings/${id.b2}/cancel`, { who: "owner" });                     // cancelled: still holds total2 - 200 (refund due)
    const payB3 = await pay(id.b3, 300, "manager", { reference: `${RUN}-r3`, note: "=2+2" });
    check("2b payments, a refund and a cancellation recorded through the normal routes (201)", payB3.status === 201, payB3.text);

    // reports
    const ov = await R(`/overview?${scope}`);
    const j = ov.json;
    check("3  overview: 3 bookings; held = what is recorded on live bookings; refund due = cancelled booking's rest; ledger consistent", ov.status === 200 && j.bookings.total === 3 && j.bookings.held === total1 + 300 && j.bookings.refundDue === total2 - 200 && j.consistency.ok === true && j.consistency.checked === 3, JSON.stringify(j.bookings) + JSON.stringify(j.consistency));
    check("3b overview cash book for today = payments total1 + total2 + 300, refunds 200", j.cashBook.payments === total1 + total2 + 300 && j.cashBook.refunds === 200 && j.cashBook.net === total1 + total2 + 300 - 200, JSON.stringify(j.cashBook));
    const rev = await R(`/revenue?${scope}&groupBy=day`);
    check("4  revenue by day: held and refund due add up to the cash book net (everything recorded is somewhere)", rev.status === 200 && rev.json.cashBook.net === rev.json.totals.held + rev.json.totals.refundDue && rev.json.groups.length === 2, JSON.stringify(rev.json.totals) + JSON.stringify(rev.json.cashBook));
    const hist = await call("GET", `/api/admin/payments/totals?${cashScope}&groupBy=kind`, { who: "owner" });
    check("4b the cash book equals the payment-history totals of Step 5 for the same day", hist.status === 200 && hist.json.totals.net === rev.json.cashBook.net, JSON.stringify(hist.json.totals));
    const pr = await R(`/payments?${cashScope}&groupBy=method`);
    const rr = await R(`/refunds?${cashScope}`);
    check("4c payments by method (UPI + Cash), refunds report (200 by UPI) and refunds due", pr.json.groups.some((g) => g.key === "UPI" && g.amount === total1) && pr.json.totals.amount === total1 + total2 + 300 && rr.json.totals.amount === 200 && rr.json.refundsDue.amount >= total2 - 200, JSON.stringify(rr.json));
    const bk = await R(`/bookings?${scope}&groupBy=status`);
    check("4d bookings by status: 2 Confirmed (or Pending) and 1 Cancelled", bk.status === 200 && bk.json.totals.bookings === 3 && bk.json.groups.some((g) => g.key === "Cancelled" && g.bookings === 1), JSON.stringify(bk.json.groups));
    const ad = await R(`/addons?${scope}`);
    check("4e add-on report: the photographer order is counted with its value", ad.status === 200 && ad.json.totals.orders >= 1 && ad.json.services.some((s) => s.type === "photography" && s.value > 0), JSON.stringify(ad.json.totals));
    const rg = await R(`/registrations?event=${D.event}`);
    check("4f registrations report: 2 teams, 1 confirmed with an entry fee of 500 recorded", rg.status === 200 && rg.json.totals.teams === 2 && rg.json.totals.Confirmed === 1 && rg.json.totals.feeNet === 500, JSON.stringify(rg.json.totals));
    check("4g bad searches are refused (400 INVALID_QUERY)", (await Promise.all(["/revenue?from=2031-02-30", "/revenue?groupBy=x", "/bookings?turf=abc", "/overview?from=2000-01-01&to=2031-01-01"].map((p) => R(p)))).every((r) => r.status === 400 && r.json.code === "INVALID_QUERY"), "");

    // exports
    const eb = await X(`/bookings.csv?${scope}`);
    const brows = rowsOf(eb.text);
    check("5  bookings.csv: 200, CSV headers, 3 rows + header, total count matches", eb.status === 200 && /^text\/csv/.test(eb.headers.get("content-type")) && eb.headers.get("x-total-count") === "3" && brows.length === 4 && eb.headers.get("cache-control") === "no-store", eb.status + eb.headers.get("x-total-count"));
    check("5b numbers are masked by default; full contact needs contact=full (owner / manager)", !eb.text.includes(A.phone) && eb.text.includes("******" + A.phone.slice(-4)) && (await X(`/bookings.csv?${scope}&contact=full`, "manager")).text.includes(A.phone), "");
    const ep = await X(`/payments.csv?${cashScope}`);
    const cols = rowsOf(ep.text)[0].split(",").map((h) => h.replace(/"/g, ""));
    const sum = rowsOf(ep.text).slice(1).reduce((s, r) => { const c = r.split(","); return s + (c[cols.indexOf("Kind")] === "\"refund\"" ? -1 : 1) * Number(c[cols.indexOf("Amount")]); }, 0);
    check("5c payments.csv: 4 lines (3 payments + 1 refund)", ep.status === 200 && ep.headers.get("x-total-count") === "4", ep.headers.get("x-total-count"));
    check("5d payments.csv lines add up to the same net as the report", sum === rev.json.cashBook.net, `${sum} vs ${rev.json.cashBook.net}`);
    check("5e the note typed as =2+2 comes out as plain text, never a formula", ep.text.includes("\"'=2+2\"") && !/(^|,)"=/m.test(ep.text), "");
    const er = await X(`/refunds.csv?${cashScope}`);
    check("5f refunds.csv: exactly the one refund", er.headers.get("x-total-count") === "1" && rowsOf(er.text).length === 2, er.headers.get("x-total-count"));
    const eg = await X(`/registrations.csv?event=${D.event}`);
    check("5g registrations.csv: a hostile team name and captain name are neutralised, contacts masked", eg.status === 200 && eg.text.includes("\"'=HYPERLINK") && eg.text.includes("\"'+") && !/(^|,)"[=+\-@]/m.test(rowsOf(eg.text).slice(1).join("\r\n")) && !/\b9\d{9}\b/.test(eg.text), eg.text.slice(0, 200));
    const ea = await X(`/addon-orders.csv?${scope}`);
    check("5h addon-orders.csv: the order is there with its line total", ea.status === 200 && Number(ea.headers.get("x-total-count")) >= 1 && ea.text.includes("photography"), ea.headers.get("x-total-count"));
    const p1 = await X(`/bookings.csv?${scope}&limit=2&page=1`); const p2 = await X(`/bookings.csv?${scope}&limit=2&page=2`);
    const ids = [...rowsOf(p1.text).slice(1), ...rowsOf(p2.text).slice(1)].map((r) => r.split(",")[0]);
    check("5i paging: 2 + 1 rows, no row twice, has-more flags right", ids.length === 3 && new Set(ids).size === 3 && p1.headers.get("x-has-more") === "true" && p2.headers.get("x-has-more") === "false", ids.length);
    check("5j limits and filters are checked (400 INVALID_QUERY)", (await Promise.all(["limit=0", "limit=9999", "page=0", "status=Maybe", "contact=all"].map((q) => X(`/bookings.csv?${q}`)))).every((r) => r.status === 400), "");

    const failed = results.filter((r) => !r.ok);
    console.log(`\nINTEGRATION: ${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("INTEGRATION FAILED:", hide(e.stack || e.message)); process.exit(3); });
