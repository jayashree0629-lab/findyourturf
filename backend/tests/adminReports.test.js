"use strict";
// ============================================================================================================
// P4 STEP 6: admin REPORTS and CSV EXPORTS. The shared CSV writer (formula safety), who may open what, privacy of contact details,
// paging of exports, and that every money figure agrees with the P2 payment ledger. Real routers and middleware over HTTP;
// collections are in-memory stand-ins (tests/helpers/memoryRegistrationStore.js). All people and numbers are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "reports-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const AddonBooking = require("../models/AddonBooking");
const audit = require("../utils/audit");
const { csvCell, toCsv } = require("../utils/csv");
const L = require("../utils/paymentLedger");
const { install, nextId } = require("./helpers/memoryRegistrationStore");

const store = install({ bookings: Booking, turfs: Turf, orders: AddonBooking });

const admins = {};
const mkAdmin = (key, role) => { admins[key] = { _id: String(Object.keys(admins).length + 1).padStart(24, "b"), email: `${key}@example.test`, name: key, active: true, tokenVersion: 0, ...(role ? { role } : {}) }; };
mkAdmin("owner", "owner"); mkAdmin("manager", "manager"); mkAdmin("staff", "staff"); mkAdmin("legacy", null);
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(admins).find((a) => a._id === id) || null });
const tokenOf = (key) => jwt.sign({ adminId: admins[key]._id, email: admins[key].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

const lines = [];
let previousSink; let server; let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/admin/reports", require("../routes/adminReportRoutes"));
    app.use("/api/admin/exports", require("../routes/adminExportRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });

async function call(url, who = "owner") {
    const res = await fetch(base + url, { headers: who ? { Authorization: `Bearer ${tokenOf(who)}` } : {} });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* csv */ }
    return { status: res.status, json, text, headers: res.headers };
}
const report = (path, who) => call(`/api/admin/reports${path}`, who);
const exp = (path, who) => call(`/api/admin/exports${path}`, who);

// ---------------------------------------------------------------- data
let turfA; let turfB;
const at = (text, hour = 12) => new Date(`${text}T${String(hour).padStart(2, "0")}:00:00+05:30`);
const entry = (kind, amount, when, extra = {}) => ({ _id: nextId(), kind, amount, method: "Cash", payerPhone: "", payerName: "", reference: "", note: "", source: "admin", requestId: "", recordedBy: { adminId: admins.owner._id, email: admins.owner.email }, recordedAt: when, ...extra });
function ledgerBooking(fields = {}, payments = []) {
    const received = payments.filter((e) => e.kind === "payment").reduce((s, e) => s + e.amount, 0);
    const refunded = payments.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amount, 0);
    return store.insert("bookings", {
        turf: turfA, status: "Confirmed", bookingDate: new Date("2031-03-01T00:00:00Z"), startTime: "6:00 PM", endTime: "7:00 PM", totalAmount: 1000, players: 4,
        contactName: "Asha Kumar", contactPhone: "9876543210", contactEmail: "asha@example.test", paymentMethod: "Venue", paymentPlan: "full", paymentModel: "ledger",
        receivedTotal: received, refundedTotal: refunded, payments, ...fields
    });
}
test.beforeEach(() => {
    lines.length = 0;
    for (const name of ["bookings", "turfs", "orders", "registrations", "events"]) store[name].length = 0;
    turfA = store.insert("turfs", { name: "Alpha Turf" });
    turfB = store.insert("turfs", { name: "Beta Turf" });
});
const snapshot = () => JSON.stringify([store.bookings, store.turfs, store.orders, store.registrations, store.events]);

function seed() {
    // 1st March: paid in full (cash + UPI); 2nd March (turf B): cancelled with 300 of 800 given back, 500 still due; 3rd March: part-paid, with add-on
    const a = ledgerBooking({ bookingDate: new Date("2031-03-01T00:00:00Z"), totalAmount: 1000, discountAmount: 100, couponCode: "WELCOME" }, [
        entry("payment", 400, at("2031-02-27", 10), { method: "UPI", reference: "UPI-1" }),
        entry("payment", 600, at("2031-03-01", 17))
    ]);
    const b = ledgerBooking({ turf: turfB, status: "Cancelled", bookingDate: new Date("2031-03-02T00:00:00Z"), totalAmount: 800, contactName: "Bala Murugan", contactPhone: "9123456780" }, [
        entry("payment", 800, at("2031-03-01", 15), { method: "Card" }),
        entry("refund", 300, at("2031-03-02", 9), { method: "UPI", reference: "REF-1" })
    ]);
    const c = ledgerBooking({ bookingDate: new Date("2031-03-03T00:00:00Z"), totalAmount: 2500, addonsAmount: 1500, contactName: "Chitra Devi", contactPhone: "9000000003" }, [
        entry("payment", 1000, at("2031-03-03", 11), { method: "Cash" })
    ]);
    const legacy = store.insert("bookings", { turf: turfA, status: "Confirmed", bookingDate: new Date("2031-03-03T00:00:00Z"), startTime: "5:00 PM", endTime: "6:00 PM", totalAmount: 500, players: 4, contactName: "Old Player", contactPhone: "9111111111", paymentMethod: "UPI", paymentPlan: "full" });
    const pending = store.insert("bookings", { turf: turfA, status: "Pending", bookingDate: new Date("2031-03-04T00:00:00Z"), startTime: "7:00 PM", endTime: "8:00 PM", totalAmount: 700, players: 4, contactName: "New Player", contactPhone: "9222222222", paymentMethod: "Venue", paymentPlan: "full" });
    const svc = store.insert("orders", { turf: turfA, booking: c, service: "d".repeat(24), type: "photography", serviceName: "Match photographer", bookingDate: new Date("2031-03-03T00:00:00Z"), startTime: "6:00 PM", unitPrice: 1500, quantity: 1, lineTotal: 1500, contactName: "Chitra Devi", contactPhone: "9000000003", contactEmail: "chitra@example.test", status: "Confirmed" });
    store.insert("orders", { turf: turfA, booking: a, service: "e".repeat(24), type: "equipment", serviceName: "Cricket balls", bookingDate: new Date("2031-03-01T00:00:00Z"), startTime: "6:00 PM", unitPrice: 100, quantity: 2, lineTotal: 200, contactName: "Asha Kumar", contactPhone: "9876543210", status: "Cancelled" });
    const ev = store.addEvent({ eventName: "Summer Cup", entryFee: 1000 });
    store.insert("registrations", { event: ev, teamName: "Tigers", captainName: "Captain One", captainEmail: "c1@example.test", captainPhone: "9333333331", teamSize: 5, status: "Confirmed", source: "Website", feeReceived: 1000, feeRefunded: 0, feeNet: 1000, createdAt: at("2031-03-01", 9) });
    store.insert("registrations", { event: ev, teamName: "=HYPERLINK(\"http://evil.example\",\"x\")", captainName: "+Captain Two", captainEmail: "c2@example.test", captainPhone: "9333333332", teamSize: 5, status: "Pending", source: "Website", createdAt: at("2031-03-02", 9) });
    store.insert("registrations", { event: ev, teamName: "Lions", captainName: "Captain Three", captainEmail: "c3@example.test", captainPhone: "9333333333", teamSize: 5, status: "Waitlisted", source: "Website", createdAt: at("2031-03-02", 10) });
    return { a, b, c, legacy, pending, svc, ev };
}
const RANGE = "from=2031-02-25&to=2031-03-10";

// ================================================================ the CSV writer
test("csv: anything that could start a formula is made into plain text; numbers and dates are untouched", () => {
    for (const bad of ["=1+1", "+91 98", "-5", "@SUM(A1)", "\t=1", "\r=1", "  =1", "|calc", "=HYPERLINK(\"http://x\",\"y\")", String.fromCharCode(0xFF1D) + "x"]) {
        const cell = csvCell(bad);
        assert.ok(cell.startsWith("\"'"), `${JSON.stringify(bad)} -> ${cell}`);
    }
    assert.equal(csvCell("normal text"), "\"normal text\"");
    assert.equal(csvCell("a=b"), "\"a=b\"");              // only the START matters
    assert.equal(csvCell("say \"hi\""), "\"say \"\"hi\"\"\"");
    assert.equal(csvCell("one\r\ntwo\nthree"), "\"one  two three\"");
    assert.equal(csvCell(String.fromCharCode(0, 7, 27) + "x"), "\"   x\"");
    assert.equal(csvCell(12.5), "12.5");
    assert.equal(csvCell(-3), "-3");                       // a real negative number stays a number
    assert.equal(csvCell(Number.NaN), "");
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(true), "true");
    assert.equal(csvCell(new Date("2031-01-02T03:04:05Z")), "\"2031-01-02T03:04:05.000Z\"");
    assert.equal(csvCell("x".repeat(5000)).length, 2002);   // two quotes + 2000 characters
    const out = toCsv([{ header: "=bad header", value: (r) => r.v }, { header: "N", value: (r) => r.n }], [{ v: "=1", n: 5 }]);
    assert.equal(out, "﻿\"'=bad header\",\"N\"\r\n\"'=1\",5\r\n");
    assert.equal(toCsv([{ header: "A", value: () => 1 }], [], { bom: false }), "\"A\"\r\n");
});

// ================================================================ who may open what
test("every report and export needs a login; staff are refused; owners, managers and old accounts are allowed", async () => {
    seed();
    const paths = ["/api/admin/reports/overview", "/api/admin/reports/bookings", "/api/admin/reports/revenue", "/api/admin/reports/payments", "/api/admin/reports/refunds", "/api/admin/reports/registrations", "/api/admin/reports/addons",
        "/api/admin/exports/bookings.csv", "/api/admin/exports/payments.csv", "/api/admin/exports/refunds.csv", "/api/admin/exports/registrations.csv", "/api/admin/exports/addon-orders.csv"];
    for (const p of paths) {
        assert.equal((await call(p, null)).status, 401, `${p} signed out`);
        const denied = await call(p, "staff");
        assert.equal(denied.status, 403, `${p} staff`);
        assert.equal(denied.json.code, "FORBIDDEN");
        for (const who of ["owner", "manager", "legacy"]) assert.equal((await call(p, who)).status, 200, `${p} ${who}`);
    }
    const denied = lines.filter((l) => l.outcome === "denied");
    assert.ok(denied.length >= paths.length);
    assert.ok(denied.some((l) => l.action === "exports.run") && denied.some((l) => l.action === "reports.view"));
});

// ================================================================ reports agree with the ledger
test("overview: bookings, money held, cash book, registrations and add-on orders for the range; read only", async () => {
    seed();
    const before = snapshot();
    const res = await report(`/overview?${RANGE}`);
    assert.equal(res.status, 200);
    const j = res.json;
    assert.deepEqual(j.range, { from: "2031-02-25", to: "2031-03-10" });
    assert.deepEqual(j.bookings.byStatus, { Pending: 1, Confirmed: 3, Cancelled: 1 });
    assert.equal(j.bookings.total, 5);
    assert.equal(j.bookings.bookedValue, 1000 + 2500 + 500 + 700);       // cancelled booking is not booked value
    assert.equal(j.bookings.held, 1000 + 1000);                          // a: 1000 held, c: 1000 held; legacy and pending: 0
    assert.equal(j.bookings.refundDue, 500);                             // cancelled b: 800 - 300
    assert.equal(j.bookings.unverifiedCount, 1);
    assert.equal(j.bookings.unverifiedAmount, 500);
    assert.deepEqual(j.cashBook, { payments: 2800, paymentCount: 4, refunds: 300, refundCount: 1, net: 2500 });
    assert.deepEqual(j.registrations.byStatus, { Pending: 1, Confirmed: 1, Waitlisted: 1, Cancelled: 0 });
    assert.equal(j.registrations.entryFeesNet, 1000);
    assert.deepEqual(j.addonOrders.byStatus, { Confirmed: 1, Completed: 0, Cancelled: 1 });
    assert.equal(j.addonOrders.value, 1500);
    assert.deepEqual(j.consistency, { checked: 3, mismatched: 0, ok: true });
    assert.equal(j.truncated, false);
    assert.equal(snapshot(), before, "a report changes nothing");
    assert.ok(lines.some((l) => l.action === "reports.view" && l.outcome === "success"));
});

test("revenue: held money is the ledger's received minus refunded; the cash book and the held figure tell the same story over all time", async () => {
    seed();
    const res = await report(`/revenue?${RANGE}&groupBy=day`);
    assert.equal(res.status, 200);
    const t = res.json.totals;
    assert.equal(t.held, 2000);
    assert.equal(t.refundDue, 500);
    assert.equal(t.couponDiscount, 100);
    assert.equal(t.addonsValue, 1500);
    // identity: everything recorded (cash book) = money held on active bookings + money held on cancelled ones (refund due)
    assert.equal(res.json.cashBook.net, t.held + t.refundDue);
    assert.deepEqual(res.json.groups.map((g) => g.key), ["2031-03-01", "2031-03-02", "2031-03-03", "2031-03-04"]);
    const byTurf = await report(`/revenue?${RANGE}&groupBy=turf`);
    assert.deepEqual(byTurf.json.groups.map((g) => [g.label, g.held, g.refundDue]), [["Alpha Turf", 2000, 0], ["Beta Turf", 0, 500]]);
    assert.equal(byTurf.json.totals.held, t.held);
    assert.deepEqual(res.json.consistency, { checked: 3, mismatched: 0, ok: true });
});

test("revenue: a booking whose running totals disagree with its lines is reported, never hidden", async () => {
    const { a } = seed();
    store.byId("bookings", a).receivedTotal = 5000; // a database slip: the total no longer equals the lines
    const res = await report(`/revenue?${RANGE}`);
    assert.equal(res.json.consistency.mismatched, 1);
    assert.equal(res.json.consistency.ok, false);
});

test("payments and refunds reports: the cash book by method, day or turf; refunds also show what is still due", async () => {
    seed();
    const p = await report(`/payments?${RANGE}&groupBy=method`);
    assert.deepEqual(p.json.groups.map((g) => [g.key, g.count, g.amount]), [["Cash", 2, 1600], ["Card", 1, 800], ["UPI", 1, 400]]);
    assert.deepEqual(p.json.totals, { count: 4, amount: 2800 });
    const byDay = await report(`/payments?${RANGE}&groupBy=day`);
    assert.deepEqual(byDay.json.groups.map((g) => [g.key, g.amount]), [["2031-02-27", 400], ["2031-03-01", 1400], ["2031-03-03", 1000]]);
    const r = await report(`/refunds?${RANGE}`);
    assert.deepEqual(r.json.groups.map((g) => [g.key, g.count, g.amount]), [["UPI", 1, 300]]);
    assert.equal(r.json.refundsDue.bookings, 1);
    assert.equal(r.json.refundsDue.amount, 500);
    // the same numbers as the P5 history totals (one source of truth)
    assert.equal(p.json.totals.amount - r.json.totals.amount, 2500);
    const narrow = await report("/payments?from=2031-03-03&to=2031-03-03");
    assert.deepEqual(narrow.json.totals, { count: 1, amount: 1000 });
    const turf = await report(`/payments?${RANGE}&groupBy=turf`);
    assert.deepEqual(turf.json.groups.map((g) => [g.label, g.amount]), [["Alpha Turf", 2000], ["Beta Turf", 800]]);
});

test("bookings report: grouped by status, turf, day or payment status", async () => {
    seed();
    const status = await report(`/bookings?${RANGE}`);
    assert.deepEqual(status.json.groups.map((g) => [g.key, g.bookings]), [["Confirmed", 3], ["Cancelled", 1], ["Pending", 1]]);
    assert.equal(status.json.totals.bookings, 5);
    assert.equal(status.json.totals.held, 2000);
    const pay = await report(`/bookings?${RANGE}&groupBy=paymentStatus`);
    const keys = Object.fromEntries(pay.json.groups.map((g) => [g.key, g.bookings]));
    assert.deepEqual(keys, { Paid: 1, "Refund due": 1, "Partially paid": 1, Unverified: 1, Unpaid: 1 });
    const turf = await report(`/bookings?${RANGE}&groupBy=turf&turf=${turfA}`);
    assert.deepEqual(turf.json.groups.map((g) => [g.label, g.bookings]), [["Alpha Turf", 4]]);
    const day = await report(`/bookings?${RANGE}&groupBy=day`);
    assert.deepEqual(day.json.groups.map((g) => g.key), ["2031-03-01", "2031-03-02", "2031-03-03", "2031-03-04"]);
});

test("registrations and add-on reports", async () => {
    seed();
    const reg = await report("/registrations");
    assert.equal(reg.status, 200);
    assert.equal(reg.json.events.length, 1);
    const e = reg.json.events[0];
    assert.equal(e.event.eventName, "Summer Cup");
    assert.deepEqual([e.teams, e.Confirmed, e.Pending, e.Waitlisted, e.seatsTaken, e.feeNet], [3, 1, 1, 1, 2, 1000]);
    assert.equal((await report("/registrations?from=2031-03-02&to=2031-03-02")).json.totals.teams, 2);
    assert.equal((await report("/registrations?event=" + "c".repeat(24))).json.totals.teams, 0);
    const addons = await report(`/addons?${RANGE}`);
    assert.deepEqual(addons.json.totals, { orders: 2, Confirmed: 1, Completed: 0, Cancelled: 1, quantity: 1, value: 1500 });
    assert.equal(addons.json.services[0].serviceName, "Match photographer");
});

test("report searches are validated: bad dates, long ranges, unknown groups, tricks in the query", async () => {
    seed();
    for (const q of ["from=2031-02-30", "to=soon", "from=2031-03-05&to=2031-03-01", "from=2030-01-01&to=2031-12-31", "turf=abc", "groupBy=nothing"]) {
        const res = await report(`/revenue?${q}`);
        assert.equal(res.status, 400, q);
        assert.equal(res.json.code, "INVALID_QUERY", q);
    }
    assert.equal((await report("/registrations?event=abc")).status, 400);
    assert.equal((await report("/overview")).status, 200);                    // no range = the last 30 days
    assert.equal((await report("/overview")).json.range.to, new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10));
});

