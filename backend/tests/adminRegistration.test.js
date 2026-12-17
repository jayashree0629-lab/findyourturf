"use strict";
// Offline: the Admin model is replaced with an in-memory stand-in before the router loads.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const Admin = require("../models/Admin");
const protect = require("../middleware/authMiddleware");

process.env.JWT_SECRET = "test-only-secret-not-used-anywhere-else";

const admins = [];
const created = [];
Admin.findOne = async (filter) => admins.find((a) => a.email === filter.email) || null;
Admin.findById = (id) => ({ select() { return this; }, lean: async () => admins.find((a) => String(a._id) === String(id)) || null });
Admin.updateOne = async () => ({ modifiedCount: 1 });
const EXISTING_ID = "a".repeat(23) + "1";
Admin.create = async (doc) => {
    const saved = { _id: String(admins.length + 1).padStart(24, "a"), ...doc };
    admins.push(saved);
    created.push(saved);
    return saved;
};

const authRoutes = require("../routes/authRoutes");

let server;
let base;

test.before(async () => {
    admins.push({ _id: EXISTING_ID, name: "Existing", email: "existing@example.test", password: await bcrypt.hash("correct-test-password", 4) });
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.get("/api/private", protect, (req, res) => res.json({ adminId: req.admin.adminId }));
    app.use("/api", (req, res) => res.status(404).json({ message: "Not found" }));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server.close());

const post = (path, body, token) =>
    fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body)
    });

const newAdmin = { name: "Stranger", email: "stranger@example.test", password: "stranger-test-password" };

for (const path of ["/api/auth/register", "/api/auth/register/", "/api/auth/REGISTER"]) {
    test(`nobody can register an admin through ${path}`, async () => {
        const res = await post(path, newAdmin);
        assert.equal(res.status, 404);
        assert.equal(created.length, 0);
    });
}

test("a validly signed login token does not bring registration back", async () => {
    const token = jwt.sign({ adminId: EXISTING_ID, email: "existing@example.test" }, process.env.JWT_SECRET);
    const res = await post("/api/auth/register", newAdmin, token);
    assert.equal(res.status, 404);
    assert.equal(created.length, 0);
});

test("a stranger cannot sign in after trying to register", async () => {
    await post("/api/auth/register", newAdmin);
    const res = await post("/api/auth/login", { email: newAdmin.email, password: newAdmin.password });
    assert.equal(res.status, 401);
});

test("an existing admin still signs in the same way, and the token is accepted", async () => {
    const res = await post("/api/auth/login", { email: "existing@example.test", password: "correct-test-password" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ["success", "message", "token", "admin"]);
    assert.deepEqual(body.admin, { id: EXISTING_ID, name: "Existing", email: "existing@example.test", role: "owner" });
    const claims = jwt.verify(body.token, process.env.JWT_SECRET);
    assert.equal(claims.exp - claims.iat, 24 * 60 * 60);
    const guarded = await fetch(`${base}/api/private`, { headers: { Authorization: `Bearer ${body.token}` } });
    assert.equal(guarded.status, 200);
});

test("a wrong password and a missing token are still refused", async () => {
    const res = await post("/api/auth/login", { email: "existing@example.test", password: "wrong" });
    assert.equal(res.status, 401);
    assert.equal((await fetch(`${base}/api/private`)).status, 401);
});
