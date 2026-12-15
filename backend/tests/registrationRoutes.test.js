"use strict";
// Offline: Registration and Event are in-memory stand-ins; all people and secrets are made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Registration = require("../models/Registration");
const Event = require("../models/Event");

mongoose.set("bufferCommands", false);
process.env.JWT_SECRET = "test-only-secret-not-used-anywhere-else";

// The admin check now looks the admin up in the database; this stand-in answers for the made-up admin.
const Admin_ = require("../models/Admin");
const TEST_ADMIN_ID = "a".repeat(24);
Admin_.findById = () => ({ select() { return this; }, lean: async () => ({ _id: TEST_ADMIN_ID, name: "Test Admin", email: "admin@example.test", active: true, tokenVersion: 0 }) });


const EVENT = "507f1f77bcf86cd799439011";
const REG = "507f1f77bcf86cd799439022";
const MISSING = "507f1f77bcf86cd799439099";
const stored = { _id: REG, event: EVENT, teamName: "Old Team", captainPhone: "9000000009", status: "Pending" };

let calls; // every database call: [name, ...arguments]
let eventStatus;
const query = (value) => {
    const q = { populate: () => q, sort: () => q, then: (ok, fail) => Promise.resolve(value).then(ok, fail) };
    return q;
};
Event.findById = async (id) => { calls.push(["Event.findById", id]); return id === EVENT ? { _id: EVENT, status: eventStatus } : null; };
Event.findByIdAndUpdate = async (...a) => { calls.push(["Event.update", ...a]); };
Registration.create = async (doc) => {
    calls.push(["create", doc]);
    const real = new Registration(doc);
    await real.validate(); // the real schema rules still apply
    return real;
};
Registration.find = (filter) => { calls.push(["find", filter]); return query([stored]); };
Registration.findById = (id) => { calls.push(["findById", id]); return query(id === REG ? stored : null); };
Registration.findByIdAndUpdate = async (id, update) => { calls.push(["update", id, update]); return id === REG ? { ...stored, ...update.$set } : null; };
Registration.findByIdAndDelete = async (id) => { calls.push(["delete", id]); };

let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/registrations", require("../routes/registrationRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { calls = []; eventStatus = "Upcoming"; });

