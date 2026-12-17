"use strict";

// P3: Live Match scoring. The REAL controller is called with the database replaced by an in-memory stand-in whose
// reads and writes take a little time (so requests that overlap really do overlap). Made-up teams only.
// Covers: who batted first, target and result, runs / wickets / overs / extras, strike and over strip, undo, End Match,
// simultaneous requests, failed saves, the events viewers receive, and records written by the older version.
// (The real-database run is tests/integration/liveScoring.integration.js.)
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const LiveMatch = require("../models/LiveMatch");
const BallEvent = require("../models/BallEvent");
const CompletedMatch = require("../models/CompletedMatch");
const C = require("../controllers/liveMatchController");

// ---------- in-memory stand-in ----------
const live = new Map();
const balls = new Map();
const done = new Map();
const events = [];
let failNextMatchSave = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RAW = { transform: false, depopulate: true, virtuals: false, getters: false, flattenObjectIds: false };
const clone = (x) => JSON.parse(JSON.stringify(x));

LiveMatch.prototype.save = async function save() {
    await sleep(2);
    if (failNextMatchSave) { failNextMatchSave = false; throw new Error("simulated save failure"); }
    const err = this.validateSync(); if (err) throw err;
    live.set(String(this._id), clone(this.toObject(RAW)));
    return this;
};
LiveMatch.prototype.deleteOne = async function deleteOne() { live.delete(String(this._id)); };
const liveDoc = (row) => LiveMatch.hydrate(clone(row));
const thenable = (fn) => { const q = { sort() { return q; }, select() { return q; }, then: (res, rej) => fn().then(res, rej) }; return q; };
LiveMatch.findById = (id) => thenable(async () => { await sleep(2); const r = live.get(String(id)); return r ? liveDoc(r) : null; });
LiveMatch.find = () => thenable(async () => [...live.values()].map(liveDoc));
LiveMatch.updateOne = async () => ({ modifiedCount: 1 });

const ballRows = (matchId) => [...(balls.get(String(matchId)) || new Map()).values()];
function ballDoc(row) {
    const doc = BallEvent.hydrate(clone(row));
    doc.deleteOne = async function deleteOne() { balls.get(String(this.matchId)).delete(String(this._id)); };
    return doc;
}
BallEvent.prototype.save = async function save() {
    await sleep(2);
    const err = this.validateSync(); if (err) throw err;
    if (!balls.has(String(this.matchId))) balls.set(String(this.matchId), new Map());
    balls.get(String(this.matchId)).set(String(this._id), clone(this.toObject(RAW)));
    return this;
};
BallEvent.findOne = ({ matchId }) => thenable(async () => { await sleep(1); const rows = ballRows(matchId).sort((a, b) => b.sequenceNumber - a.sequenceNumber); return rows[0] ? ballDoc(rows[0]) : null; });
BallEvent.find = ({ matchId }) => thenable(async () => ballRows(matchId).sort((a, b) => a.sequenceNumber - b.sequenceNumber).map(ballDoc));
BallEvent.deleteOne = async ({ _id }) => { for (const m of balls.values()) m.delete(String(_id)); };
BallEvent.deleteMany = async ({ matchId }) => { balls.delete(String(matchId)); };

CompletedMatch.findOne = ({ sourceMatchId }) => thenable(async () => done.get(String(sourceMatchId)) || null);
CompletedMatch.findOneAndUpdate = async ({ sourceMatchId }, update) => {
    const key = String(sourceMatchId);
    const existing = done.get(key) || { _id: new mongoose.Types.ObjectId(), ...update.$setOnInsert };
    const merged = { ...existing, ...update.$set };
    done.set(key, merged);
    return merged;
};
CompletedMatch.deleteOne = async ({ sourceMatchId }) => { done.delete(String(sourceMatchId)); };
CompletedMatch.deleteMany = async () => {};

function fakeIo() {
    return { to: (room) => ({ emit: (name, data) => events.push({ room, name, data }) }), emit: (name, data) => events.push({ room: "ALL", name, data }) };
}
async function call(handler, params, body = {}) {
    const out = {};
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; if (!out.status) out.status = 200; return res; } };
    await handler({ params, body, app: { get: (k) => (k === "io" ? fakeIo() : undefined) } }, res);
    return out;
}

