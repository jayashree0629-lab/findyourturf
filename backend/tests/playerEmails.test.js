"use strict";
// E-mail: provider choice, templates (escaping), one e-mail per event, retries after a temporary failure, no secrets in the log.
const test = require("node:test");
const assert = require("node:assert/strict");
process.env.NODE_ENV = "test";

const EmailLog = require("../models/EmailLog");
const mailer = require("../utils/mailer");
const emails = require("../utils/playerEmails");

// Replace the database calls with a small in-memory table.
const rows = new Map();
EmailLog.create = async (d) => { if (rows.has(d._id)) { const e = new Error("dup"); e.code = 11000; throw e; } rows.set(d._id, { ...d, attempts: d.attempts || 0 }); return rows.get(d._id); };
const apply = (r, u) => { for (const [k, v] of Object.entries(u.$set || {})) r[k] = v; for (const k of Object.keys(u.$unset || {})) delete r[k]; for (const [k, v] of Object.entries(u.$inc || {})) r[k] = (r[k] || 0) + v; };
EmailLog.updateOne = async (q, u) => { const r = rows.get(q._id); if (!r) return { modifiedCount: 0 }; if (q.status && r.status !== q.status) return { modifiedCount: 0 }; apply(r, u); return { modifiedCount: 1 }; };
EmailLog.findByIdAndUpdate = async (id, u) => { const r = rows.get(id); if (r) apply(r, u); return r; };
EmailLog.find = (q) => ({ limit: async () => [...rows.values()].filter((r) => r.status === q.status && r.nextAttemptAt && r.nextAttemptAt <= q.nextAttemptAt.$lte).map((r) => ({ ...r })) });
const reset = () => { rows.clear(); mailer.mockMailbox().length = 0; mailer.mockFailures.next = 0; };

const ENV = { NODE_ENV: "test", EMAIL_PROVIDER: "mock", EMAIL_FROM_ADDRESS: "no-reply@example.com", EMAIL_FROM_NAME: "FindYourTurf" };
const booking = { _id: "64b000000000000000a1b2c3", bookingDate: new Date("2026-12-20T00:00:00Z"), startTime: "18:00", endTime: "19:00", totalAmount: 1200, status: "Confirmed" };