const token = () => jwt.sign({ adminId: TEST_ADMIN_ID }, process.env.JWT_SECRET);
const call = (method, path, { auth, body } = {}) =>
    fetch(`${base}/api/registrations${path}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
        body: body ? JSON.stringify(body) : undefined
    });
const valid = () => ({
    event: EVENT, teamName: "Test Team", captainName: "Test Captain", captainEmail: "Captain@Example.test",
    captainPhone: "+91 90000 00001", teamSize: 5, players: [{ name: "One", phone: "9000000002" }]
});
const created = () => calls.find(([name]) => name === "create")?.[1];
const writes = () => calls.filter(([name]) => ["create", "update", "delete", "Event.update"].includes(name));

// ---------- public submission ----------
test("public: a team can register without logging in", async () => {
    const res = await call("POST", "", { body: valid() });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.registration.status, "Pending");
    assert.equal(created().captainEmail, "captain@example.test");
    assert.deepEqual(created().players, [{ name: "One", phone: "9000000002" }]);
    assert.deepEqual(calls.find(([n]) => n === "Event.update").slice(1), [EVENT, { $inc: { registrationsCount: 1 } }]);
});

for (const status of ["Confirmed", "Cancelled", "confirmed", null, ["Confirmed"], { $set: "Confirmed" }]) {
    test(`public: status ${JSON.stringify(status)} is ignored and the registration is Pending`, async () => {
        const res = await call("POST", "", { body: { ...valid(), status } });
        assert.equal(res.status, 201);
        assert.equal(created().status, "Pending");
        assert.equal((await res.json()).registration.status, "Pending");
    });
}

test("even an admin's new registration starts as Pending", async () => {
    await call("POST", "", { auth: token(), body: { ...valid(), status: "Confirmed" } });
    assert.equal(created().status, "Pending");
});

test("public: fields that are not on the list are never saved", async () => {
    await call("POST", "", { body: { ...valid(), _id: REG, createdAt: "2000-01-01", source: "Admin", paid: true, players: [{ name: "One", role: "admin" }] } });
    assert.deepEqual(Object.keys(created()).sort(), ["captainEmail", "captainName", "captainPhone", "event", "players", "status", "teamName", "teamSize"]);
    assert.deepEqual(created().players, [{ name: "One" }]);
});

test("public: outside forms keep their source, numeric text and no player list", async () => {
    const body = { ...valid(), source: "Google Form", teamSize: "7", captainPhone: 9000000001 };
    delete body.players;
    assert.equal((await call("POST", "", { body })).status, 201);
    assert.equal(created().source, "Google Form");
    assert.equal(created().teamSize, 7);
    assert.equal(created().captainPhone, "9000000001");
});

test("public: control characters and surrounding spaces are removed", async () => {
    await call("POST", "", { body: { ...valid(), teamName: "  Red\u0000\r\nLions\u007F  " } });
    assert.equal(created().teamName, "Red Lions");
});

const INVALID = {
    "no body": undefined,
    "a malformed event id": { event: "abc" },
    "an event given as a query": { event: { $ne: null } },
    "a missing team name": { teamName: undefined },
    "a blank captain name": { captainName: "   " },
    "a team name given as an object": { teamName: { $gt: "" } },
    "an over-long team name": { teamName: "x".repeat(101) },
    "a bad email": { captainEmail: "not-an-email" },
    "a bad phone number": { captainPhone: "call me" },
    "a too-short phone number": { captainPhone: "12345" },
    "team size zero": { teamSize: 0 },
    "a fractional team size": { teamSize: 2.5 },
    "a huge team size": { teamSize: 101 },
    "a worded team size": { teamSize: "five" },
    "players that are not a list": { players: "a, b" },
    "a player that is not an object": { players: ["a"] },
    "too many players": { players: Array.from({ length: 101 }, () => ({ name: "p" })) },
    "a bad player phone": { players: [{ phone: "abc" }] }
};
for (const [label, change] of Object.entries(INVALID)) {
    test(`invalid: ${label} is refused and nothing is saved`, async () => {
        const res = await call("POST", "", { body: change === undefined ? undefined : { ...valid(), ...change } });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).success, false);
        assert.deepEqual(writes(), []);
    });
}

test("invalid: an unknown event is 404, a closed one is 403", async () => {
    assert.equal((await call("POST", "", { body: { ...valid(), event: MISSING } })).status, 404);
    for (const status of ["Ongoing", "Completed", "Cancelled"]) {
        eventStatus = status;
        assert.equal((await call("POST", "", { body: valid() })).status, 403, status);
    }
    assert.deepEqual(writes(), []);
});

test("public: a database failure does not reveal its details", async () => {
    const create = Registration.create;
    Registration.create = async () => { throw new Error("connection to db-host.internal failed"); };
    try {
        const res = await call("POST", "", { body: valid() });
        assert.equal(res.status, 400);
        assert.equal((await res.text()).includes("db-host"), false);
    } finally {
        Registration.create = create;
    }
});

// ---------- admin only ----------
const PRIVATE = [["GET", ""], ["GET", `/event/${EVENT}`], ["GET", `/${REG}`], ["PUT", `/${REG}`], ["DELETE", `/${REG}`]];

test("unauthorized: listing, reading, editing and deleting need a login", async () => {
    for (const auth of [undefined, "not-a-token", jwt.sign({ adminId: "x" }, "some-other-secret")]) {
        for (const [method, path] of PRIVATE) {
            const res = await call(method, path, { auth, body: method === "PUT" ? { status: "Confirmed" } : undefined });
            assert.equal(res.status, 401, `${method} ${path}`);
            assert.equal((await res.text()).includes(stored.captainPhone), false);
        }
    }
    assert.deepEqual(calls, []);
});

test("authorized: an admin can list and read registrations", async () => {
    for (const path of ["", `/event/${EVENT}`, `/${REG}`]) assert.equal((await call("GET", path, { auth: token() })).status, 200, path);
});

test("authorized: an admin can confirm and edit; other fields are ignored", async () => {
    const res = await call("PUT", `/${REG}`, { auth: token(), body: { status: "Confirmed", teamName: "New Name", event: MISSING, _id: MISSING, createdAt: "2000-01-01" } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).registration.status, "Confirmed");
    assert.deepEqual(calls.find(([n]) => n === "update")[2], { $set: { teamName: "New Name", status: "Confirmed" } });
});

test("invalid: bad edits by an admin change nothing", async () => {
    for (const body of [{}, { event: MISSING }, { status: "Paid" }, { teamSize: -1 }, { $unset: { captainPhone: 1 } }, { teamName: { $gt: "" } }]) {
        assert.equal((await call("PUT", `/${REG}`, { auth: token(), body })).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(writes(), []);
});

test("authorized: deleting lowers the event's count", async () => {
    assert.equal((await call("DELETE", `/${REG}`, { auth: token() })).status, 200);
    assert.deepEqual(calls.find(([n]) => n === "delete"), ["delete", REG]);
    assert.deepEqual(calls.find(([n]) => n === "Event.update").slice(1), [EVENT, { $inc: { registrationsCount: -1 } }]);
});

test("invalid: unknown and malformed ids are 404 and change nothing", async () => {
    for (const id of [MISSING, "not-an-id"]) {
        for (const method of ["GET", "PUT", "DELETE"]) {
            const res = await call(method, `/${id}`, { auth: token(), body: method === "PUT" ? { status: "Confirmed" } : undefined });
            assert.equal(res.status, 404, `${method} ${id}`);
        }
    }
    assert.equal((await call("GET", "/event/not-an-id", { auth: token() })).status, 404);
    assert.equal(calls.some(([n]) => n === "delete" || n === "Event.update"), false);
});
