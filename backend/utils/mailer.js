"use strict";

// One place that sends an e-mail. Callers use sendEmail(); which company delivers it is configuration. Nothing is invented:
// with no provider configured, sending FAILS with MailError("not_configured"). The "mock" provider is for automated tests only
// (mockAllowed) and keeps messages in memory.
//
//   EMAIL_PROVIDER        resend | brevo | mock (tests only)
//   EMAIL_FROM_ADDRESS    the address mail is sent from (must be allowed by the provider: a verified domain/sender)
//   EMAIL_FROM_NAME       display name (default "FindYourTurf")
//   EMAIL_REPLY_TO        optional
//   RESEND_API_KEY        for resend       BREVO_API_KEY   for brevo
//
// Every address and subject is checked for line breaks (header injection). No message body, code or link is ever logged.

class MailError extends Error {
    constructor(code, message, retryable = false) {
        super(message);
        this.name = "MailError";
        this.code = code; // not_configured | bad_address | rejected | unavailable
        this.retryable = retryable;
    }
}

const mockAllowed = (env = process.env) => (env.NODE_ENV === "test" || env.FYT_TEST_MODE === "1") && env.NODE_ENV !== "production" && !env.RENDER;
const EMAIL_RE = /^[^\s@<>(),;:"\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const validAddress = (v) => typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v.trim());
const noBreaks = (v) => !/[\r\n\u2028\u2029]/.test(String(v));

function mailConfig(env = process.env) {
    const provider = String(env.EMAIL_PROVIDER || "").trim().toLowerCase();
    const from = String(env.EMAIL_FROM_ADDRESS || "").trim();
    const name = String(env.EMAIL_FROM_NAME || "FindYourTurf").trim().replace(/[\r\n"<>]/g, "").slice(0, 80) || "FindYourTurf";
    const replyTo = validAddress(env.EMAIL_REPLY_TO) ? String(env.EMAIL_REPLY_TO).trim() : "";
    const base = { fromName: name, fromAddress: from, replyTo };
    if (!provider) return { enabled: false, provider: "", reason: "not_configured" };
    if (!validAddress(from)) return { enabled: false, provider: "", reason: "from_address_missing" };
    if (provider === "mock") return mockAllowed(env) ? { enabled: true, provider, ...base } : { enabled: false, provider: "", reason: "mock_not_allowed" };
    if (provider === "resend") return env.RESEND_API_KEY ? { enabled: true, provider, apiKey: env.RESEND_API_KEY, ...base } : { enabled: false, provider: "", reason: "resend_incomplete" };
    if (provider === "brevo") return env.BREVO_API_KEY ? { enabled: true, provider, apiKey: env.BREVO_API_KEY, ...base } : { enabled: false, provider: "", reason: "brevo_incomplete" };
    return { enabled: false, provider: "", reason: "unknown_provider" };
}

const mailAvailable = (env = process.env) => mailConfig(env).enabled;

const outbox = []; // mock provider only
const mockMailbox = () => outbox;
// Test hook: make the next N sends fail, to prove retries and duplicate protection.
const mockFailures = { next: 0, retryable: true };

// -> { provider, id } or throws MailError
async function sendEmail({ to, subject, html, text }, { env = process.env, fetchImpl = fetch } = {}) {
    const cfg = mailConfig(env);
    if (!cfg.enabled) throw new MailError("not_configured", "No e-mail provider is configured.");
    if (!validAddress(to) || !noBreaks(to)) throw new MailError("bad_address", "The recipient address is not valid.");
    if (!noBreaks(subject) || String(subject).length > 200) throw new MailError("bad_address", "The subject is not valid.");
    const recipient = String(to).trim();

    if (cfg.provider === "mock") {
        if (mockFailures.next > 0) { mockFailures.next -= 1; throw new MailError("unavailable", "mock failure", mockFailures.retryable); }
        outbox.push({ to: recipient, subject, html, text, at: Date.now() });
        if (outbox.length > 200) outbox.shift();
        return { provider: "mock", id: `mock-${outbox.length}` };
    }

    const sender = `${cfg.fromName} <${cfg.fromAddress}>`;
    try {
        let res;
        if (cfg.provider === "resend") {
            res = await fetchImpl("https://api.resend.com/emails", {
                method: "POST",
                headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
                body: JSON.stringify({ from: sender, to: [recipient], subject, html, text, ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {}) }),
                signal: AbortSignal.timeout(12000)
            });
        } else {
            res = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
                method: "POST",
                headers: { "api-key": cfg.apiKey, "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ sender: { name: cfg.fromName, email: cfg.fromAddress }, to: [{ email: recipient }], subject, htmlContent: html, textContent: text, ...(cfg.replyTo ? { replyTo: { email: cfg.replyTo } } : {}) }),
                signal: AbortSignal.timeout(12000)
            });
        }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
            // 429 and 5xx are worth trying again later; other 4xx (bad key, unverified sender, bad address) are not.
            const retryable = res.status === 429 || res.status >= 500;
            throw new MailError(retryable ? "unavailable" : "rejected", `${cfg.provider} answered ${res.status}`, retryable);
        }
        return { provider: cfg.provider, id: String(body.id || body.messageId || "") };
    } catch (error) {
        if (error instanceof MailError) throw error;
        throw new MailError("unavailable", "The e-mail provider could not be reached.", true);
    }
}

const maskEmail = (e) => {
    const [u = "", d = ""] = String(e).split("@");
    return `${u.slice(0, 1)}***@${d}`;
};

module.exports = { MailError, mailConfig, mailAvailable, sendEmail, mockMailbox, mockFailures, mockAllowed, validAddress, maskEmail };
