"use strict";
// ============================================================================================================
// P4 STEP 5, part 1: payment and refund HISTORY (read only). One list across all bookings with filters and paging, totals,
// refunds due, "I paid" claims, unverified older bookings and a ledger check. Real routers and middleware over HTTP; the Booking
// and Turf collections are an in-memory stand-in (tests/helpers/memoryRegistrationStore.js). All people and numbers are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "payments-history-test-secret-xxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const audit = require("../utils/audit");
const { install, nextId } = require("./helpers/memoryRegistrationStore");

const store = install({ bookings: Booking, turfs: Turf });

// ---------------------------------------------------------------- admins
const admins = {};
const mkAdmin = (key, role) => { admins[key] = { _id: String(Object.keys(admins).length + 1).padStart(24, "a"), email: `${key}@example.test`, name: key, active: true, tokenVersion: 0, ...(role ? { role } : {}) }; };
mkAdmin("owner", "owner"); mkAdmin("manager", "manager"); mkAdmin("staff", "staff"); mkAdmin("legacy", null);
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(admins).find((a) => a._id === id) || null });
const tokenOf = (key) => jwt.sign({ adminId: admins[key]._id, email: admins[key].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

const lines = [];
let previousSink; let server; let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/admin/payments", require("../routes/adminPaymentRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });

async function call(method, url, { who, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const get = (url, who = "owner") => call("GET", `/api/admin/payments${url}`, { who });

// ---------------------------------------------------------------- data
let turfA; let turfB;
const day = (text, hour = 12) => new Date(`${text}T${String(hour).padStart(2, "0")}:00:00+05:30`); // a Coimbatore time
const entry = (kind, amount, at, extra = {}) => ({ _id: nextId(), kind, amount, method: "Cash", payerPhone: "", payerName: "", reference: "", note: "", source: "admin", requestId: "", recordedBy: { adminId: admins.owner._id, email: admins.owner.email }, recordedAt: at, ...extra });
function ledgerBooking(fields = {}, payments = []) {
    const received = payments.filter((e) => e.kind === "payment").reduce((s, e) => s + e.amount, 0);
    const refunded = payments.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amount, 0);
    return store.insert("bookings", {
        turf: turfA, status: "Confirmed", bookingDate: new Date("2031-03-01T00:00:00Z"), startTime: "6:00 PM", endTime: "7:00 PM", totalAmount: 1000,
        contactName: "Asha Kumar", contactPhone: "9876543210", paymentMethod: "Venue", paymentPlan: "full", paymentModel: "ledger",
        receivedTotal: received, refundedTotal: refunded, payments, ...fields
    });
}
test.beforeEach(() => {
    lines.length = 0;
    for (const name of ["bookings", "turfs"]) store[name].length = 0;
    turfA = store.insert("turfs", { name: "Alpha Turf" });
    turfB = store.insert("turfs", { name: "Beta Turf" });
});
const snapshot = () => JSON.stringify([store.bookings, store.turfs]);

// A small, varied set used by several tests.
function seedHistory() {
    const b1 = ledgerBooking({ contactName: "Asha Kumar", contactPhone: "9876543210" }, [
        entry("payment", 400, day("2031-02-01", 10), { reference: "UPI-AAA", payerName: "Asha Kumar", payerPhone: "9876543210", method: "UPI" }),
        entry("payment", 600, day("2031-02-03", 0), { reference: "CASH-1", recordedBy: { adminId: admins.staff._id, email: admins.staff.email } }) // 00:00 IST on the 3rd
    ]);
    const b2 = ledgerBooking({ turf: turfB, status: "Cancelled", contactName: "Bala Murugan", contactPhone: "9123456780", totalAmount: 800 }, [
        entry("payment", 800, day("2031-02-02", 15), { method: "Card", recordedBy: { adminId: admins.manager._id, email: admins.manager.email } }),
        entry("refund", 300, day("2031-02-04", 9), { method: "UPI", reference: "REF-9", note: "partial" })
    ]);
    const b3 = ledgerBooking({ contactName: "Chitra Devi", contactPhone: "9000000003" }, [
        entry("payment", 250, day("2031-02-05", 18), { source: "split-share", payerName: "Dev", payerPhone: "9000000009", recordedBy: { adminId: admins.staff._id, email: admins.staff.email } })
    ]);
    const legacy = store.insert("bookings", { turf: turfA, status: "Confirmed", bookingDate: new Date("2030-12-01T00:00:00Z"), startTime: "5:00 PM", totalAmount: 500, contactName: "Old Player", contactPhone: "9111111111", paymentMethod: "UPI", paymentPlan: "full" });
    return { b1, b2, b3, legacy };
}

// ================================================================ the history list
test("history: every line across all bookings, newest first, with totals; old bookings without a ledger are not in it", async () => {
    const { legacy } = seedHistory();
    const res = await get("/");
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 5);
    assert.deepEqual(res.json.entries.map((e) => e.amount), [250, 300, 600, 800, 400]); // 5th, 4th, 3rd, 2nd, 1st of Feb
    assert.deepEqual(res.json.totals, { payments: 2050, paymentCount: 4, refunds: 300, refundCount: 1, net: 1750 });
    assert.equal(res.json.scope, "all");
    assert.equal(res.text.includes(legacy), false);
    const first = res.json.entries[0];
    assert.deepEqual(Object.keys(first).sort(), ["amount", "booking", "id", "kind", "method", "note", "payerName", "payerPhone", "recordedAt", "recordedBy", "reference", "source"]);
    assert.equal(first.booking.turf.name, "Alpha Turf");
    assert.equal(first.recordedBy, "staff@example.test");
    assert.equal(res.json.entries[1].booking.turf.name, "Beta Turf");
});

