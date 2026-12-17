"use strict";
// ============================================================================================================
// P4 STEP 4: tournament registrations. Seats and the waiting list, duplicate registrations, the registration counter, the
// paged / filtered admin APIs, entry-fee record-keeping, counter repair, and event deletion that keeps people's registrations.
// Real routers and middleware over HTTP; Event and Registration are an in-memory stand-in that understands the filters and
// update operators the code uses (tests/helpers/memoryRegistrationStore.js). All people, numbers and e-mails are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "registrations-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Tournament = require("../models/Tournament");
const audit = require("../utils/audit");
const { install } = require("./helpers/memoryRegistrationStore");

const store = install();
Tournament.findOneAndDelete = async () => null;
Tournament.findOne = () => ({ populate: async () => null }); // no bracket generated yet

// ---------------------------------------------------------------- admin accounts
const admins = {};
const mkAdmin = (key, role) => { admins[key] = { _id: String(Object.keys(admins).length + 1).padStart(24, "a"), email: `${key}@example.test`, name: key, active: true, tokenVersion: 0, ...(role ? { role } : {}) }; };
mkAdmin("owner", "owner"); mkAdmin("manager", "manager"); mkAdmin("staff", "staff"); mkAdmin("legacy", null);
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(admins).find((a) => a._id === id) || null });
const tokenOf = (key) => jwt.sign({ adminId: admins[key]._id, email: admins[key].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

// ---------------------------------------------------------------- app
const lines = [];
let previousSink; let server; let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/registrations", require("../routes/registrationRoutes"));
    app.use("/api/admin/registrations", require("../routes/adminRegistrationRoutes"));
    app.use("/api/events", require("../routes/eventRoutes"));
    app.use("/api/tournaments", require("../routes/tournamentRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });
test.beforeEach(() => { lines.length = 0; store.events.length = 0; store.registrations.length = 0; });

async function call(method, url, { who, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}

let n = 0;
const person = (event, extra = {}) => { n += 1; return { event, teamName: `Team ${n}`, captainName: `Captain ${n}`, captainEmail: `captain${n}@example.test`, captainPhone: `9${String(100000000 + n)}`, teamSize: 5, ...extra }; };
const signUp = (event, extra) => call("POST", "/api/registrations", { body: person(event, extra) });
const live = (eventId) => store.registrations.filter((r) => String(r.event) === eventId && ["Pending", "Confirmed", "Waitlisted"].includes(r.status));
const holders = (eventId) => store.registrations.filter((r) => String(r.event) === eventId && ["Pending", "Confirmed"].includes(r.status)).length;

// ================================================================ seats and the waiting list
test("seats: a full event puts the next team on the waiting list, and the count never goes above the limit", async () => {
    const event = store.addEvent({ maxTeams: 2, registrationsCount: 0 });
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await signUp(event));
    assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 201]);
    assert.deepEqual(results.map((r) => r.json.registration.status), ["Pending", "Pending", "Waitlisted", "Waitlisted"]);
    assert.deepEqual(results.map((r) => r.json.waitlisted), [false, false, true, true]);
    assert.match(results[2].json.message, /waiting list/i);
    assert.equal(store.event(event).registrationsCount, 2);
});

test("seats: many people registering at the same moment cannot take more seats than there are", async () => {
    const event = store.addEvent({ maxTeams: 3, registrationsCount: 0 });
    const results = await Promise.all(Array.from({ length: 10 }, () => signUp(event)));
    assert.equal(results.every((r) => r.status === 201), true);
    assert.equal(results.filter((r) => r.json.registration.status === "Pending").length, 3);
    assert.equal(results.filter((r) => r.json.registration.status === "Waitlisted").length, 7);
    assert.equal(store.event(event).registrationsCount, 3);
});

test("seats: an old, wrong counter is corrected on the next registration (cancelled teams no longer count)", async () => {
    const event = store.addEvent({ maxTeams: 3, registrationsCount: 3 }); // the old code counted every team, even cancelled ones
    store.addRegistration(event, { status: "Confirmed" });
    store.addRegistration(event, { status: "Cancelled" });
    store.addRegistration(event, { status: "Cancelled" });
    const res = await signUp(event);
    assert.equal(res.json.registration.status, "Pending"); // two seats were really free
    assert.equal(store.event(event).registrationsCount, 2);
});

test("seats: the reply to the person registering has the same shape as before and no internal fields", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    const res = await signUp(event);
    assert.deepEqual(Object.keys(res.json).sort(), ["message", "registration", "success", "waitlisted"]);
    for (const hidden of ["captainPhoneKey", "teamNameKey", "feeEntries", "feeReceived", "feeRefunded", "feeNet", "feeWaived", "adminNote"]) assert.equal(hidden in res.json.registration, false, hidden);
});

// ================================================================ duplicates
test("duplicates: the same team name (any capitals or spacing) or the same captain number is refused in the same event", async () => {
    const event = store.addEvent({ maxTeams: 10, registrationsCount: 0 });
    assert.equal((await signUp(event, { teamName: "Red  Lions", captainPhone: "9111111111" })).status, 201);
    const sameName = await signUp(event, { teamName: "  red lions ", captainPhone: "9222222222" });
    assert.equal(sameName.status, 409);
    assert.equal(sameName.json.code, "DUPLICATE_REGISTRATION");
    assert.equal(sameName.json.success, false);
    for (const phone of ["9111111111", "+91 91111 11111", "91 9111111111", "09111111111"]) {
        const samePhone = await signUp(event, { captainPhone: phone });
        assert.equal(samePhone.status, 409, phone);
        assert.equal(samePhone.json.code, "DUPLICATE_REGISTRATION");
        assert.equal(samePhone.text.includes("Red"), false); // nothing about the other team is revealed
    }
    assert.equal(live(event).length, 1);
    assert.equal(store.event(event).registrationsCount, 1);
});

test("duplicates: another event, or a cancelled earlier registration, does not block", async () => {
    const one = store.addEvent({ maxTeams: 10, registrationsCount: 0 });
    const two = store.addEvent({ maxTeams: 10, registrationsCount: 0 });
    assert.equal((await signUp(one, { teamName: "Blue", captainPhone: "9333333333" })).status, 201);
    assert.equal((await signUp(two, { teamName: "Blue", captainPhone: "9333333333" })).status, 201);
    const first = store.registrations.find((r) => String(r.event) === one);
    first.status = "Cancelled"; store.event(one).registrationsCount = 0;
    assert.equal((await signUp(one, { teamName: "Blue", captainPhone: "9333333333" })).status, 201);
});

test("duplicates: the same request sent several times at once saves exactly one registration and one seat", async () => {
    const event = store.addEvent({ maxTeams: 4, registrationsCount: 0 });
    const body = person(event, { teamName: "Twin Team", captainPhone: "9444444444" });
    const results = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/api/registrations", { body })));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 5);
    assert.equal(live(event).length, 1);
    assert.equal(store.event(event).registrationsCount, holders(event));
});

test("duplicates: an admin renaming a team or changing a captain number cannot create a clash", async () => {
    const event = store.addEvent({ maxTeams: 10, registrationsCount: 2 });
    const a = store.addRegistration(event, { teamName: "Alpha", captainPhone: "9555555551" });
    const b = store.addRegistration(event, { teamName: "Beta", captainPhone: "9555555552" });
    assert.equal((await call("PUT", `/api/registrations/${b}`, { who: "owner", body: { teamName: "ALPHA" } })).status, 409);
    assert.equal((await call("PUT", `/api/registrations/${b}`, { who: "owner", body: { captainPhone: "9555555551" } })).status, 409);
    assert.equal(store.reg(b).teamName, "Beta");
    assert.equal((await call("PUT", `/api/registrations/${a}`, { who: "owner", body: { teamName: "Alpha" } })).status, 200); // its own name
    assert.equal((await call("PUT", `/api/registrations/${b}`, { who: "owner", body: { teamName: "Gamma" } })).status, 200);
});

// ================================================================ status changes keep the seat count exact
test("status: confirming keeps the seat, cancelling frees it, re-opening needs a free seat", async () => {
    const event = store.addEvent({ maxTeams: 2, registrationsCount: 2 });
    const a = store.addRegistration(event, { status: "Pending" });
    const b = store.addRegistration(event, { status: "Pending" });
    const put = (id, status, who = "owner") => call("PUT", `/api/registrations/${id}`, { who, body: { status } });
    assert.equal((await put(a, "Confirmed")).status, 200);
    assert.equal(store.event(event).registrationsCount, 2);
    assert.equal((await put(a, "Cancelled")).status, 200);
    assert.equal(store.event(event).registrationsCount, 1);
    assert.equal((await put(b, "Waitlisted")).status, 200);
    assert.equal(store.event(event).registrationsCount, 0);
    // a seat is free, so the cancelled team may come back; then the event is full again
    assert.equal((await put(a, "Pending")).status, 200);
    assert.equal((await put(b, "Pending")).status, 200);
    assert.equal(store.event(event).registrationsCount, 2);
    const c = store.addRegistration(event, { status: "Cancelled" });
    const refused = await put(c, "Confirmed");
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, "EVENT_FULL");
    assert.equal(store.reg(c).status, "Cancelled");
    assert.equal(store.event(event).registrationsCount, 2);
});

