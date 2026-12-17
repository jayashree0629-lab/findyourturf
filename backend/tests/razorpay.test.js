"use strict";

// Razorpay rules that need no database and no network: test-mode-only configuration, the two signature checks (checkout
// and webhook, over the RAW body), the REST client's requests and error mapping (with a fake fetch), the fake gateway used
// by the real-database run, the webhook's early refusals and duplicate handling (models replaced by stand-ins).
// The full order -> pay -> verify -> refund flows run against the TEST database in tests/integration/razorpay.integration.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");

const R = require("../utils/razorpay");
const S = require("../utils/onlinePayments");

const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

test("configuration: test keys only, live keys refused, nothing guessed", () => {
    assert.equal(R.getConfig({}).enabled, false);
    assert.equal(R.getConfig({ RAZORPAY_KEY_ID: "rzp_test_abcdef123456" }).reason, "not_configured");
    assert.equal(R.getConfig({ RAZORPAY_KEY_ID: "rzp_live_abcdef123456", RAZORPAY_KEY_SECRET: "s" }).reason, "live_keys_refused");
    assert.equal(R.getConfig({ RAZORPAY_KEY_ID: "key_123", RAZORPAY_KEY_SECRET: "s" }).reason, "bad_key_id");
    const ok = R.getConfig({ RAZORPAY_KEY_ID: "rzp_test_abcdef123456", RAZORPAY_KEY_SECRET: "sec", RAZORPAY_WEBHOOK_SECRET: "wh" });
    assert.deepEqual([ok.enabled, ok.mode, ok.mock], [true, "test", false]);
    // what a browser may see: the public key id, never a secret
    const pub = JSON.stringify(R.publicConfig(ok));
    assert.ok(pub.includes("rzp_test_abcdef123456") && !pub.includes("sec") && !pub.includes("wh"));
    assert.equal(JSON.stringify(R.publicConfig(R.getConfig({}))).includes("keyId"), false);
});

test("the fake gateway exists only in test mode, never in production or on Render", () => {
    const base = { RAZORPAY_MOCK: "1", FYT_TEST_MODE: "1" };
    assert.equal(R.mockAllowed(base), true);
    assert.equal(R.mockAllowed({ ...base, NODE_ENV: "production" }), false);
    assert.equal(R.mockAllowed({ ...base, RENDER: "true" }), false);
    assert.equal(R.mockAllowed({ RAZORPAY_MOCK: "1" }), false);
    assert.equal(R.mockAllowed({ FYT_TEST_MODE: "1" }), false);
    assert.equal(R.getConfig({ ...base, NODE_ENV: "production", RAZORPAY_KEY_ID: "rzp_test_abcdef123456", RAZORPAY_KEY_SECRET: "x" }).mock, false);
});