test("history: paging is stable and capped at 50", async () => {
    seedHistory();
    const one = await get("/?limit=2&page=1");
    const two = await get("/?limit=2&page=2");
    const three = await get("/?limit=2&page=3");
    assert.equal(one.json.hasMore, true);
    assert.equal(three.json.hasMore, false);
    const ids = [...one.json.entries, ...two.json.entries, ...three.json.entries].map((e) => e.id);
    assert.equal(new Set(ids).size, 5);
    assert.equal(three.json.entries.length, 1);
    assert.equal((await get("/?limit=99999")).json.limit, 50);
    assert.equal((await get("/?limit=0")).json.limit, 20);
    assert.equal((await get("/?page=-4")).json.page, 1);
});

test("history: filters by kind, method, source, turf, booking, recorder and amount", async () => {
    const { b1, b2 } = seedHistory();
    const ids = async (q) => (await get(`/?${q}`)).json.entries.map((e) => e.amount).sort((a, b) => a - b);
    assert.deepEqual(await ids("kind=refund"), [300]);
    assert.deepEqual(await ids("kind=payment&method=UPI"), [400]);
    assert.deepEqual(await ids("method=Card"), [800]);
    assert.deepEqual(await ids("source=split-share"), [250]);
    assert.deepEqual(await ids(`turf=${turfB}`), [300, 800]);
    assert.deepEqual(await ids(`booking=${b1}`), [400, 600]);
    assert.deepEqual(await ids(`booking=${b2}&kind=payment`), [800]);
    assert.deepEqual(await ids(`by=${admins.staff._id}`), [250, 600]);
    assert.deepEqual(await ids(`by=${admins.manager._id}`), [800]);
    assert.deepEqual(await ids("minAmount=300&maxAmount=600"), [300, 400, 600]);
    assert.deepEqual(await ids("minAmount=700"), [800]);
    assert.deepEqual((await get("/?sort=amount")).json.entries.map((e) => e.amount), [800, 600, 400, 300, 250]);
    assert.deepEqual((await get("/?sort=oldest")).json.entries.map((e) => e.amount), [400, 800, 600, 300, 250]);
});

test("history: date range uses the Coimbatore day (a line recorded at 00:00 on the 3rd belongs to the 3rd)", async () => {
    seedHistory();
    const amounts = async (q) => (await get(`/?${q}`)).json.entries.map((e) => e.amount).sort((a, b) => a - b);
    assert.deepEqual(await amounts("from=2031-02-03&to=2031-02-03"), [600]);
    assert.deepEqual(await amounts("from=2031-02-02&to=2031-02-03"), [600, 800]);
    assert.deepEqual(await amounts("from=2031-02-04"), [250, 300]);
    assert.deepEqual(await amounts("to=2031-02-01"), [400]);
    assert.deepEqual(await amounts("from=2031-03-01"), []);
    const range = await get("/?from=2031-02-01&to=2031-02-03");
    assert.deepEqual(range.json.totals, { payments: 1800, paymentCount: 3, refunds: 0, refundCount: 0, net: 1800 }); // totals follow the filter
});

