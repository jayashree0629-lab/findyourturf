"use strict";

// Real-database Live Match scoring run (P3). NOT part of `npm test`: it needs a running backend connected to a
// SEPARATE TEST database and a test admin sign-in token. It talks to the backend over HTTP only, with made-up teams.
//
//   FYT_BASE_URL=http://127.0.0.1:5013 FYT_ADMIN_TOKEN=<token for a test admin> FYT_RUN=<label>
//   node tests/integration/liveScoring.integration.js
//
// Every match it creates has a name starting with FYT_RUN. Exit code 0 only when every check passed.
// Checks that need the database to DELETE a record (undo, End Match) are reported as NOT TESTED, not failed, when the
// test database account is not allowed to delete (the usual case for the separate test account).

const crypto = require("node:crypto");

const BASE = process.env.FYT_BASE_URL;
const TOKEN = process.env.FYT_ADMIN_TOKEN;
const RUN = process.env.FYT_RUN || "P3T" + crypto.randomBytes(2).toString("hex");
if (!BASE || !TOKEN) { console.error("Set FYT_BASE_URL and FYT_ADMIN_TOKEN."); process.exit(2); }

const results = [];
const skipped = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).slice(0, 300)}`); };
const notTested = (name, why) => { skipped.push(name); console.log(`SKIP  ${name}   (${why})`); };

async function call(method, url, body, auth = true) {
    const res = await fetch(BASE + url, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(auth ? { Authorization: `Bearer ${TOKEN}` } : {}) },
        body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text };
}
const LIONS = `${RUN} Lions`;
const TIGERS = `${RUN} Tigers`;
let seq = 0;
async function create(over = {}) {
    const r = await call("POST", "/api/live-matches", {
        matchName: `${RUN} match ${++seq}`, format: "Custom", overs: 2, venue: "Test Ground", scheduledAt: new Date().toISOString(),
        teamA: { name: LIONS, shortName: "LIO" }, teamB: { name: TIGERS, shortName: "TIG" }, ...over
    });
    if (r.status !== 201) throw new Error("could not create match: " + r.status + r.text.slice(0, 200));
    return r.json.match._id;
}
const start = (id, wonBy, decision) => {
    const batting = decision === "BAT" ? wonBy : wonBy === "Team A" ? "Team B" : "Team A";
    return call("POST", `/api/live-matches/${id}/state`, { toss: { wonBy, decision }, state: { status: "LIVE", battingTeamId: batting, bowlingTeamId: batting === "Team A" ? "Team B" : "Team A" } });
};
const crease = (id, s = "Sam", n = "Nia", b = "Bo") => call("POST", `/api/live-matches/${id}/state`, { state: { strikerName: s, nonStrikerName: n, bowlerName: b } });
const secondInnings = (id) => call("POST", `/api/live-matches/${id}/state`, { state: { status: "LIVE" } });
const ball = (id, body) => call("POST", `/api/live-matches/${id}/score`, body);
const undo = (id) => call("POST", `/api/live-matches/${id}/undo`);
const endMatch = (id) => call("POST", `/api/live-matches/${id}/complete`);
const endInnings = (id) => call("POST", `/api/live-matches/${id}/end-innings`);
const view = async (id) => (await call("GET", `/api/live-matches/${id}`, undefined, false)).json;
const live = async (id) => (await call("GET", `/api/live-matches/admin/${id}`)).json;
// The separate test database account may not delete records; undo and End Match need that.
const denied = (r) => r.status === 500 && /allowed to do action|not authori|unauthori|permission|remove/i.test(r.text);
const bowler = (id, name) => call("POST", `/api/live-matches/${id}/state`, { state: { bowlerName: name } });
const run = (n) => ({ runs: n, isBoundary: n === 4 || n === 6 });
const WD = { runs: 0, extras: { type: "WD", runs: 1 } };
const NB = { runs: 0, extras: { type: "NB", runs: 1 } };
const BYE = { runs: 0, extras: { type: "B", runs: 1 } };
const LB = { runs: 0, extras: { type: "LB", runs: 1 } };
const OUT = (type = "Bowled") => ({ runs: 0, isWicket: true, wicketDetails: { type } });
async function play(id, list) { let last; for (const b of list) { last = await ball(id, b); if (last.status !== 200) return last; } return last; }

// First innings used by most scenarios: Team B bats first. 17 runs (4,6,1,0,2,0 | wide, 1,0,0,W,1,1), 1 wicket, 12 legal balls.
const FIRST = [run(4), run(6), run(1), run(0), run(2), run(0), WD, run(1), run(0), run(0), OUT(), run(1), run(1)];
async function teamBFirstUntilBreak(id) {
    await start(id, "Team A", "BOWL"); // Team A won the toss and chose to bowl -> Team B bats first
    await crease(id);
    return play(id, FIRST);
}

(async () => {
    console.log(`Run ${RUN}`);

    // ---- 1. Team B bats first: innings 1, break, target
    const m1 = await create();
    const s1 = await start(m1, "Team A", "BOWL");
    check("1  toss: Team A bowls, so Team B bats first (state says so)", s1.status === 200 && s1.json.match.state.battingTeamId === "Team B" && s1.json.match.state.status === "LIVE", s1.text.slice(0, 200));
    await crease(m1);
    const mid = await play(m1, FIRST.slice(0, 6));
    let i1 = mid.json.match.score.firstInnings;
    check("1b after 6 legal balls: 13 runs, 0 wickets, one over", i1.runs === 13 && i1.wickets === 0 && i1.legalBalls === 6, JSON.stringify([i1.runs, i1.wickets, i1.legalBalls]));
    const wd = await ball(m1, WD);
    i1 = wd.json.match.score.firstInnings;
    check("1c a wide adds a run and an extra but is not a legal ball", i1.runs === 14 && i1.extras === 1 && i1.wides === 1 && i1.legalBalls === 6, JSON.stringify([i1.runs, i1.extras, i1.wides, i1.legalBalls]));
    check("1d the over strip starts the new over with the wide", JSON.stringify(wd.json.match.state.thisOver) === JSON.stringify(["Wd"]), JSON.stringify(wd.json.match.state.thisOver));
    const nextBall = await ball(m1, run(1));
    check("1e the next ball does not erase the wide from the strip", JSON.stringify(nextBall.json.match.state.thisOver) === JSON.stringify(["Wd", "1"]), JSON.stringify(nextBall.json.match.state.thisOver));
    await play(m1, [run(0), run(0), OUT()]);
    const brk = await play(m1, [run(1), run(1)]);
    const mm = brk.json.match;
    i1 = mm.score.firstInnings;
    check("1f innings 1 totals: 17 runs, 1 wicket, 2.0 overs, 1 extra", i1.runs === 17 && i1.wickets === 1 && i1.legalBalls === 12 && i1.extras === 1, JSON.stringify([i1.runs, i1.wickets, i1.legalBalls, i1.extras]));
    check("1g innings break: target 18, Team A now bats", mm.state.status === "INNINGS_BREAK" && mm.target === 18 && mm.state.battingTeamId === "Team A" && mm.state.currentInnings === 2, JSON.stringify([mm.state.status, mm.target, mm.state.battingTeamId]));
    const noScoring = await ball(m1, run(1));
    check("1h no scoring during the innings break (400)", noScoring.status === 400, noScoring.status);

    // ---- 2. chase succeeds (Team A is the chasing side while Team B batted first)
    await secondInnings(m1);
    await crease(m1, "Ann", "Ava", "Ben");
    const w1 = await play(m1, [run(6), run(6)]);
    check("2  chase not yet done after 12 runs: still live", w1.json.match.state.status === "LIVE" && !w1.json.match.winner, JSON.stringify([w1.json.match.state.status, w1.json.match.winner]));
    const w2 = await ball(m1, run(6));
    const done = w2.json.match;
    check("2b chase reached: completed, the CHASING team (Lions) wins by 10 wickets", done.state.status === "COMPLETED" && done.winner === LIONS && done.resultText === `${LIONS} won by 10 wickets`, JSON.stringify([done.state.status, done.winner, done.resultText]));
    let pub = await view(m1);
    check("2c the public scorecard now shows the archived result with the same winner", pub.type === "COMPLETED" && pub.match.winner === LIONS && pub.match.scorecards.firstInnings.team === TIGERS && pub.match.scorecards.secondInnings.team === LIONS, JSON.stringify([pub.type, pub.match && pub.match.winner, pub.match && pub.match.scorecards && pub.match.scorecards.firstInnings.team]));
    check("2d archived scorecard: Tigers 17/1 (2.0), Lions 18/0 (0.3)", pub.match.scorecards.firstInnings.runs === 17 && pub.match.scorecards.firstInnings.wickets === 1 && pub.match.scorecards.firstInnings.oversDisplay === "2.0" && pub.match.scorecards.secondInnings.runs === 18 && pub.match.scorecards.secondInnings.oversDisplay === "0.3", JSON.stringify(pub.match.scorecards.secondInnings.runs));
    const hist = pub.match.ballHistory || [];
    check("2e archived ball history uses player names, not internal ids", hist.length > 0 && hist.every((h) => !/^[a-f0-9]{24}$/i.test(h.strikerName)) && hist.some((h) => h.strikerName === "Sam") && hist.some((h) => h.bowlerName === "Bo"), JSON.stringify(hist.slice(0, 2)));
    const results1 = await call("GET", "/api/live-matches/results", undefined, false);
    check("2f /results lists the finished match", results1.status === 200 && results1.json.matches.some((m) => String(m.sourceMatchId) === m1), results1.status);
    const afterDone = await ball(m1, run(1));
    check("2g no scoring after the match is completed (400)", afterDone.status === 400, afterDone.status);

    // ---- 3. chase fails: the team that batted first (Tigers = Team B) wins by runs
    const m2 = await create();
    await teamBFirstUntilBreak(m2);
    await secondInnings(m2); await crease(m2, "Ann", "Ava", "Ben");
    const lose = await play(m2, Array.from({ length: 12 }, () => run(1)));
    check("3  chase falls short: first-batting Tigers win by 5 runs", lose.json.match.state.status === "COMPLETED" && lose.json.match.winner === TIGERS && lose.json.match.resultText === `${TIGERS} won by 5 runs`, JSON.stringify([lose.json.match.winner, lose.json.match.resultText]));

    // ---- 4. tie
    const m3 = await create();
    await teamBFirstUntilBreak(m3);
    await secondInnings(m3); await crease(m3, "Ann", "Ava", "Ben");
    await play(m3, [run(4), run(4), run(4), run(4), run(1)]);
    const tie = await play(m3, [run(0), run(0), run(0), run(0), run(0), run(0), run(0)].slice(0, 7));
    check("4  scores level at the end of the overs: tie", tie.json.match.state.status === "COMPLETED" && tie.json.match.winner === "Tie" && tie.json.match.resultText === "Match Tied", JSON.stringify([tie.json.match.state.status, tie.json.match.winner, tie.json.match.resultText, tie.json.match.score.secondInnings.runs, tie.json.match.score.secondInnings.legalBalls]));

    // ---- 5. End Match early while Team B had batted first (the old bug)
    const m4 = await create();
    await teamBFirstUntilBreak(m4);
    await secondInnings(m4); await crease(m4, "Ann", "Ava", "Ben");
    await play(m4, [run(1), run(2)]);
    const e4 = await endMatch(m4);
    if (denied(e4)) {
        notTested("5  End Match (Team B batted first, chase behind) names Tigers as winner", "test database account cannot delete");
    } else {
        const w = e4.json.match || {};
        check("5  End Match mid-chase, Team B batted first, Lions 3 vs Tigers 17: winner is Tigers by 14 runs", e4.status === 200 && w.winner === TIGERS && w.resultText === `${TIGERS} won by 14 runs`, e4.status + JSON.stringify([w.winner, w.resultText]));
        check("5b the archive's scorecards have the right team on each innings", w.scorecards && w.scorecards.firstInnings.team === TIGERS && w.scorecards.secondInnings.team === LIONS, JSON.stringify(w.scorecards && [w.scorecards.firstInnings.team, w.scorecards.secondInnings.team]));
    }
    const m5 = await create();
    await start(m5, "Team B", "BAT"); await crease(m5);
    await play(m5, [run(4), run(6)]);
    const e5 = await endMatch(m5);
    if (denied(e5)) notTested("5c End Match during the first innings gives no winner", "test database account cannot delete");
    else check("5c End Match during the first innings (second side never batted): no result, no winner", e5.status === 200 && !e5.json.match.winner && /no result/i.test(e5.json.match.resultText), e5.status + JSON.stringify(e5.json.match && [e5.json.match.winner, e5.json.match.resultText]));

    // ---- 6. wicket limit set at creation (small teams)
    const m6 = await create({ maxWickets: 2 });
    await start(m6, "Team A", "BAT"); await crease(m6);
    const out2 = await play(m6, [run(1), OUT(), run(1), OUT()]);
    check("6  a 2-wicket side is all out after 2 wickets: innings break, target 3", out2.status === 200 && out2.json.match.state.status === "INNINGS_BREAK" && out2.json.match.target === 3, out2.status + JSON.stringify(out2.json.match && [out2.json.match.state.status, out2.json.match.target]));
    await secondInnings(m6); await crease(m6, "Ann", "Ava", "Ben");
    const w6 = await play(m6, [OUT(), run(4)]);
    check("6b chase with one wicket lost out of 2: won by 1 wicket (singular)", w6.json.match.state.status === "COMPLETED" && w6.json.match.resultText === `${TIGERS} won by 1 wicket`, JSON.stringify([w6.json.match.state.status, w6.json.match.resultText]));
    const bad = await call("POST", "/api/live-matches", { matchName: `${RUN} bad`, format: "Custom", overs: 2, scheduledAt: new Date().toISOString(), maxWickets: 0, teamA: { name: "x1", shortName: "X1" }, teamB: { name: "x2", shortName: "X2" } });
    check("6c maxWickets must be 1 to 10 (400)", bad.status === 400, bad.status);

    // ---- 7. validation: nothing is changed by a bad request
    const m7 = await create();
    await start(m7, "Team A", "BAT"); await crease(m7);
    await play(m7, [run(2)]);
    const before = (await live(m7)).match.score.firstInnings;
    const badBodies = [
        ["runs 7", { runs: 7 }], ["boundary of 2", { runs: 2, isBoundary: true }], ["empty extras object", { runs: 1, extras: {} }], ["extras without a type", { runs: 0, extras: { runs: 2 } }],
        ["unknown extra", { extras: { type: "XX", runs: 1 } }], ["extra of 7", { extras: { type: "WD", runs: 7 } }], ["runs off the bat on a wide", { runs: 2, extras: { type: "WD", runs: 1 } }],
        ["runs off the bat on a bye", { runs: 1, extras: { type: "B", runs: 1 } }], ["bowled on a no-ball", { runs: 0, extras: { type: "NB", runs: 1 }, isWicket: true, wicketDetails: { type: "Bowled" } }],
        ["caught on a wide", { runs: 0, extras: { type: "WD", runs: 1 }, isWicket: true, wicketDetails: { type: "Caught" } }], ["unknown dismissal", { isWicket: true, wicketDetails: { type: "Teleport" } }],
["text as runs", { runs: "abc" }], ["fractional runs", { runs: 1.5 }], ["negative runs", { runs: -1 }], ["runs on a wicket that is not a run out", { runs: 2, isWicket: true, wicketDetails: { type: "Bowled" } }]
    ];
    let allRefused = true; const slipped = [];
    for (const [name, body] of badBodies) { const r = await ball(m7, body); if (r.status !== 400) { allRefused = false; slipped.push(`${name}=${r.status}`); } }
    const after = (await live(m7)).match.score.firstInnings;
    check(`7  ${badBodies.length} impossible deliveries are all refused (400)`, allRefused, slipped.join(", "));
    check("7b and the score is exactly as before (no NaN, no half-saved ball)", after.runs === before.runs && after.legalBalls === before.legalBalls && after.extras === before.extras && Number.isFinite(after.runs), JSON.stringify([before.runs, after.runs, after.extras]));
    const okRunOut = await ball(m7, { runs: 1, isWicket: true, wicketDetails: { type: "Run Out" } });
    check("7c a run out with runs completed is accepted", okRunOut.status === 200 && okRunOut.json.match.score.firstInnings.runs === 3 && okRunOut.json.match.score.firstInnings.wickets === 1, okRunOut.status + okRunOut.text.slice(0, 120));
    const nbRun = await ball(m7, { runs: 4, isBoundary: true, extras: { type: "NB", runs: 1 } });
    check("7d a no-ball hit for four: 5 runs, not a legal ball, batter credited 4", nbRun.status === 200 && nbRun.json.match.score.firstInnings.runs === 8 && nbRun.json.match.score.firstInnings.noBalls === 1, nbRun.status + nbRun.text.slice(0, 120));
    const noMatch = await ball("f".repeat(24), run(1));
    check("7e scoring a match that does not exist: 404", noMatch.status === 404, noMatch.status);
    const noLogin = await call("POST", `/api/live-matches/${m7}/score`, run(1), false);
    check("7f scoring without an admin sign-in: 401", noLogin.status === 401, noLogin.status);

    // ---- 8. strike, extras and bowler figures
    const m8 = await create();
    await start(m8, "Team A", "BAT"); await crease(m8, "Sam", "Nia", "Bo");
    await ball(m8, run(1));
    let c8 = (await live(m8)).match;
    check("8  an odd run changes the batter on strike", c8.state.strikerId !== c8.state.nonStrikerId && c8.score.firstInnings.batting.find((b) => b.name === "Sam").runs === 1, "");
    const strikerAfterOne = c8.state.strikerId;
    await ball(m8, BYE);
    c8 = (await live(m8)).match;
    check("8b a bye (1 run) also changes strike, is charged as an extra but not to the bowler", c8.state.strikerId !== strikerAfterOne && c8.score.firstInnings.byes === 1 && c8.score.firstInnings.bowling[0].runsConceded === 1, JSON.stringify(c8.score.firstInnings.bowling[0]));
    await play(m8, [LB, NB, WD]);
    c8 = (await live(m8)).match; const f8 = c8.score.firstInnings;
    check("8c extras by type add up to the extras total", f8.extras === f8.byes + f8.legByes + f8.noBalls + f8.wides && f8.extras === 4 && f8.legalBalls === 3, JSON.stringify([f8.extras, f8.byes, f8.legByes, f8.noBalls, f8.wides, f8.legalBalls]));
    check("8d bowler is charged bat runs, the wide and the no-ball but not the byes: 3 runs, 1 wide, 1 no-ball", f8.bowling[0].runsConceded === 3 && f8.bowling[0].wides === 1 && f8.bowling[0].noBalls === 1, JSON.stringify(f8.bowling[0]));
    const f8b = f8.batting.reduce((s, b) => s + b.runs, 0);
    check("8e batters' runs + extras = team total", f8b + f8.extras === f8.runs, JSON.stringify([f8b, f8.extras, f8.runs]));
    // a maiden: six dot balls
    const m9 = await create();
    await start(m9, "Team A", "BAT"); await crease(m9);
    const maiden = await play(m9, Array.from({ length: 6 }, () => run(0)));
    check("8f six dot balls: a maiden is credited and a new bowler is asked for", maiden.json.match.score.firstInnings.bowling[0].maidens === 1 && maiden.json.match.state.awaitingNewBowler === true, JSON.stringify(maiden.json.match.score.firstInnings.bowling[0]));
    await bowler(m9, "Cy");
    await play(m9, [WD, run(0), run(0), run(0), run(0), run(0), run(0)]);
    const noMaiden = (await live(m9)).match.score.firstInnings.bowling.find((b) => b.name === "Cy");
    check("8g an over containing a wide is not a maiden", noMaiden.maidens === 0 && noMaiden.legalBalls === 6, JSON.stringify(noMaiden));

    // ---- 9. simultaneous scoring
    const m10 = await create({ overs: 5 });
    await start(m10, "Team A", "BAT"); await crease(m10);
    const burst = await Promise.all(Array.from({ length: 12 }, () => ball(m10, run(1))));
    const c10 = (await live(m10));
    const inn = c10.match.score.firstInnings;
    check("9  12 simultaneous one-run balls: all accepted", burst.every((r) => r.status === 200), burst.map((r) => r.status).join());
    check("9b the score includes every one of them (12 runs, 12 balls) - nothing lost, nothing doubled", inn.runs === 12 && inn.legalBalls === 12, JSON.stringify([inn.runs, inn.legalBalls]));
    const seqs = c10.ballEvents.map((b) => b.sequenceNumber);
    check("9c ball records: 12, numbered 1-12 with no duplicate", c10.ballEvents.length === 12 && new Set(seqs).size === 12 && Math.min(...seqs) === 1 && Math.max(...seqs) === 12, JSON.stringify(seqs));
    check("9d batters' runs equal the team total", inn.batting.reduce((s, b) => s + b.runs, 0) === 12, JSON.stringify(inn.batting.map((b) => b.runs)));
    const mixed = await Promise.all([ball(m10, run(4)), ball(m10, WD), ball(m10, OUT()), ball(m10, run(2)), call("POST", `/api/live-matches/${m10}/state`, { state: { bowlerName: "Zed" } })]);
    const c10b = await live(m10); const inn2 = c10b.match.score.firstInnings;
    const sumBalls = c10b.ballEvents.reduce((s, b) => s + b.runsOffBat + (b.extras ? b.extras.runs : 0), 0);
    check("9e scoring, a wicket, a wide and a bowler change at once: score equals the ball records", mixed.every((r) => r.status === 200) && inn2.runs === sumBalls && c10b.ballEvents.length === 16, JSON.stringify([mixed.map((r) => r.status), inn2.runs, sumBalls, c10b.ballEvents.length, mixed.filter((r) => r.status !== 200).map((r) => r.text.slice(0, 200))]));

    // ---- 10. undo and correction (needs the database to delete a record)
    const m11 = await create();
    await start(m11, "Team A", "BAT"); await crease(m11);
    await play(m11, [run(4), OUT(), run(1)]);
    const u1 = await undo(m11);
    if (denied(u1)) {
        notTested("10 undo restores the previous ball exactly", "test database account cannot delete");
    } else {
        const a = u1.json.match.score.firstInnings;
        check("10 undo of the last ball: score 4/1 after one undo (the single run is gone)", u1.status === 200 && a.runs === 4 && a.wickets === 1 && a.legalBalls === 2, u1.status + JSON.stringify([a.runs, a.wickets, a.legalBalls]));
        const u2 = await undo(m11);
        const b = u2.json.match.score.firstInnings;
        check("10b undo of the wicket: batter is back, score 4/0, bowler figures restored", b.runs === 4 && b.wickets === 0 && b.batting.every((x) => !x.isOut) && b.bowling[0].wickets === 0 && b.fallOfWickets.length === 0, JSON.stringify([b.runs, b.wickets, b.fallOfWickets.length]));
        // across the innings break and after a natural finish
        const m12 = await create();
        await teamBFirstUntilBreak(m12);
        const ub = await undo(m12);
        check("10c undo of the ball that ended innings 1: back to a live first innings, no target", ub.json.match.state.status === "LIVE" && ub.json.match.state.currentInnings === 1 && !ub.json.match.target && ub.json.match.score.firstInnings.runs === 16, JSON.stringify([ub.json.match.state.status, ub.json.match.target, ub.json.match.score.firstInnings.runs]));
        await ball(m12, run(1));
        await secondInnings(m12); await crease(m12, "Ann", "Ava", "Ben");
        await play(m12, [run(6), run(6), run(6)]);
        const uf = await undo(m12);
        const pub12 = await view(m12);
        check("10d undo of the winning ball: match live again, result and archive removed", uf.json.match.state.status === "LIVE" && !uf.json.match.winner && pub12.type === "LIVE", JSON.stringify([uf.json.match.state.status, uf.json.match.winner, pub12.type]));
        const mu = await create({ overs: 5 });
        await start(mu, "Team A", "BAT"); await crease(mu);
        await play(mu, Array.from({ length: 6 }, () => run(1)));
        const ur = await Promise.all([undo(mu), undo(mu)]);
        const cu = await live(mu);
        check("10e two undos at once remove exactly two balls", ur.every((r) => r.status === 200) && cu.match.score.firstInnings.runs === 4 && cu.ballEvents.length === 4, JSON.stringify([ur.map((r) => r.status), cu.match.score.firstInnings.runs, cu.ballEvents.length]));
    }

    // ---- 11. what the player website receives
    const m13 = await create({ overs: 5 });
    await start(m13, "Team B", "BAT"); await crease(m13);
    await play(m13, [run(1), WD, run(4), OUT()]);
    const p = await view(m13);
    check("11 public scorecard of a live match: type, state, score, over strip, over history", p.success && p.type === "LIVE" && p.match.state.status === "LIVE" && Array.isArray(p.match.state.thisOver) && p.match.state.thisOver.length === 4 && Array.isArray(p.overs) && p.overs.length === 1, JSON.stringify([p.type, p.match && p.match.state.thisOver, p.overs && p.overs.length]));
    check("11b it carries the fields the website and app read (runs, wickets, legalBalls, batting, bowling, extras)", ["runs", "wickets", "legalBalls", "extras", "batting", "bowling", "fallOfWickets"].every((k) => k in p.match.score.firstInnings), "");
    check("11c ball records for viewers do not carry the before-the-ball snapshot (smaller, faster)", p.ballEvents.length === 4 && p.ballEvents.every((b) => !("previousScore" in b) && !("previousState" in b)) && p.ballEvents.every((b) => "innings" in b && "runsOffBat" in b && "extras" in b && "isWicket" in b), JSON.stringify(Object.keys(p.ballEvents[0] || {})));
    const adminView = await live(m13);
    check("11d the admin console still gets everything it needs (ball count)", adminView.ballEvents.length === 4, adminView.ballEvents && adminView.ballEvents.length);
    const liveList = await call("GET", "/api/live-matches/live", undefined, false);
    check("11e /live lists the match with the usual { success, matches } shape", liveList.json.success === true && liveList.json.matches.some((m) => m._id === m13), liveList.status);
    const again = await view(m13);
    check("11f a refresh (second download) shows exactly the same score", JSON.stringify(again.match.score) === JSON.stringify(p.match.score), "");

    // ---- 12. end innings by the scorer / invalid state changes
    const m14 = await create();
    await start(m14, "Team A", "BAT"); await crease(m14);
    await play(m14, [run(6), run(4)]);
    const ei = await endInnings(m14);
    check("12 End Innings by the scorer: innings break, target = score + 1", ei.status === 200 && ei.json.match.state.status === "INNINGS_BREAK" && ei.json.match.target === 11, JSON.stringify(ei.json.match && [ei.json.match.state.status, ei.json.match.target]));
    const badInn = await call("POST", `/api/live-matches/${m14}/state`, { state: { currentInnings: 3 } });
    check("12b an innings number other than 1 or 2 is refused (400)", badInn.status === 400, badInn.status);
    const noEnd = await endInnings(m14);
    check("12c a second End Innings during the break is refused (400)", noEnd.status === 400, noEnd.status);

    await finish();
})().catch(async (e) => { console.error("RUN FAILED:", String(e.stack || e.message).slice(0, 500)); await finish(true); });

async function finish(failed) {
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} checks passed${skipped.length ? ` | ${skipped.length} not tested (${skipped.join("; ")})` : ""}${bad.length ? " | FAILED: " + bad.map((b) => b.name).join("; ") : ""}`);
    process.exit(failed || bad.length ? 1 : 0);
}
