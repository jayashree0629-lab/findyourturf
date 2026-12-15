"use strict";

// Real-database run for P4 Step 4 (tournament registrations). NOT part of `npm test`: it needs a running backend connected to
// a SEPARATE TEST database and made-up test data. HTTP only. Never prints tokens, phone numbers or e-mail addresses.
//
//   FYT_BASE_URL=http://127.0.0.1:5014
//   FYT_TOKENS='{"owner":"..","manager":"..","staff":"..","legacy":".."}'   tokens of TEST admins
//   FYT_EVENTS='{"cup":id,"race":id,"drift":id,"archive":id}'                made-up events
//        cup     3 teams allowed, entry fee 500          (seats, waiting list, duplicates, status changes, fees)
//        race    2 teams allowed, entry fee 0            (many people registering at the same moment)
//        drift   10 teams allowed, 2 real seat holders, counter deliberately wrong (9)   (counter repair)
//        archive 5 teams allowed, entry fee 100          (event deletion keeps registrations)
//   FYT_RUN=<label>
//   node tests/integration/adminRegistrations.integration.js

const crypto = require("crypto");
const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const EV = process.env.FYT_EVENTS ? JSON.parse(process.env.FYT_EVENTS) : null;
const RUN = (process.env.FYT_RUN || "run").toLowerCase();
if (!BASE || !TOKENS || !EV) { console.error("Set FYT_BASE_URL, FYT_TOKENS and FYT_EVENTS."); process.exit(2); }