test("checkout signature: HMAC-SHA256 of order_id|payment_id; any change is refused", () => {
    const sig = hmac("secret", "order_A|pay_B");
    assert.equal(R.checkoutSignature("order_A", "pay_B", "secret"), sig);
    assert.equal(R.verifyCheckoutSignature("order_A", "pay_B", sig, "secret"), true);
    for (const [o, p, s, k] of [["order_X", "pay_B", sig, "secret"], ["order_A", "pay_X", sig, "secret"], ["order_A", "pay_B", sig, "other"], ["order_A", "pay_B", sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0"), "secret"],
        ["order_A", "pay_B", "", "secret"], ["order_A", "pay_B", undefined, "secret"], ["order_A", "pay_B", "zz", "secret"], ["order_A", "pay_B", sig, ""], ["", "pay_B", sig, "secret"]]) {
        assert.equal(R.verifyCheckoutSignature(o, p, s, k), false);
    }
});

test("webhook signature is over the exact raw bytes", () => {
    const raw = Buffer.from('{"event":"payment.captured",  "x":1}');
    const sig = hmac("whsec", raw);
    assert.equal(R.verifyWebhookSignature(raw, sig, "whsec"), true);
    assert.equal(R.verifyWebhookSignature(Buffer.from('{"event":"payment.captured","x":1}'), sig, "whsec"), false, "re-formatted JSON is a different body");
    assert.equal(R.verifyWebhookSignature(raw, sig, "other"), false);
    assert.equal(R.verifyWebhookSignature(raw, sig, ""), false, "no secret set = nothing is accepted");
    assert.equal(R.verifyWebhookSignature(JSON.parse(raw), sig, "whsec"), false, "a parsed object is not raw bytes");
    assert.equal(R.verifyWebhookSignature(Buffer.alloc(0), sig, "whsec"), false);
});

test("rupees <-> paise", () => {
    assert.equal(R.toPaise(1234.5), 123450);
    assert.equal(R.toPaise(0.29), 29);
    assert.equal(R.toPaise(19.99), 1999);
    assert.equal(R.fromPaise(123450), 1234.5);
});

test("hold window: default 10 minutes, clamped", () => {
    assert.equal(S.holdSeconds({}), 600);
    assert.equal(S.holdSeconds({ BOOKING_HOLD_SECONDS: "abc" }), 600);
    assert.equal(S.holdSeconds({ BOOKING_HOLD_SECONDS: "1" }), 10);
    assert.equal(S.holdSeconds({ BOOKING_HOLD_SECONDS: "99999" }), 1800);
    assert.equal(S.holdExpiry(1000, {}).getTime(), 1000 + 600000);
    assert.equal(S.remainingSeconds({ holdExpiresAt: new Date(10500) }, 10000), 1);
    assert.equal(S.remainingSeconds({ holdExpiresAt: new Date(5000) }, 10000), 0);
    assert.equal(S.remainingSeconds({}, 10000), 0);
});

test("amount due: the whole unpaid balance, or one share for a split booking, never more than is unpaid", () => {
    const full = { totalAmount: 1000, receivedTotal: 0, refundedTotal: 0, paymentPlan: "full" };
    assert.equal(S.amountDue(full), 1000);
    assert.equal(S.amountDue({ ...full, receivedTotal: 400 }), 600);
    assert.equal(S.amountDue({ ...full, receivedTotal: 1000 }), 0);
    const split = { totalAmount: 1000, receivedTotal: 0, refundedTotal: 0, paymentPlan: "split", perPersonAmount: 334 };
    assert.equal(S.amountDue(split), 334);
    assert.equal(S.amountDue({ ...split, receivedTotal: 900 }), 100);
});

test("REST client: Basic auth, JSON body, Razorpay errors mapped, timeouts and network errors never leak detail", async () => {
    const seen = [];
    const cfg = { keyId: "rzp_test_abcdef123456", secret: "sec" };
    const gw = R.createGateway(cfg, async (url, init) => {
        seen.push({ url, init });
        if (url.endsWith("/orders") && init.method === "POST") return { ok: true, status: 200, text: async () => JSON.stringify({ id: "order_1", amount: 5000 }) };
        if (url.includes("/payments/pay_bad")) return { ok: false, status: 400, text: async () => JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "nope" } }) };
        if (url.includes("/payments/pay_net")) throw new TypeError("connect ECONNREFUSED 1.2.3.4");
        return { ok: true, status: 200, text: async () => "{}" };
    });
    const order = await gw.orders.create({ amount: 5000, currency: "INR", receipt: "r" });
    assert.equal(order.id, "order_1");
    assert.equal(seen[0].url, "https://api.razorpay.com/v1/orders");
    assert.equal(seen[0].init.headers.Authorization, "Basic " + Buffer.from("rzp_test_abcdef123456:sec").toString("base64"));
    assert.deepEqual(JSON.parse(seen[0].init.body), { amount: 5000, currency: "INR", receipt: "r" });
    await assert.rejects(() => gw.payments.fetch("pay_bad"), (e) => e.name === "GatewayError" && e.status === 400 && e.code === "BAD_REQUEST_ERROR");
    await assert.rejects(() => gw.payments.fetch("pay_net"), (e) => e.code === "NETWORK" && !/1\.2\.3\.4/.test(e.message));
    await gw.payments.refund("pay_ok", { amount: 100 });
    assert.equal(seen.at(-1).url, "https://api.razorpay.com/v1/payments/pay_ok/refund");
});

test("fake gateway behaves like Razorpay: authorised is not captured, capture needs the exact amount, refunds never exceed the payment", async () => {
    const gw = R.createMockGateway({ secret: "s" });
    const order = await gw.orders.create({ amount: 10000, currency: "INR", receipt: "r" });
    await assert.rejects(() => gw.orders.create({ amount: 50, currency: "INR" }), (e) => e.status === 400);
    const auth = gw.simulatePayment(order.id, { outcome: "authorized" });
    assert.equal((await gw.payments.fetch(auth.id)).status, "authorized");
    await assert.rejects(() => gw.payments.capture(auth.id, 9999, "INR"));
    assert.equal((await gw.payments.capture(auth.id, 10000, "INR")).status, "captured");
    await assert.rejects(() => gw.payments.refund(auth.id, { amount: 10100 }));
    const r1 = await gw.payments.refund(auth.id, { amount: 4000 });
    await assert.rejects(() => gw.payments.refund(auth.id, { amount: 6100 }));
    assert.equal((await gw.refunds.fetch(r1.id)).amount, 4000);
    const failed = gw.simulatePayment(order.id, { outcome: "failed" });
    assert.equal(failed.status, "failed");
    assert.equal(R.verifyCheckoutSignature(order.id, auth.id, auth.signature, "s"), true);
});

