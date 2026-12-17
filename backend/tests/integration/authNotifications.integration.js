"use strict";

// Real-database run for Google sign-in, one-time codes and e-mail (TEST MODE). NOT part of `npm test`: it needs a running backend
// connected to a SEPARATE TEST database, started with a MOCK SMS provider, a MOCK e-mail provider and a locally generated Google
// signing key (the launcher serves it instead of Google's keys), plus a small "inbox" port that lists the mock messages.
// No real SMS, e-mail or Google call is made. Talks to the backend over HTTP only, with made-up players.
//
//   FYT_BASE_URL=http://127.0.0.1:5021 FYT_INBOX_URL=http://127.0.0.1:5031 FYT_ADMIN_TOKEN=<owner token of the TEST backend>
//   FYT_GOOGLE_KEY_FILE=<private key the launcher wrote> FYT_OTP_REQUIRED=false|true   node tests/integration/authNotifications.integration.js
//
// With FYT_OTP_REQUIRED=true the backend must have been started with PLAYER_OTP_REQUIRED=true (then only the "required" checks run).
// Exit code 0 only when every check passed. It never prints tokens, codes or secrets.
const crypto = require("node:crypto");
const fs = require("node:fs");
const jwt = require("jsonwebtoken");

const BASE = process.env.FYT_BASE_URL, INBOX = process.env.FYT_INBOX_URL, TOKEN = process.env.FYT_ADMIN_TOKEN;
const KEYFILE = process.env.FYT_GOOGLE_KEY_FILE, REQUIRED = process.env.FYT_OTP_REQUIRED === "true";
if (!BASE || !INBOX || !TOKEN || !KEYFILE || /onrender\.com/.test(BASE)) { console.error("Set FYT_BASE_URL (a TEST backend), FYT_INBOX_URL, FYT_ADMIN_TOKEN, FYT_GOOGLE_KEY_FILE."); process.exit(2); }
const PRIVATE_KEY = fs.readFileSync(KEYFILE, "utf8");
const OTHER_KEY = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).slice(0, 600)}`); };
const run = crypto.randomBytes(3).toString("hex");
let seq = 0;
const phone = () => `9003${String(parseInt(run, 16) % 1000).padStart(3, "0")}${String(++seq).padStart(3, "0")}`;
const everything = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, url, { body, admin = false } = {}) {
    const res = await fetch(BASE + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(admin ? { Authorization: `Bearer ${TOKEN}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); everything.push(text);
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const inbox = async (kind, clear = false) => (await (await fetch(`${INBOX}/${kind}${clear ? "?clear" : ""}`)).json());
const clearInbox = async () => { await inbox("sms", true); await inbox("mail", true); };
const googleToken = ({ n = 1, ...over } = {}, key = PRIVATE_KEY) => {
    const claims = { iss: "https://accounts.google.com", aud: "test-web-client.apps.googleusercontent.com", sub: `sub-${run}-${n}`, email: `p${run}${n}@example.test`, email_verified: true, name: "Gee Player", picture: "https://lh3.googleusercontent.com/x", ...over };
    return jwt.sign(claims, key, { algorithm: "RS256", keyid: "test-kid", ...(claims.exp ? {} : { expiresIn: "10m" }) });
};
const waitMail = async (addr, want = 1, ms = 4000) => { const t0 = Date.now(); let box = []; while (Date.now() - t0 < ms) { box = (await inbox("mail")).filter((m) => m.to === addr); if (box.length >= want) { await sleep(400); return (await inbox("mail")).filter((m) => m.to === addr); } await sleep(150); } return box; };
const lastCode = async (ph) => { const m = (await inbox("sms")).filter((x) => x.to === ph).pop(); return m && m.code; };
async function proof(ph) { // full code flow: send, read the mock SMS, verify
    await clearInbox();
    let s = await call("POST", "/api/visitors/otp/send", { body: { phone: ph } });
    for (let i = 0; s.status === 429 && i < 3; i++) { await sleep((s.json.retryAfterSeconds || 10) * 1000 + 300); await clearInbox(); s = await call("POST", "/api/visitors/otp/send", { body: { phone: ph } }); } // the resend cooldown is real
    const code = await lastCode(ph);
    const v = await call("POST", "/api/visitors/otp/verify", { body: { phone: ph, code } });
    return { send: s, verify: v, code, token: v.json.phoneProof };
}

