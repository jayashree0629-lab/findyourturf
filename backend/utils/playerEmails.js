"use strict";

// Transactional e-mails to players (and the admin password-reset e-mail). Rules:
//   * one e-mail per EVENT: the event key ("booking_confirmed:<booking id>") is the _id of an EmailLog row; creating the row is
//     the lock, so a repeated webhook, retry or double click cannot send twice;
//   * a failure never breaks the booking or payment that caused it (callers use send*() which never throw);
//   * a failed send is retried by retryDue() (called on a timer from server.js) with growing delays, then given up;
//   * nothing secret is written to the log: no body, no code, no reset link, no card or bank detail. Only the masked address.
// With no e-mail provider configured nothing is sent and nothing is recorded: the feature is simply off (see utils/mailer.js).

const EmailLog = require("../models/EmailLog");
const { sendEmail, mailAvailable, maskEmail, validAddress, MailError } = require("./mailer");

const BRAND = "FindYourTurf";
const MAX_ATTEMPTS = 5;
const RETRY_MINUTES = [2, 10, 30, 120, 360];

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;
const ref = (b) => `FYT-${String(b._id).slice(-6).toUpperCase()}`;
const whenText = (b) => {
    const d = new Date(b.bookingDate).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return b.endTime && b.endTime !== b.startTime ? `${d}, ${b.startTime} – ${b.endTime}` : `${d}, ${b.startTime}`;
};

// One simple, responsive, table-free-of-scripts layout. Every value that reaches it is escaped.
function layout({ title, intro, rows = [], note = "", button = null }) {
    const rowHtml = rows.map(([k, v]) => `<tr><td style="padding:6px 0;color:#667085;font-size:14px;width:38%;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;color:#101828;font-size:14px;font-weight:600">${esc(v)}</td></tr>`).join("");
    const btn = button ? `<p style="margin:22px 0 4px"><a href="${esc(button.url)}" style="background:#12A05C;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">${esc(button.label)}</a></p>` : "";
    const html =
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>` +
        `<body style="margin:0;background:#f2f4f7;font-family:Segoe UI,Arial,sans-serif"><div style="max-width:560px;margin:0 auto;padding:20px 12px">` +
        `<div style="background:#ffffff;border-radius:12px;padding:24px 22px;border:1px solid #eaecf0">` +
        `<div style="font-size:18px;font-weight:700;color:#12A05C;margin-bottom:14px">${BRAND}</div>` +
        `<h1 style="font-size:20px;line-height:1.3;color:#101828;margin:0 0 10px">${esc(title)}</h1>` +
        `<p style="font-size:15px;line-height:1.5;color:#344054;margin:0 0 14px">${esc(intro)}</p>` +
        (rowHtml ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #eaecf0;border-bottom:1px solid #eaecf0;margin:8px 0">${rowHtml}</table>` : "") +
        btn +
        (note ? `<p style="font-size:13px;line-height:1.5;color:#667085;margin:16px 0 0">${esc(note)}</p>` : "") +
        `</div><p style="font-size:12px;color:#98a2b3;text-align:center;margin:14px 0 0">You received this because of an action on ${BRAND}. Please do not reply with payment details.</p>` +
        `</div></body></html>`;
    const text = [title, "", intro, "", ...rows.map(([k, v]) => `${k}: ${v}`), button ? `\n${button.label}: ${button.url}` : "", note ? `\n${note}` : ""].join("\n").replace(/\n{3,}/g, "\n\n");
    return { html, text };
}