// ================================================================ exports
function rowsOf(csv) {
    const body = csv.replace(/^﻿/, "").trim().split("\r\n");
    return { header: body[0], rows: body.slice(1) };
}

test("bookings.csv: right columns and rows, money matches the ledger, headers describe the page", async () => {
    seed();
    const res = await exp(`/bookings.csv?${RANGE}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/csv; charset=utf-8/);
    assert.match(res.headers.get("content-disposition"), /^attachment; filename="bookings-\d{4}-\d{2}-\d{2}-page1\.csv"$/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-total-count"), "5");
    assert.equal(res.headers.get("x-has-more"), "false");
    const raw = Buffer.from(await (await fetch(base + `/api/admin/exports/bookings.csv?${RANGE}`, { headers: { Authorization: `Bearer ${tokenOf("owner")}` } })).arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xEF, 0xBB, 0xBF], "a byte-order mark so Excel reads accents correctly");
    const { header, rows } = rowsOf(res.text);
    assert.equal(rows.length, 5);
    assert.ok(header.startsWith("\"Booking ID\",\"Playing day\""));
    const cols = header.split(",").map((h) => h.replace(/"/g, ""));
    const held = cols.indexOf("Held"); const refundDue = cols.indexOf("Refund due"); const received = cols.indexOf("Received");
    const cell = (row, i) => row.split(",")[i];
    const total = (i) => rows.reduce((s, r) => s + Number(cell(r, i)), 0);
    assert.equal(total(received), 800 + 1000 + 1000);   // lines: a 1000, b 800, c 1000
    assert.equal(total(held), 1000 + 500 + 1000);       // a 1000, b cancelled still holds 500 (refund due), c 1000
    assert.equal(total(refundDue), 500);
    assert.ok(rows.some((r) => r.includes("\"Unverified\"")));
    assert.equal((await exp(`/bookings.csv?${RANGE}&status=Cancelled`)).headers.get("x-total-count"), "1");
    assert.equal((await exp(`/bookings.csv?${RANGE}&turf=${turfB}`)).headers.get("x-total-count"), "1");
    assert.equal((await exp("/bookings.csv?from=2031-03-03&to=2031-03-03")).headers.get("x-total-count"), "2");
});

test("exports: pages never overlap and add up to the whole; limit and page are checked", async () => {
    seed();
    const seen = [];
    for (let page = 1; page <= 3; page += 1) {
        const res = await exp(`/bookings.csv?${RANGE}&limit=2&page=${page}`);
        assert.equal(res.headers.get("x-page"), String(page));
        assert.equal(res.headers.get("x-has-more"), String(page < 3));
        assert.equal(res.headers.get("x-total-count"), "5");
        seen.push(...rowsOf(res.text).rows.map((r) => r.split(",")[0]));
    }
    assert.equal(seen.length, 5);
    assert.equal(new Set(seen).size, 5);
    for (const q of ["limit=0", "limit=5001", "limit=abc", "limit=2.5", "page=0", "page=-1", "page=x", "contact=everything"]) {
        assert.equal((await exp(`/bookings.csv?${q}`)).status, 400, q);
    }
    assert.equal((await exp("/bookings.csv?limit=5000")).status, 200);
    assert.equal((await exp("/bookings.csv?status=Maybe")).status, 400);
    assert.equal((await exp("/bookings.csv?turf=abc")).status, 400);
    assert.equal((await exp("/bookings.csv?page=999")).text.replace(/^﻿/, "").trim().split("\r\n").length, 1); // past the end: header only
});

test("privacy: phone numbers and e-mails are masked unless the owner or manager asks for full contact", async () => {
    seed();
    const masked = await exp(`/bookings.csv?${RANGE}`);
    assert.equal(masked.text.includes("9876543210"), false);
    assert.equal(masked.text.includes("asha@example.test"), false);
    assert.ok(masked.text.includes("******3210"));
    assert.ok(masked.text.includes("a***@example.test"));
    const full = await exp(`/bookings.csv?${RANGE}&contact=full`, "manager");
    assert.equal(full.status, 200);
    assert.ok(full.text.includes("9876543210"));
    assert.ok(full.text.includes("asha@example.test"));
    assert.ok(lines.some((l) => /full contact/.test(l.detail || "")));
    for (const path of ["/payments.csv", "/refunds.csv", "/registrations.csv", "/addon-orders.csv"]) {
        const m = await exp(`${path}?${RANGE}`);
        assert.equal(m.status, 200, path);
        assert.equal(/\b[6-9]\d{9}\b/.test(m.text), false, `${path} leaks a phone number`);
        assert.equal(/@example\.test/.test(m.text.replace(/[a-z0-9]\*\*\*@example\.test/g, "").replace(/(owner|manager|staff)@example\.test/g, "")), false, `${path} leaks an e-mail`);
    }
    // staff may not export at all, not even masked
    assert.equal((await exp(`/bookings.csv?${RANGE}&contact=full`, "staff")).status, 403);
});

test("formula injection: a hostile team name, captain name or customer name is neutralised in every export", async () => {
    const { a } = seed();
    store.byId("bookings", a).contactName = "=cmd|' /C calc'!A0";
    store.insert("orders", { turf: turfA, booking: a, service: "e".repeat(24), type: "equipment", serviceName: "@SUM(1+1)", bookingDate: new Date("2031-03-01T00:00:00Z"), startTime: "6:00 PM", unitPrice: 1, quantity: 1, lineTotal: 1, contactName: "-2+3", status: "Confirmed" });
    store.byId("bookings", a).payments[0].reference = "+1+1";
    store.byId("bookings", a).payments[0].note = "\t=1";
    for (const path of ["/bookings.csv", "/payments.csv", "/registrations.csv", "/addon-orders.csv"]) {
        const res = await exp(`${path}?${RANGE}`);
        const cells = res.text.split("\r\n").slice(1).join("\r\n");
        // no cell may START (after its opening quote) with a formula character
        assert.equal(/(^|,)"[=+\-@|\t\r]/m.test(cells), false, `${path} has an unsafe cell`);
        assert.equal(/"=HYPERLINK/.test(cells), false, path);
    }
    const regs = await exp("/registrations.csv");
    assert.ok(regs.text.includes("\"'=HYPERLINK(\"\"http://evil.example\"\",\"\"x\"\")\""));
    assert.ok(regs.text.includes("\"'+Captain Two\""));
    assert.ok((await exp(`/bookings.csv?${RANGE}`)).text.includes("\"'=cmd|"));
});

test("payments.csv and refunds.csv: ledger lines, filters, one line per payment, totals equal the ledger", async () => {
    seed();
    const all = await exp(`/payments.csv?${RANGE}`);
    assert.equal(all.headers.get("x-total-count"), "5");                         // 4 payments + 1 refund
    const { header, rows } = rowsOf(all.text);
    const cols = header.split(",").map((h) => h.replace(/"/g, ""));
    const amount = cols.indexOf("Amount"); const kind = cols.indexOf("Kind");
    const sum = rows.reduce((s, r) => s + (r.split(",")[kind] === "\"refund\"" ? -1 : 1) * Number(r.split(",")[amount]), 0);
    assert.equal(sum, 2500);
    assert.equal(rows.length, 5);
    assert.ok(all.text.indexOf("UPI-1") > 0);
    assert.equal((await exp(`/payments.csv?${RANGE}&kind=payment`)).headers.get("x-total-count"), "4");
    assert.equal((await exp(`/payments.csv?${RANGE}&method=Card`)).headers.get("x-total-count"), "1");
    assert.equal((await exp("/payments.csv?from=2031-03-03&to=2031-03-03")).headers.get("x-total-count"), "1");
    const refunds = await exp(`/refunds.csv?${RANGE}`);
    assert.equal(refunds.headers.get("x-total-count"), "1");
    assert.ok(refunds.text.includes("REF-1"));
    assert.equal((await exp(`/refunds.csv?${RANGE}&kind=payment`)).status, 400);
    assert.equal((await exp("/payments.csv?kind=gift")).status, 400);
    assert.equal((await exp("/payments.csv?method=Bitcoin")).status, 400);
    assert.equal((await exp("/payments.csv?source=magic")).status, 400);
    assert.equal(all.text.includes("Old Player"), false, "older bookings have no ledger lines");
});

test("registrations.csv and addon-orders.csv: filters and validation", async () => {
    const { ev } = seed();
    assert.equal((await exp(`/registrations.csv?event=${ev}`)).headers.get("x-total-count"), "3");
    assert.equal((await exp(`/registrations.csv?event=${ev}&status=Waitlisted`)).headers.get("x-total-count"), "1");
    assert.equal((await exp("/registrations.csv?from=2031-03-02&to=2031-03-02")).headers.get("x-total-count"), "2");
    assert.equal((await exp("/registrations.csv?event=abc")).status, 400);
    assert.equal((await exp("/registrations.csv?status=Gone")).status, 400);
    assert.equal((await exp(`/addon-orders.csv?${RANGE}`)).headers.get("x-total-count"), "2");
    assert.equal((await exp(`/addon-orders.csv?${RANGE}&type=equipment`)).headers.get("x-total-count"), "1");
    assert.equal((await exp(`/addon-orders.csv?${RANGE}&status=Cancelled`)).headers.get("x-total-count"), "1");
    assert.equal((await exp("/addon-orders.csv?type=magic")).status, 400);
    assert.equal((await exp("/addon-orders.csv?service=abc")).status, 400);
    const regs = await exp(`/registrations.csv?event=${ev}`);
    assert.ok(regs.text.includes("\"Summer Cup\""));
    assert.equal(regs.text.includes("9333333331"), false);
});

test("exports are read only and the activity log records them in fixed words without any data", async () => {
    seed();
    const before = snapshot();
    await exp(`/bookings.csv?${RANGE}`);
    await exp(`/payments.csv?${RANGE}`, "manager");
    await exp(`/refunds.csv?${RANGE}`);
    await exp("/registrations.csv");
    await exp(`/addon-orders.csv?${RANGE}`);
    assert.equal(snapshot(), before);
    const details = lines.map((l) => l.detail).filter(Boolean);
    assert.ok(details.includes("export downloaded: bookings (5 rows)"));
    assert.ok(details.includes("export downloaded: payments (5 rows)"));
    assert.ok(details.includes("export downloaded: refunds (1 row)"));
    assert.ok(details.includes("export downloaded: addon-orders (2 rows)"));
    const everything = JSON.stringify(lines);
    for (const secret of ["9876543210", "asha@example", "Asha", "Tigers", "UPI-1", "Summer Cup"]) assert.equal(everything.includes(secret), false, secret);
    assert.ok(lines.filter((l) => l.action === "exports.run").every((l) => l.adminEmail && l.adminRole));
});

test("the report and export numbers are the same numbers the P2 ledger helpers give", async () => {
    seed();
    const rows = store.bookings.filter(L.isLedger);
    const heldDirect = rows.filter((b) => b.status !== "Cancelled").reduce((s, b) => s + Math.max(0, L.netHeld(b)), 0);
    const due = rows.filter((b) => b.status === "Cancelled").reduce((s, b) => s + Math.max(0, L.netHeld(b)), 0);
    const res = await report(`/revenue?${RANGE}`);
    assert.equal(res.json.totals.held, heldDirect);
    assert.equal(res.json.totals.refundDue, due);
});
