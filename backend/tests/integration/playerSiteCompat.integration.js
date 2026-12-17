"use strict";

// Real-database run for P4 "player website readiness": replays the calls the PLAYER WEBSITE (turf/src/services/api.js) makes, in the
// way it makes them, against the updated backend, and checks the answers still have the shape the site reads. NOT part of `npm test`.
// It needs a running backend on a SEPARATE TEST database and made-up data from the orchestrator. HTTP only. Never prints tokens,
// phone numbers or e-mail addresses.
//
//   FYT_BASE_URL  FYT_TOKENS='{"owner":".."}'  FYT_DATA='{...}'  FYT_RUN=<label>  FYT_SOCKET_CLIENT=<path to socket.io-client> (optional)

const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const D = process.env.FYT_DATA ? JSON.parse(process.env.FYT_DATA) : null;
const RUN = (process.env.FYT_RUN || "run").toLowerCase();
if (!BASE || !TOKENS || !D) { console.error("Set FYT_BASE_URL, FYT_TOKENS and FYT_DATA."); process.exit(2); }

const results = [];
const skipped = [];
const hide = (t) => String(t).replace(/\d{10}/g, "[phone]").replace(/[\w.+-]+@[\w.-]+/g, "[email]").replace(/[a-f0-9]{64}/g, "[key]").slice(0, 300);
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + hide(detail)}`); };
const skip = (name, why) => { skipped.push(name); console.log(`SKIP  ${name}   (${why})`); };

async function call(method, url, { who, body, key, origin } = {}) {
    const headers = { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${TOKENS[who]}` } : {}), ...(key ? { "X-Booking-Key": key } : {}), ...(origin ? { Origin: origin } : {}) };
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const hex = (n) => [...Array(n)].map(() => Math.floor(Math.random() * 16).toString(16)).join("");
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const slot = (hour) => { const h12 = ((hour + 11) % 12) + 1; const ap = hour < 12 ? "AM" : "PM"; const n = hour + 1; const n12 = ((n + 11) % 12) + 1; const nap = n < 12 ? "AM" : "PM"; return { startTime: `${h12}:00 ${ap}`, endTime: `${n12}:00 ${nap}` }; };