beforeEach(() => { live.clear(); balls.clear(); done.clear(); events.length = 0; failNextMatchSave = false; });

// ---------- helpers ----------
const LIONS = "Lions";
const TIGERS = "Tigers";
async function newMatch(extra = {}) {
    const r = await call(C.createMatch, {}, {
        matchName: "Test match", format: "Custom", overs: 2, scheduledAt: new Date().toISOString(),
        teamA: { name: LIONS, shortName: "LIO" }, teamB: { name: TIGERS, shortName: "TIG" }, ...extra
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return String(r.body.match._id);
}
const start = (id, wonBy, decision) => {
    const batting = decision === "BAT" ? wonBy : wonBy === "Team A" ? "Team B" : "Team A";
    return call(C.updateMatchState, { id }, { toss: { wonBy, decision }, state: { status: "LIVE", battingTeamId: batting, bowlingTeamId: batting === "Team A" ? "Team B" : "Team A" } });
};
const crease = (id, s = "Sam", n = "Nia", b = "Bo") => call(C.updateMatchState, { id }, { state: { strikerName: s, nonStrikerName: n, bowlerName: b } });
const bowlerIs = (id, name) => call(C.updateMatchState, { id }, { state: { bowlerName: name } });
const secondInnings = (id) => call(C.updateMatchState, { id }, { state: { status: "LIVE" } });
const ball = (id, body) => call(C.scoreBall, { id }, body);
const undo = (id) => call(C.undoLastBall, { id });
const endMatch = (id) => call(C.completeMatch, { id });
const endInnings = (id) => call(C.endInnings, { id });
const run = (n) => ({ runs: n, isBoundary: n === 4 || n === 6 });
const WD = { runs: 0, extras: { type: "WD", runs: 1 } };
const NB = { runs: 0, extras: { type: "NB", runs: 1 } };
const BYE = { runs: 0, extras: { type: "B", runs: 1 } };
const LB = { runs: 0, extras: { type: "LB", runs: 1 } };
const OUT = (type = "Bowled") => ({ runs: 0, isWicket: true, wicketDetails: { type } });
async function play(id, list) { let last; for (const b of list) { last = await ball(id, b); assert.equal(last.status, 200, JSON.stringify([b, last.body])); } return last; }
const row = (id) => live.get(String(id));
const FIRST = [run(4), run(6), run(1), run(0), run(2), run(0), WD, run(1), run(0), run(0), OUT(), run(1), run(1)]; // 17/1 in 2.0 overs
async function tigersBatFirstToBreak(id) { await start(id, "Team A", "BOWL"); await crease(id); return play(id, FIRST); }

// ---------- who batted first / innings / target ----------
test("toss decides who bats first, whichever team that is", async () => {
    const a = await newMatch(); await start(a, "Team A", "BAT");
    assert.equal(row(a).state.battingTeamId, "Team A");
    const b = await newMatch(); await start(b, "Team A", "BOWL");
    assert.equal(row(b).state.battingTeamId, "Team B");
    const c = await newMatch(); await start(c, "Team B", "BAT");
    assert.equal(row(c).state.battingTeamId, "Team B");
});

test("a toss sent without the batting side still works out who bats", async () => {
    const id = await newMatch();
    const r = await call(C.updateMatchState, { id }, { toss: { wonBy: "Team A", decision: "BOWL" }, state: { status: "LIVE" } });
    assert.equal(r.body.match.state.battingTeamId, "Team B");
    assert.equal(r.body.match.state.bowlingTeamId, "Team A");
});

test("innings 1 ends on the overs, sets the target (runs + 1) and swaps the teams", async () => {
    const id = await newMatch();
    const r = await tigersBatFirstToBreak(id);
    const m = r.body.match;
    assert.equal(m.score.firstInnings.runs, 17);
    assert.equal(m.score.firstInnings.wickets, 1);
    assert.equal(m.score.firstInnings.legalBalls, 12);
    assert.equal(m.state.status, "INNINGS_BREAK");
    assert.equal(m.target, 18);
    assert.equal(m.state.battingTeamId, "Team A");
    assert.equal((await ball(id, run(1))).status, 400, "no scoring during the break");
});

test("a team with 0 runs sets a target of 1", async () => {
    const id = await newMatch({ overs: 1 }); await start(id, "Team A", "BAT"); await crease(id);
    const r = await play(id, Array.from({ length: 6 }, () => run(0)));
    assert.equal(r.body.match.target, 1);
});

test("innings 2 starts clean and uses the other team's players", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    const m = row(id);
    assert.equal(m.state.status, "LIVE"); assert.equal(m.state.currentInnings, 2);
    assert.deepEqual(m.score.secondInnings.batting.map((b) => b.name).sort(), ["Ann", "Ava"]);
    assert.ok(m.teamA.players.some((p) => p.name === "Ann"), "chasing side's players go on the chasing side's roster (Team A)");
    assert.ok(m.teamB.players.some((p) => p.name === "Sam"));
});

// ---------- results ----------
test("chase reached: the CHASING side wins, by the wickets in hand (10 for an ordinary match)", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6)]);
    assert.equal(row(id).state.status, "LIVE");
    const r = await ball(id, run(6));
    assert.equal(r.body.match.state.status, "COMPLETED");
    assert.equal(r.body.match.winner, LIONS);
    assert.equal(r.body.match.resultText, "Lions won by 10 wickets");
    const archive = done.get(id);
    assert.equal(archive.winner, LIONS);
    assert.equal(archive.scorecards.firstInnings.team, TIGERS);
    assert.equal(archive.scorecards.secondInnings.team, LIONS);
});