test("status: staff may confirm a team that holds a seat, but a full event still refuses a team that does not", async () => {
    const event = store.addEvent({ maxTeams: 1, registrationsCount: 1 });
    const seated = store.addRegistration(event, { status: "Pending" });
    const waiting = store.addRegistration(event, { status: "Waitlisted" });
    assert.equal((await call("PUT", `/api/registrations/${seated}`, { who: "staff", body: { status: "Confirmed" } })).status, 200);
    const refused = await call("PUT", `/api/registrations/${waiting}`, { who: "staff", body: { status: "Confirmed" } });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, "EVENT_FULL");
    assert.equal((await call("PUT", `/api/registrations/${seated}`, { who: "staff", body: { status: "Cancelled" } })).status, 403);
    assert.equal(store.reg(seated).status, "Confirmed");
});

test("status: deleting frees a seat only for a team that held one, and the count never goes below zero", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1 });
    const seated = store.addRegistration(event, { status: "Confirmed" });
    const waiting = store.addRegistration(event, { status: "Waitlisted" });
    const cancelled = store.addRegistration(event, { status: "Cancelled" });
    for (const id of [waiting, cancelled]) assert.equal((await call("DELETE", `/api/registrations/${id}`, { who: "owner" })).status, 200);
    assert.equal(store.event(event).registrationsCount, 1);
    assert.equal((await call("DELETE", `/api/registrations/${seated}`, { who: "owner" })).status, 200);
    assert.equal(store.event(event).registrationsCount, 0);
    const stale = store.addRegistration(event, { status: "Pending" }); // counter already 0 (drifted)
    assert.equal((await call("DELETE", `/api/registrations/${stale}`, { who: "manager" })).status, 200);
    assert.equal(store.event(event).registrationsCount, 0);
    assert.equal((await call("DELETE", `/api/registrations/${store.addRegistration(event)}`, { who: "staff" })).status, 403);
});

