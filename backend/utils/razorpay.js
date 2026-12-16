"use strict";

// Razorpay (TEST MODE ONLY): configuration, signature checks and a small client for the official REST API.
//
// Secrets: RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are read from the server's environment only. They are never
// put in a response, a log line or a file that is sent to a browser or phone. Only the public key id is sent to clients.
//
// Test mode only: a key id must start with "rzp_test_". A live key ("rzp_live_...") switches online payment OFF instead of
// being used, so real money can never be taken by mistake.
const crypto = require("node:crypto");

const API_BASE = "https://api.razorpay.com/v1";
const TIMEOUT_MS = 15000;

class GatewayError extends Error {
    constructor(status, code, description) {
        super(description || code || "Payment gateway error");
        this.name = "GatewayError";
        this.status = status || 0;
        this.code = code || "GATEWAY_ERROR";
        this.description = description || "";
    }
}

// The built-in fake gateway is for automated tests ONLY: it needs the test-mode switch and is refused on Render and in production.
function mockAllowed(env = process.env) {
    return env.RAZORPAY_MOCK === "1" && env.FYT_TEST_MODE === "1" && env.NODE_ENV !== "production" && !env.RENDER;
}

// { enabled, reason?, mock, mode, keyId, secret, webhookSecret, currency }   (secret/webhookSecret never leave the server)
function getConfig(env = process.env) {
    const currency = "INR";
    if (mockAllowed(env)) {
        return {
            enabled: true, mock: true, mode: "mock", currency,
            keyId: "rzp_test_mockkey000000",
            secret: env.RAZORPAY_KEY_SECRET || "mock-key-secret-for-tests-only",
            webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || "mock-webhook-secret-for-tests-only"
        };
    }
    const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
    const secret = String(env.RAZORPAY_KEY_SECRET || "").trim();
    if (!keyId || !secret) return { enabled: false, reason: "not_configured", mock: false, mode: "off", currency };
    if (/^rzp_live_/i.test(keyId)) return { enabled: false, reason: "live_keys_refused", mock: false, mode: "off", currency };
    if (!/^rzp_test_[A-Za-z0-9]{6,}$/.test(keyId)) return { enabled: false, reason: "bad_key_id", mock: false, mode: "off", currency };
    return { enabled: true, mock: false, mode: "test", currency, keyId, secret, webhookSecret: String(env.RAZORPAY_WEBHOOK_SECRET || "").trim() };
}

// What a browser or phone may see.
function publicConfig(cfg = getConfig()) {
    return cfg.enabled
        ? { enabled: true, mode: cfg.mode, keyId: cfg.keyId, currency: cfg.currency }
        : { enabled: false, reason: cfg.reason, mode: "off", currency: cfg.currency };
}

const toPaise = (rupees) => Math.round((Number(rupees) + Number.EPSILON) * 100);
const fromPaise = (paise) => Math.round(Number(paise)) / 100;

function hmacHex(secret, data) {
    return crypto.createHmac("sha256", String(secret)).update(data).digest("hex");
}

function safeEqualHex(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || !/^[a-f0-9]+$/i.test(a) || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a.toLowerCase(), "utf8"), Buffer.from(b.toLowerCase(), "utf8"));
}

// What Razorpay Checkout hands the browser after a payment: HMAC-SHA256 of "<order_id>|<payment_id>" with the key secret.
function checkoutSignature(orderId, paymentId, secret) {
    return hmacHex(secret, `${orderId}|${paymentId}`);
}
function verifyCheckoutSignature(orderId, paymentId, signature, secret) {
    if (!orderId || !paymentId || !secret) return false;
    return safeEqualHex(String(signature || ""), checkoutSignature(orderId, paymentId, secret));
}

// Webhooks: HMAC-SHA256 of the EXACT raw request body with the webhook secret (header X-Razorpay-Signature).
function verifyWebhookSignature(rawBody, signature, webhookSecret) {
    if (!webhookSecret || !Buffer.isBuffer(rawBody) || !rawBody.length) return false;
    return safeEqualHex(String(signature || ""), hmacHex(webhookSecret, rawBody));
}

// ---- REST client (official Razorpay API, Basic auth with key id and secret) ----
function createGateway(cfg, fetchImpl = globalThis.fetch) {
    const auth = "Basic " + Buffer.from(`${cfg.keyId}:${cfg.secret}`).toString("base64");

    async function call(method, path, body) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        try {
            const res = await fetchImpl(`${API_BASE}${path}`, {
                method,
                headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" },
                body: body ? JSON.stringify(body) : undefined,
                signal: controller.signal
            });
            const text = await res.text();
            let json = {};
            try { json = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
            if (!res.ok) {
                const e = json && json.error ? json.error : {};
                throw new GatewayError(res.status, e.code || "GATEWAY_ERROR", e.description || `Razorpay answered ${res.status}`);
            }
            return json;
        } catch (err) {
            if (err instanceof GatewayError) throw err;
            if (err && err.name === "AbortError") throw new GatewayError(0, "TIMEOUT", "Razorpay did not answer in time.");
            throw new GatewayError(0, "NETWORK", "Could not reach Razorpay.");
        } finally {
            clearTimeout(timer);
        }
    }

    return {
        mock: false,
        orders: {
            create: (p) => call("POST", "/orders", p),
            fetchPayments: (orderId) => call("GET", `/orders/${encodeURIComponent(orderId)}/payments`)
        },
        payments: {
            fetch: (id) => call("GET", `/payments/${encodeURIComponent(id)}`),
            capture: (id, amount, currency) => call("POST", `/payments/${encodeURIComponent(id)}/capture`, { amount, currency }),
            refund: (id, p) => call("POST", `/payments/${encodeURIComponent(id)}/refund`, p),
            fetchRefunds: (id) => call("GET", `/payments/${encodeURIComponent(id)}/refunds`)
        },
        refunds: { fetch: (id) => call("GET", `/refunds/${encodeURIComponent(id)}`) }
    };
}