test("chase falls short: the side that batted first wins by the run margin", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    const r = await play(id, Array.from({ length: 12 }, () => run(1)));
    assert.equal(r.body.match.winner, TIGERS);
    assert.equal(r.body.match.resultText, "Tigers won by 5 runs");
});

test("exactly one run short is 'by 1 run' (singular), level scores are a tie", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    const short = await play(id, [run(4), run(4), run(4), run(4), run(0), run(0), run(0), run(0), run(0), run(0), run(0), run(0)]);
    assert.equal(short.body.match.resultText, "Tigers won by 1 run");
    const t = await newMatch(); await tigersBatFirstToBreak(t);
    await secondInnings(t); await crease(t, "Ann", "Ava", "Ben");
    const tie = await play(t, [run(4), run(4), run(4), run(4), run(1), run(0), run(0), run(0), run(0), run(0), run(0), run(0)]);
    assert.equal(tie.body.match.winner, "Tie");
    assert.equal(tie.body.match.resultText, "Match Tied");
});

test("chase won on the very last ball is a win, not a tie or a loss", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    const r = await play(id, [...Array.from({ length: 10 }, () => run(1)), run(2), run(6)]); // 10 + 2 + 6 = 18 = the target, on ball 12
    assert.equal(r.body.match.winner, LIONS);
    assert.equal(r.body.match.resultText, "Lions won by 10 wickets");
});

test("a team of fewer players: all out at the match's own wicket limit, margin counted from it", async () => {
    const bad = await call(C.createMatch, {}, { matchName: "x", format: "Custom", overs: 2, scheduledAt: new Date().toISOString(), maxWickets: 0, teamA: { name: "a", shortName: "A" }, teamB: { name: "b", shortName: "B" } });
    assert.equal(bad.status, 400);
    const id = await newMatch({ maxWickets: 2 });
    await start(id, "Team A", "BAT"); await crease(id);
    const out = await play(id, [run(1), OUT(), run(1), OUT()]);
    assert.equal(out.body.match.state.status, "INNINGS_BREAK");
    assert.equal(out.body.match.target, 3);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    const win = await play(id, [OUT(), run(4)]);
    assert.equal(win.body.match.resultText, "Tigers won by 1 wicket");
});

test("older matches without a wicket limit still end at 10 wickets", async () => {
    const id = await newMatch(); await start(id, "Team A", "BAT"); await crease(id);
    const seed = row(id); delete seed.maxWickets; live.set(id, seed);
    const r = await play(id, Array.from({ length: 9 }, () => OUT()));
    assert.equal(r.body.match.state.status, "LIVE");
    const last = await ball(id, OUT());
    assert.equal(last.body.match.state.status, "INNINGS_BREAK");
});

