"use strict";

// Real-database run for P4 Step 3 (player search, profile, notes, block). NOT part of `npm test`: it needs a running backend
// connected to a SEPARATE TEST database and made-up test data. HTTP only. Never prints tokens or full phone numbers of anyone.
//
//   FYT_BASE_URL=http://127.0.0.1:5014
//   FYT_TOKENS='{"owner":"..","manager":"..","staff":"..","legacy":".."}'   tokens of TEST admins
//   FYT_PLAYERS='{"a":{"id","name","phone"},"b":{...},"c":{...}}'            made-up players (a: has bookings; b: stays unblocked; c: blocked later)
//   FYT_TURF=<turf id>   FYT_EVENT=<event id>   FYT_RUN=<label>
//   node tests/integration/adminPlayers.integration.js

const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const P = process.env.FYT_PLAYERS ? JSON.parse(process.env.FYT_PLAYERS) : null;
const TURF = process.env.FYT_TURF; const EVENT = process.env.FYT_EVENT;
const RUN = (process.env.FYT_RUN || "run").toLowerCase();
if (!BASE || !TOKENS || !P || !TURF || !EVENT) { console.error("Set FYT_BASE_URL, FYT_TOKENS, FYT_PLAYERS, FYT_TURF and FYT_EVENT."); process.exit(2); }