// ---------- webhook: refusals before any database work, and duplicate deliveries ----------
function appFor(handler) {
    const app = express();
    app.post("/hook", express.raw({ type: "*/*", limit: "256kb" }), handler);
    return app;
}
async function post(app, body, headers) {
    const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/hook`, { method: "POST", body, headers: { "Content-Type": "application/json", ...headers } });
        return { status: res.status, json: await res.json() };
    } finally { server.close(); }
}

test("webhook: bad or missing signature is refused; the handler needs a webhook secret", async () => {
    const { webhookHandler } = require("../routes/razorpayRoutes");
    const keep = { ...process.env };
    Object.assign(process.env, { RAZORPAY_MOCK: "1", FYT_TEST_MODE: "1", RAZORPAY_WEBHOOK_SECRET: "whsec", RAZORPAY_KEY_SECRET: "ks" });
    delete process.env.NODE_ENV; delete process.env.RENDER;
    try {
        const app = appFor(webhookHandler);
        const body = JSON.stringify({ event: "payment.captured" });
        assert.equal((await post(app, body, {})).status, 400);
        assert.equal((await post(app, body, { "X-Razorpay-Signature": hmac("wrong", body), "X-Razorpay-Event-Id": "evt_123456" })).status, 400);
        const ok = await post(app, body, { "X-Razorpay-Signature": hmac("whsec", body) }); // signed but no event id
        assert.equal(ok.status, 400);
        assert.equal(ok.json.code, "BAD_REQUEST");
        process.env.FYT_TEST_MODE = "0"; // switched off: no gateway at all
        assert.equal((await post(app, body, { "X-Razorpay-Signature": hmac("whsec", body), "X-Razorpay-Event-Id": "evt_123456" })).status, 503);
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});

test("webhook: a signed event is handled once; a repeat delivery is answered 200 and ignored; a failed handling is forgotten so Razorpay's retry runs", async () => {
    const WebhookEvent = require("../models/WebhookEvent");
    const PaymentOrder = require("../models/PaymentOrder");
    const { webhookHandler } = require("../routes/razorpayRoutes");
    const keep = { ...process.env };
    Object.assign(process.env, { RAZORPAY_MOCK: "1", FYT_TEST_MODE: "1", RAZORPAY_WEBHOOK_SECRET: "whsec", RAZORPAY_KEY_SECRET: "ks" });
    delete process.env.NODE_ENV; delete process.env.RENDER;
    const saved = { create: WebhookEvent.create, findById: WebhookEvent.findById, updateOne: WebhookEvent.updateOne, deleteOne: WebhookEvent.deleteOne, orderFind: PaymentOrder.findById };
    const store = new Map();
    let lookups = 0;
    WebhookEvent.create = async (doc) => { if (store.has(doc._id)) { const e = new Error("dup"); e.code = 11000; throw e; } store.set(doc._id, { ...doc, updatedAt: new Date() }); return doc; };
    WebhookEvent.findById = async (id) => store.get(id) || null;
    WebhookEvent.updateOne = async (f, u) => { const d = store.get(f._id); if (d && u.$set) Object.assign(d, u.$set); return { modifiedCount: 1 }; };
    WebhookEvent.deleteOne = async (f) => { store.delete(f._id); return { deletedCount: 1 }; };
    PaymentOrder.findById = async () => { lookups += 1; return null; }; // not one of our orders
    try {
        const app = appFor(webhookHandler);
        const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1", order_id: "order_unknown" } } } });
        const h = { "X-Razorpay-Signature": hmac("whsec", body), "X-Razorpay-Event-Id": "evt_dup_001" };
        const first = await post(app, body, h);
        assert.deepEqual([first.status, first.json.result], [200, "unknown order"]);
        const second = await post(app, body, h);
        assert.deepEqual([second.status, second.json.duplicate], [200, true]);
        assert.equal(lookups, 1, "the repeat delivery was not processed again");
        // an event type we do not use is acknowledged
        const other = JSON.stringify({ event: "settlement.processed" });
        const o = await post(app, other, { "X-Razorpay-Signature": hmac("whsec", other), "X-Razorpay-Event-Id": "evt_other_01" });
        assert.deepEqual([o.status, o.json.result], [200, "ignored"]);
        // handling that throws: 500, and the record is removed so the retry is processed
        PaymentOrder.findById = async () => { throw new Error("db down"); };
        const bodyOrder = JSON.stringify({ event: "order.paid", payload: { order: { entity: { id: "order_x1" } } } });
        const hb = { "X-Razorpay-Signature": hmac("whsec", bodyOrder), "X-Razorpay-Event-Id": "evt_retry_01" };
        assert.equal((await post(app, bodyOrder, hb)).status, 500);
        assert.equal(store.has("evt_retry_01"), false);
        PaymentOrder.findById = async () => null;
        assert.equal((await post(app, bodyOrder, hb)).status, 200);
    } finally {
        Object.assign(WebhookEvent, { create: saved.create, findById: saved.findById, updateOne: saved.updateOne, deleteOne: saved.deleteOne });
        PaymentOrder.findById = saved.orderFind;
        for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
        Object.assign(process.env, keep);
    }
});