// ---- Fake gateway for automated tests (same methods, in memory) ----
function createMockGateway(cfg) {
    const orders = new Map();
    const payments = new Map();
    const refunds = new Map();
    let seq = 0;
    const id = (prefix) => `${prefix}_mock${Date.now().toString(36)}${(++seq).toString().padStart(4, "0")}`;
    const state = { refundOutcome: "processed", failNextCall: null };
    const maybeFail = () => {
        if (state.failNextCall) {
            const f = state.failNextCall;
            state.failNextCall = null;
            throw new GatewayError(f.status || 500, f.code || "SERVER_ERROR", f.description || "Mock failure");
        }
    };
    return {
        mock: true,
        state,
        orders: {
            async create(p) {
                maybeFail();
                if (!(p.amount >= 100)) throw new GatewayError(400, "BAD_REQUEST_ERROR", "Order amount less than minimum amount allowed");
                const o = { id: id("order"), entity: "order", amount: p.amount, currency: p.currency, receipt: p.receipt, status: "created", notes: p.notes || {}, created_at: Math.floor(Date.now() / 1000) };
                orders.set(o.id, o);
                return { ...o };
            },
            async fetchPayments(orderId) {
                maybeFail();
                return { entity: "collection", items: [...payments.values()].filter((p) => p.order_id === orderId).map((p) => ({ ...p })) };
            }
        },
        payments: {
            async fetch(pid) {
                maybeFail();
                const p = payments.get(pid);
                if (!p) throw new GatewayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
                return { ...p };
            },
            async capture(pid, amount, currency) {
                maybeFail();
                const p = payments.get(pid);
                if (!p) throw new GatewayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
                if (p.status !== "authorized") throw new GatewayError(400, "BAD_REQUEST_ERROR", "This payment has already been captured");
                if (amount !== p.amount || currency !== p.currency) throw new GatewayError(400, "BAD_REQUEST_ERROR", "Capture amount must be equal to the amount authorized");
                p.status = "captured"; p.captured = true;
                return { ...p };
            },
            async refund(pid, p) {
                maybeFail();
                const pay = payments.get(pid);
                if (!pay || pay.status !== "captured") throw new GatewayError(400, "BAD_REQUEST_ERROR", "The payment has not been captured yet");
                const done = [...refunds.values()].filter((r) => r.payment_id === pid && r.status !== "failed").reduce((s, r) => s + r.amount, 0);
                const amount = p.amount === undefined ? pay.amount - done : p.amount;
                if (amount + done > pay.amount) throw new GatewayError(400, "BAD_REQUEST_ERROR", "The refund amount provided is greater than the amount captured");
                const r = { id: id("rfnd"), entity: "refund", payment_id: pid, amount, currency: pay.currency, status: state.refundOutcome, receipt: p.receipt || null, notes: p.notes || {}, created_at: Math.floor(Date.now() / 1000) };
                refunds.set(r.id, r);
                return { ...r };
            },
            async fetchRefunds(pid) {
                maybeFail();
                return { entity: "collection", items: [...refunds.values()].filter((r) => r.payment_id === pid).map((r) => ({ ...r })) };
            }
        },
        refunds: {
            async fetch(rid) {
                maybeFail();
                const r = refunds.get(rid);
                if (!r) throw new GatewayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
                return { ...r };
            }
        },
        // ---- test controls (reachable over HTTP only through the test-mode route) ----
        simulatePayment(orderId, { outcome = "captured", method = "card", errorCode = "BAD_REQUEST_ERROR", errorDescription = "Payment failed" } = {}) {
            const o = orders.get(orderId);
            if (!o) throw new GatewayError(400, "BAD_REQUEST_ERROR", "Unknown order");
            const p = {
                id: id("pay"), entity: "payment", order_id: orderId, amount: o.amount, currency: o.currency, method,
                status: outcome === "failed" ? "failed" : outcome === "authorized" ? "authorized" : "captured",
                captured: outcome === "captured", created_at: Math.floor(Date.now() / 1000),
                error_code: outcome === "failed" ? errorCode : null, error_description: outcome === "failed" ? errorDescription : null, error_reason: outcome === "failed" ? "payment_failed" : null
            };
            payments.set(p.id, p);
            return { ...p, signature: checkoutSignature(orderId, p.id, cfg.secret) };
        },
        setRefundOutcome(status) { state.refundOutcome = status; },
        settleRefund(rid, status) { const r = refunds.get(rid); if (r) r.status = status; return r ? { ...r } : null; },
        tamperPaymentAmount(pid, amount) { const p = payments.get(pid); if (p) p.amount = amount; }
    };
}

let cached = null;
function getGateway(cfg = getConfig()) {
    if (!cfg.enabled) return null;
    if (!cached || cached.key !== `${cfg.mode}:${cfg.keyId}`) cached = { key: `${cfg.mode}:${cfg.keyId}`, gateway: cfg.mock ? createMockGateway(cfg) : createGateway(cfg) };
    return cached.gateway;
}

module.exports = {
    GatewayError, getConfig, publicConfig, mockAllowed, toPaise, fromPaise, checkoutSignature, verifyCheckoutSignature,
    verifyWebhookSignature, createGateway, createMockGateway, getGateway, hmacHex, safeEqualHex
};