test("status: two admins changing the same team at the same moment cannot both win a seat", async () => {
    const event = store.addEvent({ maxTeams: 1, registrationsCount: 0 });
    const ids = [store.addRegistration(event, { status: "Cancelled" }), store.addRegistration(event, { status: "Cancelled" }), store.addRegistration(event, { status: "Cancelled" })];
    const results = await Promise.all(ids.map((id) => call("PUT", `/api/registrations/${id}`, { who: "owner", body: { status: "Confirmed" } })));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 2);
    assert.equal(store.event(event).registrationsCount, 1);
    assert.equal(holders(event), 1);
});

test("status: the private note is for owners and managers only and has a length limit", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1 });
    const id = store.addRegistration(event, { status: "Pending" });
    assert.equal((await call("PUT", `/api/registrations/${id}`, { who: "staff", body: { adminNote: "hello" } })).status, 403);
    assert.equal((await call("PUT", `/api/registrations/${id}`, { who: "manager", body: { adminNote: "  call back Monday  " } })).status, 200);
    assert.equal(store.reg(id).adminNote, "call back Monday");
    assert.equal((await call("PUT", `/api/registrations/${id}`, { who: "manager", body: { adminNote: "x".repeat(501) } })).status, 400);
    assert.equal((await call("PUT", `/api/registrations/${id}`, { who: "manager", body: { adminNote: 5 } })).status, 400);
    assert.equal(store.reg(id).adminNote, "call back Monday");
});

// ================================================================ waiting list promotion
test("waiting list: the team that waited longest is promoted on request, only when a seat is free", async () => {
    const event = store.addEvent({ maxTeams: 2, registrationsCount: 1 });
    store.addRegistration(event, { status: "Confirmed" });
    const first = store.addRegistration(event, { status: "Waitlisted" });
    const second = store.addRegistration(event, { status: "Waitlisted" });
    assert.equal((await call("POST", `/api/admin/registrations/events/${event}/promote-next`, { who: "staff" })).status, 403);
    const done = await call("POST", `/api/admin/registrations/events/${event}/promote-next`, { who: "manager" });
    assert.equal(done.status, 200);
    assert.equal(done.json.registration.id, first);
    assert.equal(store.reg(first).status, "Pending");
    assert.equal(store.reg(second).status, "Waitlisted");
    const full = await call("POST", `/api/admin/registrations/events/${event}/promote-next`, { who: "owner" });
    assert.equal(full.status, 409);
    assert.equal(full.json.code, "EVENT_FULL");
    assert.equal(store.event(event).registrationsCount, 2);
    // nobody waiting
    store.reg(second).status = "Cancelled";
    store.reg(first).status = "Cancelled"; store.event(event).registrationsCount = 1;
    assert.equal((await call("POST", `/api/admin/registrations/events/${event}/promote-next`, { who: "owner" })).json.code, "NO_WAITLIST");
    assert.equal((await call("POST", "/api/admin/registrations/events/not-an-id/promote-next", { who: "owner" })).status, 404);
});

test("waiting list: a freed seat is NOT given away automatically", async () => {
    const event = store.addEvent({ maxTeams: 1, registrationsCount: 1 });
    const seated = store.addRegistration(event, { status: "Pending" });
    const waiting = store.addRegistration(event, { status: "Waitlisted" });
    await call("PUT", `/api/registrations/${seated}`, { who: "owner", body: { status: "Cancelled" } });
    assert.equal(store.reg(waiting).status, "Waitlisted");
    assert.equal(store.event(event).registrationsCount, 0);
});

// ================================================================ admin list, detail, summary
function seedList() {
    const event = store.addEvent({ maxTeams: 10, registrationsCount: 3, eventName: "Summer Cup", entryFee: 500 });
    const other = store.addEvent({ maxTeams: 10, registrationsCount: 0, eventName: "Winter Cup", entryFee: 0 });
    const a = store.addRegistration(event, { teamName: "Alpha Kings", captainName: "Asha", captainPhone: "9876543210", captainEmail: "asha@example.test", status: "Confirmed", players: [{ name: "P1", phone: "9000000001" }] });
    const b = store.addRegistration(event, { teamName: "Beta Stars", captainName: "Bala", captainPhone: "9123456780", status: "Pending" });
    const c = store.addRegistration(event, { teamName: "Gamma Rays", captainName: "Chitra", captainPhone: "9000000003", status: "Waitlisted" });
    const d = store.addRegistration(other, { teamName: "Delta", captainName: "Devi", captainPhone: "9000000004", status: "Cancelled" });
    return { event, other, a, b, c, d };
}

test("list: paged and filtered by event, status, text and phone; the answer is stable and capped", async () => {
    const { event, a } = seedList();
    const all = await call("GET", "/api/admin/registrations", { who: "owner" });
    assert.equal(all.status, 200);
    assert.equal(all.json.total, 4);
    assert.equal(all.json.limit, 20);
    const page = await call("GET", "/api/admin/registrations?limit=2&page=2&sort=oldest", { who: "owner" });
    assert.equal(page.json.registrations.length, 2);
    assert.equal(page.json.hasMore, false);
    assert.equal((await call("GET", "/api/admin/registrations?limit=1&page=1", { who: "owner" })).json.hasMore, true);
    assert.equal((await call("GET", "/api/admin/registrations?limit=5000", { who: "owner" })).json.limit, 50);
    assert.equal((await call("GET", `/api/admin/registrations?event=${event}`, { who: "owner" })).json.total, 3);
    assert.equal((await call("GET", "/api/admin/registrations?status=Waitlisted", { who: "owner" })).json.total, 1);
    assert.equal((await call("GET", "/api/admin/registrations?q=alpha", { who: "owner" })).json.registrations[0].id, a);
    assert.equal((await call("GET", "/api/admin/registrations?q=9876543210", { who: "owner" })).json.registrations[0].id, a);
    assert.equal((await call("GET", "/api/admin/registrations?q=%2B91%209876543210", { who: "owner" })).json.total, 1);
    assert.equal((await call("GET", "/api/admin/registrations?q=asha%40example", { who: "owner" })).json.total, 1);
    assert.equal((await call("GET", "/api/admin/registrations?q=.*", { who: "owner" })).json.total, 0); // typed text is never a pattern
});