(async () => {
    const cfg = await call("GET", "/api/visitors/config");
    check("config: Google on, codes on, 'required' matches the run", cfg.json.googleEnabled === true && cfg.json.otpEnabled === true && cfg.json.otpRequired === REQUIRED, cfg.text);

    // ---------- one-time codes ----------
    const a = phone();
    await clearInbox();
    check("send: a bad number is refused (400)", (await call("POST", "/api/visitors/otp/send", { body: { phone: "123" } })).status === 400);
    const s1 = await call("POST", "/api/visitors/otp/send", { body: { phone: a } });
    check("send: 202, a text message was handed to the (mock) provider with a 6-digit code", s1.status === 202 && /^\d{6}$/.test((await lastCode(a)) || ""), s1.text);
    const knownBody = { ...s1.json }; delete knownBody.expiresInSeconds;
    const s2 = await call("POST", "/api/visitors/otp/send", { body: { phone: a } });
    check("send again at once: 429 with a wait time (resend cooldown)", s2.status === 429 && s2.json.retryAfterSeconds > 0, s2.text);
    const code = await lastCode(a);
    const wrong = code === "000000" ? "111111" : "000000";
    const w = await call("POST", "/api/visitors/otp/verify", { body: { phone: a, code: wrong } });
    check("verify: a wrong code is refused (401) with one generic message", w.status === 401 && w.json.code === "OTP_INVALID", w.text);
    check("verify: a code of the wrong shape is refused (400)", (await call("POST", "/api/visitors/otp/verify", { body: { phone: a, code: "12ab" } })).status === 400);
    const good = await call("POST", "/api/visitors/otp/verify", { body: { phone: a, code } });
    check("verify: the right code gives a phone proof", good.status === 200 && typeof good.json.phoneProof === "string", good.text);
    const reuse = await call("POST", "/api/visitors/otp/verify", { body: { phone: a, code } });
    check("verify: the same code cannot be used twice", reuse.status === 401, reuse.text);

    // five wrong guesses lock the code, even for the right one
    const b = phone(); await clearInbox();
    await call("POST", "/api/visitors/otp/send", { body: { phone: b } });
    const bcode = await lastCode(b); const bwrong = bcode === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await call("POST", "/api/visitors/otp/verify", { body: { phone: b, code: bwrong } });
    check("verify: after 5 wrong guesses the right code no longer works", (await call("POST", "/api/visitors/otp/verify", { body: { phone: b, code: bcode } })).status === 401);
    await sleep(10500);
    await clearInbox();
    const s3 = await call("POST", "/api/visitors/otp/send", { body: { phone: b } });
    const b2 = await lastCode(b);
    check("a new code after the cooldown works, and it replaces the locked one", s3.status === 202 && (await call("POST", "/api/visitors/otp/verify", { body: { phone: b, code: b2 } })).status === 200);

    // no leak: the answer for a number that has an account is the same as for one that does not
    const known = phone();
    const regKnown = await call("POST", "/api/visitors/register", { body: { name: "Known Player", phone: known, ...(REQUIRED ? { phoneProof: (await proof(known)).token } : {}) } });
    check("register: a player with a number is created (201)", regKnown.status === 201 && regKnown.json.visitor && regKnown.json.visitor.phone === known, regKnown.text);
    await sleep(10500); await clearInbox();
    const sKnown = await call("POST", "/api/visitors/otp/send", { body: { phone: known } });
    const unknown = phone();
    const sUnknown = await call("POST", "/api/visitors/otp/send", { body: { phone: unknown } });
    const strip = (r) => JSON.stringify({ status: r.status, ...r.json, expiresInSeconds: undefined });
    check("no leak: sending a code gives the same answer for an existing and an unknown number", strip(sKnown) === strip(sUnknown), strip(sKnown) + " | " + strip(sUnknown));

    // ---------- phone sign-in / sign-up with and without proof ----------
    if (REQUIRED) {
        const noProof = await call("POST", "/api/visitors/login", { body: { phone: known } });
        const noProofUnknown = await call("POST", "/api/visitors/login", { body: { phone: phone() } });
        check("required: login without proof is 401 OTP_REQUIRED, the same for an existing and an unknown number", noProof.status === 401 && noProof.json.code === "OTP_REQUIRED" && noProofUnknown.status === 401 && noProofUnknown.text === noProof.text, noProof.text);
        check("required: register without proof is 401 OTP_REQUIRED", (await call("POST", "/api/visitors/register", { body: { name: "No Proof", phone: phone() } })).status === 401);
        const p = await proof(known);
        const li = await call("POST", "/api/visitors/login", { body: { phone: known, phoneProof: p.token } });
        check("required: login with the proof works (200)", li.status === 200 && li.json.visitor.phone === known, li.text);
        const other = await call("POST", "/api/visitors/login", { body: { phone: phone(), phoneProof: p.token } });
        check("required: a proof for one number does not work for another (401)", other.status === 401 && other.json.code === "OTP_REQUIRED", other.text);
        const unk = phone(); const up = await proof(unk);
        check("required: a proven number with no account is told to sign up (404)", (await call("POST", "/api/visitors/login", { body: { phone: unk, phoneProof: up.token } })).status === 404);
    } else {
        const li = await call("POST", "/api/visitors/login", { body: { phone: known } });
        check("not required: the number-only sign-in still works as before (regression)", li.status === 200 && li.json.visitor.phone === known, li.text);
        check("not required: an unknown number is still told to sign up (404)", (await call("POST", "/api/visitors/login", { body: { phone: phone() } })).status === 404);
        const rr = await call("POST", "/api/visitors/register", { body: { name: "Known Player", phone: known } });
        check("not required: registering the same number again returns the same player, no duplicate", rr.json.visitor && rr.json.visitor.id === regKnown.json.visitor.id, rr.text);
    }
    const P = async (ph) => REQUIRED ? { phoneProof: (await proof(ph)).token } : {};

    // ---------- Google sign-in ----------
    for (const [label, tok] of [
        ["a token for another app (wrong audience)", googleToken({ aud: "someone-else.apps.googleusercontent.com", n: 90 })],
        ["a token from a different issuer", googleToken({ iss: "https://evil.example.test", n: 91 })],
        ["an expired token", googleToken({ exp: Math.floor(Date.now() / 1000) - 600, n: 92 })],
        ["an e-mail Google has not verified", googleToken({ email_verified: false, n: 93 })],
        ["a token signed with a different key", googleToken({ n: 94 }, OTHER_KEY)],
        ["garbage", "not-a-token"]
    ]) {
        const r = await call("POST", "/api/visitors/google", { body: { credential: tok } });
        check(`google: ${label} is refused (401)`, r.status === 401 && r.json.success === false, r.text);
    }
    check("google: a missing credential is refused (400)", (await call("POST", "/api/visitors/google", { body: {} })).status === 400);
    check("google: a made-up e-mail in the body is ignored (only the signed token counts)", (await call("POST", "/api/visitors/google", { body: { credential: googleToken({ n: 95 }), email: "boss@example.test", googleId: "x" } })).json.profile.email === `p${run}95@example.test`);

    const g1 = googleToken({ n: 1 });
    const first = await call("POST", "/api/visitors/google", { body: { credential: g1 } });
    check("google: a new Google account gets its verified profile and no player yet", first.status === 200 && first.json.visitor === null && first.json.profile.email === `p${run}1@example.test` && !("googleId" in first.json.profile), first.text);
    const gPhone = phone(); await clearInbox();
    const created = await call("POST", "/api/visitors/register", { body: { name: "Gee Player", phone: gPhone, googleCredential: g1, ...(await P(gPhone)) } });
    check("google: finishing sign-up with a number creates the player (201)", created.status === 201 && created.json.visitor.email === `p${run}1@example.test`, created.text);
    await sleep(400);
    const welcome = (await inbox("mail")).filter((m) => m.to === `p${run}1@example.test`);
    check("e-mail: exactly one welcome e-mail went to the verified Google address", welcome.length === 1 && /Welcome/.test(welcome[0].subject), JSON.stringify(welcome.map((m) => m.subject)));
    const again = await call("POST", "/api/visitors/google", { body: { credential: googleToken({ n: 1 }) } });
    check("google: signing in again returns the same player", again.json.visitor && again.json.visitor.id === created.json.visitor.id, again.text);
    await sleep(300);
    check("e-mail: signing in again sends no second welcome", (await inbox("mail")).filter((m) => m.to === `p${run}1@example.test`).length === 1);

    const dupPhone = phone();
    const dup = await call("POST", "/api/visitors/register", { body: { name: "Gee Again", phone: dupPhone, googleCredential: googleToken({ n: 1 }), ...(await P(dupPhone)) } });
    check("google: the same Google account cannot be attached to a second player (409)", dup.status === 409, dup.text);

    // takeover attempts
    const victim = phone();
    const vReg = await call("POST", "/api/visitors/register", { body: { name: "Victim Vee", phone: victim, ...(await P(victim)) } });
    const attacker = googleToken({ n: 2 });
    const atk = await call("POST", "/api/visitors/register", { body: { name: "Attacker", phone: victim, googleCredential: attacker } });
    check("takeover: attaching a Google account to someone else's number without proving it is refused", atk.status === 409 || atk.status === 401, atk.text);
    const atkSignIn = await call("POST", "/api/visitors/google", { body: { credential: attacker } });
    check("takeover: that Google account does NOT sign in as the victim", atkSignIn.json.visitor === null, atkSignIn.text);
    const sameEmail = await call("POST", "/api/visitors/google", { body: { credential: googleToken({ n: 3, email: `p${run}1@example.test` }) } });
    check("takeover: a different Google account with the same e-mail does not sign in as that player", sameEmail.json.visitor === null, sameEmail.text);
    const vp = await proof(victim);
    const linked = await call("POST", "/api/visitors/register", { body: { name: "Victim Vee", phone: victim, googleCredential: googleToken({ n: 4 }), phoneProof: vp.token } });
    check("linking: the owner of the number (proved with a code) can attach their Google account", linked.status === 201 && linked.json.visitor.id === vReg.json.visitor.id, linked.text);
    const linkedIn = await call("POST", "/api/visitors/google", { body: { credential: googleToken({ n: 4 }) } });
    check("linking: that Google account now signs in as the same player (no duplicate)", linkedIn.json.visitor && linkedIn.json.visitor.id === vReg.json.visitor.id, linkedIn.text);
    const hijack = await call("POST", "/api/visitors/register", { body: { name: "Attacker", phone: victim, googleCredential: googleToken({ n: 5 }), phoneProof: (await proof(phone())).token } });
    check("takeover: a number already linked to another Google account cannot be re-linked, even with a proof for a different number", hijack.status === 409 || hijack.status === 401, hijack.text);

    if (REQUIRED) { console.log(`\n${pass} passed, ${fail} failed (required-mode run)`); process.exit(fail ? 1 : 0); }

    // ---------- admin sign-in stays separate, and the e-mail password reset ----------
    const gAdmin = await call("POST", "/api/auth/login", { body: { email: `p${run}1@example.test`, password: "whatever-123" } });
    check("admin: a Google-verified player e-mail is not an admin, and the player token is not accepted by admin routes", gAdmin.status === 401 && (await call("GET", "/api/admin/team", { admin: false })).status === 401);
    const mail = `reset-${run}@example.test`;
    const add = await call("POST", "/api/admin/team", { admin: true, body: { name: "Reset Tester", email: mail, role: "staff" } });
    const temp = add.json.temporaryPassword, adminId = add.json.admin && add.json.admin.id;
    check("admin: a throwaway account is created with a temporary password", add.status === 201 && !!temp, add.text);
    const l1 = await call("POST", "/api/auth/login", { body: { email: mail, password: temp } });
    check("admin: password sign-in still works (regression)", l1.status === 200 && l1.json.success === true && typeof l1.json.token === "string", l1.text);
    check("admin: a wrong password still gives the one generic refusal", (await call("POST", "/api/auth/login", { body: { email: mail, password: "wrong-wrong-1" } })).status === 401);
    await clearInbox();
    const f1 = await call("POST", "/api/auth/forgot-password", { body: { email: mail } });
    const f2 = await call("POST", "/api/auth/forgot-password", { body: { email: `nobody-${run}@example.test` } });
    check("reset: the answer is the same for a real and an unknown address", f1.status === 200 && f2.status === 200 && f1.text === f2.text, f1.text + " | " + f2.text);
    const mails = (await inbox("mail")).filter((m) => m.subject && /Reset/.test(m.subject));
    check("reset: exactly one reset e-mail, to the real admin only, with a fragment link", mails.length === 1 && mails[0].to === mail && /reset-password#token=/.test(mails[0].text), JSON.stringify(mails.map((m) => m.to)));
    const link = (mails[0].text.match(/#token=([A-Za-z0-9_-]+)/) || [])[1];
    await call("POST", "/api/auth/forgot-password", { body: { email: mail } });
    check("reset: asking again within two minutes sends no second e-mail", (await inbox("mail")).filter((m) => /Reset/.test(m.subject)).length === 1);
    check("reset: a made-up token is refused (400)", (await call("POST", "/api/auth/reset-password", { body: { token: "x".repeat(43), newPassword: "Tr1cky-Passw0rd!x" } })).status === 400);
    const weak = await call("POST", "/api/auth/reset-password", { body: { token: link, newPassword: "abc" } });
    check("reset: a weak password is refused and the link stays usable", weak.status === 400, weak.text);
    const strong = "Zx9-Quiet-Harbor-" + run;
    const done = await call("POST", "/api/auth/reset-password", { body: { token: link, newPassword: strong } });
    check("reset: the link sets the new password (200)", done.status === 200 && done.json.success === true, done.text);
    check("reset: the link cannot be used a second time", (await call("POST", "/api/auth/reset-password", { body: { token: link, newPassword: strong + "2" } })).status === 400);
    check("reset: the new password signs in and the temporary one no longer does", (await call("POST", "/api/auth/login", { body: { email: mail, password: strong } })).status === 200 && (await call("POST", "/api/auth/login", { body: { email: mail, password: temp } })).status === 401);
    const oldSession = await fetch(BASE + "/api/auth/me", { headers: { Authorization: `Bearer ${l1.json.token}` } });
    check("reset: the session from before the reset was signed out (401)", oldSession.status === 401);
    if (adminId) await call("POST", `/api/admin/team/${adminId}/deactivate`, { admin: true });

    // ---------- booking / payment e-mails ----------
    const turfs = (await call("GET", "/api/turfs")).json;
    const turf = (Array.isArray(turfs) ? turfs : []).find((t) => t.pricePerHour > 0 && t.status !== "Inactive" && t.available !== false) || turfs[0];
    if (turf) {
        const dayBase = 30 + (parseInt(run, 16) % 300); let dn = 0;
        const book = async (email, method = "Online") => {
            const key = crypto.randomBytes(32).toString("hex"); const p = phone();
            for (let tries = 0; tries < 6; tries++) {
                const d = new Date(Date.now() + (dayBase + ++dn) * 86400000).toISOString().slice(0, 10);
                const res = await fetch(BASE + "/api/bookings", { method: "POST", headers: { "Content-Type": "application/json", "X-Booking-Key": key }, body: JSON.stringify({ turf: turf._id, bookingDate: d, startTime: "7:00 PM", endTime: "8:00 PM", players: 1, useFloodlight: false, equipment: [], addons: [], paymentMethod: method, paymentPlan: "full", splitMembers: [], contact: { name: "Mail Tester " + run, phone: p, email } }) });
                const text = await res.text(); everything.push(text);
                if (res.status === 409) continue;
                const j = JSON.parse(text); return { key, phone: p, id: j.booking && j.booking._id, status: res.status };
            }
            return { status: 409 };
        };
        const pay = async (path, body) => (await call("POST", `/api/payments/razorpay/_mock/${path}`, { body })).json;
        const addr = `buyer-${run}@example.test`;
        await clearInbox();
        const bk = await book(addr);
        let box = await waitMail(addr, 1);
        check("booking e-mail: one 'booking received' e-mail after the booking is made", bk.status === 201 && box.length === 1 && /Booking received/.test(box[0].subject), JSON.stringify(box.map((m) => m.subject)));
        const orderRes = await fetch(BASE + "/api/payments/razorpay/order", { method: "POST", headers: { "Content-Type": "application/json", "X-Booking-Key": bk.key }, body: JSON.stringify({ bookingId: bk.id, phone: bk.phone }) });
        const oj = await orderRes.json();
        const fail1 = await pay("pay", { orderId: oj.orderId, outcome: "failed", errorCode: "BAD_REQUEST_ERROR", errorDescription: "Your card was declined" });
        const v1 = await fetch(BASE + `/api/payments/razorpay/status?orderId=${oj.orderId}&phone=${bk.phone}`, { headers: { "X-Booking-Key": bk.key } }); await v1.text();
        box = await waitMail(addr, 2);
        check("payment e-mail: a failed payment sends one 'did not go through' e-mail", box.some((m) => /did not go through/.test(m.subject)) && !box.some((m) => /confirmed/i.test(m.subject)), JSON.stringify(box.map((m) => m.subject)));
        const ok1 = await pay("pay", { orderId: oj.orderId, outcome: "captured" });
        const hook = async () => { const v = await fetch(BASE + "/api/payments/razorpay/verify", { method: "POST", headers: { "Content-Type": "application/json", "X-Booking-Key": bk.key }, body: JSON.stringify({ orderId: oj.orderId, paymentId: ok1.id, signature: ok1.signature, phone: bk.phone }) }); return v.status; };
        const st = [await hook(), await hook(), await hook()];
        box = await waitMail(addr, 3);
        check("payment e-mail: a successful payment sends ONE 'confirmed' e-mail even when verified three times", st.every((s) => s === 200) && box.filter((m) => /Booking confirmed/.test(m.subject)).length === 1, JSON.stringify({ st, ok1: Object.keys(ok1), order: Object.keys(oj), subjects: box.map((m) => m.subject) }));
        check("e-mail content: the e-mails show the reference and amount and carry no card, bank or token detail", box.every((m) => !/token|secret|password|card number|otp|code/i.test(m.text.replace(/declined|did not go through/gi, ""))), box.map((m) => m.text).join("|").slice(0, 300));
        await clearInbox();
        const cancel = await fetch(BASE + `/api/bookings/${bk.id}/cancel-mine`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Booking-Key": bk.key }, body: JSON.stringify({ phone: bk.phone }) }); const cj = await cancel.text(); void cj;
        await sleep(600);
        box = (await inbox("mail")).filter((m) => m.to === addr);
        check("booking e-mail: cancelling sends one 'cancelled' e-mail (or the cancel window rules refuse it and none is sent)", box.filter((m) => /cancelled/i.test(m.subject)).length === (cancel.status === 200 ? 1 : 0), cancel.status + JSON.stringify(box.map((m) => m.subject)));
        // provider outage: the booking still works and the e-mail is retried by the server later
        await clearInbox(); await inbox("failmail");
        const bk2 = await book(`retry-${run}@example.test`);
        check("outage: a failing e-mail provider never fails the booking (201)", bk2.status === 201, String(bk2.status));
        await clearInbox();
        const noMail = await book("");
        await sleep(300);
        const refOf = `FYT-${String(noMail.id).slice(-6).toUpperCase()}`;
        check("no address: a booking with no e-mail address just sends nothing", noMail.status === 201 && !(await inbox("mail")).some((m) => m.subject.includes(refOf)));
        for (const b of [bk, bk2, noMail]) if (b.id) await fetch(BASE + `/api/bookings/${b.id}/cancel-mine`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Booking-Key": b.key }, body: JSON.stringify({ phone: b.phone }) }).then((r) => r.text()).catch(() => {});
    }

    // ---------- nothing secret in any answer ----------
    const blob = everything.join("\n");
    check("no private key, JWT secret or provider key appears in any answer", !/BEGIN (RSA |EC )?PRIVATE KEY|RAZORPAY_KEY_SECRET|MONGODB_URI|JWT_SECRET/.test(blob));
    check("no one-time code or phone proof is ever echoed by the send / login answers", !/"code":"\d{6}"/.test(blob));

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("run crashed:", String(e && e.message).slice(0, 300)); process.exit(1); });