test("history: search finds a reference, payer or customer name, and an exact phone number; part of a number is for owners and managers only", async () => {
    seedHistory();
    const found = async (q, who = "owner") => (await get(`/?q=${encodeURIComponent(q)}`, who)).json.total;
    assert.equal(await found("upi-aaa"), 1);
    assert.equal(await found("bala"), 2);
    assert.equal(await found("Dev"), 1);
    assert.equal(await found("9876543210"), 2);
    assert.equal(await found("+91 98765 43210"), 2);
    assert.equal(await found("98765"), 2);               // part of a number: owner
    assert.equal(await found("98765", "manager"), 2);
    assert.equal(await found(".*"), 0);                   // text is never a pattern
    // staff only ever see their own lines, and cannot read numbers out by pieces
    assert.equal(await found("98765", "staff"), 0);
    assert.equal(await found("9000000003", "staff"), 1);  // exact number of a booking they took money for
    assert.equal(await found("9876543210", "staff"), 1);  // exact number: only their own line on that booking
});

test("history: bad searches are refused with 400 INVALID_QUERY; odd array parameters are ignored", async () => {
    seedHistory();
    const bad = ["kind=gift", "method=Bitcoin", "source=magic", "from=2031-02-30", "from=yesterday", "to=2031-13-01", "from=2031-02-05&to=2031-02-01",
        "turf=abc", "booking=abc", "by=abc", "minAmount=-1", "minAmount=abc", "maxAmount=99999999", "sort=random", `q=${"x".repeat(61)}`];
    for (const query of bad) {
        const res = await get(`/?${query}`);
        assert.equal(res.status, 400, query);
        assert.equal(res.json.code, "INVALID_QUERY", query);
    }
    for (const query of ["kind[]=refund", "q[$ne]=a", "turf[$ne]=1"]) {
        const res = await get(`/?${query}`);
        assert.equal(res.status, 200, query);
        assert.equal(res.json.total, 5, query); // as if the odd parameter was not sent
    }
});

test("history: staff see only the lines they recorded themselves, masked numbers, and no totals", async () => {
    seedHistory();
    const staff = await get("/", "staff");
    assert.equal(staff.status, 200);
    assert.equal(staff.json.scope, "own");
    assert.deepEqual(staff.json.entries.map((e) => e.amount), [250, 600]);
    assert.equal(staff.json.totals, null);
    assert.equal(staff.json.totalsHidden, true);
    assert.equal(staff.json.contactHidden, true);
    assert.equal(staff.text.includes("9876543210"), false);
    assert.equal(staff.text.includes("9000000009"), false);
    assert.equal(staff.json.entries[0].payerPhone, "******0009");
    assert.equal(staff.json.entries[1].booking.contactPhone, "******3210");
    // asking for somebody else's lines does not work
    const other = await get(`/?by=${admins.manager._id}`, "staff");
    assert.deepEqual(other.json.entries.map((e) => e.amount), [250, 600]); // still only their own lines, not the manager's
    assert.equal((await get(`/?kind=refund`, "staff")).json.total, 0);
    // owner / manager / legacy see everything, numbers in full
    for (const who of ["owner", "manager", "legacy"]) {
        const all = await get("/", who);
        assert.equal(all.json.total, 5, who);
        assert.equal(all.json.contactHidden, false);
        assert.equal(all.json.entries[1].booking.contactPhone, "9123456780");
    }
});

test("history: it is read only and does not touch the data; the activity log records who looked, without personal details", async () => {
    seedHistory();
    const before = snapshot();
    await get("/"); await get("/totals"); await get("/refunds-due"); await get("/claims"); await get("/unverified"); await get("/reconcile"); await get("/", "staff");
    assert.equal(snapshot(), before);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await call(method, "/api/admin/payments", { who: "owner", body: { amount: 5 } });
        assert.equal(res.status, 404, method);
    }
    assert.equal(snapshot(), before);
    assert.ok(lines.some((l) => l.detail === "payment history viewed"));
    assert.ok(lines.some((l) => l.detail === "own payment lines viewed" && l.adminRole === "staff"));
    const all = JSON.stringify(lines);
    for (const secret of ["9876543210", "9123456780", "UPI-AAA", "Asha"]) assert.equal(all.includes(secret), false, secret);
});