test("list: bad searches are refused", async () => {
    seedList();
    for (const query of ["event=abc", "status=Done", "fee=maybe", "archived=yes", `q=${"x".repeat(61)}`]) {
        const res = await call("GET", `/api/admin/registrations?${query}`, { who: "owner" });
        assert.equal(res.status, 400, query);
        assert.equal(res.json.code, "INVALID_QUERY", query);
    }
});

test("list: array and operator tricks in the address are ignored, not obeyed", async () => {
    seedList();
    for (const query of ["q[]=a", "q[$ne]=a", "status[]=Pending", "event[$ne]=1"]) {
        const res = await call("GET", `/api/admin/registrations?${query}`, { who: "owner" });
        assert.equal(res.status, 200, query);
        assert.equal(res.json.total, 4, query); // behaves as if the odd parameter was not sent
    }
});

test("list: staff see the captain's phone and e-mail hidden, owners and managers see them", async () => {
    const { a } = seedList();
    const staff = await call("GET", "/api/admin/registrations?q=alpha", { who: "staff" });
    const row = staff.json.registrations[0];
    assert.equal(row.captainPhone, "******3210");
    assert.equal(row.captainEmail.startsWith("a***"), true);
    assert.equal(row.contactHidden, true);
    assert.equal(staff.text.includes("9876543210"), false);
    assert.equal(staff.text.includes("asha@example.test"), false);
    // staff cannot find a team by guessing a part of the number or e-mail
    assert.equal((await call("GET", "/api/admin/registrations?q=3210", { who: "staff" })).json.total, 0);
    assert.equal((await call("GET", "/api/admin/registrations?q=asha%40", { who: "staff" })).json.total, 0);
    for (const who of ["owner", "manager", "legacy"]) {
        const full = await call("GET", "/api/admin/registrations?q=alpha", { who });
        assert.equal(full.json.registrations[0].captainPhone, "9876543210");
        assert.equal(full.json.registrations[0].id, a);
    }
    assert.equal((await call("GET", "/api/admin/registrations?q=3210", { who: "owner" })).json.total, 1);
});

test("detail: staff see the captain's number for front-desk work, but not the team members' numbers or the private note", async () => {
    const { a, c } = seedList();
    store.reg(a).adminNote = "private";
    const staff = await call("GET", `/api/admin/registrations/${a}`, { who: "staff" });
    assert.equal(staff.status, 200);
    assert.equal(staff.json.registration.captainPhone, "9876543210");
    assert.equal(staff.json.registration.players[0].phone, "******0001");
    assert.equal("adminNote" in staff.json.registration, false);
    const owner = await call("GET", `/api/admin/registrations/${a}`, { who: "owner" });
    assert.equal(owner.json.registration.players[0].phone, "9000000001");
    assert.equal(owner.json.registration.adminNote, "private");
    assert.equal((await call("GET", `/api/admin/registrations/${c}`, { who: "owner" })).json.registration.waitlistPosition, 1);
    assert.equal((await call("GET", "/api/admin/registrations/not-an-id", { who: "owner" })).status, 404);
    assert.equal((await call("GET", `/api/admin/registrations/${"c".repeat(24)}`, { who: "owner" })).status, 404);
});

test("summary: seats, counts, counter check, and fee totals only for those who may see money", async () => {
    const { event, a } = seedList();
    store.reg(a).feeReceived = 500; store.reg(a).feeNet = 500; store.reg(a).feeRefunded = 0;
    const owner = await call("GET", "/api/admin/registrations/summary", { who: "owner" });
    const row = owner.json.events.find((e) => e.event.id === event);
    assert.deepEqual(row.seats, { max: 10, taken: 2, free: 8, full: false });
    assert.deepEqual(row.counts, { pending: 1, confirmed: 1, waitlisted: 1, cancelled: 0, total: 3 });
    assert.deepEqual(row.counter, { stored: 3, actual: 2, drift: true });
    assert.deepEqual(row.fees, { received: 500, refunded: 0, held: 500, waived: 0 });
    const staff = await call("GET", "/api/admin/registrations/summary", { who: "staff" });
    assert.equal(staff.status, 200);
    assert.equal(staff.json.events.find((e) => e.event.id === event).fees.financialsHidden, true);
    assert.equal(staff.json.events.find((e) => e.event.id === event).fees.received, null);
    assert.equal((await call("GET", `/api/admin/registrations/summary?event=${event}`, { who: "owner" })).json.total, 1);
    assert.equal((await call("GET", "/api/admin/registrations/summary?archived=sometimes", { who: "owner" })).status, 400);
});