const TEMPLATES = {
    welcome: ({ name }) => ({ subject: `Welcome to ${BRAND}`, ...layout({ title: `Welcome, ${name || "player"}!`, intro: "Your account is ready. You can now book turfs, split payments with your team and follow live scores.", note: "If you did not create this account, you can ignore this e-mail." }) }),
    booking_created: ({ booking, turfName }) => ({
        subject: `Booking received · ${ref(booking)}`,
        ...layout({
            title: "We have received your booking",
            intro: booking.status === "Confirmed" ? "Your slot is confirmed." : "Your slot is held for you. It is confirmed once payment is complete.",
            rows: [["Turf", turfName], ["When", whenText(booking)], ["Amount", rupees(booking.totalAmount)], ["Reference", ref(booking)]]
        })
    }),
    booking_confirmed: ({ booking, turfName }) => ({
        subject: `Booking confirmed · ${ref(booking)}`,
        ...layout({ title: "Your booking is confirmed", intro: "Payment is complete and your slot is booked.", rows: [["Turf", turfName], ["When", whenText(booking)], ["Total", rupees(booking.totalAmount)], ["Reference", ref(booking)]], note: "Show this reference at the venue." })
    }),
    payment_received: ({ booking, turfName, amount }) => ({
        subject: `Payment received · ${ref(booking)}`,
        ...layout({ title: "Payment received", intro: `We received ${rupees(amount)} for your booking.`, rows: [["Turf", turfName], ["When", whenText(booking)], ["Reference", ref(booking)]] })
    }),
    payment_failed: ({ booking, turfName }) => ({
        subject: `Payment did not go through · ${ref(booking)}`,
        ...layout({ title: "Your payment did not go through", intro: "No money was taken for this attempt, or it will be returned by your bank. You can try again while your slot is held.", rows: [["Turf", turfName], ["When", whenText(booking)], ["Reference", ref(booking)]] })
    }),
    booking_cancelled: ({ booking, turfName, reason }) => ({
        subject: `Booking cancelled · ${ref(booking)}`,
        ...layout({ title: "Your booking was cancelled", intro: reason === "PaymentHoldExpired" ? "The payment window ended, so the slot was released." : "This booking has been cancelled and the slot is free again.", rows: [["Turf", turfName], ["When", whenText(booking)], ["Reference", ref(booking)]], note: "If you paid online, any refund is returned to the original payment method. Contact us if you need help." })
    }),
    refund_processed: ({ booking, turfName, amount }) => ({
        subject: `Refund processed · ${ref(booking)}`,
        ...layout({ title: "Your refund was processed", intro: `${rupees(amount)} has been sent back to your original payment method. Banks usually take 5–7 working days to show it.`, rows: [["Turf", turfName], ["Reference", ref(booking)]] })
    }),
    admin_password_reset: ({ link, minutes }) => ({
        subject: `Reset your ${BRAND} admin password`,
        ...layout({ title: "Reset your password", intro: `Use the button to choose a new password. The link works once and expires in ${minutes} minutes.`, button: { label: "Choose a new password", url: link }, note: "If you did not ask for this, ignore this e-mail: your password has not changed." })
    })
};

// -> { sent: true } | { sent: false, reason }. NEVER throws.
async function deliver({ key, template, to, data, ref: refData }, { env = process.env } = {}) {
    try {
        if (!mailAvailable(env)) return { sent: false, reason: "not_configured" };
        if (!validAddress(to)) return { sent: false, reason: "no_address" };
        if (!TEMPLATES[template]) return { sent: false, reason: "unknown_template" };
        try {
            await EmailLog.create({ _id: key, template, toMasked: maskEmail(to), status: "sending", attempts: 0, ref: refData });
        } catch (error) {
            if (error && error.code === 11000) return { sent: false, reason: "duplicate" }; // this event already has its e-mail
            throw error;
        }
        return await attempt(key, to, template, data, env);
    } catch (error) {
        console.error("E-mail step failed:", error && error.name);
        return { sent: false, reason: "error" };
    }
}

async function attempt(key, to, template, data, env) {
    const msg = TEMPLATES[template](data);
    try {
        const out = await sendEmail({ to, subject: msg.subject, html: msg.html, text: msg.text }, { env });
        await EmailLog.updateOne({ _id: key }, { $set: { status: "sent", sentAt: new Date(), provider: out.provider, lastError: "" }, $inc: { attempts: 1 }, $unset: { nextAttemptAt: 1 } });
        return { sent: true };
    } catch (error) {
        const code = error instanceof MailError ? error.code : "error";
        const log = await EmailLog.findByIdAndUpdate(key, { $inc: { attempts: 1 }, $set: { lastError: code } }, { returnDocument: "after" });
        const attempts = log ? log.attempts : MAX_ATTEMPTS;
        const retry = error instanceof MailError && error.retryable && attempts < MAX_ATTEMPTS;
        await EmailLog.updateOne({ _id: key }, retry
            ? { $set: { status: "failed", nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[Math.min(attempts - 1, RETRY_MINUTES.length - 1)] * 60000) } }
            : { $set: { status: "gave_up" }, $unset: { nextAttemptAt: 1 } });
        return { sent: false, reason: code };
    }
}

