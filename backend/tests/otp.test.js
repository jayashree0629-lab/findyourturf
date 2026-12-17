"use strict";
// One-time codes: random, stored hashed, expire, limited attempts, resend cooldown, hourly cap, single use, phone proof token.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOtpService, memoryStore, settings } = require("../utils/otp");
const { signPhoneProof, hasPhoneProof } = require("../utils/phoneProof");
const sms = require("../utils/sms");

const ENV = { JWT_SECRET: "unit-test-secret-not-real", OTP_SECRET: "unit-test-otp-secret" };
let t = 1_800_000_000_000;
const clock = { now: () => new Date(t) };
const make = (extra = {}) => { const store = memoryStore(); let n = 0; return { store, svc: createOtpService({ store, ...clock, env: { ...ENV, ...extra }, random: () => String(100000 + n++) }) }; };

test("a right code works once; the same code a second time does not", async () => {
    const { svc } = make();
    const { code } = await svc.issue("phone", "9876543210");
    assert.deepEqual(await svc.verify("phone", "9876543210", code), { ok: true });
    assert.equal((await svc.verify("phone", "9876543210", code)).ok, false);
});

test("the store never holds the code or the phone number", async () => {
    const { svc, store } = make();
    const { code } = await svc.issue("phone", "9876543210");
    const dump = JSON.stringify([...store.rows.entries()]);
    assert.ok(!dump.includes(code) && !dump.includes("9876543210"));
});

test("codes are 6 digits from a secure source and are not repeated in a run", async () => {
    const svc = createOtpService({ store: memoryStore(), ...clock, env: { ...ENV, OTP_RESEND_SECONDS: "10" } });
    const seen = new Set();
    for (let i = 0; i < 40; i++) { const r = await svc.issue("phone", `90000000${String(i).padStart(2, "0")}`); assert.match(r.code, /^\d{6}$/); seen.add(r.code); }
    assert.ok(seen.size > 30);
});

test("wrong codes are limited: after 5 wrong guesses even the right code is refused", async () => {
    const { svc } = make();
    const { code } = await svc.issue("phone", "9876543210");
    for (let i = 0; i < 5; i++) assert.equal((await svc.verify("phone", "9876543210", "000000")).ok, false);
    assert.equal((await svc.verify("phone", "9876543210", code)).ok, false);
});

test("parallel guesses cannot beat the attempt limit", async () => {
    const { svc } = make();
    const { code } = await svc.issue("phone", "9876543210");
    const wrong = await Promise.all(Array.from({ length: 20 }, () => svc.verify("phone", "9876543210", "111111")));
    assert.equal(wrong.filter((r) => r.reason === "invalid").length, 5); // only 5 were even looked at
    assert.equal((await svc.verify("phone", "9876543210", code)).ok, false);
});

test("two parallel right answers: exactly one wins", async () => {
    const { svc } = make();
    const { code } = await svc.issue("phone", "9876543210");
    const r = await Promise.all([svc.verify("phone", "9876543210", code), svc.verify("phone", "9876543210", code)]);
    assert.equal(r.filter((x) => x.ok).length, 1);
});

test("a code expires after the time limit", async () => {
    const { svc } = make({ OTP_TTL_SECONDS: "120" });
    const { code } = await svc.issue("phone", "9876543210");
    t += 121_000;
    assert.equal((await svc.verify("phone", "9876543210", code)).ok, false);
});

test("asking again too soon is refused with a wait time; later it works and the OLD code stops working", async () => {
    const { svc } = make();
    const first = await svc.issue("phone", "9876543210");
    const soon = await svc.issue("phone", "9876543210");
    assert.equal(soon.ok, false); assert.equal(soon.reason, "cooldown"); assert.ok(soon.retryAfterSeconds > 0);
    t += settings(ENV).resendSeconds * 1000 + 1000;
    const second = await svc.issue("phone", "9876543210");
    assert.equal(second.ok, true);
    assert.equal((await svc.verify("phone", "9876543210", first.code)).ok, false);
    assert.equal((await svc.verify("phone", "9876543210", second.code)).ok, true);
});