// ================================================================ totals
test("totals: per day (Coimbatore time), turf, method and kind; refunds are separate and net is the difference", async () => {
    seedHistory();
    const byDay = await get("/totals?groupBy=day&from=2031-02-01&to=2031-02-05");
    assert.equal(byDay.status, 200);
    assert.deepEqual(byDay.json.groups.map((g) => [g.key, g.payments, g.refunds, g.net]), [
        ["2031-02-01", 400, 0, 400], ["2031-02-02", 800, 0, 800], ["2031-02-03", 600, 0, 600], ["2031-02-04", 0, 300, -300], ["2031-02-05", 250, 0, 250]
    ]);
    assert.deepEqual(byDay.json.totals, { payments: 2050, paymentCount: 4, refunds: 300, refundCount: 1, net: 1750 });
    const byTurf = await get("/totals?groupBy=turf&from=2031-02-01&to=2031-02-28");
    assert.deepEqual(byTurf.json.groups.map((g) => [g.label, g.payments, g.refunds, g.net]), [["Alpha Turf", 1250, 0, 1250], ["Beta Turf", 800, 300, 500]]);
    const byMethod = await get("/totals?groupBy=method&from=2031-02-01&to=2031-02-28");
    assert.deepEqual(byMethod.json.groups.map((g) => g.key).sort(), ["Card", "Cash", "UPI"]);
    const byKind = await get("/totals?groupBy=kind&from=2031-02-01&to=2031-02-28");
    assert.deepEqual(byKind.json.groups.map((g) => [g.key, g.payments, g.refunds]).sort(), [["payment", 2050, 0], ["refund", 0, 300]]);
    assert.deepEqual((await get(`/totals?groupBy=turf&turf=${turfB}&from=2031-02-01&to=2031-02-28`)).json.groups.map((g) => g.label), ["Beta Turf"]);
    assert.match(byDay.json.note, /different/);
});

test("totals: the default is the last 30 days; ranges over a year, bad dates and bad groupings are refused; staff are refused", async () => {
    ledgerBooking({}, [entry("payment", 100, new Date(Date.now() - 2 * 86400000))]);
    ledgerBooking({}, [entry("payment", 900, new Date(Date.now() - 60 * 86400000))]);
    assert.equal((await get("/totals")).json.totals.payments, 100);
    for (const query of ["from=2030-01-01&to=2031-12-31", "from=nope", "to=2031-02-30", "from=2031-02-05&to=2031-02-01", "groupBy=colour", "turf=abc"]) {
        const res = await get(`/totals?${query}`);
        assert.equal(res.status, 400, query);
        assert.equal(res.json.code, "INVALID_QUERY");
    }
    const denied = await get("/totals", "staff");
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, "FORBIDDEN");
    assert.ok(lines.some((l) => l.outcome === "denied" && l.action === "finance.view"));
});

// ================================================================ refunds due, claims, unverified
test("refunds due: cancelled bookings that still hold money, never ones that are fully refunded, active or older", async () => {
    const due = ledgerBooking({ status: "Cancelled", contactName: "Due One", contactPhone: "9555555551", bookingDate: new Date("2031-03-05T00:00:00Z") }, [entry("payment", 1000, day("2031-02-01"))]);
    const part = ledgerBooking({ status: "Cancelled", contactName: "Due Two", contactPhone: "9555555552", turf: turfB, bookingDate: new Date("2031-03-02T00:00:00Z") }, [entry("payment", 700, day("2031-02-01")), entry("refund", 200, day("2031-02-02"))]);
    ledgerBooking({ status: "Cancelled" }, [entry("payment", 500, day("2031-02-01")), entry("refund", 500, day("2031-02-02"))]);      // all given back
    ledgerBooking({ status: "Confirmed" }, [entry("payment", 500, day("2031-02-01"))]);                                                 // not cancelled
    store.insert("bookings", { turf: turfA, status: "Cancelled", totalAmount: 400, contactPhone: "9555555553", bookingDate: new Date("2031-03-03T00:00:00Z") }); // older booking, no ledger
    const res = await get("/refunds-due", "manager");
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 2);
    assert.deepEqual(res.json.bookings.map((b) => [b.id, b.refundDue]), [[due, 1000], [part, 500]]);
    assert.equal(res.json.totalRefundDue, 1500);
    assert.equal(res.json.bookings[0].contactPhone, "9555555551");
    assert.equal(res.json.bookings[1].turf.name, "Beta Turf");
    assert.equal((await get("/refunds-due?limit=1&page=2", "owner")).json.bookings[0].id, part);
    assert.equal((await get("/refunds-due", "staff")).status, 403);
    assert.equal((await get("/refunds-due?turf=abc")).status, 400);
    assert.equal((await get(`/refunds-due?turf=${turfB}`)).json.total, 1);
});

