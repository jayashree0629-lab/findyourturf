"use strict";

// Real-database run for P4 Step 1 (admin roles). NOT part of `npm test`: it needs a running backend connected to a SEPARATE
// TEST database, test admins with different roles, a test turf, a test event and a booking dated today. HTTP only, made-up data.
//
//   FYT_BASE_URL=http://127.0.0.1:5014
//   FYT_TOKENS='{"legacy":"..","owner":"..","manager":"..","staff":".."}'   sign-in tokens of four TEST admins
//         (legacy = an account saved before roles existed: it has no role at all and must count as owner)
//   FYT_TURF=<turf id>  FYT_EVENT=<event id>  FYT_TODAY_BOOKING=<id of a booking whose date is TODAY in Coimbatore>
//   node tests/integration/adminRoles.integration.js
//
// It never prints tokens. Exit code 0 only when every check passed. The test database user cannot delete, so nothing here
// relies on deleting; checks that need it are skipped by the caller.

const crypto = require("node:crypto");

const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const TURF = process.env.FYT_TURF;
const EVENT = process.env.FYT_EVENT;
const TODAY_BOOKING = process.env.FYT_TODAY_BOOKING;
if (!BASE || !TOKENS || !TURF || !EVENT || !TODAY_BOOKING) { console.error("Set FYT_BASE_URL, FYT_TOKENS, FYT_TURF, FYT_EVENT and FYT_TODAY_BOOKING."); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).slice(0, 300)}`); };
const runId = crypto.randomBytes(3).toString("hex");
const base = 20 + (parseInt(runId, 16) % 300);
const day = (n) => new Date(Date.now() + (base + n) * 86400000).toISOString().slice(0, 10);
const label = (h) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h >= 12 ? "PM" : "AM"}`;
let phoneSeq = 0;
const phone = () => `9002${String(parseInt(runId, 16) % 1000).padStart(3, "0")}${String(++phoneSeq).padStart(3, "0")}`;
let slotSeq = 0;