// ---- booking and payment events (each loads fresh data, so retries and webhooks are safe) ----
async function bookingContext(bookingId) {
    const Booking = require("../models/Booking");
    const Turf = require("../models/Turf");
    const booking = await Booking.findById(bookingId);
    if (!booking || !validAddress(booking.contactEmail)) return null;
    const turf = booking.turf ? await Turf.findById(booking.turf).select("name") : null;
    return { booking, turfName: turf ? turf.name : "your turf" };
}

async function sendBookingEmail(event, bookingId, extra = {}, opts = {}) {
    try {
        if (!mailAvailable(opts.env || process.env)) return { sent: false, reason: "not_configured" };
        const ctx = await bookingContext(bookingId);
        if (!ctx) return { sent: false, reason: "no_address" };
        const suffix = extra.eventId ? `:${extra.eventId}` : "";
        return await deliver({ key: `${event}:${bookingId}${suffix}`, template: event, to: ctx.booking.contactEmail, data: { ...ctx, ...extra }, ref: { booking: String(bookingId), ...(extra.amount != null ? { amount: extra.amount } : {}), ...(extra.reason ? { reason: extra.reason } : {}) } }, opts);
    } catch (error) {
        console.error("Booking e-mail failed:", error && error.name);
        return { sent: false, reason: "error" };
    }
}

const sendWelcomeEmail = (visitor, opts) => visitor && visitor.email
    ? deliver({ key: `welcome:${visitor._id}`, template: "welcome", to: visitor.email, data: { name: visitor.name }, ref: { visitor: String(visitor._id) } }, opts)
    : Promise.resolve({ sent: false, reason: "no_address" });

// Admin password reset: the link is built here and never stored or logged; the log row keeps only ids.
const sendAdminResetEmail = ({ adminId, to, link, minutes, token }, opts) =>
    deliver({ key: `admin_password_reset:${adminId}:${require("crypto").createHash("sha256").update(String(token)).digest("hex").slice(0, 16)}`, template: "admin_password_reset", to, data: { link, minutes }, ref: undefined }, opts);

// Called on a timer: sends again what failed temporarily. Resets nothing that was sent.
async function retryDue({ now = new Date(), limit = 20, env = process.env } = {}) {
    if (!mailAvailable(env)) return 0;
    const rows = await EmailLog.find({ status: "failed", nextAttemptAt: { $lte: now } }).limit(limit);
    let done = 0;
    for (const row of rows) {
        // Claim the row first so two servers do not retry it at once.
        const claimed = await EmailLog.updateOne({ _id: row._id, status: "failed", nextAttemptAt: row.nextAttemptAt }, { $set: { status: "sending" }, $unset: { nextAttemptAt: 1 } });
        if (claimed.modifiedCount !== 1) continue;
        const data = await rebuild(row);
        if (!data) { await EmailLog.updateOne({ _id: row._id }, { $set: { status: "gave_up", lastError: "no_data" } }); continue; }
        const out = await attempt(row._id, data.to, row.template, data.data, env);
        if (out.sent) done += 1;
    }
    return done;
}

async function rebuild(row) {
    if (!row.ref) return null; // admin reset links are never rebuilt: the person asks again
    if (row.ref.booking) {
        const ctx = await bookingContext(row.ref.booking);
        return ctx ? { to: ctx.booking.contactEmail, data: { ...ctx, amount: row.ref.amount, reason: row.ref.reason } } : null;
    }
    if (row.ref.visitor) {
        const Visitor = require("../models/Visitor");
        const v = await Visitor.findById(row.ref.visitor);
        return v && v.email ? { to: v.email, data: { name: v.name } } : null;
    }
    return null;
}

function startRetryTimer({ every = 60000 } = {}) {
    const t = setInterval(() => { retryDue().catch(() => {}); }, every);
    if (t.unref) t.unref();
    return t;
}

module.exports = { TEMPLATES, deliver, sendBookingEmail, sendWelcomeEmail, sendAdminResetEmail, retryDue, startRetryTimer, esc, MAX_ATTEMPTS };