test("ending the innings by hand: target is score + 1, once only", async () => {
    const id = await newMatch(); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(6), run(4)]);
    const r = await endInnings(id);
    assert.equal(r.body.match.target, 11);
    assert.equal(r.body.match.state.battingTeamId, "Team B");
    assert.equal((await endInnings(id)).status, 400);
});

test("ending the chase by hand uses the same result rules", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(2)]);
    const r = await endInnings(id);
    assert.equal(r.body.match.state.status, "COMPLETED");
    assert.equal(r.body.match.winner, TIGERS);
    assert.equal(r.body.match.resultText, "Tigers won by 15 runs");
});

// ---------- End Match ----------
test("End Match while Team B batted first: the winner follows the scores, not 'Team A'", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(1), run(2)]); // Lions 3, Tigers 17
    const r = await endMatch(id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.match.winner, TIGERS);
    assert.equal(r.body.match.resultText, "Tigers won by 14 runs");
    assert.equal(r.body.match.scorecards.firstInnings.team, TIGERS);
    assert.equal(r.body.match.scorecards.secondInnings.team, LIONS);
    assert.equal(live.has(id), false, "the live record is removed, as before");
    assert.equal(ballRows(id).length, 15, "the ball records are kept");
});

test("End Match while Team A batted first gives the same, mirrored answer", async () => {
    const id = await newMatch(); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(6), run(4)]);
    await endInnings(id); await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(4)]);
    const r = await endMatch(id);
    assert.equal(r.body.match.winner, LIONS);
    assert.equal(r.body.match.resultText, "Lions won by 6 runs");
});

test("End Match with the second side level: tie; with no ball bowled in the chase: no result, no winner", async () => {
    const id = await newMatch(); await start(id, "Team B", "BAT"); await crease(id);
    await play(id, [run(4), run(2)]);
    await endInnings(id); await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6)]);
    const tie = await endMatch(id);
    assert.equal(tie.body.match.winner, "Tie");
    const m = await newMatch(); await start(m, "Team A", "BAT"); await crease(m);
    await play(m, [run(6)]);
    const none = await endMatch(m);
    assert.equal(none.body.match.winner, null);
    assert.equal(none.body.match.resultText, "Match ended - no result");
    const brk = await newMatch(); await start(brk, "Team A", "BAT"); await crease(brk);
    await play(brk, [run(6)]); await endInnings(brk);
    assert.equal((await endMatch(brk)).body.match.resultText, "Match ended - no result", "in the innings break nobody has chased yet");
    const empty = await newMatch();
    assert.equal((await endMatch(empty)).body.match.resultText, "Match ended - no result");
});

test("End Match on a match that already finished keeps its own result", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6), run(6)]);
    const r = await endMatch(id);
    assert.equal(r.body.match.resultText, "Lions won by 10 wickets");
    assert.equal(done.size, 1, "one archive record, not two");
});

test("archived ball history carries player names", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6), run(6)]);
    const history = done.get(id).ballHistory;
    assert.ok(history.length >= 15);
    assert.ok(history.every((h) => !/^[a-f0-9]{24}$/i.test(h.strikerName)));
    assert.ok(history.some((h) => h.strikerName === "Sam" && h.bowlerName === "Bo"));
    assert.ok(history.some((h) => h.strikerName === "Ann" && h.bowlerName === "Ben"));
});

// ---------- runs, wickets, overs, extras ----------
test("a wide is a run and an extra, not a legal ball; a no-ball hit for four is 5 runs, 0 legal balls", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    let r = await ball(id, WD);
    let i = r.body.match.score.firstInnings;
    assert.deepEqual([i.runs, i.extras, i.wides, i.legalBalls], [1, 1, 1, 0]);
    r = await ball(id, { runs: 4, isBoundary: true, extras: { type: "NB", runs: 1 } });
    i = r.body.match.score.firstInnings;
    assert.deepEqual([i.runs, i.extras, i.noBalls, i.legalBalls], [6, 2, 1, 0]);
    assert.equal(i.batting.find((b) => b.name === "Sam").runs, 4);
    assert.equal(i.batting.find((b) => b.name === "Sam").fours, 1);
});