test("with no provider nothing is sent, and it says why", async () => {
    reset();
    const out = await emails.deliver({ key: "k1", template: "welcome", to: "a@example.com", data: { name: "A" } }, { env: {} });
    assert.deepEqual(out, { sent: false, reason: "not_configured" });
    assert.equal(rows.size, 0);
    assert.equal(mailer.mailAvailable({ EMAIL_PROVIDER: "resend", EMAIL_FROM_ADDRESS: "a@example.com" }), false); // key missing
    assert.equal(mailer.mailAvailable({ EMAIL_PROVIDER: "mock", NODE_ENV: "production", EMAIL_FROM_ADDRESS: "a@example.com" }), false); // mock never in production
    assert.equal(mailer.mailAvailable({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k", EMAIL_FROM_ADDRESS: "bad" }), false);
});

test("a message goes out with the configured sender and a masked log row", async () => {
    reset();
    const out = await emails.deliver({ key: "welcome:1", template: "welcome", to: "pat@example.com", data: { name: "Pat" } }, { env: ENV });
    assert.equal(out.sent, true);
    const [m] = mailer.mockMailbox();
    assert.equal(m.to, "pat@example.com");
    assert.match(m.subject, /Welcome/);
    const log = rows.get("welcome:1");
    assert.equal(log.status, "sent"); assert.equal(log.toMasked, "p***@example.com");
    assert.ok(!JSON.stringify(log).includes("pat@example.com"));
});

test("the same event never sends twice (retried webhook, double click)", async () => {
    reset();
    const a = await emails.deliver({ key: "booking_confirmed:1", template: "welcome", to: "pat@example.com", data: { name: "Pat" } }, { env: ENV });
    const b = await emails.deliver({ key: "booking_confirmed:1", template: "welcome", to: "pat@example.com", data: { name: "Pat" } }, { env: ENV });
    assert.equal(a.sent, true); assert.deepEqual(b, { sent: false, reason: "duplicate" });
    assert.equal(mailer.mockMailbox().length, 1);
});

test("a temporary failure is kept for a retry, the retry sends exactly once, and a permanent failure is given up", async () => {
    reset();
    mailer.mockFailures.next = 1; mailer.mockFailures.retryable = true;
    const first = await emails.deliver({ key: "w:2", template: "welcome", to: "pat@example.com", data: { name: "Pat" }, ref: { visitor: "x" } }, { env: ENV });
    assert.equal(first.sent, false);
    assert.equal(rows.get("w:2").status, "failed"); assert.ok(rows.get("w:2").nextAttemptAt > new Date());
    assert.equal(mailer.mockMailbox().length, 0);
    // not due yet -> nothing happens
    assert.equal(await emails.retryDue({ env: ENV }), 0);
    // due: it is sent once, and a second sweep sends nothing more
    const Visitor = require("../models/Visitor");
    Visitor.findById = async () => ({ _id: "x", email: "pat@example.com", name: "Pat" });
    rows.get("w:2").nextAttemptAt = new Date(Date.now() - 1000);
    assert.equal(await emails.retryDue({ env: ENV }), 1);
    assert.equal(await emails.retryDue({ env: ENV }), 0);
    assert.equal(mailer.mockMailbox().length, 1);
    assert.equal(rows.get("w:2").status, "sent");
    // permanent failure
    mailer.mockFailures.next = 1; mailer.mockFailures.retryable = false;
    await emails.deliver({ key: "w:3", template: "welcome", to: "pat@example.com", data: { name: "Pat" } }, { env: ENV });
    assert.equal(rows.get("w:3").status, "gave_up");
    assert.equal(rows.get("w:3").nextAttemptAt, undefined);
});

test("bad or missing addresses and header-injection attempts are refused before sending", async () => {
    reset();
    for (const bad of ["", "nope", "a@b", "a b@example.com", "x@example.com\r\nBcc: evil@example.com"]) {
        const out = await emails.deliver({ key: `bad:${bad.length}`, template: "welcome", to: bad, data: { name: "P" } }, { env: ENV });
        assert.equal(out.sent, false);
    }
    await assert.rejects(() => mailer.sendEmail({ to: "a@example.com", subject: "hi\r\nBcc: x@y.z", html: "", text: "" }, { env: ENV }), (e) => e.code === "bad_address");
    assert.equal(mailer.mockMailbox().length, 0);
});

test("templates escape everything they print and never contain a script", () => {
    const evil = '<script>alert("x")</script>&"\'';
    const { html, text, subject } = emails.TEMPLATES.welcome({ name: evil });
    assert.ok(!html.includes("<script>")); assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(!/[\r\n]/.test(subject));
    assert.match(html, /viewport/); assert.match(text, /Welcome/);
    const t = emails.TEMPLATES.booking_confirmed({ booking, turfName: evil });
    assert.ok(!t.html.includes("<script>"));
    for (const name of Object.keys(emails.TEMPLATES)) {
        const m = emails.TEMPLATES[name]({ booking, turfName: "Turf", name: "Pat", amount: 500, link: "https://admin.example.com/reset-password#token=abc", minutes: 30 });
        assert.ok(m.subject && m.html && m.text, name);
        assert.ok(!/[\r\n]/.test(m.subject), name);
    }
});

test("the log row for a reset or booking e-mail holds no body, code or link", async () => {
    reset();
    await emails.sendAdminResetEmail({ adminId: "a1", to: "boss@example.com", link: "https://admin.example.com/reset-password#token=SECRETTOKEN", minutes: 30, token: "SECRETTOKEN12345" }, { env: ENV });
    const dump = JSON.stringify([...rows.values()]);
    assert.ok(!dump.includes("SECRETTOKEN"));
    assert.ok(!dump.includes("boss@example.com"));
    assert.ok(mailer.mockMailbox()[0].text.includes("SECRETTOKEN")); // the person does get the link
});

test("HTTP providers: right endpoint and auth header; 5xx and 429 are retryable, other 4xx are not; network errors leak nothing", async () => {
    const calls = [];
    const reply = (status, body = {}) => async (url, init) => { calls.push({ url, init }); return { ok: status < 300, status, json: async () => body }; };
    const rcfg = { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "key-1", EMAIL_FROM_ADDRESS: "no-reply@example.com", EMAIL_FROM_NAME: 'Find "Turf"\r\n' };
    const out = await mailer.sendEmail({ to: "a@example.com", subject: "S", html: "<p>h</p>", text: "t" }, { env: rcfg, fetchImpl: reply(200, { id: "m1" }) });
    assert.equal(out.id, "m1"); assert.equal(calls[0].url, "https://api.resend.com/emails"); assert.equal(calls[0].init.headers.Authorization, "Bearer key-1");
    assert.ok(!/[\r\n]/.test(JSON.parse(calls[0].init.body).from));
    const bcfg = { EMAIL_PROVIDER: "brevo", BREVO_API_KEY: "key-2", EMAIL_FROM_ADDRESS: "no-reply@example.com" };
    await mailer.sendEmail({ to: "a@example.com", subject: "S", html: "h", text: "t" }, { env: bcfg, fetchImpl: reply(201, { messageId: "b1" }) });
    assert.equal(calls[1].url, "https://api.brevo.com/v3/smtp/email"); assert.equal(calls[1].init.headers["api-key"], "key-2");
    for (const [status, retry] of [[429, true], [503, true], [401, false], [422, false]]) {
        await assert.rejects(() => mailer.sendEmail({ to: "a@example.com", subject: "S", html: "h", text: "t" }, { env: rcfg, fetchImpl: reply(status) }), (e) => e.retryable === retry);
    }
    await assert.rejects(() => mailer.sendEmail({ to: "a@example.com", subject: "S", html: "h", text: "t" }, { env: rcfg, fetchImpl: async () => { throw new Error("key-1 leaked here"); } }), (e) => e.retryable === true && !/key-1/.test(e.message));
});