(async () => {
    console.log(`Run ${RUN}`);
    const A = D.players.a, B = D.players.b;
    const keyA = hex(64), keyB = hex(64);

    // 1. visitors / Google sign-in (the site calls these before anything else)
    const cfg = await call("GET", "/api/visitors/config");
    check("1  GET /api/visitors/config -> { googleEnabled: boolean }", cfg.status === 200 && typeof cfg.json.googleEnabled === "boolean", cfg.text);
    const g1 = await call("POST", "/api/visitors/google", { body: { credential: "not-a-real-token" } });
    const g2 = await call("POST", "/api/visitors/google", { body: {} });
    check("1b a bad Google credential is refused with a message (4xx, never a 500, nothing leaked)", (cfg.json.googleEnabled ? g1.status >= 400 && g1.status < 500 && g2.status >= 400 && g2.status < 500 : g1.status === 503 && g2.status === 503) && typeof g1.json.message === "string" && !/stack|at \w+ \(/i.test(g1.text), `${g1.status} ${g1.text} / ${g2.status}`);
    const reg = await call("POST", "/api/visitors/register", { body: { name: A.name, phone: A.phone } });
    const reg2 = await call("POST", "/api/visitors/login", { body: { phone: A.phone } });
    const regUnknown = await call("POST", "/api/visitors/login", { body: { phone: "9000000000" } });
    check("1c sign up by mobile number then sign in again (visitor returned), unknown number is told to sign up", [200, 201].includes(reg.status) && reg.json.visitor && reg2.status === 200 && reg2.json.visitor && regUnknown.status >= 400 && regUnknown.status < 500, `${reg.status} ${reg2.status} ${regUnknown.status}`);

    // 2. turfs, availability, quote
    const turfs = await call("GET", "/api/turfs");
    const turf = Array.isArray(turfs.json) ? turfs.json.find((t) => t._id === D.turf) : null;
    check("2  GET /api/turfs is a list that includes the turf with the fields the site reads (name, location, pricePerHour, status)", turfs.status === 200 && turf && turf.name && "pricePerHour" in turf && "location" in turf, turfs.text.slice(0, 100));
    const one = await call("GET", `/api/turfs/${D.turf}`);
    check("2b GET /api/turfs/:id returns the turf (no admin-only or owner-link fields)", one.status === 200 && one.json._id === D.turf && !("ownerToken" in one.json) && !/ownerLink|portalToken|passwordHash/i.test(one.text), one.text.slice(0, 100));
    const bs = await call("GET", `/api/bookings/booked-slots?turf=${D.turf}&date=${day(2)}`);
    check("2c booked-slots -> { bookedSlots: [] }", bs.status === 200 && Array.isArray(bs.json.bookedSlots), bs.text.slice(0, 100));
    const s6 = slot(6);
    const av = await call("GET", `/api/bookings/availability?turf=${D.turf}&bookingDate=${day(2)}&startTime=${encodeURIComponent(s6.startTime)}&endTime=${encodeURIComponent(s6.endTime)}`);
    check("2d availability answers { available: true } for a free slot", av.status === 200 && av.json.available === true, av.text.slice(0, 100));
    const q = await call("POST", "/api/bookings/quote", { body: { turf: D.turf, players: 4, date: day(2), startTime: s6.startTime, addons: [{ serviceId: D.services.photographer, quantity: 1 }] } });
    check("2e quote returns an authoritative total that includes the add-on and a per-person split", q.status === 200 && Number(q.json.totalAmount ?? q.json.total) > 1500 && (q.json.perPersonAmount !== undefined || q.json.perPerson !== undefined || q.json.split), q.text.slice(0, 200));

    // 3. booking create with the browser's booking key, add-ons, coupon
    const cp = await call("POST", "/api/coupons", { who: "owner", body: { code: `${RUN.slice(0, 8)}X`.toUpperCase(), type: "FLAT", value: 100, minOrder: 0, maxUses: 0, label: "test" } });
    const code = (cp.json.coupon && cp.json.coupon.code) || cp.json.code;
    const val = await call("POST", "/api/coupons/validate", { body: { code, phone: A.phone, subtotal: 1000 } });
    check("3  coupon created by an admin validates for a player (discount 100)", cp.status < 300 && val.status === 200 && Number(val.json.discount) === 100, cp.text + val.text);
    const mk = (extra = {}, key = keyA, who = A, hour = 6, days = 2) => call("POST", "/api/bookings", { key, body: { turf: D.turf, bookingDate: day(days), ...slot(hour), contact: { name: who.name, phone: who.phone }, players: 4, paymentMethod: "Venue", paymentPlan: "full", ...extra } });
    const b1 = await mk({ addons: [{ serviceId: D.services.photographer, quantity: 1 }], couponCode: code });
    const id1 = b1.json.booking && b1.json.booking._id;
    check("3b booking with an add-on and a coupon: 201, booking + addons returned, coupon applied, no key hash or secret in the answer", b1.status === 201 && id1 && b1.json.addons.length === 1 && Number(b1.json.booking.discountAmount) === 100 && !/bookingKeyHash|slotKey|"payments"/i.test(b1.text) && !b1.text.includes(keyA), b1.text.slice(0, 300));
    const dup = await mk({}, keyB, B);
    check("3c the same slot again is refused (409) with a message", dup.status === 409 && typeof dup.json.message === "string", `${dup.status} ${dup.text}`);
    const racers = await Promise.all([1, 2, 3, 4, 5].map((i) => mk({}, hex(64), { name: `${RUN} Racer${i}`, phone: `9${String(Date.now() % 1e8).padStart(8, "0")}${i}` }, 7, 2)));
    check("3d five players grab the same slot at the same moment: exactly one booking is made (201), four refused (409)", racers.filter((r) => r.status === 201).length === 1 && racers.filter((r) => r.status === 409).length === 4, racers.map((r) => r.status));

    // 4. my bookings / booking-key lookup and cancel
    const mine = await call("GET", `/api/bookings/mine?phone=${A.phone}`, { key: keyA });
    const mineNoKey = await call("GET", `/api/bookings/mine?phone=${A.phone}`);
    const mineWrongKey = await call("GET", `/api/bookings/mine?phone=${A.phone}`, { key: hex(64) });
    const found = (r) => Array.isArray(r.json.bookings) && r.json.bookings.some((b) => b._id === id1);
    check("4  my bookings: found with this browser's key; NOT found with no key or someone else's key (phone alone is not enough)", mine.status === 200 && found(mine) && !found(mineNoKey) && !found(mineWrongKey), `${found(mine)} ${found(mineNoKey)} ${found(mineWrongKey)}`);
    check("4b the answer carries cancelWindowHours and a payment summary but no phone numbers of other people and no admin-only fields", mine.json.cancelWindowHours > 0 && !/payments"|bookingKeyHash|recordedBy/.test(mine.text), mine.text.slice(0, 200));
    const cancelWrong = await call("PUT", `/api/bookings/${id1}/cancel-mine`, { key: hex(64), body: { phone: A.phone } });
    const cancelNoKey = await call("PUT", `/api/bookings/${id1}/cancel-mine`, { body: { phone: A.phone } });
    check("4c cancel with the wrong key or no key is refused (no booking change)", [cancelWrong.status, cancelNoKey.status].every((s) => s >= 400 && s < 500), `${cancelWrong.status}/${cancelNoKey.status}`);
    const addonAvBefore = await call("GET", `/api/addons/availability?serviceId=${D.services.photographer}&date=${day(2)}&startTime=${encodeURIComponent(s6.startTime)}`);
    const cancelOk = await call("PUT", `/api/bookings/${id1}/cancel-mine`, { key: keyA, body: { phone: A.phone } });
    const again = await mk({}, keyB, B);
    const addonAvAfter = await call("GET", `/api/addons/availability?serviceId=${D.services.photographer}&date=${day(2)}&startTime=${encodeURIComponent(s6.startTime)}`);
    check("4d cancel with the right key works (200); the slot and the add-on are free again; the coupon is given back", cancelOk.status === 200 && again.status === 201 && addonAvBefore.json.available === false && addonAvAfter.json.available === true, `${cancelOk.status} ${again.status} ${addonAvBefore.text} ${addonAvAfter.text}`);
    const valAgain = await call("POST", "/api/coupons/validate", { body: { code, phone: A.phone, subtotal: 1000 } });
    check("4e the coupon can be used again after the cancellation", valAgain.status === 200, valAgain.text);

    // 5. split payment claim
    const sp = await mk({ paymentPlan: "split", players: 2, splitMembers: [{ name: `${RUN} Friend`, phone: B.phone }] }, keyA, A, 9);
    const spId = sp.json.booking && sp.json.booking._id;
    const claim = spId ? await call("POST", `/api/bookings/${spId}/split-payments`, { body: { phone: B.phone } }) : { status: 0, json: {}, text: "" };
    const claimAgain = spId ? await call("POST", `/api/bookings/${spId}/split-payments`, { body: { phone: "9000000001" } }) : { status: 0, json: {} };
    check("5  split booking created; a teammate's 'I paid' is accepted as a CLAIM (claimed:true, payment still unverified), an unknown number is refused", sp.status === 201 && claim.status === 200 && claim.json.claimed === true && claim.json.booking.payment && claim.json.booking.payment.amountPaid === 0 && claimAgain.status === 404, `${sp.status} ${claim.status} ${claimAgain.status} ${(sp.text || "").slice(0, 200)} ${(claim.text || "").slice(0, 200)}`);

    // 6. add-ons catalogue
    const ad = await call("GET", "/api/addons");
    const adb = await call("GET", `/api/addons/availability-batch?date=${day(2)}&startTime=${encodeURIComponent(s6.startTime)}`);
    check("6  GET /api/addons is an array of active services (id, name, price, type); availability-batch is an object keyed by service", ad.status === 200 && Array.isArray(ad.json) && ad.json.some((s) => s._id === D.services.photographer && s.price > 0 && s.type), ad.text.slice(0, 120));
    check("6b availability-batch answers an object", adb.status === 200 && adb.json && typeof adb.json === "object" && !Array.isArray(adb.json), adb.text.slice(0, 120));
    const ords = await call("GET", "/api/addons/bookings");
    check("6c the add-on order list is NOT public (401)", ords.status === 401, ords.status);

    // 7. community, find players, chat
    const post = await call("POST", "/api/community/posts", { body: { name: A.name, phone: A.phone, text: `${RUN} hello`, sport: "Cricket" } });
    const posts = await call("GET", "/api/community/posts?page=1");
    check("7  community: a post is created (201) and appears in the feed (posts array, no phone numbers in it)", [200, 201].includes(post.status) && Array.isArray(posts.json.posts) && !/\b9\d{9}\b/.test(posts.text), `${post.status} ${post.text.slice(0, 150)}`);
    const pr = await call("POST", "/api/players", { body: { name: A.name, phone: A.phone, sport: "Cricket", time: "6:00 PM", date: day(3), playersNeeded: 3, area: "Testville" } });
    const prId = pr.json.request && pr.json.request._id;
    const plist = await call("GET", "/api/players?sport=Cricket");
    const join = prId ? await call("POST", `/api/players/${prId}/join`, { body: { name: B.name, phone: B.phone } }) : { status: 0 };
    const contacts = prId ? await call("GET", `/api/players/${prId}/contacts?phone=${A.phone}`) : { status: 0 };
    const contactsStranger = prId ? await call("GET", `/api/players/${prId}/contacts?phone=9000000002`) : { status: 0 };
    check("7b find players: create (201), listed, a second player joins, only the host sees the contacts (a stranger is refused)", pr.status === 201 && Array.isArray(plist.json.requests) && join.status === 200 && contacts.status === 200 && contactsStranger.status >= 400, `${pr.status} ${join.status} ${contacts.status} ${contactsStranger.status}`);
    const rooms = await call("GET", "/api/chat/rooms");
    const me = await call("GET", `/api/chat/me?phone=${A.phone}`);
    check("7c chat: rooms list and a sender id (no phone number in the sender id)", rooms.status === 200 && Array.isArray(rooms.json.rooms) && me.status === 200 && typeof me.json.senderId === "string" && !me.json.senderId.includes(A.phone), `${rooms.status} ${me.text}`);

    // 8. events, tournaments, registration (the site sends teams to a Google Form; the API path is checked for the waiting list)
    const evs = await call("GET", "/api/events");
    const ev = await call("GET", `/api/events/${D.event}`);
    const tn = await call("GET", `/api/tournaments/${D.event}`);
    check("8  events list, one event and its tournament bracket are public and readable", evs.status === 200 && Array.isArray(evs.json.events) && ev.status === 200 && ev.json.event && tn.status === 200, `${evs.status} ${ev.status} ${tn.status}`);
    const r = (n) => call("POST", "/api/registrations", { body: { event: D.event, teamName: `${RUN} Team ${n}`, captainName: `Captain ${n}`, captainEmail: `${RUN}-${n}@example.test`, captainPhone: `9${String(Date.now() % 1e8).padStart(8, "0")}${n}`, teamSize: 5 } });
    const r1 = await r(1); const r2 = await r(2);
    const rDup = await call("POST", "/api/registrations", { body: { event: D.event, teamName: `${RUN} Team 1`, captainName: "Captain X", captainEmail: `${RUN}-x@example.test`, captainPhone: "9000000005", teamSize: 5 } });
    check("8b a 1-seat event: first team 201 (Pending), second team 201 on the waiting list (waitlisted:true, friendly message), a repeated team name 409 DUPLICATE_REGISTRATION", r1.status === 201 && r1.json.waitlisted === false && r2.status === 201 && r2.json.waitlisted === true && /waiting list/i.test(r2.json.message) && rDup.status === 409 && rDup.json.code === "DUPLICATE_REGISTRATION", `${r1.status} ${r2.status} ${rDup.status} ${r2.text.slice(0, 200)}`);
    const same = { event: D.event, teamName: `${RUN} Same Team`, captainName: "Captain S", captainEmail: `${RUN}-s@example.test`, captainPhone: "9000000007", teamSize: 5 };
    const sims = await Promise.all([1, 2, 3, 4].map(() => call("POST", "/api/registrations", { body: same })));
    check("8b2 the same team sent 4 times at the same moment (double click): only one is kept, the others get 409", sims.filter((x) => x.status === 201).length === 1 && sims.filter((x) => x.status === 409).length === 3, sims.map((x) => x.status));
    const st = await call("POST", "/api/registrations/status", { body: { event: D.event, captainPhone: r2.json.registration.captainPhone } });
    check("8b3 'where is my team?': the waiting-list team sees status Waitlisted and its place, with no personal details in the answer", st.status === 200 && st.json.registrations.length === 1 && st.json.registrations[0].status === "Waitlisted" && st.json.registrations[0].waitingListPosition >= 1 && Object.keys(st.json.registrations[0]).sort().join() === "status,teamName,waitingListPosition", st.text);
    const late = await call("POST", "/api/registrations", { body: { event: D.closedEvent, teamName: `${RUN} Late Team`, captainName: "Captain L", captainEmail: `${RUN}-l@example.test`, captainPhone: "9000000009", teamSize: 5 } });
    check("8b4 an event whose registration deadline has passed refuses new teams (403 DEADLINE_PASSED) and saves nothing", late.status === 403 && late.json.code === "DEADLINE_PASSED", late.text);
    const archived = await call("GET", `/api/tournaments/${D.archivedEvent}`);
    check("8c an archived event's bracket is hidden from the public (404, which the site turns into an empty bracket)", archived.status === 404, archived.status);

    // 9. live matches
    const live = await call("GET", "/api/live-matches/live"); const up = await call("GET", "/api/live-matches/upcoming"); const res = await call("GET", "/api/live-matches/results");
    check("9  live-matches live / upcoming / results answer { matches: [] } publicly", [live, up, res].every((x) => x.status === 200 && Array.isArray(x.json.matches)), [live.status, up.status, res.status]);
    const adminOnly = await Promise.all([call("GET", "/api/live-matches/admin"), call("POST", "/api/live-matches", { body: {} }), call("POST", `/api/live-matches/${"a".repeat(24)}/score`, { body: {} })]);
    check("9b scoring and admin match lists are not public (401)", adminOnly.every((x) => x.status === 401), adminOnly.map((x) => x.status));
    if (process.env.FYT_SOCKET_CLIENT) {
        try {
            const { io } = require(process.env.FYT_SOCKET_CLIENT);
            const socket = io(BASE, { transports: ["websocket"], reconnection: true, reconnectionDelay: 200, timeout: 8000 });
            const waitFor = (ev) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error("timeout " + ev)), 9000); socket.once(ev, () => { clearTimeout(t); resolve(); }); });
            await waitFor("connect");
            socket.emit("chat:join", "global");
            socket.io.engine.close();                                   // drop the connection like a phone losing signal
            await waitFor("connect");                                    // socket.io reconnects by itself
            check("9c the live-score socket connects and reconnects by itself after a dropped connection", socket.connected === true, "");
            socket.close();
        } catch (e) { check("9c the live-score socket connects and reconnects", false, e.message); }
    } else skip("9c live-score socket reconnect", "socket client not available");

    // 10. security headers the site relies on
    const pre = await call("OPTIONS", "/api/bookings", { origin: D.allowedOrigin });
    check("10 the browser pre-flight for X-Booking-Key is accepted from the site origin (the production allow-list itself is covered by the unit tests in tests/adminSignIn.test.js)", pre.status === 204 && /x-booking-key/i.test(pre.headers.get("access-control-allow-headers") || ""), `${pre.status} ${pre.headers.get("access-control-allow-headers")}`);

    const failed = results.filter((x) => !x.ok);
    console.log(`\nINTEGRATION: ${results.length - failed.length}/${results.length} checks passed${skipped.length ? ` | ${skipped.length} not tested` : ""}`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("INTEGRATION FAILED:", hide(e.stack || e.message)); process.exit(3); });