test("byes and leg byes: team extras, balls faced, not charged to the bowler, strike changes", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    const before = row(id).state.strikerId;
    let r = await ball(id, BYE);
    let i = r.body.match.score.firstInnings;
    assert.deepEqual([i.runs, i.byes, i.legalBalls], [1, 1, 1]);
    assert.equal(i.bowling[0].runsConceded, 0);
    assert.notEqual(row(id).state.strikerId, before, "one bye changes the strike");
    r = await ball(id, LB);
    i = r.body.match.score.firstInnings;
    assert.deepEqual([i.legByes, i.extras], [1, 2]);
    assert.equal(i.bowling[0].runsConceded, 0);
});

test("extras by type always add up to the extras total, batters + extras = team total", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(1), BYE, LB, NB, WD, run(4), run(0), OUT()]);
    const i = row(id).score.firstInnings;
    assert.equal(i.extras, i.byes + i.legByes + i.noBalls + i.wides);
    assert.equal(i.batting.reduce((s, b) => s + b.runs, 0) + i.extras, i.runs);
});

test("odd runs and the end of an over change the strike; a wicket clears the batter's place", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    const [s0, n0] = [row(id).state.strikerId, row(id).state.nonStrikerId];
    await ball(id, run(1));
    assert.deepEqual([row(id).state.strikerId, row(id).state.nonStrikerId], [n0, s0]);
    await ball(id, run(2));
    assert.equal(row(id).state.strikerId, n0, "two runs: no change");
    await play(id, [run(0), run(0), run(0), run(0)]);
    assert.equal(row(id).state.strikerId, s0, "end of over: ends swap");
    await bowlerIs(id, "Cy");
    await ball(id, OUT());
    assert.equal(row(id).state.strikerId, null);
    assert.equal(row(id).state.awaitingNewBatter, true);
    assert.equal(row(id).score.firstInnings.batting.find((b) => b.playerId === s0).isOut, true);
});

test("a wide where the batters run (wide + 2 more) changes nothing, wide + 1 more swaps them", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    const s0 = row(id).state.strikerId;
    await ball(id, { runs: 0, extras: { type: "WD", runs: 3 } });
    assert.equal(row(id).state.strikerId, s0, "wide + 2 run = even");
    await ball(id, { runs: 0, extras: { type: "WD", runs: 2 } });
    assert.notEqual(row(id).state.strikerId, s0, "wide + 1 run = odd");
});

test("over strip: wide first in an over stays in the strip, the strip restarts after 6 legal balls, maidens are right", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    const maiden = await play(id, Array.from({ length: 6 }, () => run(0)));
    assert.equal(maiden.body.match.score.firstInnings.bowling[0].maidens, 1);
    assert.equal(maiden.body.match.state.awaitingNewBowler, true);
    await bowlerIs(id, "Cy");
    let r = await ball(id, WD);
    assert.deepEqual(r.body.match.state.thisOver, ["Wd"]);
    r = await ball(id, run(0));
    assert.deepEqual(r.body.match.state.thisOver, ["Wd", "•"], "the wide is not erased by the next ball");
    await play(id, [run(0), run(0), run(0), run(0), run(0)]);
    const cy = row(id).score.firstInnings.bowling.find((b) => b.name === "Cy");
    assert.equal(cy.legalBalls, 6);
    assert.equal(cy.maidens, 0, "an over with a wide is not a maiden");
    const next = await ball(id, run(1));
    assert.deepEqual(next.body.match.state.thisOver, ["1"], "new over, new strip");
});

test("bowler figures: bat runs, wides and no-balls are charged; wickets only for the dismissals a bowler gets", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(4), WD, NB, OUT("Bowled")]);
    await call(C.updateMatchState, { id }, { state: { strikerName: "Dee" } });
    await ball(id, { runs: 1, isWicket: true, wicketDetails: { type: "Run Out" } });
    const b = row(id).score.firstInnings.bowling[0];
    assert.equal(b.runsConceded, 4 + 1 + 1 + 0 + 1);
    assert.deepEqual([b.wides, b.noBalls, b.wickets], [1, 1, 1], "a run out is not the bowler's wicket");
    assert.equal(row(id).score.firstInnings.wickets, 2);
});

