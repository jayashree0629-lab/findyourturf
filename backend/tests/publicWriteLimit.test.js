"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.JWT_SECRET = "public-write-limit-test-secret-xxxxxxxxxxxxxxxxxxxx";
const { publicWriteLimit, isPublicWrite, resetLimits } = require("../utils/publicWriteLimit");
const { walk } = require("./helpers/adminRouteWalker");

// These public write routes have their own, tighter limiter inside their router (see authRoutes.js / bookingRoutes.js).
const OWN_LIMIT = new Set([
    "POST /api/auth/login", "POST /api/auth/forgot-password", "POST /api/auth/reset-password", // own limiters
    "POST /api/visitors/otp/send", "POST /api/visitors/otp/verify", // own limiters (SMS costs money)
    "POST /api/bookings/:id/split-payments", "PUT /api/bookings/:id/cancel-mine",
    "POST /api/payments/razorpay/order", "POST /api/payments/razorpay/verify", // own limiters (utils/rateLimit.js)
    // test-mode controls of the fake gateway: they answer 404 unless FYT_TEST_MODE=1 and RAZORPAY_MOCK=1
    "POST /api/payments/razorpay/_mock/pay", "POST /api/payments/razorpay/_mock/refund-outcome", "POST /api/payments/razorpay/_mock/settle-refund",
    "POST /api/payments/razorpay/_mock/tamper", "POST /api/payments/razorpay/_mock/fail-next"
]);

test("every public route that writes data is covered by the public write limit (or has its own limiter)", () => {
    const missing = walk()
        .filter((r) => !r.guarded && !/^(GET|HEAD|OPTIONS) /.test(r.key) && !OWN_LIMIT.has(r.key))
        .filter((r) => { const [method, path] = r.key.split(" "); return !isPublicWrite(method, path.replace(/:[A-Za-z]+/g, "x1")); })
        .map((r) => r.key);
    assert.deepEqual(missing, [], "add these public write routes to utils/publicWriteLimit.js");
});

test("the limit answers 429 with Retry-After after the maximum, reads and other routes are not counted", async () => {
    process.env.RATE_LIMIT_PUBLIC_WRITE_MAX = "3";
    resetLimits();
    const app = express();
    app.use(publicWriteLimit);
    app.all("/api/{*rest}", (req, res) => res.json({ ok: true }));
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p) => fetch(base + p, { method: "POST" });
    try {
        assert.deepEqual([(await post("/api/community/posts")).status, (await post("/api/community/posts/abc/like")).status, (await post("/api/visitors/login")).status], [200, 200, 200]);
        const blocked = await post("/api/players");
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
        assert.equal((await blocked.json()).code, "RATE_LIMITED");
        for (let i = 0; i < 6; i += 1) assert.equal((await fetch(base + "/api/turfs")).status, 200, "reads are never limited");
        assert.equal((await post("/api/admin/team")).status, 200, "routes not in the list are untouched by this limiter");
    } finally { server.close(); delete process.env.RATE_LIMIT_PUBLIC_WRITE_MAX; resetLimits(); }
});

test("chat has its own, larger limit", async () => {
    process.env.RATE_LIMIT_PUBLIC_WRITE_MAX = "1"; process.env.RATE_LIMIT_CHAT_MAX = "4";
    resetLimits();
    const app = express();
    app.use(publicWriteLimit);
    app.all("/api/{*rest}", (req, res) => res.json({ ok: true }));
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const statuses = [];
        for (let i = 0; i < 5; i += 1) statuses.push((await fetch(base + "/api/chat/general/messages", { method: "POST" })).status);
        assert.deepEqual(statuses, [200, 200, 200, 200, 429]);
    } finally { server.close(); delete process.env.RATE_LIMIT_PUBLIC_WRITE_MAX; delete process.env.RATE_LIMIT_CHAT_MAX; resetLimits(); }
});
