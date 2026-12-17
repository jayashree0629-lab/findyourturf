"use strict";
// Staff do not see the business's money totals on the dashboard replies; owners and managers do.
const test = require("node:test");
const assert = require("node:assert/strict");
const { hideInsights, hideStats, financialFilter } = require("../utils/financialView");

const insights = () => ({
    bookings: { total: 10, today: 2, upcoming: 4, pending: 1, cancelled: 1 },
    revenue: { total: 5000, booked: 8000, discountsGiven: 300 },
    week: [{ date: "2026-12-14", bookings: 2, revenue: 1600 }, { date: "2026-12-15", bookings: 1, revenue: 800 }],
    topTurfs: [{ turfId: "t1", name: "Turf One", bookings: 7, revenue: 4000 }],
    pending: { amount: 2400, count: 3 },
    upcoming: [{ _id: "b1", ref: "FYT-000001", contactName: "A", totalAmount: 800, status: "Confirmed", payment: { amountPaid: 0, amountPending: 800, status: "Pending" } }],
    owners: { alertsPending: 1 }, visitors: { total: 5 }, community: { posts: 2 }
});

test("insights for staff: every revenue / money-total figure becomes null, counts and each booking's own payment status stay", () => {
    const out = hideInsights(insights());
    assert.deepEqual(out.revenue, { total: null, booked: null, discountsGiven: null });
    assert.deepEqual(out.week.map((d) => [d.date, d.bookings, d.revenue]), [["2026-12-14", 2, null], ["2026-12-15", 1, null]]);
    assert.deepEqual(out.topTurfs, [{ turfId: "t1", name: "Turf One", bookings: 7, revenue: null }]);
    assert.deepEqual(out.pending, { amount: null, count: 3 });
    assert.equal(out.financialsHidden, true);
    // what the front desk needs is still there
    assert.deepEqual(out.bookings, insights().bookings);
    assert.equal(out.upcoming[0].payment.amountPending, 800);
    assert.equal(out.upcoming[0].totalAmount, 800);
    assert.deepEqual(Object.keys(out).sort(), [...Object.keys(insights()), "financialsHidden"].sort(), "no field is removed, so a screen does not break");
    assert.equal(JSON.stringify(out).includes("5000"), false);
    assert.equal(JSON.stringify(out).includes("8000"), false);
});

test("dashboard stats for staff: total revenue is null, other counts unchanged; odd input is passed through", () => {
    const body = { success: true, stats: { totalEvents: 3, totalBookings: 9, totalRevenue: 4200 } };
    assert.deepEqual(hideStats(body), { success: true, stats: { totalEvents: 3, totalBookings: 9, totalRevenue: null }, financialsHidden: true });
    assert.equal(hideStats(null), null);
    assert.deepEqual(hideStats({ message: "x" }), { message: "x" });
    assert.equal(hideInsights(undefined), undefined);
});

function run(role, status, body, hide = hideInsights) {
    const req = { admin: { role } };
    let sent;
    const res = { statusCode: status, json(b) { sent = b; return this; } };
    financialFilter(hide)(req, res, () => {});
    res.json(body);
    return sent;
}

test("the filter hides money for staff only; owner, manager and the old no-role account keep seeing it", () => {
    assert.equal(run("staff", 200, insights()).revenue.total, null);
    assert.equal(run("owner", 200, insights()).revenue.total, 5000);
    assert.equal(run("manager", 200, insights()).revenue.total, 5000);
    assert.equal(run("owner", 200, insights()).financialsHidden, undefined);
});

test("the filter never changes an error reply", () => {
    const err = { message: "Unable to load the business summary." };
    assert.deepEqual(run("staff", 500, err), err);
    assert.deepEqual(run("staff", 404, err), err);
});