// ================================================================ counter repair
test("repair: a dry run by default; changes need dryRun:false AND the confirmation word; staff are refused", async () => {
    const wrong = store.addEvent({ maxTeams: 10, registrationsCount: 7, eventName: "Wrong" });
    const right = store.addEvent({ maxTeams: 10, registrationsCount: 1, eventName: "Right" });
    store.addRegistration(wrong, { status: "Confirmed" }); store.addRegistration(wrong, { status: "Cancelled" });
    store.addRegistration(right, { status: "Pending" });
    const repair = (who, body) => call("POST", "/api/admin/registrations/repair-counters", { who, body });
    assert.equal((await repair("staff", {})).status, 403);
    assert.equal((await repair("staff", { dryRun: false, confirm: "apply-repair" })).status, 403);
    // no body at all, or an empty body: only a report
    for (const body of [{}, { dryRun: true }, { dryRun: true, confirm: "apply-repair" }, { confirm: "apply-repair" }]) {
        const dry = await repair("manager", body);
        assert.equal(dry.json.dryRun, true, JSON.stringify(body));
        assert.equal(dry.json.changed, 1);
        assert.deepEqual(dry.json.events.map((e) => [e.before, e.after]), [[7, 1]]);
        assert.equal(store.event(wrong).registrationsCount, 7);
    }
    // asking to apply without the confirmation word is refused, and nothing changes
    for (const body of [{ dryRun: false }, { dryRun: false, confirm: "yes" }, { dryRun: false, confirm: true }]) {
        const refused = await repair("owner", body);
        assert.equal(refused.status, 400, JSON.stringify(body));
        assert.equal(refused.json.code, "CONFIRMATION_REQUIRED");
        assert.equal(store.event(wrong).registrationsCount, 7);
    }
    const real = await repair("owner", { dryRun: false, confirm: "apply-repair" });
    assert.equal(real.json.dryRun, false);
    assert.equal(real.json.changed, 1);
    assert.equal(store.event(wrong).registrationsCount, 1);
    assert.equal(store.event(right).registrationsCount, 1);
    assert.equal((await repair("owner", { dryRun: false, confirm: "apply-repair" })).json.changed, 0); // nothing left to fix
    assert.equal((await repair("owner", { eventId: "abc" })).status, 400);
    assert.equal((await repair("owner", { eventId: "c".repeat(24) })).status, 404);
    assert.equal((await repair("owner", { dryRun: "yes" })).status, 400);
    assert.ok(lines.some((l) => l.detail && /repaired seat counters/.test(l.detail)), "the repair is written to the audit log");
    assert.ok(lines.some((l) => l.detail && /checked seat counters/.test(l.detail)), "the dry runs are written too");
});

test("archived tournament: the public bracket is hidden (also by direct event id); signed-in admins can still read it", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    const open = await call("GET", `/api/tournaments/${event}`);
    assert.equal(open.status, 200);
    store.event(event).deletedAt = new Date();
    for (const url of [`/api/tournaments/${event}`]) {
        const hidden = await call("GET", url);
        assert.equal(hidden.status, 404, url);
        assert.equal(hidden.json.success, false);
    }
    assert.equal((await call("GET", `/api/tournaments/${event}/admin`)).status, 401);
    for (const who of ["owner", "manager", "staff", "legacy"]) {
        const seen = await call("GET", `/api/tournaments/${event}/admin`, { who });
        assert.equal(seen.status, 200, who);
        assert.equal(seen.json.success, true);
    }
    assert.equal((await call("GET", "/api/tournaments/not-an-id/admin", { who: "owner" })).status, 400);
    assert.equal((await call("GET", `/api/tournaments/${"c".repeat(24)}/admin`, { who: "owner" })).status, 404);
    store.event(event).deletedAt = null; // restored: public again
    assert.equal((await call("GET", `/api/tournaments/${event}`)).status, 200);
});

// ================================================================ entry fees (record-keeping only)
const fee = (id, amount, extra = {}, who = "staff") => call("POST", `/api/admin/registrations/${id}/fees`, { who, body: { amount, method: "Cash", ...extra } });
const feeOf = async (id) => (await call("GET", `/api/admin/registrations/${id}`, { who: "owner" })).json.registration.fee;

test("fees: a part payment, the rest, and then no more; staff may record what they were handed", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Pending" });
    assert.equal((await feeOf(id)).status, "Unpaid");
    const first = await fee(id, 400, { reference: "R1", note: "at the counter" });
    assert.equal(first.status, 201);
    assert.equal(first.json.registration.fee.status, "Partly paid");
    assert.equal(first.json.registration.fee.due, 600);
    const over = await fee(id, 700);
    assert.equal(over.status, 409);
    assert.equal(over.json.code, "OVER_FEE");
    assert.equal(over.json.maxAllowed, 600);
    assert.equal((await fee(id, 600, {}, "manager")).json.registration.fee.status, "Paid");
    const full = await fee(id, 1);
    assert.equal(full.json.code, "FEE_PAID");
    const state = await feeOf(id);
    assert.deepEqual([state.received, state.refunded, state.net, state.due], [1000, 0, 1000, 0]);
    assert.equal(state.entries.length, 2);
    assert.equal(state.entries[0].by, "staff@example.test");
});

test("fees: two payments at the same moment cannot take the total above the fee", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Confirmed" });
    const results = await Promise.all([fee(id, 600), fee(id, 600), fee(id, 600)]);
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal((await feeOf(id)).net, 600);
});

test("fees: sending the same request again (same requestId) records it once", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Pending" });
    const one = await fee(id, 300, { requestId: "pay-0001" });
    const two = await fee(id, 300, { requestId: "pay-0001" });
    assert.equal(one.status, 201);
    assert.equal(two.status, 200);
    assert.equal(two.json.duplicate, true);
    assert.equal((await feeOf(id)).received, 300);
    const results = await Promise.all([fee(id, 100, { requestId: "pay-0002" }), fee(id, 100, { requestId: "pay-0002" })]);
    assert.equal((await feeOf(id)).received, 400);
    assert.equal(results.filter((r) => r.json.duplicate === true).length, 1);
});