test("fall of wickets is recorded with the score and the over", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(4), run(1), OUT()]);
    const f = row(id).score.firstInnings.fallOfWickets;
    assert.equal(f.length, 1);
    assert.deepEqual([f[0].wicketNumber, f[0].runs, f[0].oversDisplay], [1, 5, "0.3"]);
});

// ---------- validation ----------
test("impossible deliveries are refused and change nothing", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(2)]);
    const before = JSON.stringify([row(id).score, ballRows(id).length]);
    const bad = [
        { runs: 7 }, { runs: 2, isBoundary: true }, { runs: 1, extras: {} }, { runs: 0, extras: { runs: 2 } }, { extras: { type: "XX", runs: 1 } }, { extras: { type: "WD", runs: 7 } },
        { runs: 0, extras: "wide" }, { runs: 2, extras: { type: "WD", runs: 1 } }, { runs: 1, extras: { type: "B", runs: 1 } }, { runs: 1, extras: { type: "LB", runs: 1 } },
        { runs: 0, extras: { type: "NB", runs: 1 }, isWicket: true, wicketDetails: { type: "Bowled" } }, { runs: 0, extras: { type: "WD", runs: 1 }, isWicket: true, wicketDetails: { type: "Caught" } },
        { isWicket: true, wicketDetails: { type: "Teleport" } }, { runs: "abc" }, { runs: 1.5 }, { runs: -1 }, { runs: 2, isWicket: true, wicketDetails: { type: "Bowled" } }
    ];
    for (const b of bad) assert.equal((await ball(id, b)).status, 400, JSON.stringify(b));
    assert.equal(JSON.stringify([row(id).score, ballRows(id).length]), before);
    assert.equal((await ball(id, { runs: 0, extras: { type: "NB", runs: 1 }, isWicket: true, wicketDetails: { type: "Run Out" } })).status, 200, "run out off a no-ball is fine");
    assert.equal((await ball(id, { runs: 0, extras: { type: "WD", runs: 1 }, isWicket: true, wicketDetails: { type: "Stumped" } })).status, 200, "stumped off a wide is fine");
    assert.equal((await ball(id, { isWicket: true })).status, 200, "a wicket with no type is still recorded (as before)");
});

test("not live, unknown match, bad innings number", async () => {
    const id = await newMatch();
    assert.equal((await ball(id, run(1))).status, 400, "not started");
    assert.equal((await ball("f".repeat(24), run(1))).status, 404);
    await start(id, "Team A", "BAT");
    assert.equal((await call(C.updateMatchState, { id }, { state: { currentInnings: 3 } })).status, 400);
    assert.equal((await call(C.updateMatchState, { id }, { state: { currentInnings: 0 } })).status, 400);
    assert.equal((await call(C.updateMatchState, { id }, { state: { currentInnings: 2 } })).status, 200, "1 and 2 are fine");
});

// ---------- undo ----------
test("undo restores score, wickets, overs, strip, players and removes the ball record", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(4), OUT(), run(1)]);
    const afterTwo = (await undo(id)).body.match;
    assert.deepEqual([afterTwo.score.firstInnings.runs, afterTwo.score.firstInnings.wickets, afterTwo.score.firstInnings.legalBalls], [4, 1, 2]);
    assert.equal(ballRows(id).length, 2);
    const afterOne = (await undo(id)).body.match;
    const i = afterOne.score.firstInnings;
    assert.deepEqual([i.runs, i.wickets, i.legalBalls, i.fallOfWickets.length], [4, 0, 1, 0]);
    assert.ok(i.batting.every((b) => !b.isOut));
    assert.equal(i.bowling[0].wickets, 0);
    assert.deepEqual(afterOne.state.thisOver, ["4"]);
    assert.equal(afterOne.state.awaitingNewBatter, false);
    assert.ok(afterOne.state.strikerId && afterOne.state.nonStrikerId);
    (await undo(id)); assert.equal((await undo(id)).status, 400, "nothing left to undo");
    assert.equal(row(id).score.firstInnings.runs, 0);
});

