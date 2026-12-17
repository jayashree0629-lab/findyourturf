"use strict";
// Offline: the User model is an in-memory stand-in; all people and secrets are made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../models/User");

mongoose.set("bufferCommands", false);
process.env.JWT_SECRET = "test-only-secret-not-used-anywhere-else";

// The admin check now looks the admin up in the database; this stand-in answers for the made-up admin.
const Admin_ = require("../models/Admin");
const TEST_ADMIN_ID = "a".repeat(24);
Admin_.findById = () => ({ select() { return this; }, lean: async () => ({ _id: TEST_ADMIN_ID, name: "Test Admin", email: "admin@example.test", active: true, tokenVersion: 0 }) });


const ID = "507f1f77bcf86cd799439011";
const person = { _id: ID, name: "Test Person", email: "person@example.test", phone: "9000000001" };

let calls; // every database call the routes make
User.find = async () => { calls.push("find"); return [person]; };
User.findOne = async (filter) => { calls.push("findOne"); return filter.email === person.email ? person : null; };
User.findById = async (id) => { calls.push("findById"); return id === ID ? person : null; };
User.prototype.save = async function () { calls.push("save"); return this; };

let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/users", require("../routes/userRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { calls = []; });

const sign = (options, secret = process.env.JWT_SECRET) => jwt.sign({ adminId: TEST_ADMIN_ID }, secret, options);
const call = (method, path, { token, header, body } = {}) =>
    fetch(`${base}${path}`, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(header ? { Authorization: header } : {})
        },
        body: body ? JSON.stringify(body) : undefined
    });

const ROUTES = [["GET", "/api/users"], ["GET", "/api/users/"], ["GET", "/API/USERS"], ["HEAD", "/api/users"], ["GET", `/api/users/${ID}`], ["POST", "/api/users"]];
const BAD_LOGINS = {
    "no token": () => ({}),
    "a token signed with another secret": () => ({ token: sign({}, "some-other-secret") }),
    "an expired token": () => ({ token: sign({ expiresIn: -10 }) }),
    "a header that is not a token": () => ({ header: "Basic abc" })
};

for (const [label, login] of Object.entries(BAD_LOGINS)) {
    test(`unauthorized: ${label} is refused on every user route, without touching the database`, async () => {
        for (const [method, path] of ROUTES) {
            const res = await call(method, path, { ...login(), body: method === "POST" ? person : undefined });
            assert.equal(res.status, 401, `${method} ${path}`);
            assert.equal((await res.text()).includes(person.email), false);
        }
        assert.deepEqual(calls, []);
    });
}

test("authorized: an admin gets the list, as the plain array the dashboard expects", async () => {
    const res = await call("GET", "/api/users", { token: sign() });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [person]);
});

test("authorized: an admin can read one user and create one", async () => {
    assert.equal((await call("GET", `/api/users/${ID}`, { token: sign() })).status, 200);
    const res = await call("POST", "/api/users", { token: sign(), body: { name: "New", email: "new@example.test", phone: "9000000002" } });
    assert.equal(res.status, 201);
    assert.ok(calls.includes("save"));
});

test("invalid: unknown and malformed ids are a plain 'not found'", async () => {
    assert.equal((await call("GET", "/api/users/507f1f77bcf86cd799439099", { token: sign() })).status, 404);
    calls = [];
    assert.equal((await call("GET", "/api/users/not-an-id", { token: sign() })).status, 404);
    assert.deepEqual(calls, []);
});

test("invalid: missing, non-text and duplicate details are refused", async () => {
    for (const body of [undefined, {}, { name: "A" }, { name: "A", email: { $ne: null }, phone: "9000000003" }, { name: ["A"], email: "a@example.test", phone: "9000000003" }, person]) {
        const res = await call("POST", "/api/users", { token: sign(), body });
        assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal(calls.includes("save"), false);
});