test("fees: bad amounts, bad details and the wrong kind of registration are refused and nothing is recorded", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const free = store.addEvent({ maxTeams: 5, registrationsCount: 0, entryFee: 0 });
    const id = store.addRegistration(event, { status: "Pending" });
    for (const body of [{ amount: 0 }, { amount: -5 }, { amount: "abc" }, { amount: 1e12 }, { amount: null }, {}, { amount: 10, method: "Bitcoin" }, { amount: 10, reference: "x".repeat(81) }, { amount: 10, requestId: "short" }, { amount: { $gt: 0 } }]) {
        const res = await call("POST", `/api/admin/registrations/${id}/fees`, { who: "owner", body });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(res.json.code, "INVALID_AMOUNT");
    }
    const waiting = store.addRegistration(event, { status: "Waitlisted" });
    const cancelled = store.addRegistration(event, { status: "Cancelled" });
    assert.equal((await fee(waiting, 10)).json.code, "NOT_ACTIVE");
    assert.equal((await fee(cancelled, 10)).json.code, "NOT_ACTIVE");
    assert.equal((await fee(store.addRegistration(free, { status: "Pending" }), 10)).json.code, "NO_FEE");
    assert.equal((await fee("not-an-id", 10)).status, 404);
    assert.equal((await fee("c".repeat(24), 10)).status, 404);
    assert.equal((await feeOf(id)).received, 0);
});

test("fees: giving money back is for owners and managers, never more than was received, and allowed after cancelling", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Pending" });
    await fee(id, 1000);
    const refund = (amount, who, extra = {}) => call("POST", `/api/admin/registrations/${id}/fee-refunds`, { who, body: { amount, method: "UPI", ...extra } });
    assert.equal((await refund(100, "staff")).status, 403);
    assert.equal((await refund(1200, "owner")).json.code, "OVER_REFUND");
    assert.equal((await refund(1200, "owner")).json.maxAllowed, 1000);
    assert.equal((await refund(250, "manager", { requestId: "ref-0001" })).status, 201);
    assert.equal((await refund(250, "manager", { requestId: "ref-0001" })).json.duplicate, true);
    assert.deepEqual([(await feeOf(id)).refunded, (await feeOf(id)).net], [250, 750]);
    await call("PUT", `/api/registrations/${id}`, { who: "owner", body: { status: "Cancelled" } });
    assert.equal((await feeOf(id)).status, "Refund due");
    assert.equal((await fee(id, 10)).json.code, "NOT_ACTIVE");
    assert.equal((await refund(750, "owner")).status, 201);
    assert.equal((await feeOf(id)).status, "Refunded");
    const none = await refund(1, "owner");
    assert.equal(none.status, 409);
    assert.equal(none.json.maxAllowed, 0);
    assert.equal((await refund(0, "owner")).status, 400);
});

test("fees: waiving is for owners and managers, only while no money is held, and can be undone", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 2, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Pending" });
    const paid = store.addRegistration(event, { status: "Pending" });
    const waive = (target, waived, who) => call("POST", `/api/admin/registrations/${target}/fee-waiver`, { who, body: { waived, note: "sponsor" } });
    assert.equal((await waive(id, true, "staff")).status, 403);
    assert.equal((await waive(id, "yes", "owner")).status, 400);
    assert.equal((await waive(id, true, "manager")).json.registration.fee.status, "Waived");
    assert.equal((await waive(id, true, "manager")).status, 200); // again: no change
    assert.equal((await fee(id, 100)).json.code, "FEE_WAIVED");
    assert.equal((await waive(id, false, "owner")).json.registration.fee.waived, false);
    assert.equal((await fee(id, 100)).status, 201);
    await fee(paid, 100);
    assert.equal((await waive(paid, true, "owner")).json.code, "MONEY_HELD");
    assert.equal((await feeOf(id)).entries.map((e) => e.kind).join(","), "waiver,waiver-removed,payment");
});

test("fees: the fee filter finds unpaid, received, waived and refund-due teams", async () => {
    const event = store.addEvent({ maxTeams: 9, registrationsCount: 3, entryFee: 1000 });
    const unpaid = store.addRegistration(event, { status: "Pending" });
    const received = store.addRegistration(event, { status: "Confirmed" });
    const waived = store.addRegistration(event, { status: "Pending" });
    const due = store.addRegistration(event, { status: "Pending" });
    await fee(received, 1000); await fee(due, 500);
    await call("POST", `/api/admin/registrations/${waived}/fee-waiver`, { who: "owner", body: { waived: true } });
    await call("PUT", `/api/registrations/${due}`, { who: "owner", body: { status: "Cancelled" } });
    const ids = async (f) => (await call("GET", `/api/admin/registrations?fee=${f}`, { who: "owner" })).json.registrations.map((r) => r.id).sort();
    assert.deepEqual(await ids("unpaid"), [unpaid]);
    assert.deepEqual(await ids("received"), [received, due].sort());
    assert.deepEqual(await ids("waived"), [waived]);
    assert.deepEqual(await ids("refund_due"), [due]);
});

test("fees: no online payment is involved and the audit log never holds phone numbers or e-mails", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1, entryFee: 1000 });
    const id = store.addRegistration(event, { status: "Pending", captainPhone: "9876501234", captainEmail: "secret.person@example.test" });
    await fee(id, 100, { reference: "UPI-777", payerName: "Asha K" });
    await call("POST", `/api/admin/registrations/${id}/fee-refunds`, { who: "owner", body: { amount: 50 } });
    await call("GET", `/api/admin/registrations/${id}`, { who: "staff" });
    const all = JSON.stringify(lines);
    assert.ok(lines.some((l) => l.detail === "entry fee payment recorded"));
    assert.ok(lines.some((l) => l.detail === "entry fee refund recorded"));
    for (const secret of ["9876501234", "secret.person", "UPI-777", "Asha K"]) assert.equal(all.includes(secret), false, secret);
});