test("undo of the ball that ended innings 1 goes back into the first innings with no target", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    const m = (await undo(id)).body.match;
    assert.deepEqual([m.state.status, m.state.currentInnings, m.state.battingTeamId, m.target], ["LIVE", 1, "Team B", null]);
    assert.equal(m.score.firstInnings.runs, 16);
    await ball(id, run(1));
    assert.equal(row(id).state.status, "INNINGS_BREAK", "and it can end again");
    assert.equal(row(id).target, 18);
});

test("undo of the winning ball reopens the match and removes the result and the archive", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6), run(6)]);
    assert.equal(done.size, 1);
    const m = (await undo(id)).body.match;
    assert.equal(m.state.status, "LIVE");
    assert.equal(m.winner, null);
    assert.equal(m.resultText, null);
    assert.equal(done.size, 0);
    const again = await ball(id, run(6));
    assert.equal(again.body.match.winner, LIONS, "and it can finish again");
    assert.equal(done.size, 1);
});

test("undo after a tie / short chase puts the result back to 'not finished'", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, Array.from({ length: 12 }, () => run(1)));
    assert.equal(row(id).winner, TIGERS);
    await undo(id);
    assert.equal(row(id).state.status, "LIVE");
    assert.equal(row(id).winner, null);
    assert.equal(row(id).score.secondInnings.legalBalls, 11);
});

test("undo on a match scored by the older version (no wicket limit, no batter cards) still works", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT");
    await play(id, [run(4), run(2)]); // no players set: team-total-only scoring
    const r = await undo(id);
    assert.equal(r.status, 200);
    assert.equal(r.body.match.score.firstInnings.runs, 4);
    assert.equal(r.body.match.score.firstInnings.batting.length, 0);
});

// ---------- simultaneous requests and failures ----------
test("12 balls scored at the same moment: every one counts, none is lost or doubled", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    const rs = await Promise.all(Array.from({ length: 12 }, () => ball(id, run(1))));
    assert.ok(rs.every((r) => r.status === 200));
    const i = row(id).score.firstInnings;
    assert.deepEqual([i.runs, i.legalBalls], [12, 12]);
    const seqs = ballRows(id).map((b) => b.sequenceNumber).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: 12 }, (_, k) => k + 1));
    assert.equal(i.batting.reduce((s, b) => s + b.runs, 0), 12);
});

test("scoring, a wicket, a wide, a bowler change and an undo all at once leave a consistent match", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(1), run(1)]);
    const rs = await Promise.all([ball(id, run(4)), ball(id, WD), ball(id, OUT()), bowlerIs(id, "Zed"), undo(id), ball(id, run(2))]);
    assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
    const i = row(id).score.firstInnings;
    const recs = ballRows(id);
    assert.equal(i.runs, recs.reduce((s, b) => s + b.runsOffBat + (b.extras ? b.extras.runs : 0), 0));
    assert.equal(i.legalBalls, recs.filter((b) => b.isLegalDelivery).length);
    assert.equal(new Set(recs.map((b) => b.sequenceNumber)).size, recs.length);
});

test("two undos at once remove exactly two balls", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, Array.from({ length: 6 }, () => run(1)));
    const rs = await Promise.all([undo(id), undo(id)]);
    assert.ok(rs.every((r) => r.status === 200));
    assert.equal(row(id).score.firstInnings.runs, 4);
    assert.equal(ballRows(id).length, 4);
});

test("two requests that would both end the match: one result, one archive", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6)]);
    const rs = await Promise.all([ball(id, run(6)), ball(id, run(6)), ball(id, run(6))]);
    assert.equal(rs.filter((r) => r.status === 200).length, 1, "the other two find the match already finished");
    assert.equal(done.size, 1);
    assert.equal(row(id).score.secondInnings.legalBalls, 3);
});

