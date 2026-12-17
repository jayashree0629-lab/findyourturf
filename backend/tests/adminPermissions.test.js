"use strict";
// ============================================================================================================
// STEP 1 of P4: admin roles (owner / manager / staff) are enforced on the server for EVERY admin route.
// Real routers, real sign-in check and real permission check; only the database lookups are stand-ins.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

process.env.JWT_SECRET = "test-secret-for-permission-tests-xxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Booking = require("../models/Booking");
const { PERMISSIONS, ROLES, roleOf, can } = require("../utils/adminPermissions");
const requirePermission = require("../middleware/requirePermission");
const audit = require("../utils/audit");
const walker = require("./helpers/adminRouteWalker");

const OID = (n) => String(n).padStart(24, "a");
const ADMINS = {
    legacy: { _id: OID(1), name: "Old Account", email: "old@example.test", active: true, tokenVersion: 0 },                // no role at all
    owner: { _id: OID(2), name: "Olive Owner", email: "owner@example.test", active: true, tokenVersion: 0, role: "owner" },
    manager: { _id: OID(3), name: "Max Manager", email: "manager@example.test", active: true, tokenVersion: 0, role: "manager" },
    staff: { _id: OID(4), name: "Sam Staff", email: "staff@example.test", active: true, tokenVersion: 0, role: "staff" },
    weird: { _id: OID(5), name: "Odd Role", email: "odd@example.test", active: true, tokenVersion: 0, role: "superuser" }   // not a real role
};
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(ADMINS).find((a) => a._id === String(id)) || null });
const tokenFor = (who) => jwt.sign({ adminId: ADMINS[who]._id, email: ADMINS[who].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

// Runs a request through the route's sign-in check and permission check ONLY (never the real handler).
async function through(entry, who, { params = {}, body = {} } = {}) {
    const protect = entry.handlers[entry.protectIndex];
    const guard = entry.handlers[entry.permIndex];
    const req = {
        method: entry.method, headers: { authorization: `Bearer ${tokenFor(who)}` }, params: { id: OID(9), ...params }, body,
        baseUrl: entry.mount, route: { path: entry.path }, ip: "203.0.113.57"
    };
    const res = {
        statusCode: 200, body: null, listeners: [],
        status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; this.finish(); return this; },
        once(ev, fn) { if (ev === "finish") this.listeners.push(fn); }, finish() { this.listeners.splice(0).forEach((f) => f()); }
    };
    let reached = false;
    await new Promise((resolve) => {
        const done = () => resolve();
        const origJson = res.json.bind(res);
        res.json = (b) => { origJson(b); done(); return res; };
        protect(req, res, () => {
            Promise.resolve(guard(req, res, () => { reached = true; res.finish(); done(); })).catch((e) => { res.statusCode = 500; res.body = String(e); done(); });
        });
    });
    return { reached, status: res.statusCode, body: res.body, req };
}

// ---------------------------------------------------------------- 1. the matrix, written out in full
// R = rows are permissions; columns owner / manager / staff. This copy is deliberately separate from utils/adminPermissions.js:
// changing who may do something now needs a change in BOTH places, so it cannot happen by accident.
const EXPECTED = {
    "account.self": "OMS", "team.view": "O--", "team.manage": "O--", "dashboard.view": "OMS", "system.view": "OM-", "finance.view": "OM-", "activity.view": "O--", "notifications.view": "OMS", "reports.view": "OM-", "exports.run": "OM-",
    "bookings.view": "OMS", "bookings.confirm": "OMS", "bookings.cancel": "OMS", "bookings.cancelAny": "OM-",
    "payments.view": "OMS", "payments.record": "OMS", "payments.refund": "OM-", "payments.acceptLegacy": "OM-",
    "turfs.manage": "OM-", "turfs.delete": "OM-", "owners.manage": "OM-", "ownerAlerts.manage": "OMS",
    "addons.view": "OMS", "addons.fulfil": "OMS", "addons.manage": "OM-", "coupons.view": "OMS", "coupons.manage": "OM-", "coupons.delete": "OM-",
    "events.manage": "OM-", "events.delete": "OM-", "tournaments.view": "OMS", "tournaments.score": "OMS", "tournaments.manage": "OM-",
    "registrations.view": "OMS", "registrations.confirm": "OMS", "registrations.edit": "OM-", "registrations.delete": "OM-", "registrations.fee": "OMS", "registrations.feeAdjust": "OM-", "registrations.repair": "OM-",
    "liveMatches.run": "OMS", "liveMatches.delete": "OM-",
    "community.moderate": "OMS", "players.view": "OMS", "players.contact": "OM-", "players.notes": "OM-", "players.block": "OM-", "players.manage": "OM-",
    "enquiries.view": "OMS", "enquiries.manage": "OMS", "enquiries.idProof": "OMS", "enquiries.delete": "OM-"
};
const expectedFor = (permission, role) => EXPECTED[permission]["owner manager staff".split(" ").indexOf(role)] !== "-";

test("the permission table matches the written-out matrix exactly (no permission added, removed or changed by accident)", () => {
    assert.deepEqual(Object.keys(PERMISSIONS).sort(), Object.keys(EXPECTED).sort());
    for (const permission of Object.keys(EXPECTED)) {
        for (const role of ROLES) assert.equal(can(role, permission), expectedFor(permission, role), `${role} / ${permission}`);
    }
});

test("owner has every permission; manager never has an owner-only one; staff never has money-out, delete or set-up power", () => {
    for (const permission of Object.keys(PERMISSIONS)) assert.equal(can("owner", permission), true, permission);
    for (const permission of ["payments.refund", "payments.acceptLegacy", "turfs.delete", "events.delete", "coupons.delete", "registrations.delete", "liveMatches.delete", "enquiries.delete", "turfs.manage", "addons.manage", "coupons.manage", "events.manage", "owners.manage", "bookings.cancelAny", "players.manage"]) {
        assert.equal(can("staff", permission), false, `staff must not have ${permission}`);
    }
    assert.equal(can("manager", "payments.refund"), true); // D4: managers refund, with no extra ceiling
});

test("an unknown permission name or role is always refused; a missing role is owner, a nonsense role is staff", () => {
    for (const role of [...ROLES, "nobody", undefined, null]) assert.equal(can(role, "made.up"), false);
    assert.equal(can("superuser", "account.self"), false);
    assert.equal(roleOf({}), "owner");
    assert.equal(roleOf({ role: null }), "owner");
    assert.equal(roleOf({ role: "" }), "owner");
    assert.equal(roleOf({ role: "manager" }), "manager");
    assert.equal(roleOf({ role: "superuser" }), "staff");
    assert.equal(roleOf({ role: "OWNER" }), "staff", "case matters: only the exact words count");
    assert.equal(roleOf(null), "owner");
    assert.throws(() => requirePermission("made.up"), /unknown permission/);
});

// ---------------------------------------------------------------- 2. every route is accounted for
const GUARDED = [
    ["GET /api/addons/all", "addons.view"],
    ["GET /api/addons/bookings", "addons.view"],
    ["POST /api/addons", "addons.manage"],
    ["PUT /api/addons/:id", "addons.manage"],
    ["DELETE /api/addons/:id", "addons.manage"],
    ["GET /api/admin/players", "players.view"],
    ["GET /api/admin/players/:id", "players.view"],
    ["POST /api/admin/players/:id/notes", "players.notes"],
    ["POST /api/admin/players/:id/block", "players.block"],
    ["POST /api/admin/players/:id/unblock", "players.block"],
    ["GET /api/admin/registrations", "registrations.view"],
    ["GET /api/admin/registrations/summary", "registrations.view"],
    ["POST /api/admin/registrations/repair-counters", "registrations.repair"],
    ["POST /api/admin/registrations/events/:eventId/promote-next", "registrations.edit"],
    ["GET /api/admin/registrations/:id", "registrations.view"],
    ["POST /api/admin/registrations/:id/fees", "registrations.fee"],
    ["POST /api/admin/registrations/:id/fee-refunds", "registrations.feeAdjust"],
    ["POST /api/admin/registrations/:id/fee-waiver", "registrations.feeAdjust"],
    ["GET /api/admin/payments", "payments.view"],
    ["GET /api/admin/payments/totals", "finance.view"],
    ["GET /api/admin/payments/refunds-due", "payments.refund"],
    ["GET /api/admin/payments/claims", "payments.view"],
    ["GET /api/admin/payments/unverified", "payments.acceptLegacy"],
    ["GET /api/admin/payments/reconcile", "finance.view"],
    ["GET /api/admin/online-payments", "payments.view"],
    ["GET /api/admin/online-payments/summary", "finance.view"],
    ["GET /api/admin/online-payments/:paymentId", "payments.view"],
    ["POST /api/admin/online-payments/:paymentId/refund", "payments.refund"],
    ["POST /api/admin/online-payments/:paymentId/refunds/:refundId/sync", "payments.refund"],
    ["POST /api/admin/online-payments/orders/:orderId/reconcile", "payments.record"],
    ["GET /api/admin/addon-orders", "addons.view"],
    ["GET /api/admin/addon-orders/:id", "addons.view"],
    ["POST /api/admin/addon-orders/:id/complete", "addons.fulfil"],
    ["POST /api/admin/addon-orders/:id/cancel", "addons.manage"],
    ["POST /api/admin/addon-orders/:id/reinstate", "addons.manage"],
    ["POST /api/admin/addon-orders/:id/note", "addons.manage"],
    ["GET /api/admin/reports/overview", "reports.view"],
    ["GET /api/admin/reports/bookings", "reports.view"],
    ["GET /api/admin/reports/revenue", "reports.view"],
    ["GET /api/admin/reports/payments", "reports.view"],
    ["GET /api/admin/reports/refunds", "reports.view"],
    ["GET /api/admin/reports/registrations", "reports.view"],
    ["GET /api/admin/reports/addons", "reports.view"],
    ["GET /api/admin/exports/bookings.csv", "exports.run"],
    ["GET /api/admin/exports/payments.csv", "exports.run"],
    ["GET /api/admin/exports/refunds.csv", "exports.run"],
    ["GET /api/admin/exports/registrations.csv", "exports.run"],
    ["GET /api/admin/exports/addon-orders.csv", "exports.run"],
    ["GET /api/admin/activity", "activity.view"],
    ["GET /api/admin/activity/summary", "activity.view"],
    ["GET /api/admin/notifications", "notifications.view"],
    ["GET /api/admin/notifications/count", "notifications.view"],
    ["POST /api/admin/notifications/read-all", "notifications.view"],
    ["POST /api/admin/notifications/:id/read", "notifications.view"],
    ["GET /api/admin/me", "account.self"],
    ["POST /api/admin/me/sign-out-everywhere", "account.self"],
    ["GET /api/admin/team", "team.view"],
    ["POST /api/admin/team", "team.manage"],
    ["PUT /api/admin/team/:id", "team.manage"],
    ["POST /api/admin/team/:id/deactivate", "team.manage"],
    ["POST /api/admin/team/:id/activate", "team.manage"],
    ["POST /api/admin/team/:id/reset-password", "team.manage"],
    ["POST /api/admin/team/:id/unlock", "team.manage"],
    ["GET /api/auth/me", "account.self"],
    ["POST /api/auth/change-password", "account.self"],
    ["GET /api/bookings", "bookings.view"],
    ["POST /api/bookings/:id/payments", "payments.record"],
    ["POST /api/bookings/:id/refunds", "payments.refund"],
    ["GET /api/bookings/:id/payments", "payments.view"],
    ["POST /api/bookings/:id/payments/accept-legacy", "payments.acceptLegacy"],
    ["PUT /api/bookings/:id/split/:phone/paid", "payments.record"],
    ["GET /api/bookings/safety-status", "system.view"],
    ["GET /api/bookings/:id", "bookings.view"],
    ["PUT /api/bookings/:id/cancel", "bookings.cancel"],
    ["PUT /api/bookings/:id/confirm", "bookings.confirm"],
    ["GET /api/chat/admin-messages", "community.moderate"],
    ["DELETE /api/chat/admin-messages/:id", "community.moderate"],
    ["GET /api/community/admin-posts", "community.moderate"],
    ["POST /api/community/admin-posts", "community.moderate"],
    ["PUT /api/community/admin-posts/:id", "community.moderate"],
    ["DELETE /api/community/admin-posts/:id", "community.moderate"],
    ["GET /api/coupons", "coupons.view"],
    ["POST /api/coupons", "coupons.manage"],
    ["PUT /api/coupons/:id", "coupons.manage"],
    ["DELETE /api/coupons/:id", "coupons.delete"],
    ["GET /api/dashboard/stats", "dashboard.view"],
    ["POST /api/events", "events.manage"],
    ["PUT /api/events/:id", "events.manage"],
    ["DELETE /api/events/:id", "events.delete"],
    ["POST /api/events/:id/restore", "events.delete"],
    ["GET /api/insights/summary", "dashboard.view"],
    ["POST /api/live-matches", "liveMatches.run"],
    ["GET /api/live-matches/admin", "liveMatches.run"],
    ["GET /api/live-matches/admin/:id", "liveMatches.run"],
    ["POST /api/live-matches/:id/state", "liveMatches.run"],
    ["POST /api/live-matches/:id/score", "liveMatches.run"],
    ["POST /api/live-matches/:id/undo", "liveMatches.run"],
    ["POST /api/live-matches/:id/end-innings", "liveMatches.run"],
    ["POST /api/live-matches/:id/complete", "liveMatches.run"],
    ["PUT /api/live-matches/:id", "liveMatches.run"],
    ["DELETE /api/live-matches/:id", "liveMatches.delete"],
    ["GET /api/owners", "owners.manage"],
    ["PUT /api/owners/turf/:turfId", "owners.manage"],
    ["POST /api/owners/turf/:turfId/regenerate-link", "owners.manage"],
    ["DELETE /api/owners/turf/:turfId", "owners.manage"],
    ["GET /api/owners/notifications", "ownerAlerts.manage"],
    ["PUT /api/owners/notifications/:id/sent", "ownerAlerts.manage"],
    ["POST /api/owners/notifications/mark-all-sent", "ownerAlerts.manage"],
    ["GET /api/players/admin/all", "community.moderate"],
    ["PUT /api/players/admin/:id/status", "community.moderate"],
    ["GET /api/registrations", "registrations.view"],
    ["GET /api/registrations/event/:eventId", "registrations.view"],
    ["GET /api/registrations/:id", "registrations.view"],
    ["PUT /api/registrations/:id", "registrations.confirm"],
    ["DELETE /api/registrations/:id", "registrations.delete"],
    ["GET /api/tournaments/:eventId/admin", "tournaments.view"],
    ["POST /api/tournaments/:eventId", "tournaments.manage"],
    ["PUT /api/tournaments/:eventId/team", "tournaments.manage"],
    ["DELETE /api/tournaments/:eventId/team/:teamName", "tournaments.manage"],
    ["POST /api/tournaments/:eventId/match", "tournaments.manage"],
    ["PUT /api/tournaments/:eventId/match/:matchId/score", "tournaments.score"],
    ["PUT /api/tournaments/:eventId/match/:matchId/winner", "tournaments.score"],
    ["PUT /api/tournaments/:eventId/match/:matchId", "tournaments.manage"],
    ["DELETE /api/tournaments/:eventId/match/:matchId", "tournaments.manage"],
    ["POST /api/turfs", "turfs.manage"],
    ["PUT /api/turfs/:id", "turfs.manage"],
    ["DELETE /api/turfs/:id", "turfs.delete"],
    ["POST /api/users", "players.manage"],
    ["GET /api/users", "players.view"],
    ["GET /api/users/:id", "players.view"],
    ["GET /api/visitors", "players.view"],
    ["GET /api/zones/enquiries", "enquiries.view"],
    ["GET /api/zones/enquiries/:id/id-proof", "enquiries.idProof"],
    ["PUT /api/zones/enquiries/:id", "enquiries.manage"],
    ["POST /api/zones/enquiries/:id/approve", "enquiries.manage"],
    ["DELETE /api/zones/enquiries/:id", "enquiries.delete"]
];
const PUBLIC = [
    "GET /api/addons",
    "GET /api/addons/availability",
    "GET /api/addons/availability-batch",
    "POST /api/auth/login",
    "POST /api/auth/forgot-password",
    "POST /api/auth/reset-password",
    "GET /api/bookings/booked-slots",
    "GET /api/bookings/availability",
    "POST /api/bookings/quote",
    "GET /api/bookings/mine",
    "POST /api/bookings",
    "POST /api/bookings/:id/split-payments",
    "PUT /api/bookings/:id/cancel-mine",
    "GET /api/chat/rooms",
    "GET /api/chat/me",
    "GET /api/chat/:room/messages",
    "POST /api/chat/:room/messages",
    "GET /api/community/posts",
    "POST /api/community/posts",
    "POST /api/community/posts/:id/like",
    "POST /api/community/posts/:id/comments",
    "POST /api/community/posts/:id/delete",
    "POST /api/coupons/validate",
    "GET /api/coupons/mine",
    "GET /api/rewards/summary",
    "POST /api/rewards/redeem",
    "GET /api/events",
    "GET /api/events/:id",
    "GET /api/live-matches/live",
    "GET /api/live-matches/upcoming",
    "GET /api/live-matches/results",
    "GET /api/live-matches/:id",
    "GET /api/owner-portal/:token",
    "GET /api/players",
    "POST /api/players",
    "POST /api/players/:id/join",
    "POST /api/players/:id/leave",
    "GET /api/players/:id/contacts",
    "POST /api/players/:id/close",
    "GET /api/payments/razorpay/config",
    "POST /api/payments/razorpay/order",
    "POST /api/payments/razorpay/verify",
    "GET /api/payments/razorpay/status",
    "GET /api/payments/razorpay/booking/:id/payments",
    // test-mode controls for the fake gateway: answer 404 unless FYT_TEST_MODE=1 and RAZORPAY_MOCK=1 (never on Render / in production)
    "POST /api/payments/razorpay/_mock/pay",
    "POST /api/payments/razorpay/_mock/refund-outcome",
    "POST /api/payments/razorpay/_mock/settle-refund",
    "POST /api/payments/razorpay/_mock/tamper",
    "POST /api/payments/razorpay/_mock/fail-next",
    "POST /api/registrations",
    "POST /api/registrations/status",
    "GET /api/tournaments/:eventId",
    "GET /api/turfs/:id/weather",
    "GET /api/turfs",
    "GET /api/turfs/:id",
    "GET /api/visitors/config",
    "POST /api/visitors/otp/send",
    "POST /api/visitors/otp/verify",
    "POST /api/visitors/google",
    "POST /api/visitors/login",
    "POST /api/visitors/register",
    "POST /api/zones/enquiries",
    "GET /api/zones/enquiries/mine"
];

const ROUTES = walker.walk();

test("every file in routes/ is in the mount table (a new routes file cannot be added unchecked)", () => {
    assert.deepEqual(walker.routeFilesNotInMountTable(), []);
    const server = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
    for (const mounts of Object.values(walker.MOUNTS)) for (const [, mount] of mounts) assert.ok(server.includes(`"${mount}"`), `server.js mounts ${mount}`);
});

test(`all ${GUARDED.length} admin routes ask for a permission, in the right order (sign-in first), and it is the reviewed one`, () => {
    const actual = ROUTES.filter((r) => r.guarded);
    assert.deepEqual(actual.map((r) => [r.key, r.permission]), GUARDED);
    for (const r of actual) {
        assert.ok(r.protectIndex >= 0, `${r.key}: no sign-in check on the route itself`);
        assert.ok(r.permIndex > r.protectIndex, `${r.key}: the permission check must come right after the sign-in check`);
        assert.ok(Object.prototype.hasOwnProperty.call(PERMISSIONS, r.permission), `${r.key}: unknown permission ${r.permission}`);
        assert.equal(r.routerGuarded, false, `${r.key}: guard the route itself, not the whole router`);
    }
});

test("the list of routes anyone can reach is exactly the reviewed one (a new open route fails here until someone reviews it)", () => {
    assert.deepEqual(ROUTES.filter((r) => !r.guarded).map((r) => r.key), PUBLIC);
});

test("every permission in the table is used by at least one route, except the two decided inside a route", () => {
    const used = new Set(ROUTES.map((r) => r.permission).filter(Boolean));
    const insideRoutes = new Set(["bookings.cancelAny", "registrations.edit", "finance.view", "players.contact"]); // used as a limit inside bookings.cancel / registrations.confirm, by the money filter on the dashboard replies, and by the phone / e-mail hiding in the player replies
    for (const permission of Object.keys(PERMISSIONS)) if (!insideRoutes.has(permission)) assert.ok(used.has(permission), `${permission} is not used by any route`);
});

// ---------------------------------------------------------------- 3. route x role: allowed exactly as the matrix says
test("route x role: all admin routes x 5 kinds of account answer exactly as the matrix says", async () => {
    // the bookings cancel route has an extra limit for staff; it is tested on its own below
    const origFind = Booking.findById;
    Booking.findById = () => ({ select() { return this; }, lean: async () => ({ bookingDate: new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00.000Z") }) }); // the playing day is stored as midnight (UTC) of the Coimbatore date
    let checked = 0;
    try {
        for (const entry of ROUTES.filter((r) => r.guarded)) {
            for (const who of ["legacy", "owner", "manager", "staff", "weird"]) {
                const role = roleOf(ADMINS[who]);
                const body = entry.permission === "registrations.confirm" ? { status: "Confirmed" } : {};
                const r = await through(entry, who, { body });
                const should = expectedFor(entry.permission, role);
                assert.equal(r.reached, should, `${entry.key} as ${who} (${role})`);
                if (!should) {
                    assert.equal(r.status, 403, `${entry.key} as ${who}`);
                    assert.equal(r.body.success, false);
                    assert.equal(r.body.code, "FORBIDDEN");
                }
                checked += 1;
            }
        }
    } finally {
        Booking.findById = origFind;
    }
    assert.equal(checked, GUARDED.length * 5);
});

test("no token, a bad token and an account that no longer exists never reach any admin route", async () => {
    const entry = ROUTES.find((r) => r.key === "POST /api/bookings/:id/refunds");
    const protect = entry.handlers[entry.protectIndex];
    for (const header of [undefined, "Bearer junk", `Bearer ${jwt.sign({ adminId: OID(77), tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256" })}`]) {
        const res = { code: 0, status(c) { this.code = c; return this; }, json() { return this; } };
        let passed = false;
        await protect({ headers: header ? { authorization: header } : {} }, res, () => { passed = true; });
        assert.equal(passed, false);
        assert.equal(res.code, 401);
    }
});

test("the role is read from the account on every request: a demotion takes effect at once", async () => {
    const entry = ROUTES.find((r) => r.key === "POST /api/bookings/:id/refunds");
    const before = await through(entry, "manager");
    assert.equal(before.reached, true);
    ADMINS.manager.role = "staff";
    try {
        const after = await through(entry, "manager"); // same token
        assert.equal(after.reached, false);
        assert.equal(after.status, 403);
    } finally {
        ADMINS.manager.role = "manager";
    }
});

// ---------------------------------------------------------------- 4. limits inside a route
const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const dayOffset = (days) => new Date(new Date(`${todayIST()}T00:00:00Z`).getTime() + days * 86400000);

test("staff may cancel a booking for TODAY only; owners and managers may cancel any date", async () => {
    const entry = ROUTES.find((r) => r.key === "PUT /api/bookings/:id/cancel");
    const origFind = Booking.findById;
    const original = [];
    try {
        for (const [label, date, staffAllowed] of [["today", dayOffset(0), true], ["tomorrow", dayOffset(1), false], ["yesterday", dayOffset(-1), false], ["next month", dayOffset(30), false]]) {
            Booking.findById = (id) => { original.push(id); return { select() { return this; }, lean: async () => ({ bookingDate: date }) }; };
            const s = await through(entry, "staff");
            assert.equal(s.reached, staffAllowed, `staff / ${label}`);
            if (!staffAllowed) {
                assert.equal(s.status, 403);
                assert.equal(s.body.code, "OUT_OF_SCOPE");
                assert.match(s.body.message, /today/i);
            }
            for (const who of ["owner", "manager", "legacy"]) assert.equal((await through(entry, who)).reached, true, `${who} / ${label}`);
        }
        // a booking that does not exist is passed on so the route can say "not found" (no information given away)
        Booking.findById = () => ({ select() { return this; }, lean: async () => null });
        assert.equal((await through(entry, "staff")).reached, true);
        // a database error fails closed
        Booking.findById = () => ({ select() { return this; }, lean: async () => { throw new Error("db down"); } });
        const err = console.error; console.error = () => {};
        try { const r = await through(entry, "staff"); assert.equal(r.reached, false); assert.equal(r.status, 503); } finally { console.error = err; }
    } finally {
        Booking.findById = origFind;
    }
});

test("staff may only CONFIRM a registration (nothing else in the request); owners and managers may change anything", async () => {
    const entry = ROUTES.find((r) => r.key === "PUT /api/registrations/:id");
    const cases = [
        [{ status: "Confirmed" }, true], [{ status: "Cancelled" }, false], [{ status: "Pending" }, false],
        [{ status: "Confirmed", teamName: "New Name" }, false], [{ teamName: "New Name" }, false], [{}, false], [{ status: ["Confirmed"] }, false]
    ];
    for (const [body, staffAllowed] of cases) {
        const s = await through(entry, "staff", { body });
        assert.equal(s.reached, staffAllowed, JSON.stringify(body));
        if (!staffAllowed) assert.equal(s.status, 403);
        for (const who of ["owner", "manager", "legacy"]) assert.equal((await through(entry, who, { body })).reached, true, `${who} ${JSON.stringify(body)}`);
    }
    assert.equal((await through(entry, "staff", { body: null })).reached, false);
});

// ---------------------------------------------------------------- 5. the activity log
test("the activity log: changes are written with who / what / outcome, never with passwords or typed values; reads are not", async () => {
    const lines = [];
    const previous = audit.setAuditSink(async (e) => { lines.push(e); });
    try {
        const refund = ROUTES.find((r) => r.key === "POST /api/bookings/:id/refunds");
        const body = { amount: 250, method: "UPI", note: "TYPED-NOTE-VALUE-123", reference: "UPI-REF-999", password: "hunter2hunter2", token: "abc" };
        const r = await through(refund, "manager", { body });
        assert.equal(r.reached, true);
        assert.equal(lines.length, 1, "one line, written when the request finishes");
        const line = lines[0];
        assert.equal(line.action, "payments.refund");
        assert.equal(line.adminEmail, "manager@example.test");
        assert.equal(line.adminRole, "manager");
        assert.equal(line.adminId, ADMINS.manager._id);
        assert.equal(line.outcome, "success");
        assert.equal(line.method, "POST");
        assert.equal(line.route, "/api/bookings/:id/refunds");
        assert.equal(line.amount, 250);
        assert.deepEqual(line.targets, { id: OID(9) });
        assert.deepEqual([...line.fields].sort(), ["amount", "method", "note", "reference"], "field NAMES only; password / token names are dropped");
        assert.equal(line.ip, "203.0.113.x", "the last part of the address is blanked");
        const text = JSON.stringify(line);
        for (const secret of ["TYPED-NOTE-VALUE-123", "UPI-REF-999", "hunter2", "abc", "203.0.113.57"]) assert.equal(text.includes(secret), false, `the log must not contain ${secret}`);

        // a read is not logged (unless the route says so)
        lines.length = 0;
        await through(ROUTES.find((r) => r.key === "GET /api/bookings"), "staff");
        assert.equal(lines.length, 0);
        // ...but a read of sensitive data is
        await through(ROUTES.find((r) => r.key === "GET /api/visitors"), "staff");
        await through(ROUTES.find((r) => r.key === "GET /api/zones/enquiries/:id/id-proof"), "staff");
        await through(ROUTES.find((r) => r.key === "GET /api/owners"), "manager");
        assert.deepEqual(lines.map((l) => l.action), ["players.view", "enquiries.idProof", "owners.manage"]);
        // every ball of a live match is NOT logged (that would bury everything else); ending / deleting a match is
        lines.length = 0;
        for (const key of ["POST /api/live-matches/:id/score", "POST /api/live-matches/:id/state", "POST /api/live-matches/:id/undo", "POST /api/live-matches/:id/end-innings"]) await through(ROUTES.find((x) => x.key === key), "staff");
        assert.equal(lines.length, 0);
        await through(ROUTES.find((x) => x.key === "POST /api/live-matches/:id/complete"), "staff");
        await through(ROUTES.find((x) => x.key === "DELETE /api/live-matches/:id"), "owner");
        assert.deepEqual(lines.map((l) => l.action), ["liveMatches.run", "liveMatches.delete"]);
    } finally {
        audit.setAuditSink(previous);
    }
});

test("refusals are logged as 'denied' (with a fixed reason), and a request the route rejects is logged as 'failed'", async () => {
    const lines = [];
    const previous = audit.setAuditSink(async (e) => { lines.push(e); });
    try {
        const refund = ROUTES.find((r) => r.key === "POST /api/bookings/:id/refunds");
        const denied = await through(refund, "staff", { body: { amount: 10, note: "TYPED-NOTE" } });
        assert.equal(denied.status, 403);
        assert.equal(lines.length, 1);
        assert.deepEqual([lines[0].outcome, lines[0].action, lines[0].adminRole, lines[0].status, lines[0].reason], ["denied", "payments.refund", "staff", 403, "role has no permission"]);
        assert.equal(JSON.stringify(lines[0]).includes("TYPED-NOTE"), false);

        lines.length = 0;
        const guard = requirePermission("turfs.delete");
        const req = { admin: { adminId: ADMINS.owner._id, email: "owner@example.test", role: "owner" }, method: "DELETE", params: { id: OID(5) }, body: undefined, baseUrl: "/api/turfs", route: { path: "/:id" }, ip: "::ffff:198.51.100.7" };
        const res = { statusCode: 409, listeners: [], once(e, f) { this.listeners.push(f); }, status() { return this; }, json() { return this; } };
        await guard(req, res, () => {});
        res.listeners.forEach((f) => f());
        assert.deepEqual([lines[0].outcome, lines[0].status, lines[0].ip], ["failed", 409, "198.51.100.x"]);
    } finally {
        audit.setAuditSink(previous);
    }
});

test("a failing activity log never breaks or blocks the admin's action", async () => {
    const previous = audit.setAuditSink(async () => { throw new Error("log database is down"); });
    const err = console.error; let printed = "";
    console.error = (...a) => { printed += a.join(" "); };
    try {
        const r = await through(ROUTES.find((x) => x.key === "PUT /api/turfs/:id"), "owner", { body: { name: "x" } });
        assert.equal(r.reached, true);
        await new Promise((resolve) => setImmediate(resolve));
        assert.match(printed, /could not write a log line/);
        assert.equal(printed.includes("log database is down"), false, "the message of the error is not printed");
    } finally {
        console.error = err;
        audit.setAuditSink(previous);
    }
});

test("log helpers: addresses are shortened, only 24-character ids are kept from the address, secret-looking field names are dropped", () => {
    assert.equal(audit.shortenIp("203.0.113.57"), "203.0.113.x");
    assert.equal(audit.shortenIp("::ffff:10.1.2.3"), "10.1.2.x");
    assert.equal(audit.shortenIp("2001:db8:85a3:8d3:1319:8a2e:370:7348"), "2001:db8:85a3:x");
    assert.equal(audit.shortenIp(undefined), "");
    assert.deepEqual(audit.targetsOf({ id: OID(3), phone: "9876543210", token: "a".repeat(36), teamName: "Lions" }), { id: OID(3) });
    assert.equal(audit.targetsOf({ phone: "9876543210" }), undefined);
    assert.deepEqual(audit.fieldNames({ name: 1, password: 2, newPassword: 3, apiKey: 4, accessToken: 5, otp: 6, note: 7 }), ["name", "note"]);
    assert.equal(audit.fieldNames([1, 2]), undefined);
    assert.equal(audit.fieldNames("text"), undefined);
});

test("the log model is append-only: it has a 12-month expiry and nothing in the server can edit or delete a line", () => {
    const AuditLog = require("../models/AuditLog");
    const at = AuditLog.schema.path("at");
    assert.equal(at.options.expires, 366 * 24 * 60 * 60);
    const fs = require("fs");
    const path = require("path");
    for (const dir of ["routes", "controllers", "middleware", "utils", "config", "models"]) {
        for (const file of fs.readdirSync(path.join(__dirname, "..", dir)).filter((f) => f.endsWith(".js"))) {
            if (file === "AuditLog.js") continue;
            const text = fs.readFileSync(path.join(__dirname, "..", dir, file), "utf8");
            assert.equal(/AuditLog\.(update|delete|findOneAnd|replace|remove|drop|bulkWrite)/.test(text), false, `${dir}/${file} must not change log lines`);
        }
    }
});

// ---------------------------------------------------------------- 6. what the sign-in and "who am I" replies say
test("the account details returned to the admin site include the role (old accounts show owner)", async () => {
    const authRoutes = require("../routes/authRoutes");
    const express = require("express");
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    try {
        const base = `http://127.0.0.1:${server.address().port}`;
        for (const [who, role] of [["legacy", "owner"], ["owner", "owner"], ["manager", "manager"], ["staff", "staff"], ["weird", "staff"]]) {
            const res = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${tokenFor(who)}` } });
            assert.equal(res.status, 200);
            const body = await res.json();
            assert.deepEqual(Object.keys(body.admin).sort(), ["email", "id", "name", "role"]);
            assert.equal(body.admin.role, role, who);
        }
        assert.equal((await fetch(`${base}/api/auth/me`)).status, 401);
    } finally {
        server.close();
    }
});

test("Admin model: role is optional (no default), only the three real roles can be saved", () => {
    const fresh = new Admin({ name: "A", email: "a@example.test", password: "x" });
    assert.equal(fresh.role, undefined, "no default: an older account saved again must not become something else");
    assert.equal(fresh.validateSync(), undefined);
    for (const role of ROLES) assert.equal(new Admin({ name: "A", email: "a@example.test", password: "x", role }).validateSync(), undefined);
    assert.ok(new Admin({ name: "A", email: "a@example.test", password: "x", role: "god" }).validateSync().errors.role);
});

test.after(() => { mongoose.disconnect().catch(() => {}); });