// ================================================================ event deletion
test("event delete: an event with no registrations is removed as before", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    const res = await call("DELETE", `/api/events/${event}`, { who: "owner" });
    assert.equal(res.status, 200);
    assert.equal(res.json.archived, false);
    assert.equal(store.event(event), undefined);
});

test("event delete: live registrations stop the deletion until an admin confirms, and are never deleted", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 2 });
    store.addRegistration(event, { status: "Confirmed" }); store.addRegistration(event, { status: "Waitlisted" }); store.addRegistration(event, { status: "Cancelled" });
    const before = JSON.stringify(store.registrations);
    const refused = await call("DELETE", `/api/events/${event}`, { who: "owner" });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, "EVENT_HAS_REGISTRATIONS");
    assert.deepEqual(refused.json.registrations, { live: 2, total: 3 });
    assert.equal(store.event(event).deletedAt, null);
    const done = await call("DELETE", `/api/events/${event}?confirm=archive`, { who: "manager" });
    assert.equal(done.status, 200);
    assert.equal(done.json.archived, true);
    assert.equal(done.json.registrationsKept, 3);
    assert.equal(JSON.stringify(store.registrations), before); // every registration, untouched
    assert.ok(store.event(event).deletedAt);
    assert.equal(store.event(event).deletedBy.email, "manager@example.test");
});

test("event delete: an event with only cancelled registrations is archived, not erased (history is kept)", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    store.addRegistration(event, { status: "Cancelled" });
    const res = await call("DELETE", `/api/events/${event}`, { who: "owner" });
    assert.equal(res.json.archived, true);
    assert.equal(store.registrations.length, 1);
    assert.ok(store.event(event));
});

test("event delete: archived events are hidden from players, closed to new registrations, visible to admins, and can be restored", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1 });
    const reg = store.addRegistration(event, { status: "Pending", captainPhone: "9012345678" });
    await call("DELETE", `/api/events/${event}?confirm=archive`, { who: "owner" });
    assert.equal((await call("GET", "/api/events")).json.events.some((e) => e._id === event), false);
    assert.equal((await call("GET", `/api/events/${event}`)).status, 404);
    assert.equal((await signUp(event)).status, 404);
    assert.equal((await call("DELETE", `/api/events/${event}?confirm=archive`, { who: "owner" })).status, 404); // already archived
    // admins still see the registrations and the event
    const list = await call("GET", `/api/admin/registrations?event=${event}`, { who: "owner" });
    assert.equal(list.json.registrations[0].id, reg);
    assert.equal(list.json.registrations[0].event.archived, true);
    assert.equal((await call("GET", "/api/admin/registrations?archived=true", { who: "owner" })).json.total, 1);
    assert.equal((await call("GET", "/api/admin/registrations?archived=false", { who: "owner" })).json.total, 0);
    const summary = await call("GET", "/api/admin/registrations/summary?archived=only", { who: "owner" });
    assert.equal(summary.json.events[0].event.archived, true);
    assert.equal((await call("GET", "/api/admin/registrations/summary", { who: "owner" })).json.total, 0);
    assert.equal((await call("POST", `/api/events/${event}/restore`, { who: "staff" })).status, 403);
    assert.equal((await call("POST", `/api/events/${event}/restore`, { who: "manager" })).status, 200);
    assert.equal((await call("GET", `/api/events/${event}`)).status, 200);
    assert.equal((await call("POST", `/api/events/${event}/restore`, { who: "owner" })).status, 404); // not archived any more
    assert.equal(store.reg(reg).status, "Pending");
});

test("event delete: only owners and managers may delete; others change nothing", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    assert.equal((await call("DELETE", `/api/events/${event}`, { who: "staff" })).status, 403);
    assert.equal((await call("DELETE", `/api/events/${event}`)).status, 401);
    assert.equal((await call("DELETE", "/api/events/not-an-id", { who: "owner" })).status, 400);
    assert.equal((await call("DELETE", `/api/events/${"c".repeat(24)}`, { who: "owner" })).status, 404);
    assert.ok(store.event(event));
});

test("event delete: the audit log says what happened, in fixed words, with no personal details", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 1 });
    store.addRegistration(event, { status: "Pending", captainPhone: "9012345678", captainEmail: "keep.me@example.test" });
    await call("DELETE", `/api/events/${event}?confirm=archive`, { who: "owner" });
    const line = lines.find((l) => l.detail && /archived/.test(l.detail));
    assert.ok(line);
    assert.equal(line.detail, "event archived, 1 registration(s) kept");
    assert.equal(JSON.stringify(lines).includes("9012345678"), false);
    assert.equal(JSON.stringify(lines).includes("keep.me"), false);
});

// ================================================================ events: the server keeps its own fields
test("events: a request cannot set the seat count or the archive marks, on create or update", async () => {
    const created = await call("POST", "/api/events", { who: "owner", body: { eventName: "New Cup", sport: "Football", eventDate: "2031-01-01", teamSize: "7", location: "Ground", registrationDeadline: "2030-12-01", firstPrize: "1", secondPrize: "2", thirdPrize: "3", registrationsCount: 99, deletedAt: "2020-01-01", deletedBy: { email: "x@example.test" } } });
    assert.equal(created.status, 201);
    const id = created.json.event._id;
    assert.equal(store.event(id).registrationsCount, 0);
    assert.equal(store.event(id).deletedAt, null);
    const updated = await call("PUT", `/api/events/${id}`, { who: "owner", body: { location: "New Ground", registrationsCount: 50, deletedAt: "2020-01-01" } });
    assert.equal(updated.status, 200);
    assert.equal(store.event(id).location, "New Ground");
    assert.equal(store.event(id).registrationsCount, 0);
    assert.equal(store.event(id).deletedAt, null);
    assert.equal((await call("POST", "/api/events", { who: "staff", body: { eventName: "x" } })).status, 403);
});