async function call(method, url, { body, who, key } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${TOKENS[who]}` } : {}), ...(key ? { "X-Booking-Key": key } : {}) };
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const forbidden = (r) => r.status === 403 && r.json.success === false && r.json.code === "FORBIDDEN";
const allowed = (r) => r.status !== 403 && r.status !== 401; // got past the role check (the route may still answer 400/404/409 for its own reasons)

// A new, unpaid booking on a day far in the future (made through the public route, like a player would).
async function book() {
    const n = ++slotSeq;
    const hour = 6 + (n % 14);
    const key = crypto.randomBytes(32).toString("hex");
    const r = await call("POST", "/api/bookings", { key, body: {
        turf: TURF, bookingDate: day(Math.floor(n / 14)), startTime: label(hour), endTime: label(hour + 1), players: 4,
        contact: { name: "P4 Test", phone: phone(), email: "" }, paymentMethod: "Venue", paymentPlan: "full" } });
    r.id = r.json.booking && r.json.booking._id; r.total = r.json.booking && r.json.booking.totalAmount;
    return r;
}

(async () => {
    console.log(`Run ${runId}`);

    // 1. who am I
    for (const [who, role] of [["legacy", "owner"], ["owner", "owner"], ["manager", "manager"], ["staff", "staff"]]) {
        const r = await call("GET", "/api/auth/me", { who });
        check(`1  /me for the ${who} test admin says role "${role}"`, r.status === 200 && r.json.admin && r.json.admin.role === role, r.text);
    }
    check("1b no sign-in: refused (401)", (await call("GET", "/api/bookings")).status === 401);
    check("1c no sign-in on a money route: refused (401)", (await call("POST", "/api/bookings/000000000000000000000001/refunds", { body: { amount: 1 } })).status === 401);

    // 2. money: staff may take payments, never give money back
    const b1 = await book();
    check("2  a test booking was made through the public route", b1.status === 201 && b1.id, b1.text);
    const pay = (who, id, amount, extra = {}) => call("POST", `/api/bookings/${id}/payments`, { who, body: { amount, method: "Cash", ...extra } });
    const refund = (who, id, amount) => call("POST", `/api/bookings/${id}/refunds`, { who, body: { amount, method: "Cash", note: "P4 role test" } });
    const p1 = await pay("staff", b1.id, 300);
    check("2a staff records a payment received (201)", p1.status === 201, p1.text);
    const rs = await refund("staff", b1.id, 100);
    check("2b staff tries a refund: forbidden (403 FORBIDDEN), nothing recorded", forbidden(rs), rs.text);
    const h1 = await call("GET", `/api/bookings/${b1.id}/payments`, { who: "staff" });
    check("2c the booking history shows only the payment, staff can read it", h1.status === 200 && h1.json.entries.length === 1 && h1.json.entries[0].kind === "payment", h1.text);
    const rm = await refund("manager", b1.id, 100);
    check("2d manager records a refund within what was received (201)", rm.status === 201, rm.text);
    const rOver = await refund("manager", b1.id, 201);
    check("2e manager cannot refund more than was actually received (rejected, not 2xx): received 300, already refunded 100, asked 201", rOver.status >= 400 && rOver.status !== 403 && rOver.status !== 401, rOver.text);
    const rExact = await refund("owner", b1.id, 200);
    check("2f owner refunds exactly the rest (201)", rExact.status === 201, rExact.text);
    const rMore = await refund("legacy", b1.id, 0.01);
    check("2g even the highest role cannot refund one paisa more than was received", rMore.status >= 400 && rMore.status !== 403, rMore.text);
    const h2 = await call("GET", `/api/bookings/${b1.id}/payments`, { who: "owner" });
    check("2h the totals add up: received 300, refunded 300, consistent", h2.status === 200 && h2.json.consistent === true && h2.json.payment.amountPaid !== undefined && h2.json.entries.length === 3, h2.text);

    // 3. cancelling: staff only for today
    const b2 = await book();
    const cs = await call("PUT", `/api/bookings/${b2.id}/cancel`, { who: "staff" });
    check("3  staff tries to cancel a booking for another day: forbidden (403 OUT_OF_SCOPE), booking stays active", cs.status === 403 && cs.json.code === "OUT_OF_SCOPE" && /today/i.test(cs.json.message), cs.text);
    const still = await call("GET", `/api/bookings/${b2.id}`, { who: "owner" });
    check("3a that booking is still not cancelled", still.status === 200 && still.json.status !== "Cancelled", still.text);
    const ct = await call("PUT", `/api/bookings/${TODAY_BOOKING}/cancel`, { who: "staff" });
    check("3b staff cancels a booking for TODAY (200)", ct.status === 200, ct.text);
    const cm = await call("PUT", `/api/bookings/${b2.id}/cancel`, { who: "manager" });
    check("3c manager cancels a booking for another day (200)", cm.status === 200, cm.text);
    const conf = await book();
    const cf = await call("PUT", `/api/bookings/${conf.id}/confirm`, { who: "staff" });
    check("3d staff confirms a booking (200)", cf.status === 200, cf.text);

    // 4. things staff must not touch
    const staffTries = [
        ["create a turf", "POST", "/api/turfs", { name: "x" }], ["edit a turf", "PUT", `/api/turfs/${TURF}`, { name: "x" }], ["delete a turf", "DELETE", `/api/turfs/${TURF}`],
        ["create an add-on", "POST", "/api/addons", { name: "x" }], ["create a coupon", "POST", "/api/coupons", { code: "X" }], ["delete a coupon", "DELETE", "/api/coupons/000000000000000000000001"],
        ["create an event", "POST", "/api/events", { eventName: "x" }], ["delete an event", "DELETE", `/api/events/${EVENT}`],
        ["list venue-owner links", "GET", "/api/owners"], ["accept an old payment", "POST", `/api/bookings/${b1.id}/payments/accept-legacy`, {}],
        ["delete a live match", "DELETE", "/api/live-matches/000000000000000000000001"], ["delete an enquiry", "DELETE", "/api/zones/enquiries/000000000000000000000001"],
        ["delete a registration", "DELETE", "/api/registrations/000000000000000000000001"], ["change a tournament", "POST", `/api/tournaments/${EVENT}`, { teams: [] }],
        ["add a player record", "POST", "/api/users", { name: "x", email: "x@example.test", phone: "9000000000" }], ["read the server safety status", "GET", "/api/bookings/safety-status"]
    ];
    for (const [what, method, url, body] of staffTries) {
        const r = await call(method, url, { who: "staff", body });
        check(`4  staff tries to ${what}: forbidden`, forbidden(r), `${r.status} ${r.text}`);
    }
    for (const [what, method, url, body] of [["list the dashboard numbers", "GET", "/api/dashboard/stats"], ["read bookings", "GET", "/api/bookings"], ["read players", "GET", "/api/visitors"], ["see tournament registrations", "GET", "/api/registrations"], ["read coupons", "GET", "/api/coupons"], ["list Live Matches", "GET", "/api/live-matches/admin"], ["read community posts", "GET", "/api/community/admin-posts"], ["read the owner alerts", "GET", "/api/owners/notifications"]]) {
        const r = await call(method, url, { who: "staff", body });
        check(`4b staff may ${what} (not forbidden, answers ${r.status})`, r.status === 200, `${r.status} ${r.text}`);
    }

    // 4c. money totals are hidden from staff on the dashboard replies
    const si = await call("GET", "/api/insights/summary", { who: "staff" });
    const oi = await call("GET", "/api/insights/summary", { who: "owner" });
    check("4c staff: revenue totals, sales chart money, per-turf revenue and total-to-collect are null; counts are still there", si.status === 200 && si.json.financialsHidden === true && si.json.revenue.total === null && si.json.revenue.booked === null && si.json.week.every((d) => d.revenue === null) && si.json.pending.amount === null && typeof si.json.bookings.total === "number", si.text.slice(0, 200));
    check("4d owner: the same reply has the real numbers and no hidden-flag", oi.status === 200 && oi.json.financialsHidden === undefined && typeof oi.json.revenue.total === "number" && oi.json.week.every((d) => typeof d.revenue === "number"), oi.text.slice(0, 200));
    const ss = await call("GET", "/api/dashboard/stats", { who: "staff" });
    const os = await call("GET", "/api/dashboard/stats", { who: "manager" });
    check("4e dashboard stats: staff get totalRevenue null (other counts present); manager gets the number", ss.status === 200 && ss.json.stats.totalRevenue === null && ss.json.financialsHidden === true && typeof ss.json.stats.totalBookings === "number" && typeof os.json.stats.totalRevenue === "number", ss.text.slice(0, 200));
    const sb = await call("GET", `/api/bookings/${b1.id}/payments`, { who: "staff" });
    check("4f staff still see a booking's payment status and history (front-desk work)", sb.status === 200 && sb.json.payment && typeof sb.json.payment.amountPaid === "number", sb.text.slice(0, 200));

    // 5. the same requests by manager / owner / old account are NOT forbidden
    for (const who of ["manager", "owner", "legacy"]) {
        for (const [what, method, url, body] of [["edit a turf", "PUT", `/api/turfs/${TURF}`, { description: "P4 role test" }], ["create an add-on", "POST", "/api/addons", {}], ["list venue-owner links", "GET", "/api/owners"], ["read the server safety status", "GET", "/api/bookings/safety-status"], ["create a coupon", "POST", "/api/coupons", {}]]) {
            const r = await call(method, url, { who, body });
            check(`5  ${who} may ${what} (got past the role check: ${r.status})`, allowed(r), `${r.status} ${r.text}`);
        }
    }

    // 6. live matches: staff may run them
    const m = await call("POST", "/api/live-matches", { who: "staff", body: { matchName: `P4T${runId} role match`, format: "Custom", overs: 2, venue: "Test", scheduledAt: new Date().toISOString(), teamA: { name: `A ${runId}`, shortName: "AA" }, teamB: { name: `B ${runId}`, shortName: "BB" } } });
    check("6  staff creates a Live Match (201)", m.status === 201 || m.status === 200, m.text);
    const mid = m.json.match && m.json.match._id;
    if (mid) {
        const st = await call("POST", `/api/live-matches/${mid}/state`, { who: "staff", body: { toss: { wonBy: "Team A", decision: "BAT" }, state: { status: "LIVE", battingTeamId: "Team A", bowlingTeamId: "Team B", strikerName: "S", nonStrikerName: "N", bowlerName: "B" } } });
        check("6a staff starts it and scores a ball (200)", st.status === 200 && (await call("POST", `/api/live-matches/${mid}/score`, { who: "staff", body: { runs: 1 } })).status === 200, st.text);
        const del = await call("DELETE", `/api/live-matches/${mid}`, { who: "staff" });
        check("6b staff cannot delete it (403)", forbidden(del), del.text);
        check("6c manager's request to delete reaches the delete (not forbidden)", allowed(await call("DELETE", `/api/live-matches/${mid}`, { who: "manager" })));
    }

    // 7. registrations: staff may only confirm
    const reg = await call("POST", "/api/registrations", { body: { event: EVENT, teamName: `P4 Team ${runId}`, captainName: "P4 Captain", captainEmail: `p4-${runId}@example.test`, captainPhone: "9002000001", teamSize: 5 } });
    const rid = reg.json.registration && reg.json.registration._id;
    check("7  a team registers through the public route (201, Pending)", reg.status === 201 && reg.json.registration.status === "Pending", reg.text);
    if (rid) {
        const bad1 = await call("PUT", `/api/registrations/${rid}`, { who: "staff", body: { status: "Cancelled" } });
        const bad2 = await call("PUT", `/api/registrations/${rid}`, { who: "staff", body: { status: "Confirmed", teamName: "Renamed by staff" } });
        check("7a staff cannot cancel a registration or edit its details (403)", bad1.status === 403 && bad2.status === 403 && bad1.json.code === "OUT_OF_SCOPE", bad1.text + bad2.text);
        const still2 = await call("GET", `/api/registrations/${rid}`, { who: "staff" });
        check("7b nothing was changed by those refused requests", still2.status === 200 && still2.json.registration.status === "Pending" && still2.json.registration.teamName === `P4 Team ${runId}`, still2.text);
        const ok = await call("PUT", `/api/registrations/${rid}`, { who: "staff", body: { status: "Confirmed" } });
        check("7c staff confirms it (200)", ok.status === 200 && ok.json.registration.status === "Confirmed", ok.text);
        const edit = await call("PUT", `/api/registrations/${rid}`, { who: "manager", body: { status: "Cancelled", teamSize: 6 } });
        check("7d manager changes status and details (200)", edit.status === 200 && edit.json.registration.status === "Cancelled" && edit.json.registration.teamSize === 6, edit.text);
    }

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("TEST RUN FAILED:", String(e.stack || e.message).slice(0, 400)); process.exit(3); });