test("if the match cannot be saved, the ball record is not left behind", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(1), run(2)]);
    failNextMatchSave = true;
    const r = await ball(id, run(4));
    assert.equal(r.status, 500);
    assert.equal(ballRows(id).length, 2, "no orphan ball record");
    assert.equal(row(id).score.firstInnings.runs, 3);
    const u = await undo(id);
    assert.equal(u.body.match.score.firstInnings.runs, 1, "the next undo removes the real last ball (the 2)");
    const ok = await ball(id, run(4));
    assert.equal(ok.status, 200);
    assert.equal(row(id).score.firstInnings.runs, 5);
});

test("a request that fails does not block the next one for the same match", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    failNextMatchSave = true;
    const rs = await Promise.all([ball(id, run(1)), ball(id, run(2))]);
    assert.deepEqual(rs.map((r) => r.status), [500, 200]);
    assert.equal(row(id).score.firstInnings.runs, 2);
});

// ---------- what viewers receive ----------
test("every change tells viewers (room + everyone), a finished match announces itself once", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    events.length = 0;
    await ball(id, run(1)).catch(() => {}); // break: refused, nothing sent
    assert.equal(events.length, 0);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    events.length = 0;
    await ball(id, run(1));
    assert.ok(events.some((e) => e.room === `match:${id}` && e.name === "match:scoreUpdated"));
    assert.ok(events.some((e) => e.room === "ALL" && e.name === "match:scoreUpdated"));
    events.length = 0;
    await play(id, [run(6), run(6), run(6)]);
    assert.equal(events.filter((e) => e.room === "ALL" && e.name === "match:completed").length, 1);
    assert.equal(events.find((e) => e.room === "ALL" && e.name === "match:completed").data.winner, LIONS);
    events.length = 0;
    await undo(id);
    assert.ok(events.some((e) => e.name === "match:scoreUpdated" && e.data.state.status === "LIVE"), "viewers are told the match is live again");
});

test("End Match announces the finished match to everyone", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    events.length = 0;
    await endMatch(id);
    const e = events.find((x) => x.room === "ALL" && x.name === "match:completed");
    assert.ok(e, "everyone is told");
    assert.equal(e.data.resultText, "Match ended - no result");
});

test("public scorecards leave out the undo snapshots but keep every field screens read", async () => {
    const id = await newMatch({ overs: 5 }); await start(id, "Team A", "BAT"); await crease(id);
    await play(id, [run(1), WD, run(4), OUT()]);
    // the stand-in does not apply .select(), so check the field list the controller asks for
    const src = require("node:fs").readFileSync(require.resolve("../controllers/liveMatchController.js"), "utf8");
    assert.match(src, /BALL_PUBLIC_FIELDS = "-previousState -previousScore -previousTarget -previousWinner -previousResultText"/);
    assert.equal((src.match(/\.select\(BALL_PUBLIC_FIELDS\)/g) || []).length, 2, "public scorecard and admin details");
    assert.equal((await call(C.getMatchScorecard, { id })).body.type, "LIVE");
    const body = (await call(C.getMatchScorecard, { id })).body;
    assert.deepEqual(body.overs.map((o) => [o.innings, o.over, o.balls, o.runs, o.wickets]), [[1, 1, ["1", "Wd", "4", "W"], 6, 1]]);
});

test("a finished match is shown from its archive, and an old archive record is left exactly as it was", async () => {
    const id = await newMatch(); await tigersBatFirstToBreak(id);
    await secondInnings(id); await crease(id, "Ann", "Ava", "Ben");
    await play(id, [run(6), run(6), run(6)]);
    const body = (await call(C.getMatchScorecard, { id })).body;
    assert.equal(body.type, "COMPLETED");
    assert.equal(body.match.winner, LIONS);
    // an archive written by the older version is not touched by reading or by ending again
    const old = { _id: new mongoose.Types.ObjectId(), sourceMatchId: new mongoose.Types.ObjectId(), winner: "Team A", resultText: "Team A won", ballHistory: [{ strikerName: "6b21abcdef0123456789abcd" }] };
    done.set(String(old.sourceMatchId), old);
    const snapshot = JSON.stringify(old);
    await call(C.getMatchScorecard, { id: String(old.sourceMatchId) });
    assert.equal(JSON.stringify(done.get(String(old.sourceMatchId))), snapshot);
});