test("claims: only 'I paid' claims that are not yet money, oldest first; staff see masked numbers", async () => {
    const split = ledgerBooking({ paymentPlan: "split", perPersonAmount: 250, splitMembers: [
        { name: "Dev", phone: "9000000009", paid: false, claimedAt: new Date("2031-02-02T10:00:00Z") },
        { name: "Eli", phone: "9000000008", paid: true, claimedAt: new Date("2031-02-01T10:00:00Z") },     // already paid: not waiting
        { name: "Fay", phone: "9000000007", paid: false, claimedAt: null }                                   // said nothing
    ] });
    const older = ledgerBooking({ paymentPlan: "split", turf: turfB, perPersonAmount: 100, splitMembers: [{ name: "Gus", phone: "9000000006", paid: false, claimedAt: new Date("2031-02-01T09:00:00Z") }] });
    ledgerBooking({ paymentPlan: "split", status: "Cancelled", splitMembers: [{ name: "Hal", phone: "9000000005", paid: false, claimedAt: new Date("2031-02-01T09:00:00Z") }] });
    const owner = await get("/claims", "owner");
    assert.equal(owner.json.total, 2);
    assert.deepEqual(owner.json.claims.map((c) => [c.booking.id, c.memberName, c.memberPhone]), [[older, "Gus", "9000000006"], [split, "Dev", "9000000009"]]);
    assert.equal(owner.json.claims[1].share, 250);
    assert.match(owner.json.note, /not money|only a message/i);
    const staff = await get("/claims", "staff");
    assert.equal(staff.status, 200);
    assert.deepEqual(staff.json.claims.map((c) => c.memberPhone), ["******0006", "******0009"]);
    assert.equal(staff.text.includes("9000000009"), false);
    assert.equal(staff.text.includes("9876543210"), false);
});

test("unverified: older bookings that only LOOK paid, for owners and managers; ledger and cancelled bookings never appear", async () => {
    const guessed = store.insert("bookings", { turf: turfA, status: "Confirmed", bookingDate: new Date("2030-12-02T00:00:00Z"), totalAmount: 600, contactName: "Old Paid", contactPhone: "9222222222", paymentMethod: "UPI", paymentPlan: "full" });
    const unpaid = store.insert("bookings", { turf: turfA, status: "Pending", bookingDate: new Date("2030-12-03T00:00:00Z"), totalAmount: 600, contactName: "Old Unpaid", contactPhone: "9222222223", paymentMethod: "UPI", paymentPlan: "full" });
    store.insert("bookings", { turf: turfA, status: "Cancelled", bookingDate: new Date("2030-12-04T00:00:00Z"), totalAmount: 600, paymentMethod: "UPI", paymentPlan: "full" });
    ledgerBooking({}, [entry("payment", 1000, day("2031-02-01"))]);
    const res = await get("/unverified", "manager");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.bookings.map((b) => [b.id, b.shownAsPaid, b.stillToPay]), [[guessed, 600, 0]]);
    assert.equal(res.text.includes(unpaid), false);
    assert.match(res.json.note, /revenue/);
    assert.equal((await get("/unverified", "staff")).status, 403);
});

// ================================================================ the check
test("reconcile: finds a booking whose totals do not equal the sum of its lines", async () => {
    seedHistory();
    const clean = await get("/reconcile");
    assert.equal(clean.json.consistent, true);
    assert.equal(clean.json.checked, 3);
    const bad = ledgerBooking({}, [entry("payment", 300, day("2031-02-01"))]);
    store.byId("bookings", bad).receivedTotal = 900; // someone edited the total behind the API's back
    const broken = await get("/reconcile", "manager");
    assert.equal(broken.json.consistent, false);
    assert.equal(broken.json.inconsistent, 1);
    assert.deepEqual(broken.json.bookings[0], { booking: bad, receivedTotal: 900, refundedTotal: 0, linesPayments: 300, linesRefunds: 0 });
    assert.ok(lines.some((l) => /ledger check: 1 of 4/.test(l.detail || "")));
    assert.equal((await get("/reconcile", "staff")).status, 403);
});

test("every new payment route needs a login and the right role", async () => {
    for (const path of ["/", "/totals", "/refunds-due", "/claims", "/unverified", "/reconcile"]) {
        assert.equal((await call("GET", `/api/admin/payments${path}`)).status, 401, path);
    }
    const matrix = { "/": [200, 200, 200], "/totals": [200, 200, 403], "/refunds-due": [200, 200, 403], "/claims": [200, 200, 200], "/unverified": [200, 200, 403], "/reconcile": [200, 200, 403] };
    for (const [path, [owner, manager, staff]] of Object.entries(matrix)) {
        assert.equal((await get(path, "owner")).status, owner, `owner ${path}`);
        assert.equal((await get(path, "manager")).status, manager, `manager ${path}`);
        assert.equal((await get(path, "staff")).status, staff, `staff ${path}`);
        assert.equal((await get(path, "legacy")).status, owner, `legacy ${path}`);
    }
});