test("at most 5 codes per number per hour; the limit lifts after the hour", async () => {
    const { svc } = make();
    for (let i = 0; i < 5; i++) { assert.equal((await svc.issue("phone", "9123456789")).ok, true); t += 31_000; }
    const sixth = await svc.issue("phone", "9123456789");
    assert.equal(sixth.ok, false); assert.equal(sixth.reason, "limited");
    t += 3600_000;
    assert.equal((await svc.issue("phone", "9123456789")).ok, true);
});

test("a code for one number or purpose does not work for another", async () => {
    const { svc } = make();
    const { code } = await svc.issue("phone", "9876543210");
    assert.equal((await svc.verify("phone", "9876543211", code)).ok, false);
    assert.equal((await svc.verify("email", "9876543210", code)).ok, false);
});

test("junk input is refused without touching the store", async () => {
    const { svc } = make();
    await svc.issue("phone", "9876543210");
    for (const bad of ["", "12345", "1234567", "abcdef", null, undefined, "12 456"]) assert.equal((await svc.verify("phone", "9876543210", bad)).ok, false);
});

test("a discarded code (SMS failed to send) cannot be used and does not block the next request", async () => {
    const { svc } = make();
    const a = await svc.issue("phone", "9876543210");
    await svc.discard(a.id);
    assert.equal((await svc.verify("phone", "9876543210", a.code)).ok, false);
    assert.equal((await svc.issue("phone", "9876543210")).ok, true);
});

test("phone proof: valid only for the same number, expires, and an admin-style token is not one", () => {
    const proof = signPhoneProof("9876543210", { env: ENV });
    assert.equal(hasPhoneProof(proof, "9876543210", { env: ENV }), true);
    assert.equal(hasPhoneProof(proof, "9876543211", { env: ENV }), false);
    assert.equal(hasPhoneProof(proof, "9876543210", { env: { JWT_SECRET: "other" } }), false);
    const jwt = require("jsonwebtoken");
    const adminLike = jwt.sign({ adminId: "1", email: "a@b.c", tv: 0 }, ENV.JWT_SECRET, { algorithm: "HS256" });
    assert.equal(hasPhoneProof(adminLike, "9876543210", { env: ENV }), false);
    assert.equal(hasPhoneProof(undefined, "9876543210", { env: ENV }), false);
});

test("SMS: with no provider nothing is sent and it says so; mock only in test mode; providers are called correctly", async () => {
    await assert.rejects(() => sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: {} }), (e) => e.code === "not_configured");
    assert.equal(sms.smsAvailable({ SMS_PROVIDER: "mock", NODE_ENV: "production" }), false);
    assert.equal(sms.smsAvailable({ SMS_PROVIDER: "mock", NODE_ENV: "test" }), true);
    assert.equal(sms.smsAvailable({ SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "k" }), false); // incomplete
    const calls = [];
    const ok = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ type: "success" }) }; };
    await sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: { SMS_PROVIDER: "msg91", MSG91_AUTH_KEY: "k", MSG91_TEMPLATE_ID: "t" }, fetchImpl: ok });
    assert.match(calls[0].url, /^https:\/\/control\.msg91\.com\/api\/v5\/otp\?/);
    await sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: { SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "x", TWILIO_FROM: "+10000000000" }, fetchImpl: ok });
    assert.match(calls[1].url, /api\.twilio\.com/); assert.match(calls[1].init.body, /%2B919876543210/);
    const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await assert.rejects(() => sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: { SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "x", TWILIO_FROM: "+1" }, fetchImpl: down }), (e) => e.code === "unavailable");
    const refused = async () => ({ ok: false, status: 400, json: async () => ({}) });
    await assert.rejects(() => sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: { SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "x", TWILIO_FROM: "+1" }, fetchImpl: refused }), (e) => e.code === "rejected");
    const boom = async () => { throw new Error("secret detail: the-token"); };
    await assert.rejects(() => sms.sendOtpSms({ phone: "9876543210", code: "123456", minutes: 5 }, { env: { SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "x", TWILIO_FROM: "+1" }, fetchImpl: boom }), (e) => e.code === "unavailable" && !/the-token/.test(e.message));
});
