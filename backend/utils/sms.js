"use strict";

// One place that sends a text message. The rest of the server only calls sendOtpSms(); which company delivers it is
// configuration. Nothing is invented: with no provider configured, sending FAILS (SmsError "not_configured") and the caller
// says so. The "mock" provider exists for automated tests only (see mockAllowed) and keeps its messages in memory.
//
//   SMS_PROVIDER            msg91 | twilio | mock (tests only)
//   MSG91_AUTH_KEY, MSG91_TEMPLATE_ID                         (MSG91 "OTP" template, with the ##OTP## variable)
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM (a number) or TWILIO_MESSAGING_SERVICE_SID
//
// Neither the phone number nor the code is ever logged here.

class SmsError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "SmsError";
        this.code = code; // not_configured | rejected | unavailable
    }
}

function mockAllowed(env = process.env) {
    return (env.NODE_ENV === "test" || env.FYT_TEST_MODE === "1") && env.NODE_ENV !== "production" && !env.RENDER;
}

function smsConfig(env = process.env) {
    const provider = String(env.SMS_PROVIDER || "").trim().toLowerCase();
    if (provider === "mock") return mockAllowed(env) ? { enabled: true, provider: "mock" } : { enabled: false, provider: "", reason: "mock_not_allowed" };
    if (provider === "msg91") {
        return env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID
            ? { enabled: true, provider, authKey: env.MSG91_AUTH_KEY, templateId: env.MSG91_TEMPLATE_ID }
            : { enabled: false, provider: "", reason: "msg91_incomplete" };
    }
    if (provider === "twilio") {
        return env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID)
            ? { enabled: true, provider, sid: env.TWILIO_ACCOUNT_SID, token: env.TWILIO_AUTH_TOKEN, from: env.TWILIO_FROM || "", service: env.TWILIO_MESSAGING_SERVICE_SID || "" }
            : { enabled: false, provider: "", reason: "twilio_incomplete" };
    }
    return { enabled: false, provider: "", reason: provider ? "unknown_provider" : "not_configured" };
}

const smsAvailable = (env = process.env) => smsConfig(env).enabled;

const outbox = []; // mock provider only
const mockOutbox = () => outbox;

const e164 = (phone) => `+91${String(phone).replace(/\D/g, "").slice(-10)}`; // players are Indian 10-digit numbers (utils/phone.js)

// phone: the normalised 10-digit number. Resolves { provider } when the provider accepted the message; otherwise throws SmsError.
async function sendOtpSms({ phone, code, minutes }, { env = process.env, fetchImpl = fetch } = {}) {
    const cfg = smsConfig(env);
    if (!cfg.enabled) throw new SmsError("not_configured", "No SMS provider is configured.");

    if (cfg.provider === "mock") {
        outbox.push({ to: String(phone), code: String(code), at: Date.now() });
        if (outbox.length > 200) outbox.shift();
        return { provider: "mock" };
    }

    try {
        let res;
        if (cfg.provider === "msg91") {
            const q = new URLSearchParams({ template_id: cfg.templateId, mobile: `91${String(phone).slice(-10)}`, authkey: cfg.authKey, otp: String(code), otp_expiry: String(minutes) });
            res = await fetchImpl(`https://control.msg91.com/api/v5/otp?${q.toString()}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: "{}",
                signal: AbortSignal.timeout(10000)
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || String(body.type || "").toLowerCase() !== "success") throw new SmsError(res.status >= 500 ? "unavailable" : "rejected", "MSG91 did not accept the message.");
        } else {
            const form = new URLSearchParams({ To: e164(phone), Body: `Your FindYourTurf verification code is ${code}. It expires in ${minutes} minutes. Do not share it with anyone.` });
            if (cfg.service) form.set("MessagingServiceSid", cfg.service);
            else form.set("From", cfg.from);
            res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.sid)}/Messages.json`, {
                method: "POST",
                headers: { Authorization: `Basic ${Buffer.from(`${cfg.sid}:${cfg.token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
                body: form.toString(),
                signal: AbortSignal.timeout(10000)
            });
            if (!res.ok) throw new SmsError(res.status >= 500 ? "unavailable" : "rejected", "Twilio did not accept the message.");
        }
        return { provider: cfg.provider };
    } catch (error) {
        if (error instanceof SmsError) throw error;
        throw new SmsError("unavailable", "The SMS provider could not be reached.");
    }
}

module.exports = { SmsError, smsConfig, smsAvailable, sendOtpSms, mockOutbox, mockAllowed, e164 };