const results = [];
const hide = (t) => String(t).replace(/\d{10}/g, "[phone]").replace(/[\w.+-]+@[\w.-]+/g, "[email]").slice(0, 300);
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + hide(detail)}`); };

async function call(method, url, { who, body } = {}) {
    const res = await fetch(BASE + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${TOKENS[who]}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
let counter = 0;
const phone = () => { counter += 1; return "9" + String(crypto.randomInt(0, 1e8)).padStart(8, "0").slice(0, 7) + String(counter % 100).padStart(2, "0"); };
const team = (event, extra = {}) => { const p = phone(); counter += 0; return { event, teamName: `${RUN} Team ${crypto.randomBytes(3).toString("hex")}`, captainName: `${RUN} Captain`, captainEmail: `cap-${crypto.randomBytes(3).toString("hex")}-${RUN}@example.test`, captainPhone: p, teamSize: 5, ...extra }; };
const join = (event, extra) => call("POST", "/api/registrations", { body: team(event, extra) });
const summary = async (event, who = "owner") => (await call("GET", `/api/admin/registrations/summary?event=${event}&archived=include`, { who })).json.events[0];
const list = async (event, query = "", who = "owner") => (await call("GET", `/api/admin/registrations?event=${event}&limit=50&sort=oldest${query}`, { who })).json;
const idsOf = (listJson) => listJson.registrations.map((r) => r.id);
const put = (id, status, who = "owner") => call("PUT", `/api/registrations/${id}`, { who, body: { status } });
const fee = (id, amount, extra = {}, who = "staff") => call("POST", `/api/admin/registrations/${id}/fees`, { who, body: { amount, method: "Cash", ...extra } });

(async () => {
    console.log(`Run ${RUN}`);

    // 1. who may use the new routes
    const someId = "f".repeat(24);
    const open = await Promise.all([["GET", "/api/admin/registrations"], ["GET", "/api/admin/registrations/summary"], ["GET", `/api/admin/registrations/${someId}`], ["POST", `/api/admin/registrations/${someId}/fees`], ["POST", "/api/admin/registrations/repair-counters"], ["POST", `/api/events/${EV.cup}/restore`]].map(([m, u]) => call(m, u, { body: m === "POST" ? {} : undefined })));
    check("1  signed out: every new admin route answers 401", open.every((r) => r.status === 401), open.map((r) => r.status));

    // 2. seats and the waiting list (cup: 3 teams allowed)
    const first = [];
    for (let i = 0; i < 5; i += 1) first.push(await join(EV.cup));
    check("2  five teams register for a 3-team event: all get an answer 201, the first 3 Pending, the last 2 on the waiting list", first.every((r) => r.status === 201) && first.map((r) => r.json.registration.status).join() === "Pending,Pending,Pending,Waitlisted,Waitlisted" && first[3].json.waitlisted === true && /waiting list/i.test(first[3].json.message), first.map((r) => r.status + (r.json.registration ? r.json.registration.status : "")));
    check("2b the reply to the player keeps its old shape and shows no internal fields", Object.keys(first[0].json).sort().join() === "message,registration,success,waitlisted" && !/captainPhoneKey|teamNameKey|feeEntries|adminNote/.test(first[0].text), first[0].text);
    let s = await summary(EV.cup);
    check("2c summary: 3 seats taken, 0 free, full, 2 waiting, stored counter equals the real count", s.seats.taken === 3 && s.seats.free === 0 && s.seats.full && s.counts.waitlisted === 2 && s.counts.pending === 3 && s.counter.stored === 3 && s.counter.drift === false, JSON.stringify(s.counter) + JSON.stringify(s.seats));
    const cupIds = idsOf(await list(EV.cup));

    // 3. duplicates
    const dupBody = team(EV.cup);
    const dupName = await call("POST", "/api/registrations", { body: { ...team(EV.cup), teamName: first[0].json.registration.teamName.toUpperCase() } });
    const dupPhone = await call("POST", "/api/registrations", { body: { ...team(EV.cup), captainPhone: `+91 ${first[1].json.registration.captainPhone.slice(0, 5)} ${first[1].json.registration.captainPhone.slice(5)}` } });
    check("3  the same team name (other capitals) or the same captain number (written another way) is refused with 409 DUPLICATE_REGISTRATION, nothing about the other team is shown", dupName.status === 409 && dupPhone.status === 409 && dupName.json.code === "DUPLICATE_REGISTRATION" && !dupName.text.includes(first[0].json.registration.captainName) && !dupPhone.text.includes(first[1].json.registration.teamName), dupName.text);
    const twin = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/api/registrations", { body: dupBody })));
    check("3b the same registration sent 5 times at the same moment: exactly one is accepted, four get 409", twin.filter((r) => r.status === 201).length === 1 && twin.filter((r) => r.status === 409).length === 4, twin.map((r) => r.status));
    s = await summary(EV.cup);
    check("3c still 3 seats taken, the waiting list grew by one, counter exact", s.seats.taken === 3 && s.counts.waitlisted === 3 && s.counter.drift === false, JSON.stringify(s.counts) + JSON.stringify(s.counter));

    // 4. many people at the same moment (race: 2 teams allowed)
    const crowd = await Promise.all(Array.from({ length: 8 }, () => join(EV.race)));
    const sr = await summary(EV.race);
    check("4  8 teams register at the same moment for 2 seats: exactly 2 hold a seat, 6 wait, counter 2, never more", crowd.every((r) => r.status === 201) && crowd.filter((r) => r.json.registration.status === "Pending").length === 2 && sr.seats.taken === 2 && sr.counts.waitlisted === 6 && sr.counter.stored === 2 && sr.counter.drift === false, JSON.stringify(sr.counts) + JSON.stringify(sr.counter));

    // 5. status changes and the waiting list
    const [a, b, c, w1, w2] = cupIds;
    const cancel = await put(a, "Cancelled");
    s = await summary(EV.cup);
    check("5  cancelling a team frees its seat (2 taken, 1 free) and nobody is moved up automatically", cancel.status === 200 && s.seats.taken === 2 && s.seats.free === 1 && s.counts.waitlisted === 3, JSON.stringify(s.seats));
    const staffPromote = await call("POST", `/api/admin/registrations/events/${EV.cup}/promote-next`, { who: "staff" });
    check("5b staff cannot move a team off the waiting list (403)", staffPromote.status === 403 && staffPromote.json.code === "FORBIDDEN", staffPromote.text);
    const promote = await call("POST", `/api/admin/registrations/events/${EV.cup}/promote-next`, { who: "manager" });
    check("5c a manager promotes the team that waited longest: it becomes Pending and the event is full again", promote.status === 200 && promote.json.registration.id === w1 && promote.json.registration.status === "Pending", promote.text);
    const full = await call("POST", `/api/admin/registrations/events/${EV.cup}/promote-next`, { who: "owner" });
    const reopen = await put(a, "Confirmed");
    check("5d with the event full, promoting again or re-opening a cancelled team is refused (409 EVENT_FULL) and nothing changes", full.status === 409 && full.json.code === "EVENT_FULL" && reopen.status === 409 && reopen.json.code === "EVENT_FULL", full.text + reopen.text);
    const staffConfirm = await put(b, "Confirmed", "staff");
    const staffCancel = await put(c, "Cancelled", "staff");
    check("5e staff may confirm a team but not cancel one (403); the team stays as it was", staffConfirm.status === 200 && staffCancel.status === 403, `${staffConfirm.status}/${staffCancel.status}`);
    const freed = await put(c, "Cancelled");
    const both = await Promise.all([put(a, "Pending"), put(w2, "Pending")]);
    check("5f room is made (cancel one more team); two admins then ask for the one free seat at the same moment: exactly one gets it, the other is told the event is full", freed.status === 200 && both.filter((r) => r.status === 200).length === 1 && both.filter((r) => r.status === 409 && r.json.code === "EVENT_FULL").length === 1, both.map((r) => r.status));
    s = await summary(EV.cup);
    check("5g after all of that the counter still equals the real number of seat holders", s.counter.drift === false && s.seats.taken <= 3, JSON.stringify(s.counter));

    // 6. list, filters, privacy
    const ownerList = await list(EV.cup);
    const staffList = await list(EV.cup, "", "staff");
    check("6  paged list: total matches, hasMore works, limit is capped at 50", ownerList.total >= 8 && (await call("GET", `/api/admin/registrations?event=${EV.cup}&limit=2&page=1`, { who: "owner" })).json.hasMore === true && (await call("GET", "/api/admin/registrations?limit=9999", { who: "owner" })).json.limit === 50, ownerList.total);
    check("6b filters: by status and by team text", (await list(EV.cup, "&status=Waitlisted")).registrations.every((r) => r.status === "Waitlisted") && (await list(EV.cup, `&q=${encodeURIComponent(first[2].json.registration.teamName.slice(0, 18))}`)).total === 1, "");
    check("6c staff list: captain phone and e-mail hidden, contactHidden true; owner list shows them in full", staffList.contactHidden === true && staffList.registrations.every((r) => /^\*{6}\d{4}$/.test(r.captainPhone)) && staffList.registrations.every((r) => /^.\*{3}@/.test(r.captainEmail)) && !JSON.stringify(staffList).includes("cap-") && ownerList.registrations.every((r) => /^\d{10}$/.test(r.captainPhone)), "");
    const staffDetail = await call("GET", `/api/admin/registrations/${b}`, { who: "staff" });
    check("6d staff open ONE registration: the captain's number is there for front-desk work, no private note", staffDetail.status === 200 && /^\d{10}$/.test(staffDetail.json.registration.captainPhone) && !("adminNote" in staffDetail.json.registration), staffDetail.text);
    check("6e bad searches are refused (400 INVALID_QUERY); pattern-like text is only text", (await Promise.all(["event=abc", "status=Done", "fee=x", "archived=maybe", `q=${"z".repeat(61)}`].map((q) => call("GET", `/api/admin/registrations?${q}`, { who: "owner" })))).every((r) => r.status === 400 && r.json.code === "INVALID_QUERY") && (await call("GET", "/api/admin/registrations?q=.*", { who: "owner" })).json.total === 0, "");
    const old = await call("GET", `/api/registrations/event/${EV.cup}`, { who: "owner" });
    check("6f the old list calls still work: full list without paging, paged with ?page&limit and X-Total-Count", old.status === 200 && old.json.count === ownerList.total && !old.headers.get("x-total-count") && (await call("GET", `/api/registrations/event/${EV.cup}?page=1&limit=2`, { who: "owner" })).headers.get("x-total-count") === String(ownerList.total), "");

    // 7. entry fees (record-keeping only)
    const holder = (await list(EV.cup, "&status=Pending")).registrations[0].id;
    const p1 = await fee(holder, 200, { reference: `${RUN}-r1`, requestId: `${RUN}-pay-0001` }, "staff");
    const p1again = await fee(holder, 200, { reference: `${RUN}-r1`, requestId: `${RUN}-pay-0001` }, "staff");
    check("7  staff records a part payment (201, Partly paid, 300 due); sending it again with the same requestId records nothing new", p1.status === 201 && p1.json.registration.fee.status === "Partly paid" && p1.json.registration.fee.due === 300 && p1again.status === 200 && p1again.json.duplicate === true && p1again.json.registration.fee.received === 200, p1.text + p1again.text);
    const over = await fee(holder, 400);
    check("7b more than the fee still to receive is refused (409 OVER_FEE, maxAllowed 300)", over.status === 409 && over.json.code === "OVER_FEE" && over.json.maxAllowed === 300, over.text);
    const race = await Promise.all([fee(holder, 200), fee(holder, 200), fee(holder, 200)]);
    const afterRace = (await call("GET", `/api/admin/registrations/${holder}`, { who: "owner" })).json.registration.fee;
    check("7c three payments of 200 at the same moment when 300 is still due: exactly one is accepted, the total never passes the fee", race.filter((r) => r.status === 201).length === 1 && afterRace.net === 400 && afterRace.net <= 500, afterRace.net);
    check("7d bad amounts and details are refused (400 INVALID_AMOUNT)", (await Promise.all([{ amount: 0 }, { amount: -1 }, { amount: "abc" }, { amount: 1e12 }, { amount: 5, method: "Bitcoin" }, { amount: 5, requestId: "bad" }].map((body) => call("POST", `/api/admin/registrations/${holder}/fees`, { who: "owner", body })))).every((r) => r.status === 400 && r.json.code === "INVALID_AMOUNT"), "");
    const waiting = (await list(EV.cup, "&status=Waitlisted")).registrations[0].id;
    check("7e a team on the waiting list cannot pay yet (409 NOT_ACTIVE); a free event refuses fees (409 NO_FEE)", (await fee(waiting, 10)).json.code === "NOT_ACTIVE" && (await fee((await list(EV.race, "&status=Pending")).registrations[0].id, 10)).json.code === "NO_FEE", "");
    const refundStaff = await call("POST", `/api/admin/registrations/${holder}/fee-refunds`, { who: "staff", body: { amount: 50 } });
    const refundBig = await call("POST", `/api/admin/registrations/${holder}/fee-refunds`, { who: "manager", body: { amount: 900 } });
    const refundOk = await call("POST", `/api/admin/registrations/${holder}/fee-refunds`, { who: "manager", body: { amount: 150, method: "UPI", requestId: `${RUN}-ref-0001` } });
    check("7f refunds: staff 403, more than received 409 OVER_REFUND, a manager refunds 150 (net becomes 250)", refundStaff.status === 403 && refundBig.status === 409 && refundBig.json.code === "OVER_REFUND" && refundOk.status === 201 && refundOk.json.registration.fee.net === 250 && refundOk.json.registration.fee.refunded === 150, refundOk.text);
    const unpaid = (await list(EV.cup, "&fee=unpaid")).registrations[0];
    const waiveStaff = await call("POST", `/api/admin/registrations/${unpaid.id}/fee-waiver`, { who: "staff", body: { waived: true } });
    const waive = await call("POST", `/api/admin/registrations/${unpaid.id}/fee-waiver`, { who: "owner", body: { waived: true, note: "sponsor" } });
    const payWaived = await fee(unpaid.id, 10);
    const waiveHeld = await call("POST", `/api/admin/registrations/${holder}/fee-waiver`, { who: "owner", body: { waived: true } });
    check("7g waiver: staff 403; owner waives (status Waived); a waived fee takes no payment (FEE_WAIVED); a team that holds money cannot be waived (MONEY_HELD)", waiveStaff.status === 403 && waive.status === 200 && waive.json.registration.fee.status === "Waived" && payWaived.json.code === "FEE_WAIVED" && waiveHeld.json.code === "MONEY_HELD", waive.text);
    const feeLines = (await call("GET", `/api/admin/registrations/${holder}`, { who: "owner" })).json.registration.fee.entries;
    check("7h every fee line names who recorded it and has an exact kind (payment / refund)", feeLines.length === 3 && feeLines.every((e) => e.by && /payment|refund/.test(e.kind)), feeLines.length);
    await put(holder, "Cancelled");
    check("7i cancelling a team that paid shows it as 'Refund due'; the money is not lost", (await call("GET", `/api/admin/registrations/${holder}`, { who: "owner" })).json.registration.fee.status === "Refund due" && (await list(EV.cup, "&fee=refund_due")).registrations.some((r) => r.id === holder), "");
    const sumStaff = await summary(EV.cup, "staff");
    const sumOwner = await summary(EV.cup, "owner");
    check("7j money totals in the summary: hidden for staff, shown to owners", sumStaff.fees.financialsHidden === true && sumStaff.fees.received === null && sumOwner.fees.received === 400 && sumOwner.fees.refunded === 150 && sumOwner.fees.held === 250, JSON.stringify(sumOwner.fees));

    // 8. counter repair (drift: 10 allowed, 2 real seat holders, counter 9)
    const before = await summary(EV.drift);
    check("8  the summary shows the wrong counter (stored 9, actual 2, drift true)", before.counter.stored === 9 && before.counter.actual === 2 && before.counter.drift === true, JSON.stringify(before.counter));
    const staffRepair = await call("POST", "/api/admin/registrations/repair-counters", { who: "staff", body: { eventId: EV.drift, dryRun: false, confirm: "apply-repair" } });
    const dry = await call("POST", "/api/admin/registrations/repair-counters", { who: "manager", body: { eventId: EV.drift, dryRun: true } });
    const stillWrong = await summary(EV.drift);
    const noWord = await call("POST", "/api/admin/registrations/repair-counters", { who: "owner", body: { eventId: EV.drift, dryRun: false } });
    const asDefault = await call("POST", "/api/admin/registrations/repair-counters", { who: "owner", body: { eventId: EV.drift } });
    const real = await call("POST", "/api/admin/registrations/repair-counters", { who: "owner", body: { eventId: EV.drift, dryRun: false, confirm: "apply-repair" } });
    const fixed = await summary(EV.drift);
    const again = await call("POST", "/api/admin/registrations/repair-counters", { who: "owner", body: { eventId: EV.drift, dryRun: false, confirm: "apply-repair" } });
    check("8b staff refused (403); a dry run (also the default) reports 9 -> 2 and changes nothing; applying without the confirmation word is refused (400); the confirmed run fixes it; a second run has nothing to do", staffRepair.status === 403 && noWord.status === 400 && noWord.json.code === "CONFIRMATION_REQUIRED" && asDefault.json.dryRun === true && asDefault.json.changed === 1 && dry.json.changed === 1 && dry.json.events[0].before === 9 && dry.json.events[0].after === 2 && stillWrong.counter.stored === 9 && real.json.dryRun === false && real.json.changed === 1 && fixed.counter.stored === 2 && fixed.counter.drift === false && again.json.changed === 0, JSON.stringify([dry.json, real.json, again.json]));
    const heal = await join(EV.drift);
    check("8c a new registration on an event whose counter was wrong still works and keeps the counter exact", heal.status === 201 && heal.json.registration.status === "Pending" && (await summary(EV.drift)).counter.stored === 3, heal.text);

    // 9. event deletion keeps registrations (archive: 5 teams allowed)
    const arch = [await join(EV.archive), await join(EV.archive), await join(EV.archive)];
    await put(arch[2].json.registration._id, "Cancelled");
    const archBefore = await list(EV.archive);
    const staffDelete = await call("DELETE", `/api/events/${EV.archive}`, { who: "staff" });
    const refused = await call("DELETE", `/api/events/${EV.archive}`, { who: "owner" });
    check("9  staff cannot delete an event (403); with live registrations even the owner is stopped (409 EVENT_HAS_REGISTRATIONS, live 2, total 3) and nothing changes", staffDelete.status === 403 && refused.status === 409 && refused.json.code === "EVENT_HAS_REGISTRATIONS" && refused.json.registrations.live === 2 && refused.json.registrations.total === 3 && (await call("GET", `/api/events/${EV.archive}`)).status === 200, refused.text);
    const archived = await call("DELETE", `/api/events/${EV.archive}?confirm=archive`, { who: "manager" });
    const archAfter = await list(EV.archive);
    check("9b with confirm=archive the event is archived, not erased: all 3 registrations are still there and unchanged", archived.status === 200 && archived.json.archived === true && archived.json.registrationsKept === 3 && archAfter.total === 3 && JSON.stringify(archAfter.registrations.map((r) => [r.id, r.status, r.teamName])) === JSON.stringify(archBefore.registrations.map((r) => [r.id, r.status, r.teamName])), archived.text);
    check("9c players no longer see the event (404) and cannot register for it (404); admins still find the registrations with archived=true", (await call("GET", `/api/events/${EV.archive}`)).status === 404 && (await join(EV.archive)).status === 404 && ((await call("GET", "/api/admin/registrations?archived=true&limit=50", { who: "owner" })).json.registrations || []).some((r) => r.event && r.event.id === EV.archive && r.event.archived), "");
    check("9c2 an archived event's tournament bracket is hidden from the public even by direct id (404); a signed-in staff admin can still read it, a signed-out visitor cannot (401)", (await call("GET", `/api/tournaments/${EV.archive}`)).status === 404 && (await call("GET", `/api/tournaments/${EV.archive}/admin`, { who: "staff" })).status === 200 && (await call("GET", `/api/tournaments/${EV.archive}/admin`)).status === 401, "");
    check("9d the public event list does not include it, admin summary shows it only with archived=include/only", !((await call("GET", "/api/events")).json.events || []).some((e) => e._id === EV.archive) && (await summary(EV.archive)).event.archived === true, "");
    const staffRestore = await call("POST", `/api/events/${EV.archive}/restore`, { who: "staff" });
    const restore = await call("POST", `/api/events/${EV.archive}/restore`, { who: "manager" });
    check("9e restoring: staff 403; a manager restores it; players see it again; the registrations were never touched", staffRestore.status === 403 && restore.status === 200 && (await call("GET", `/api/events/${EV.archive}`)).status === 200 && (await list(EV.archive)).total === 3, restore.text);

    // 10. the event keeps its own fields
    const mass = await call("PUT", `/api/events/${EV.cup}`, { who: "owner", body: { location: `${RUN} Ground 2`, registrationsCount: 99, deletedAt: "2020-01-01T00:00:00Z" } });
    s = await summary(EV.cup);
    check("10 an event edit cannot set the seat counter or the archive marks (counter still exact, event still visible)", mass.status === 200 && s.counter.stored !== 99 && s.counter.drift === false && s.event.archived === false && (await call("GET", `/api/events/${EV.cup}`)).status === 200, mass.text);

    const failed = results.filter((r) => !r.ok);
    console.log(`\nINTEGRATION: ${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("INTEGRATION FAILED:", hide(e.stack || e.message)); process.exit(3); });