test("events: lowering the team limit below the teams already in changes nobody's place", async () => {
    const event = store.addEvent({ maxTeams: 4, registrationsCount: 3 });
    for (let i = 0; i < 3; i += 1) store.addRegistration(event, { status: "Confirmed" });
    assert.equal((await call("PUT", `/api/events/${event}`, { who: "owner", body: { maxTeams: 2 } })).status, 200);
    assert.equal(holders(event), 3);
    const next = await signUp(event);
    assert.equal(next.json.registration.status, "Waitlisted"); // no free seat, but nobody was removed
    assert.equal(store.event(event).registrationsCount, 3);
});

// ================================================================ old list calls keep working
test("old lists: without page or limit the full list comes back as before; with them it is paged", async () => {
    const event = store.addEvent({ maxTeams: 20, registrationsCount: 5 });
    for (let i = 0; i < 5; i += 1) store.addRegistration(event, { status: "Pending" });
    const full = await call("GET", "/api/registrations", { who: "staff" });
    assert.equal(full.json.count, 5);
    assert.equal(full.headers.get("x-total-count"), null);
    const paged = await call("GET", "/api/registrations?page=2&limit=2", { who: "staff" });
    assert.equal(paged.json.count, 2);
    assert.equal(paged.headers.get("x-total-count"), "5");
    const byEvent = await call("GET", `/api/registrations/event/${event}?status=Confirmed`, { who: "owner" });
    assert.equal(byEvent.json.count, 0);
    assert.equal((await call("GET", `/api/registrations/event/${event}`, { who: "owner" })).json.count, 5);
});

test("permissions: every new admin route needs a login", async () => {
    const event = store.addEvent({ maxTeams: 5, registrationsCount: 0 });
    const id = store.addRegistration(event);
    for (const [method, path] of [
        ["GET", "/api/admin/registrations"], ["GET", "/api/admin/registrations/summary"], ["GET", `/api/admin/registrations/${id}`],
        ["POST", `/api/admin/registrations/${id}/fees`], ["POST", `/api/admin/registrations/${id}/fee-refunds`], ["POST", `/api/admin/registrations/${id}/fee-waiver`],
        ["POST", "/api/admin/registrations/repair-counters"], ["POST", `/api/admin/registrations/events/${event}/promote-next`], ["POST", `/api/events/${event}/restore`]
    ]) {
        assert.equal((await call(method, path, { body: method === "POST" ? {} : undefined })).status, 401, `${method} ${path}`);
    }
});

// ------------------------------------------------------------------------------ registration deadline (release candidate)
test("deadline: a team can register through the whole deadline day (India time) but not after it", async () => {
    const { deadlinePassed } = require("../routes/registrationRoutes");
    const day = new Date("2026-06-10T00:00:00.000Z");                         // a date picked in the admin: the 10th
    assert.equal(deadlinePassed(day, new Date("2026-06-10T18:00:00.000Z")), false, "still open late on the 10th (IST night)");
    assert.equal(deadlinePassed(day, new Date("2026-06-10T18:29:59.000Z")), false, "23:59:59 IST on the 10th is still open");
    assert.equal(deadlinePassed(day, new Date("2026-06-10T18:30:00.000Z")), true, "midnight IST ends the 10th");
    assert.equal(deadlinePassed(undefined), false, "no deadline: never closed by this rule");
    assert.equal(deadlinePassed("not a date"), false);
});

test("deadline: the public registration is refused after the deadline (403 DEADLINE_PASSED) and accepted before it", async () => {
    const past = store.addEvent({ maxTeams: 3, registrationsCount: 0, registrationDeadline: new Date(Date.now() - 3 * 86400000) });
    const refused = await signUp(past);
    assert.equal(refused.status, 403);
    assert.equal(refused.json.code, "DEADLINE_PASSED");
    assert.match(refused.json.message, /deadline/i);
    assert.equal(live(past).length, 0, "nothing was saved");
    const future = store.addEvent({ maxTeams: 3, registrationsCount: 0, registrationDeadline: new Date(Date.now() + 3 * 86400000) });
    assert.equal((await signUp(future)).status, 201);
});

// ------------------------------------------------------------------------------ "where is my team?" (public status lookup)
test("status lookup: a captain sees only their own team's status and place on the waiting list", async () => {
    const event = store.addEvent({ maxTeams: 1, registrationsCount: 0 });
    const a = await signUp(event, { captainPhone: "9876500011" });
    const b = await signUp(event, { captainPhone: "9876500012" });
    const c = await signUp(event, { captainPhone: "9876500013" });
    assert.deepEqual([a.status, b.status, c.status], [201, 201, 201]);
    const mine = await call("POST", "/api/registrations/status", { body: { event, captainPhone: "9876500013" } });
    assert.equal(mine.status, 200);
    assert.equal(mine.json.registrations.length, 1);
    assert.equal(mine.json.registrations[0].status, "Waitlisted");
    assert.equal(mine.json.registrations[0].waitingListPosition, 2);
    assert.deepEqual(Object.keys(mine.json.registrations[0]).sort(), ["status", "teamName", "waitingListPosition"], "no phone, e-mail or ids");
    const first = await call("POST", "/api/registrations/status", { body: { event, captainPhone: "9876500011" } });
    assert.equal(first.json.registrations[0].status, "Pending");
    assert.equal(first.json.registrations[0].waitingListPosition, null);
    const nobody = await call("POST", "/api/registrations/status", { body: { event, captainPhone: "9876500099" } });
    assert.deepEqual(nobody.json.registrations, []);
    const bad = await call("POST", "/api/registrations/status", { body: { event: "nope", captainPhone: "9876500011" } });
    assert.equal(bad.status, 400);
});