const results = [];
const hide = (t) => String(t).replace(/\d{10}/g, "[phone]").slice(0, 300);
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + hide(detail)}`); };

async function call(method, url, { who, body } = {}) {
    const res = await fetch(BASE + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${TOKENS[who]}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const pub = (path, body) => call("POST", path, { body });
const attempts = (who) => ({
    post: () => pub("/api/community/posts", { name: who.name, phone: who.phone, text: `Test post ${RUN}`, sport: "Cricket" }),
    comment: (postId) => pub(`/api/community/posts/${postId}/comments`, { name: who.name, phone: who.phone, text: "Test comment" }),
    chat: () => pub("/api/chat/general/messages", { name: who.name, phone: who.phone, text: `Test chat ${RUN}` }),
    game: () => pub("/api/players", { name: who.name, phone: who.phone, sport: "Cricket", time: "6:00 PM", playersNeeded: 4, date: new Date(Date.now() + 5 * 86400000).toISOString() }),
    register: () => pub("/api/registrations", { event: EVENT, teamName: `Team ${RUN}`, captainName: who.name, captainEmail: `cap-${RUN}@example.test`, captainPhone: who.phone, teamSize: 5 })
});

// A booking slot: pick the hour that is certainly on the grid (6:00 AM..10:00 PM, one-hour slots).
async function bookSlot(who, offset) {
    const hour = 6 + (offset % 16);
    const h12 = ((hour + 11) % 12) + 1; const ap = hour < 12 ? "AM" : "PM";
    const next = hour + 1; const n12 = ((next + 11) % 12) + 1; const nap = next < 12 ? "AM" : "PM";
    return pub("/api/bookings", { turf: TURF, bookingDate: day(3 + Math.floor(offset / 16)), startTime: `${h12}:00 ${ap}`, endTime: `${n12}:00 ${nap}`, contact: { name: who.name, phone: who.phone }, players: 4, paymentMethod: "Venue", paymentPlan: "full" });
}

(async () => {
    console.log(`Run ${RUN}`);
    const A = P.a, B = P.b, C = P.c;
    const part = (phone) => phone.slice(2, 7);

    // 1. who may use the player routes
    check("1  signed out: 401 on search, profile, notes, block", [(await call("GET", "/api/admin/players")).status, (await call("GET", `/api/admin/players/${A.id}`)).status, (await call("POST", `/api/admin/players/${A.id}/notes`, { body: { text: "hello" } })).status, (await call("POST", `/api/admin/players/${A.id}/block`, { body: { reason: "abc" } })).status].every((s) => s === 401));
    check("1b staff: notes / block / unblock are refused (403 FORBIDDEN)", (await Promise.all([["notes", { text: "hello there" }], ["block", { reason: "no good" }], ["unblock", {}]].map(([p, body]) => call("POST", `/api/admin/players/${A.id}/${p}`, { who: "staff", body })))).every((r) => r.status === 403 && r.json.code === "FORBIDDEN"));

    // 2. search and hiding of personal details
    const sName = await call("GET", `/api/admin/players?q=${encodeURIComponent(A.name.split(" ")[0])}`, { who: "staff" });
    const sa = sName.json.players && sName.json.players.find((p) => p.id === A.id);
    check("2  staff search by name: found, phone shown as ******1234, nothing in full", sName.status === 200 && sa && /^\*{6}\d{4}$/.test(sa.phone) && !sName.text.includes(A.phone) && sName.json.contactHidden === true, sName.text);
    const sPart = await call("GET", `/api/admin/players?q=${part(A.phone)}`, { who: "staff" });
    check("2b staff cannot find a player by PART of a number (0 results)", sPart.status === 200 && !sPart.json.players.some((p) => p.id === A.id), sPart.text);
    const sFull = await call("GET", `/api/admin/players?q=${A.phone}`, { who: "staff" });
    check("2c staff finds a player by the FULL number, still masked", sFull.json.players.length === 1 && sFull.json.players[0].id === A.id && !sFull.text.includes(A.phone), sFull.text);
    const oPart = await call("GET", `/api/admin/players?q=${part(A.phone)}`, { who: "owner" });
    const oa = oPart.json.players && oPart.json.players.find((p) => p.id === A.id);
    check("2d owner finds the player by part of the number and sees it in full", oa && oa.phone === A.phone && oPart.json.contactHidden === false, oPart.text);
    const mailSearch = await call("GET", `/api/admin/players?q=${encodeURIComponent(`${A.name.split(" ")[0].toLowerCase()}-${RUN}@example`)}`, { who: "manager" });
    check("2e manager finds the player by e-mail", mailSearch.json.players && mailSearch.json.players.some((p) => p.id === A.id), mailSearch.text);
    check("2f search text that looks like a pattern is plain text (200, no results)", (await call("GET", `/api/admin/players?q=${encodeURIComponent(".*[(")}`, { who: "owner" })).json.total === 0);
    check("2g paging is capped at 50 and bad search types are refused", (await call("GET", "/api/admin/players?limit=100000", { who: "staff" })).json.limit === 50 && (await call("GET", "/api/admin/players?q=a&q=b", { who: "staff" })).status === 400);

    // 3. profile
    const op = await call("GET", `/api/admin/players/${A.id}`, { who: "owner" });
    check("3  owner profile: full phone, bookings found by number with payment status", op.status === 200 && op.json.player.phone === A.phone && op.json.bookings.total >= 1 && op.json.bookings.recent[0].payment && typeof op.json.bookings.recent[0].payment.status === "string" && op.json.bookings.totalBooked > 0, op.text);
    const sp = await call("GET", `/api/admin/players/${A.id}`, { who: "staff" });
    check("3b staff profile: masked phone/e-mail, payment status kept, no notes, no money totals", sp.status === 200 && !sp.text.includes(A.phone) && sp.json.player.phone.startsWith("******") && !("notes" in sp.json.player) && sp.json.bookings.totalBooked === null && sp.json.bookings.recent[0].payment.status, sp.text);
    check("3c unknown / malformed player ids are 404", (await call("GET", "/api/admin/players/" + "f".repeat(24), { who: "owner" })).status === 404 && (await call("GET", "/api/admin/players/not-an-id", { who: "owner" })).status === 404);

    // 4. notes
    const n1 = await call("POST", `/api/admin/players/${A.id}/notes`, { who: "manager", body: { text: `Prefers evenings ${RUN}` } });
    check("4  manager adds a note (201)", n1.status === 201 && n1.json.note.by.endsWith("@example.test"), n1.text);
    check("4b empty / one-letter / non-text notes are refused (400)", (await Promise.all([{}, { text: "" }, { text: "a" }, { text: 5 }, { text: ["x"] }].map((body) => call("POST", `/api/admin/players/${A.id}/notes`, { who: "owner", body })))).every((r) => r.status === 400));
    const afterNote = await call("GET", `/api/admin/players/${A.id}`, { who: "owner" });
    check("4c the note shows in the owner's profile, newest first", afterNote.json.player.notes[0].text.includes(RUN) && afterNote.json.player.notesCount >= 1, afterNote.text);
    check("4d notes cannot be edited or deleted (404)", (await call("DELETE", `/api/admin/players/${A.id}/notes/x`, { who: "owner" })).status === 404 && (await call("PUT", `/api/admin/players/${A.id}`, { who: "owner", body: { text: "x" } })).status === 404);

    // 5. before the block: everyone can book and post
    const b0 = await bookSlot(A, 1);
    check("5  before blocking, player A can book (201)", b0.status === 201, b0.text);
    const ownBookingId = b0.json.booking && b0.json.booking._id;
    check("5b ... and post, chat, host a game and register a team", [(await attempts(A).post()).status, (await attempts(A).chat()).status, (await attempts(A).game()).status, (await attempts(A).register()).status].every((s) => s === 201), "");

    // 6. block
    check("6  block needs a reason (400 INVALID_REASON)", (await call("POST", `/api/admin/players/${A.id}/block`, { who: "manager", body: {} })).json.code === "INVALID_REASON");
    const bl = await call("POST", `/api/admin/players/${A.id}/block`, { who: "manager", body: { reason: `Repeated no-shows ${RUN}` } });
    check("6b manager blocks player A (200, says existing bookings are not changed)", bl.status === 200 && bl.json.player.blocked === true && /Existing bookings are not changed/.test(bl.json.message), bl.text);
    const blSearch = await call("GET", "/api/admin/players?blocked=true&q=" + encodeURIComponent(A.name.split(" ")[0]), { who: "staff" });
    check("6c staff can see that A is blocked, but not why", blSearch.json.players.some((p) => p.id === A.id && p.blocked) && !blSearch.text.includes("no-shows"), blSearch.text);
    const bp = await call("GET", `/api/admin/players/${A.id}`, { who: "owner" });
    check("6d owner sees the reason and who blocked", bp.json.player.blockedReason.includes("no-shows") && bp.json.player.blockedBy.endsWith("@example.test"), bp.text);

    // 7. enforcement
    const refused = {};
    for (const kind of ["booking", "post", "chat", "game", "register"]) refused[kind] = await (kind === "booking" ? bookSlot(A, 40) : attempts(A)[kind]());
    check("7  blocked A: new booking, post, chat message, game and team registration are all refused (403 PLAYER_BLOCKED)", Object.values(refused).every((r) => r.status === 403 && r.json.code === "PLAYER_BLOCKED"), JSON.stringify(Object.fromEntries(Object.entries(refused).map(([k, r]) => [k, r.status]))));
    const formatted = await bookSlot({ name: A.name, phone: "+91 " + A.phone.slice(0, 5) + " " + A.phone.slice(5) }, 41);
    check("7b the number written another way (+91 98765 43210) is blocked too", formatted.status === 403 && formatted.json.code === "PLAYER_BLOCKED", formatted.text);
    const stillIn = await call("POST", "/api/visitors/login", { body: { phone: A.phone } });
    check("7c a blocked player can still sign in", stillIn.status === 200, stillIn.text);
    const okB = await bookSlot(B, 2);
    check("7d player B (not blocked) books normally (201) and posts (201)", okB.status === 201 && (await attempts(B).post()).status === 201, okB.text);
    const again = await call("POST", `/api/admin/players/${A.id}/block`, { who: "owner", body: { reason: "another reason" } });
    check("7e blocking again changes nothing (200, original reason kept)", again.status === 200 && (await call("GET", `/api/admin/players/${A.id}`, { who: "owner" })).json.player.blockedReason.includes("no-shows"));

    // 8. unblock
    const ub = await call("POST", `/api/admin/players/${A.id}/unblock`, { who: "owner", body: { reason: `Apologised ${RUN}` } });
    check("8  owner unblocks A (200)", ub.status === 200 && ub.json.player.blocked === false, ub.text);
    const afterUb = await bookSlot(A, 3);
    check("8b after unblocking, A can book again (201) and post (201)", afterUb.status === 201 && (await attempts(A).post()).status === 201, afterUb.text);
    const hist = await call("GET", `/api/admin/players/${A.id}`, { who: "owner" });
    check("8c the profile keeps the block / unblock history as notes", hist.json.player.notes.some((n) => n.system && n.text.startsWith("Unblocked")) && hist.json.player.notes.some((n) => n.system && n.text.startsWith("Blocked")), hist.text);

    // 9. older lists
    const vs = await call("GET", "/api/visitors?limit=200", { who: "staff" });
    check("9  /api/visitors: staff see masked numbers and no full number of A", vs.status === 200 && !vs.text.includes(A.phone) && vs.json.contactHidden === true, vs.text);
    const vo = await call("GET", "/api/visitors?limit=200", { who: "owner" });
    check("9b /api/visitors: owner sees full numbers", vo.text.includes(A.phone) && vo.json.contactHidden === false);
    const us = await call("GET", "/api/users?limit=1&page=1", { who: "staff" });
    check("9c /api/users: optional paging (1 row + total header) and hidden contact details for staff", us.status === 200 && us.json.length <= 1 && /^\d+$/.test(us.headers.get("x-total-count") || "") && us.json.every((u) => u.email === "" || /^.\*\*\*@/.test(u.email)), us.text);
    const bs = await call("GET", "/api/bookings?limit=2&page=1", { who: "staff" });
    check("9d /api/bookings: optional paging (at most 2 rows + total header)", bs.status === 200 && bs.json.length <= 2 && /^\d+$/.test(bs.headers.get("x-total-count") || ""), bs.text.slice(0, 120));
    const full = await call("GET", "/api/bookings", { who: "staff" });
    check("9e /api/bookings without paging still returns the whole list as before (a plain list, no total header)", full.status === 200 && Array.isArray(full.json) && full.json.length >= 3 && full.headers.get("x-total-count") === null);

    // 10. the blocked-later player C (blocked directly in the database by the runner) is refused too
    const cr = await bookSlot(C, 4);
    check("10 player C (blocked before this run started) cannot book (403 PLAYER_BLOCKED)", cr.status === 403 && cr.json.code === "PLAYER_BLOCKED", cr.text);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    // Hand the id of A's first booking back to the runner (it checks that the block did not change it).
    console.log("OWN_BOOKING " + (ownBookingId || ""));
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("TEST RUN FAILED:", String(e.stack || e.message).slice(0, 400)); process.exit(3); });
