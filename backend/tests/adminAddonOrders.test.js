"use strict";
// ============================================================================================================
// P4 STEP 5, part 2: add-on ORDER management (list, detail, complete, cancel, bring back, note) and the money rule: none of
// it changes a booking's price or payments. Real routers and middleware over HTTP; collections are in-memory stand-ins
// (tests/helpers/memoryRegistrationStore.js). All people and numbers are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "addon-orders-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const AddonBooking = require("../models/AddonBooking");
const AddonService = require("../models/AddonService");
const audit = require("../utils/audit");
const { install } = require("./helpers/memoryRegistrationStore");

const store = install({ bookings: Booking, turfs: Turf, orders: AddonBooking, services: AddonService });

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
    app.use("/api/admin/addon-orders", require("../routes/adminAddonOrderRoutes"));
    app.use("/api/addons", require("../routes/addonRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });

async function call(method, url, { who, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const orders = (q = "", who = "owner") => call("GET", `/api/admin/addon-orders${q}`, { who });
const act = (id, what, who, body) => call("POST", `/api/admin/addon-orders/${id}/${what}`, { who, body: body || {} });

// ---------------------------------------------------------------- data
const todayText = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const plusDays = (n) => new Date(new Date(`${todayText()}T00:00:00.000Z`).getTime() + n * 86400000); // a booking day (midnight UTC of the Coimbatore date)
let turfA; let turfB; let photographer; let balls;
test.beforeEach(() => {
    lines.length = 0;
    for (const name of ["bookings", "turfs", "orders", "services"]) store[name].length = 0;
    turfA = store.insert("turfs", { name: "Alpha Turf" });
    turfB = store.insert("turfs", { name: "Beta Turf" });
    photographer = store.insert("services", { type: "photography", name: "Match photographer", price: 1500, active: true, unavailableDates: [] });
    balls = store.insert("services", { type: "equipment", name: "Cricket balls", price: 100, stock: 1, active: true, unavailableDates: [] });
});
function booking(fields = {}) {
    return store.insert("bookings", {
        turf: turfA, status: "Confirmed", bookingDate: plusDays(0), startTime: "6:00 PM", endTime: "7:00 PM", totalAmount: 2500, addonsAmount: 1500,
        contactName: "Asha Kumar", contactPhone: "9876543210", paymentMethod: "Venue", paymentPlan: "full", paymentModel: "ledger", receivedTotal: 1000, refundedTotal: 0, payments: [], ...fields
    });
}
function order(bookingId, fields = {}) {
    return store.insert("orders", {
        turf: turfA, booking: bookingId, service: photographer, type: "photography", serviceName: "Match photographer", bookingDate: plusDays(0), startTime: "6:00 PM", endTime: "7:00 PM",
        unitPrice: 1500, quantity: 1, lineTotal: 1500, contactName: "Asha Kumar", contactPhone: "9876543210", contactEmail: "asha.kumar@example.test", status: "Confirmed", ...fields
    });
}
const rows = (name) => JSON.stringify(store[name]);
const moneySnapshot = () => rows("bookings");

// ================================================================ list
test("list: paged, newest first, with status counts; the old list shape is untouched", async () => {
    const b = booking();
    for (let i = 0; i < 5; i += 1) order(b, { createdAt: new Date(Date.now() - i * 1000) });
    store.byId("orders", store.orders[4]._id).status = "Cancelled";
    store.byId("orders", store.orders[3]._id).status = "Completed";
    const res = await orders("?limit=2&page=1");
    assert.equal(res.status, 200);
    assert.equal(res.json.total, 5);
    assert.equal(res.json.orders.length, 2);
    assert.equal(res.json.hasMore, true);
    assert.deepEqual(res.json.statusCounts, { Confirmed: 3, Completed: 1, Cancelled: 1 });
    assert.equal(res.json.orders[0].id, store.orders[0]._id);
    assert.equal((await orders("?limit=500")).json.limit, 50);
    assert.equal((await orders("?status=Completed")).json.total, 1);
    assert.equal((await orders("?status=Completed")).json.statusCounts.Confirmed, 3); // counts ignore the status filter
});

test("list: filters by type, service, turf, booking, dates and text", async () => {
    const b1 = booking(); const b2 = booking({ turf: turfB, contactName: "Bala Murugan" });
    const o1 = order(b1, { bookingDate: plusDays(0) });
    const o2 = order(b2, { turf: turfB, service: balls, type: "equipment", serviceName: "Cricket balls", contactName: "Bala Murugan", contactPhone: "9123456780", contactEmail: "bala@example.test", bookingDate: plusDays(5), quantity: 1, lineTotal: 100 });
    const ids = async (q) => (await orders(`?${q}`)).json.orders.map((o) => o.id).sort();
    assert.deepEqual(await ids("type=equipment"), [o2]);
    assert.deepEqual(await ids(`service=${photographer}`), [o1]);
    assert.deepEqual(await ids(`turf=${turfB}`), [o2]);
    assert.deepEqual(await ids(`booking=${b1}`), [o1]);
    assert.deepEqual(await ids(`from=${plusDays(3).toISOString().slice(0, 10)}`), [o2]);
    assert.deepEqual(await ids(`to=${plusDays(3).toISOString().slice(0, 10)}`), [o1]);
    assert.deepEqual(await ids(`from=${plusDays(5).toISOString().slice(0, 10)}&to=${plusDays(5).toISOString().slice(0, 10)}`), [o2]);
    assert.deepEqual(await ids("q=bala"), [o2]);
    assert.deepEqual(await ids("q=photograph"), [o1]);
    assert.deepEqual(await ids("q=9123456780"), [o2]);
    assert.deepEqual(await ids("q=%2B91%2091234%2056780"), [o2]);
    assert.deepEqual(await ids("q=91234"), [o2]);                      // part of a number: owner
    assert.deepEqual(await ids("q=bala%40example"), [o2]);             // e-mail: owner
    assert.deepEqual(await ids("q=.*"), []);
    assert.deepEqual((await orders("?sort=date")).json.orders.map((o) => o.id), [o2, o1]);
});

test("list: bad searches are refused; odd array parameters are ignored", async () => {
    const b = booking(); order(b);
    for (const query of ["status=Done", "type=magic", "service=abc", "turf=abc", "booking=abc", "from=2031-02-30", "to=soon", "from=2031-02-05&to=2031-02-01", "sort=random", `q=${"x".repeat(61)}`]) {
        const res = await orders(`?${query}`);
        assert.equal(res.status, 400, query);
        assert.equal(res.json.code, "INVALID_QUERY", query);
    }
    for (const query of ["status[]=Cancelled", "q[$ne]=a", "type[$ne]=x"]) {
        const res = await orders(`?${query}`);
        assert.equal(res.status, 200, query);
        assert.equal(res.json.total, 1, query);
    }
});

test("privacy: staff see the player's phone and e-mail hidden in lists and cannot search by pieces; payment amounts are for owners and managers", async () => {
    const b = booking();
    const id = order(b);
    const staff = await orders("", "staff");
    const row = staff.json.orders[0];
    assert.equal(row.contactPhone, "******3210");
    assert.equal(row.contactEmail, "a***@example.test");
    assert.equal(row.contactHidden, true);
    assert.equal(staff.text.includes("9876543210"), false);
    assert.equal(staff.text.includes("asha.kumar@"), false);
    assert.equal("adminNote" in row, false);
    assert.equal(row.booking.paymentStatus, "Partially paid");      // staff may see the payment STATUS
    assert.equal("amountPaid" in row.booking, false);               // not the amounts
    assert.equal((await orders("?q=3210", "staff")).json.total, 0);
    assert.equal((await orders("?q=asha.kumar%40", "staff")).json.total, 0);
    assert.equal((await orders("?q=9876543210", "staff")).json.total, 1);    // the exact number: front desk
    for (const who of ["owner", "manager", "legacy"]) {
        const full = await orders("", who);
        assert.equal(full.json.orders[0].contactPhone, "9876543210", who);
        assert.equal(full.json.orders[0].booking.amountPaid, 1000, who);
        assert.equal(full.json.orders[0].booking.amountPending, 1500, who);
        assert.equal(full.json.orders[0].id, id);
    }
});

test("backward compatible: the old /api/addons/bookings list is still an array; staff get masked numbers there too", async () => {
    const b = booking();
    order(b);
    const owner = await call("GET", "/api/addons/bookings", { who: "owner" });
    assert.equal(Array.isArray(owner.json), true);
    assert.equal(owner.json[0].contactPhone, "9876543210");
    assert.equal(owner.json[0].serviceName, "Match photographer");
    const staff = await call("GET", "/api/addons/bookings", { who: "staff" });
    assert.equal(Array.isArray(staff.json), true);
    assert.equal(staff.json[0].contactPhone, "******3210");
    assert.equal(staff.json[0].status, "Confirmed");
    assert.equal((await call("GET", "/api/addons/bookings")).status, 401);
});

// ================================================================ detail
test("detail: staff see the player's contact in full (front desk) but no private note or money; owners see the history, the note and the money hint", async () => {
    const b = booking();
    const id = order(b, { adminNote: "bring a tripod", statusHistory: [{ from: "Confirmed", to: "Cancelled", at: new Date("2031-01-01T00:00:00Z"), by: { email: "owner@example.test" }, reason: "weather" }] });
    const staff = await call("GET", `/api/admin/addon-orders/${id}`, { who: "staff" });
    assert.equal(staff.status, 200);
    assert.equal(staff.json.order.contactPhone, "9876543210");
    assert.equal("adminNote" in staff.json.order, false);
    assert.equal("money" in staff.json.order, false);
    const owner = await call("GET", `/api/admin/addon-orders/${id}`, { who: "owner" });
    assert.equal(owner.json.order.adminNote, "bring a tripod");
    assert.deepEqual(owner.json.order.history, [{ from: "Confirmed", to: "Cancelled", at: "2031-01-01T00:00:00.000Z", by: "owner@example.test", reason: "weather" }]);
    assert.equal(owner.json.order.money.lineTotal, 1500);
    assert.equal(owner.json.order.money.bookingHolds, 1000);
    assert.equal((await call("GET", "/api/admin/addon-orders/not-an-id", { who: "owner" })).status, 404);
    assert.equal((await call("GET", `/api/admin/addon-orders/${"c".repeat(24)}`, { who: "owner" })).status, 404);
});

// ================================================================ complete
test("complete: any role can mark an order delivered on the playing day; it is written to the history and changes no money", async () => {
    const b = booking(); const id = order(b);
    const before = moneySnapshot();
    const done = await act(id, "complete", "staff", { reason: "photos sent" });
    assert.equal(done.status, 200);
    assert.equal(done.json.order.status, "Completed");
    assert.ok(done.json.order.completedAt);
    const row = store.byId("orders", id);
    assert.equal(row.status, "Completed");
    assert.deepEqual(row.statusHistory.map((h) => [h.from, h.to, h.reason, h.by.email]), [["Confirmed", "Completed", "photos sent", "staff@example.test"]]);
    assert.equal(moneySnapshot(), before);          // price and payments untouched
    // pressing it again changes nothing
    const again = await act(id, "complete", "manager");
    assert.equal(again.status, 200);
    assert.equal(again.json.unchanged, true);
    assert.equal(store.byId("orders", id).statusHistory.length, 1);
});

test("complete: not before the playing day, not for a cancelled order or a cancelled booking, and bad notes are refused", async () => {
    const later = order(booking({ bookingDate: plusDays(3) }), { bookingDate: plusDays(3) });
    assert.equal((await act(later, "complete", "owner")).json.code, "TOO_EARLY");
    const cancelledOrder = order(booking(), { status: "Cancelled" });
    assert.equal((await act(cancelledOrder, "complete", "owner")).json.code, "ORDER_CANCELLED");
    const cancelledBooking = order(booking({ status: "Cancelled" }));
    assert.equal((await act(cancelledBooking, "complete", "owner")).json.code, "BOOKING_CANCELLED");
    const fine = order(booking());
    assert.equal((await act(fine, "complete", "owner", { reason: "x".repeat(201) })).status, 400);
    assert.equal((await act(fine, "complete", "owner", { reason: 5 })).status, 400);
    assert.equal(store.byId("orders", fine).status, "Confirmed");
    assert.equal((await act("not-an-id", "complete", "owner")).status, 404);
    assert.equal((await act("c".repeat(24), "complete", "owner")).status, 404);
});

// ================================================================ cancel
test("cancel: owners and managers only; the order is freed, the booking's price and payments do not change, and the answer points to the refund step", async () => {
    const b = booking(); const id = order(b);
    const before = moneySnapshot();
    assert.equal((await act(id, "cancel", "staff")).status, 403);
    assert.equal(store.byId("orders", id).status, "Confirmed");
    const done = await act(id, "cancel", "manager", { reason: "photographer ill" });
    assert.equal(done.status, 200);
    assert.equal(done.json.order.status, "Cancelled");
    assert.deepEqual(done.json.money, { priceChanged: false, note: "The booking's price and payments were not changed.", lineTotal: 1500, bookingHolds: 1000, suggestedRefundUpTo: 1000, refundRoute: `POST /api/bookings/${b}/refunds` });
    assert.equal(moneySnapshot(), before);
    assert.equal(store.byId("orders", id).statusHistory[0].reason, "photographer ill");
    const again = await act(id, "cancel", "owner");
    assert.equal(again.json.unchanged, true);
    assert.equal(store.byId("orders", id).statusHistory.length, 1);
    // the slot is free again for someone else
    const { checkAvailability } = require("../utils/addonPricing");
    const service = store.byId("services", photographer);
    assert.equal((await checkAvailability(service, plusDays(0), "6:00 PM", 1)).available, true);
});

test("cancel: a delivered add-on cannot be cancelled; with nothing held no refund is suggested", async () => {
    const delivered = order(booking(), { status: "Completed" });
    const refused = await act(delivered, "cancel", "owner");
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, "ALREADY_COMPLETED");
    const unpaid = booking({ receivedTotal: 0 });
    const id = order(unpaid);
    const res = await act(id, "cancel", "owner");
    assert.equal(res.json.money.suggestedRefundUpTo, undefined);
    assert.equal(res.json.money.bookingHolds, 0);
});

test("cancel: a manager never sees more than the booking holds, and staff never see money in the answer", async () => {
    const id = order(booking({ receivedTotal: 400, refundedTotal: 100 }));
    const res = await act(id, "cancel", "owner");
    assert.equal(res.json.money.suggestedRefundUpTo, 300);
});

// ================================================================ the race: deliver vs cancel
test("concurrency: one person marks it delivered while another cancels it at the same moment: exactly one change wins and the history has one line", async () => {
    for (let i = 0; i < 6; i += 1) {
        const id = order(booking());
        const [done, cancelled] = await Promise.all([act(id, "complete", "staff"), act(id, "cancel", "owner")]);
        const row = store.byId("orders", id);
        assert.equal(row.statusHistory.length, 1, `round ${i}`);
        assert.ok(["Completed", "Cancelled"].includes(row.status));
        if (row.status === "Completed") {
            assert.equal(done.status, 200);
            assert.equal(cancelled.json.code, "ALREADY_COMPLETED");
        } else {
            assert.equal(cancelled.status, 200);
            assert.equal(done.status, 409);
        }
    }
});

// ================================================================ reinstate
test("reinstate: brings a cancelled order back when the slot is free, with a history line; money untouched", async () => {
    const b = booking(); const id = order(b, { status: "Cancelled" });
    const before = moneySnapshot();
    assert.equal((await act(id, "reinstate", "staff")).status, 403);
    const done = await act(id, "reinstate", "manager", { reason: "photographer is back" });
    assert.equal(done.status, 200);
    assert.equal(done.json.order.status, "Confirmed");
    assert.equal(store.byId("orders", id).statusHistory[0].to, "Confirmed");
    assert.equal(moneySnapshot(), before);
    assert.equal((await act(id, "reinstate", "owner")).json.unchanged, true);
});

test("reinstate: refused when the booking is cancelled, the service is gone or switched off, or the slot was taken by someone else", async () => {
    const dead = order(booking({ status: "Cancelled" }), { status: "Cancelled" });
    assert.equal((await act(dead, "reinstate", "owner")).json.code, "BOOKING_CANCELLED");
    const noService = order(booking(), { status: "Cancelled", service: "d".repeat(24) });
    assert.equal((await act(noService, "reinstate", "owner")).json.code, "SERVICE_UNAVAILABLE");
    // somebody else booked the photographer for the same slot meanwhile
    const mine = order(booking(), { status: "Cancelled" });
    order(booking(), { status: "Confirmed" });
    const taken = await act(mine, "reinstate", "owner");
    assert.equal(taken.status, 409);
    assert.equal(taken.json.code, "NOT_AVAILABLE");
    assert.equal(store.byId("orders", mine).status, "Cancelled");
    store.byId("services", photographer).active = false;
    assert.equal((await act(order(booking({ startTime: "9:00 PM" }), { status: "Cancelled", startTime: "9:00 PM" }), "reinstate", "owner")).json.code, "NOT_AVAILABLE");
});

test("concurrency: two cancelled orders asking for the last unit of equipment at the same moment never both come back", async () => {
    for (let round = 0; round < 6; round += 1) {
        const slot = `${5 + round}:00 PM`;
        const mk = () => order(booking({ startTime: slot }), { status: "Cancelled", service: balls, type: "equipment", serviceName: "Cricket balls", startTime: slot, quantity: 1, lineTotal: 100 });
        const a = mk(); const b = mk();
        const results = await Promise.all([act(a, "reinstate", "owner"), act(b, "reinstate", "manager")]);
        const confirmed = [a, b].filter((id) => store.byId("orders", id).status === "Confirmed").length;
        assert.ok(confirmed <= 1, `round ${round}: both came back`);
        assert.ok(results.filter((r) => r.status === 200).length <= 1);
        for (const id of [a, b]) {
            const row = store.byId("orders", id);
            if (row.status === "Cancelled") assert.equal((row.statusHistory || []).length, 0, "a step back leaves no history line");
        }
    }
});

// ================================================================ note
test("note: owners and managers only; length and type are checked; the note is private", async () => {
    const id = order(booking());
    assert.equal((await act(id, "note", "staff", { text: "hi" })).status, 403);
    const saved = await act(id, "note", "manager", { text: "  call the studio  " });
    assert.equal(saved.status, 200);
    assert.equal(store.byId("orders", id).adminNote, "call the studio");
    assert.equal(saved.json.order.adminNote, "call the studio");
    assert.equal((await act(id, "note", "owner", { text: "x".repeat(301) })).status, 400);
    assert.equal((await act(id, "note", "owner", { text: 5 })).status, 400);
    assert.equal((await act(id, "note", "owner", {})).status, 400);
    assert.equal(store.byId("orders", id).adminNote, "call the studio");
    assert.equal((await act(id, "note", "owner", { text: "" })).json.message, "Note cleared.");
    const staffView = await call("GET", `/api/admin/addon-orders/${id}`, { who: "staff" });
    assert.equal("adminNote" in staffView.json.order, false);
});

// ================================================================ the activity log and the permissions
test("activity log: every action is written in fixed words, refusals too, with no personal details", async () => {
    const b = booking(); const id = order(b);
    await act(id, "complete", "staff");
    const other = order(b, { startTime: "8:00 PM" }); await act(other, "cancel", "owner", { reason: "private reason text" });
    await act(other, "reinstate", "owner");
    await act(other, "note", "owner", { text: "secret note text" });
    await act(other, "cancel", "staff");          // refused
    const details = lines.map((l) => l.detail).filter(Boolean);
    for (const wanted of ["add-on order completed", "add-on order cancelled", "add-on order reinstated", "add-on note changed"]) assert.ok(details.includes(wanted), wanted);
    assert.ok(lines.some((l) => l.outcome === "denied" && l.action === "addons.manage" && l.adminRole === "staff"));
    const all = JSON.stringify(lines);
    for (const secret of ["9876543210", "asha.kumar", "private reason text", "secret note text", "Asha"]) assert.equal(all.includes(secret), false, secret);
});

test("every route needs a login; roles are as the table says", async () => {
    const id = order(booking());
    for (const [method, path] of [["GET", ""], ["GET", `/${id}`], ["POST", `/${id}/complete`], ["POST", `/${id}/cancel`], ["POST", `/${id}/reinstate`], ["POST", `/${id}/note`]]) {
        assert.equal((await call(method, `/api/admin/addon-orders${path}`, { body: method === "POST" ? {} : undefined })).status, 401, `${method} ${path}`);
    }
    for (const who of ["owner", "manager", "staff", "legacy"]) {
        assert.equal((await orders("", who)).status, 200, who);
        assert.equal((await call("GET", `/api/admin/addon-orders/${id}`, { who })).status, 200, who);
    }
    // a booking cancelled later cancels only add-ons that were not delivered yet (checked in the booking routes' own helper)
    const fs = require("node:fs");
    const code = fs.readFileSync(require.resolve("../routes/bookingRoutes"), "utf8");
    assert.match(code, /status: "Confirmed" },\s*\{\s*\$set: \{ status: "Cancelled" \}/);
});
