const mongoose = require("mongoose");
const { redactPath } = require("../utils/logRedact");
const LiveMatch = require("../models/LiveMatch");
const BallEvent = require("../models/BallEvent");
const CompletedMatch = require("../models/CompletedMatch");

// --- UTILITY FUNCTIONS ---
function emitToRoom(req, matchId, eventName, data) {
  const io = req.app.get("io");
  if (!io) return;

  // Room-scoped emit (kept for the single-match detail view).
  io.to(`match:${matchId}`).emit(eventName, data);

  // The public Live page does not join any room, so also broadcast
  // score/state/lifecycle events to every connected client.
  if (matchId === "global") {
    io.emit(eventName, data);
  }
}

// Map a live LiveMatch team ({name, shortName, ...}) onto the
// CompletedMatch team snapshot shape ({nameSnapshot, ...}).
function snapshotTeam(team) {
  if (!team) return {};
  return {
    teamId: team._id ? String(team._id) : undefined,
    nameSnapshot: team.name || "",
    shortNameSnapshot: team.shortName || "",
    logoSnapshot: team.logo || "",
    players: (team.players || []).map((p) => ({
      originalPlayerId: p.playerId || (p._id ? String(p._id) : undefined),
      nameSnapshot: p.name || "",
      roleSnapshot: p.role || "",
      jerseyNumberSnapshot: p.jerseyNumber || "",
    })),
  };
}

function cloneValue(value) {
  if (!value) return value;
  return typeof value.toObject === "function"
    ? value.toObject()
    : JSON.parse(JSON.stringify(value));
}

function oversDisplay(legalBalls = 0) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function teamNameFor(match, slot) {
  const team = slot === "Team A" ? match.teamA : slot === "Team B" ? match.teamB : null;
  return team?.name || team?.shortName || slot || "Team";
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

// ---------------------------------------------------------------------------
// ONE REQUEST AT A TIME PER MATCH
// Scoring a ball reads the whole match, changes it and writes it back. Two requests for the same match at the same
// moment (two scorers, a double tap, a retry on a bad connection) would both read the same score and one would
// overwrite the other. Every request that changes a match therefore waits for the one before it.
// ---------------------------------------------------------------------------
const matchQueues = new Map();
function withMatchLock(key, task) {
  const previous = matchQueues.get(key) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(() => {}, () => {});
  matchQueues.set(key, tail);
  tail.then(() => { if (matchQueues.get(key) === tail) matchQueues.delete(key); });
  return run;
}
function locked(handler) {
  return (req, res) => withMatchLock(String(req.params.id), () => handler(req, res));
}

// An unexpected failure is written to the server log (what, which request) so a rare error can be traced. Nothing
// secret is printed: no addresses, no request body.
function logLiveError(req, err) {
  const text = String((err && err.message) || err).replace(/mongodb(\+srv)?:\/\/\S+/gi, "[address hidden]").split("\n")[0].slice(0, 200);
  console.error(`[live-match] ${req.method} ${redactPath(String(req.originalUrl || req.url || "").split("?")[0])} failed: ${(err && err.name) || "Error"}: ${text}`);
}

// Wickets that end an innings: the match's own setting (1-10), 10 for older matches.
function wicketLimit(match) {
  const n = Number(match && match.maxWickets);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 10;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const otherSlot = (slot) => (slot === "Team A" ? "Team B" : slot === "Team B" ? "Team A" : null);

// Which side batted FIRST ("Team A" / "Team B"). Never assume it is Team A: the toss decides.
function firstBattingSlot(match) {
  const st = match.state || {};
  if (st.currentInnings === 2) {
    if (st.bowlingTeamId) return st.bowlingTeamId;
    if (st.battingTeamId) return otherSlot(st.battingTeamId);
  } else if (st.battingTeamId) {
    return st.battingTeamId;
  }
  const toss = match.toss || {};
  if (toss.wonBy && toss.decision) return toss.decision === "BAT" ? toss.wonBy : otherSlot(toss.wonBy);
  return "Team A";
}

// The result of a chase (second innings) given the runs/wickets so far. Used when the chase ends by itself and when
// the match is ended early, so both always agree.
function chaseOutcome(match, { runs, wickets, chasingSlot, target }) {
  const chasing = teamNameFor(match, chasingSlot);
  const defending = teamNameFor(match, otherSlot(chasingSlot));
  if (runs >= target) {
    return { winner: chasing, resultText: `${chasing} won by ${plural(Math.max(0, wicketLimit(match) - wickets), "wicket")}` };
  }
  if (runs === target - 1) return { winner: "Tie", resultText: "Match Tied" };
  return { winner: defending, resultText: `${defending} won by ${plural(target - 1 - runs, "run")}` };
}

const inningsScoreFirstRuns = (match) => match.score?.firstInnings?.runs || 0;

// A result for a match the scorer ends before it finishes by itself. If the chasing side has not faced a ball there is
// nothing to compare, so the result is "no result" (no winner) instead of guessing.
function earlyEndOutcome(match) {
  const first = match.score?.firstInnings || {};
  const second = match.score?.secondInnings || {};
  const chasingStarted = match.state?.currentInnings === 2 && ((second.legalBalls || 0) > 0 || (second.runs || 0) > 0 || (second.wickets || 0) > 0);
  if (!chasingStarted) return { winner: null, resultText: "Match ended - no result" };
  const chasingSlot = otherSlot(firstBattingSlot(match));
  return chaseOutcome(match, { runs: second.runs || 0, wickets: second.wickets || 0, chasingSlot, target: (first.runs || 0) + 1 });
}

// Name of a player of this match from any id stored on a ball (for the archive's ball history).
function playerNameAnywhere(match, id) {
  if (!id) return "";
  return rosterPlayerName(match, "Team A", id, "") || rosterPlayerName(match, "Team B", id, "") || "";
}

// ---------------------------------------------------------------------------
// PLAYER-STAT HELPERS
// Per-player stats live inside match.score.<innings>.batting / .bowling and the
// current striker/non-striker/bowler ids live in match.state. Both containers
// are snapshotted by BallEvent.previousScore / previousState in scoreBall and
// restored by undoLastBall, so nothing here needs its own undo path.
// ---------------------------------------------------------------------------

function teamForSlot(match, slot) {
  return slot === "Team A" ? match.teamA : slot === "Team B" ? match.teamB : null;
}

function rosterFor(match, slot) {
  const team = teamForSlot(match, slot);
  return (team && Array.isArray(team.players)) ? team.players : [];
}

function findRosterPlayer(match, slot, playerId) {
  if (!playerId) return null;
  const wanted = String(playerId);
  return rosterFor(match, slot).find(
    (p) => String(p.playerId) === wanted || String(p._id) === wanted
  ) || null;
}

function findRosterPlayerByName(match, slot, name) {
  const clean = cleanText(name).toLowerCase();
  if (!clean) return null;
  return rosterFor(match, slot).find(
    (p) => String(p.name || "").trim().toLowerCase() === clean
  ) || null;
}

// Resolve a typed name to a roster playerId, REGISTERING a new match player for
// that team when the name is not already on the roster (e.g. the match was
// created without a squad). Never creates a duplicate for a name that already
// exists (case-insensitive). Returns { id, created } or null for an empty name.
function resolveOrCreateRosterPlayer(match, slot, name) {
  const team = teamForSlot(match, slot);
  const clean = cleanText(name);
  if (!team || !clean) return null;

  const existing = findRosterPlayerByName(match, slot, clean);
  if (existing) {
    return { id: String(existing.playerId || existing._id), created: false };
  }

  team.players.push({ name: clean });
  const added = team.players[team.players.length - 1];
  match.markModified(slot === "Team A" ? "teamA" : "teamB");
  return { id: String(added.playerId || added._id), created: true };
}

function rosterPlayerName(match, slot, playerId, fallback = "") {
  const p = findRosterPlayer(match, slot, playerId);
  return p?.name || fallback || "";
}

// Find or lazily create the batting-card row for a player.
function ensureBatter(inningsScore, match, battingSlot, playerId) {
  if (!playerId) return null;
  const wanted = String(playerId);
  let row = inningsScore.batting.find((b) => String(b.playerId) === wanted);
  if (!row) {
    inningsScore.batting.push({
      playerId: wanted,
      name: rosterPlayerName(match, battingSlot, wanted, "Batter"),
      battingOrder: inningsScore.batting.length + 1,
      dismissalText: "not out",
    });
    row = inningsScore.batting[inningsScore.batting.length - 1];
  }
  return row;
}

// Find or lazily create the bowling-card row for a player.
function ensureBowler(inningsScore, match, bowlingSlot, playerId) {
  if (!playerId) return null;
  const wanted = String(playerId);
  let row = inningsScore.bowling.find((b) => String(b.playerId) === wanted);
  if (!row) {
    inningsScore.bowling.push({
      playerId: wanted,
      name: rosterPlayerName(match, bowlingSlot, wanted, "Bowler"),
    });
    row = inningsScore.bowling[inningsScore.bowling.length - 1];
  }
  return row;
}

// The dismissal types the scoring pad offers (and the ball record accepts).
const DISMISSAL_TYPES = ["Bowled", "Caught", "LBW", "Run Out", "Stumped", "Hit Wicket", "Retired", "Other"];

// Dismissals credited to the bowler in the bowling figures.
function bowlerCreditedWicket(type) {
  return ["Bowled", "Caught", "LBW", "Stumped", "Hit Wicket"].includes(type);
}

function buildDismissalText(type, bowlerName, fielderName) {
  const b = bowlerName || "";
  const f = fielderName || "";
  switch (type) {
    case "Bowled": return b ? `b ${b}` : "bowled";
    case "LBW": return b ? `lbw b ${b}` : "lbw";
    case "Caught": return f ? `c ${f}${b ? ` b ${b}` : ""}` : b ? `c & b ${b}` : "caught";
    case "Stumped": return `st ${f || "keeper"}${b ? ` b ${b}` : ""}`;
    case "Hit Wicket": return b ? `hit wicket b ${b}` : "hit wicket";
    case "Run Out": return f ? `run out (${f})` : "run out";
    case "Retired": return "retired";
    default: return type ? String(type).toLowerCase() : "out";
  }
}

// Map a live innings (runs/wickets/legalBalls + batting[]/bowling[]) onto the
// CompletedMatch scorecard shape. Safe on legacy matches with empty arrays.
function snapshotInnings(teamName, innings) {
  const legalBalls = innings?.legalBalls || 0;
  const batting = (innings?.batting || []).map((b) => ({
    playerName: b.name || "",
    runs: b.runs || 0,
    balls: b.balls || 0,
    fours: b.fours || 0,
    sixes: b.sixes || 0,
    dismissal: b.isOut ? (b.dismissalText || "out") : "not out",
  }));
  const bowling = (innings?.bowling || []).map((w) => {
    const balls = w.legalBalls || 0;
    const oversNum = balls / 6;
    return {
      playerName: w.name || "",
      overs: oversDisplay(balls),
      maidens: w.maidens || 0,
      runs: w.runsConceded || 0,
      wickets: w.wickets || 0,
      noBalls: w.noBalls || 0,
      wides: w.wides || 0,
      economy: oversNum > 0 ? ((w.runsConceded || 0) / oversNum).toFixed(2) : "0.00",
    };
  });
  const fallOfWickets = (innings?.fallOfWickets || []).map((f) => ({
    wicketNumber: f.wicketNumber,
    runs: f.runs || 0,
    oversDisplay: f.oversDisplay || "0.0",
    playerOutName: f.playerOutName || "",
  }));
  return {
    team: teamName,
    runs: innings?.runs || 0,
    wickets: innings?.wickets || 0,
    oversDisplay: oversDisplay(legalBalls),
    extras: innings?.extras || 0,
    extrasBreakdown: {
      wides: innings?.wides || 0,
      noBalls: innings?.noBalls || 0,
      byes: innings?.byes || 0,
      legByes: innings?.legByes || 0,
    },
    batting,
    bowling,
    fallOfWickets,
  };
}

// Display symbol for one delivery ("•", "4", "W", "2+W", "Wd", "Wd2", "Nb",
// "Nb1", "1B", "2Lb"). Used for the live "this over" strip and over history.
function ballSymbolFor({ isWicket, batRuns = 0, extraType = null, extraRuns = 0 }) {
  if (isWicket) return batRuns > 0 ? `${batRuns}+W` : "W";
  if (extraType === "WD") return extraRuns > 1 ? `Wd${extraRuns}` : "Wd";
  if (extraType === "NB") return batRuns > 0 ? `Nb${batRuns}` : "Nb";
  if (extraType === "B") return `${extraRuns}B`;
  if (extraType === "LB") return `${extraRuns}Lb`;
  return batRuns === 0 ? "•" : String(batRuns);
}

// A maiden: a full over in which the bowler conceded nothing. Byes / leg-byes
// are not charged to the bowler, so they do not spoil a maiden; wides, no-balls
// and runs off the bat do.
function isMaidenStrip(strip = []) {
  if (!strip.length) return false;
  return strip.every((sym) => sym === "•" || sym === "W" || /^\d+B$/.test(sym) || /^\d+Lb$/.test(sym));
}

// Per-over history built from the recorded deliveries: one row per over with
// its balls, runs, wickets and bowler. `complete` is true once 6 legal balls
// were bowled.
function buildOverSummaries(match, ballEvents = []) {
  const bowlerNameFor = (innings, id) => {
    if (!id) return "";
    const key = innings === 2 ? "secondInnings" : "firstInnings";
    const row = (match.score?.[key]?.bowling || []).find((b) => String(b.playerId) === String(id));
    if (row?.name) return row.name;
    return (
      rosterPlayerName(match, "Team A", id, "") ||
      rosterPlayerName(match, "Team B", id, "")
    );
  };

  const groups = new Map();
  for (const ball of ballEvents) {
    const key = `${ball.innings}-${ball.overNumber}`;
    if (!groups.has(key)) {
      groups.set(key, {
        innings: ball.innings,
        over: ball.overNumber + 1,
        bowler: bowlerNameFor(ball.innings, ball.bowlerId),
        balls: [],
        runs: 0,
        wickets: 0,
        legalBalls: 0,
      });
    }
    const g = groups.get(key);
    const extraType = ball.extras?.type || null;
    const extraRuns = ball.extras?.runs || 0;
    g.balls.push(
      ballSymbolFor({ isWicket: ball.isWicket, batRuns: ball.runsOffBat || 0, extraType, extraRuns })
    );
    g.runs += (ball.runsOffBat || 0) + extraRuns;
    if (ball.isWicket) g.wickets += 1;
    if (ball.isLegalDelivery) g.legalBalls += 1;
    if (!g.bowler) g.bowler = bowlerNameFor(ball.innings, ball.bowlerId);
  }

  return Array.from(groups.values()).map((g) => ({
    innings: g.innings,
    over: g.over,
    bowler: g.bowler,
    balls: g.balls,
    runs: g.runs,
    wickets: g.wickets,
    complete: g.legalBalls >= 6,
  }));
}

// Closes the innings that just ended (all out / overs done / ended by the
// scorer): innings 1 -> innings break with a target, innings 2 -> result.
function applyInningsEnd(match, inningsScore) {
  if (match.state.currentInnings === 1) {
    match.state.status = "INNINGS_BREAK";
    match.state.currentInnings = 2;
    match.target = inningsScore.runs + 1;
    const prevBatting = match.state.battingTeamId;
    match.state.battingTeamId = match.state.bowlingTeamId;
    match.state.bowlingTeamId = prevBatting;
    // Reset the crease for the second innings.
    match.state.strikerId = null;
    match.state.nonStrikerId = null;
    match.state.bowlerId = null;
    match.state.thisOver = [];
    match.state.lastBallText = "";
    match.state.awaitingNewBatter = false;
    match.state.awaitingNewBowler = false;
    return;
  }

  match.state.status = "COMPLETED";
  const outcome = chaseOutcome(match, {
    runs: inningsScore.runs,
    wickets: inningsScore.wickets,
    chasingSlot: match.state.battingTeamId || otherSlot(firstBattingSlot(match)),
    target: match.target || (inningsScoreFirstRuns(match) + 1),
  });
  match.winner = outcome.winner;
  match.resultText = outcome.resultText;
}

// When a match finishes, archive it so it shows on the user "Result" tab and
// the admin "Completed" list.
async function archiveIfCompleted(req, match) {
  if (match.state.status !== "COMPLETED") return;
  try {
    const already = await CompletedMatch.findOne({ sourceMatchId: match._id });
    if (!already) {
      await archiveCompletedMatch(match);
      emitToRoom(req, "global", "match:completed", match);
    }
  } catch (archiveErr) {
    console.error("Failed to archive completed match:", archiveErr.message);
  }
}

async function archiveCompletedMatch(match) {
  const ballEvents = await BallEvent.find({ matchId: match._id }).sort({ sequenceNumber: 1 });
  const firstBattingTeam = firstBattingSlot(match);
  const secondBattingTeam = otherSlot(firstBattingTeam);
  const scorecards = {
    firstInnings: snapshotInnings(teamNameFor(match, firstBattingTeam), match.score.firstInnings),
    secondInnings: snapshotInnings(teamNameFor(match, secondBattingTeam), match.score.secondInnings),
  };

  const ballHistory = ballEvents.map((ball) => ({
    innings: ball.innings,
    overNumber: ball.overNumber,
    ballNumber: ball.ballNumber,
    // Names, not internal ids (older archives stored the ids; those are left as they are).
    strikerName: playerNameAnywhere(match, ball.strikerId) || ball.strikerId || "",
    bowlerName: playerNameAnywhere(match, ball.bowlerId) || ball.bowlerId || "",
    summary: ball.isWicket
      ? "W"
      : ball.extras?.type
        ? `${ball.extras.type}${ball.extras.runs || ""}`
        : String(ball.runsOffBat || 0),
  }));

  return CompletedMatch.findOneAndUpdate(
    { sourceMatchId: match._id },
    {
      $setOnInsert: {
        sourceMatchId: match._id,
        tournamentId: match.tournamentId,
        matchName: match.matchName,
        sport: match.sport,
        format: match.format,
        overs: match.overs,
        venueSnapshot: match.venue || "",
        scheduledAt: match.scheduledAt,
        startedAt: match.startedAt || match.updatedAt || match.createdAt,
        teamA: snapshotTeam(match.teamA),
        teamB: snapshotTeam(match.teamB),
        toss: match.toss,
      },
      $set: {
        winner: match.winner,
        resultText: match.resultText,
        scorecards,
        ballHistory,
        completedAt: new Date(),
      },
    },
    { new: true, upsert: true, runValidators: true }
  );
}

// Ball records sent to screens leave out the "match before this ball" copies kept for undo (about 2 KB per ball).
const BALL_PUBLIC_FIELDS = "-previousState -previousScore -previousTarget -previousWinner -previousResultText";

// --- ADMIN CONTROLLERS ---

exports.createMatch = async (req, res) => {
  try {
    const {
      tournamentId,
      matchName,
      format,
      overs,
      venue,
      scheduledAt,
      teamA,
      teamB,
      maxWickets
    } = req.body;

    const normalizedMatchName = cleanText(matchName);
    const normalizedFormat = cleanText(format);
    const normalizedVenue = cleanText(venue);
    const normalizedTeamA = {
      ...(teamA || {}),
      name: cleanText(teamA?.name),
      shortName: cleanText(teamA?.shortName),
      players: Array.isArray(teamA?.players) ? teamA.players : [],
    };
    const normalizedTeamB = {
      ...(teamB || {}),
      name: cleanText(teamB?.name),
      shortName: cleanText(teamB?.shortName),
      players: Array.isArray(teamB?.players) ? teamB.players : [],
    };
    const parsedOvers = Number(overs);
    const parsedScheduledAt = new Date(scheduledAt);

    if (!normalizedMatchName || normalizedMatchName.length > 120 || !normalizedFormat ||
      !Number.isSafeInteger(parsedOvers) || parsedOvers < 1 || parsedOvers > 100 ||
      !scheduledAt || Number.isNaN(parsedScheduledAt.getTime()) ||
      !normalizedTeamA.name || !normalizedTeamA.shortName ||
      !normalizedTeamB.name || !normalizedTeamB.shortName) {
      return res.status(400).json({ success: false, message: "Enter a match name, format, overs from 1 to 100, valid schedule, and both teams." });
    }

    if (normalizedTeamA.name.toLowerCase() === normalizedTeamB.name.toLowerCase()) {
      return res.status(400).json({ success: false, message: "Team A and Team B must be different teams." });
    }

    if (normalizedTeamA.shortName.toLowerCase() === normalizedTeamB.shortName.toLowerCase()) {
      return res.status(400).json({ success: false, message: "Team short names must be different." });
    }

    const normalizedTournamentId = cleanText(tournamentId);
    if (normalizedTournamentId && !mongoose.Types.ObjectId.isValid(normalizedTournamentId)) {
      return res.status(400).json({ success: false, message: "The selected tournament is invalid." });
    }
    const hasWicketLimit = maxWickets !== undefined && maxWickets !== null && maxWickets !== "";
    if (hasWicketLimit && (!Number.isInteger(Number(maxWickets)) || Number(maxWickets) < 1 || Number(maxWickets) > 10)) {
      return res.status(400).json({ success: false, message: "Wickets per innings must be a whole number from 1 to 10." });
    }

    const match = new LiveMatch({
      ...(normalizedTournamentId ? { tournamentId: normalizedTournamentId } : {}),
      matchName: normalizedMatchName,
      format: normalizedFormat,
      overs: parsedOvers,
      venue: normalizedVenue,
      scheduledAt: parsedScheduledAt,
      teamA: normalizedTeamA,
      teamB: normalizedTeamB,
      ...(hasWicketLimit ? { maxWickets: Number(maxWickets) } : {}),
      startedAt: null,
      state: {
        status: "UPCOMING",
        currentInnings: 1,
      }
    });

    await match.save();
    emitToRoom(req, "global", "new-live-match", match);
    res.status(201).json({ success: true, match });
  } catch (err) {
    const status = err?.name === "ValidationError" || err?.name === "CastError" ? 400 : 500;
    res.status(status).json({
      success: false,
      message: status === 500 ? "Unable to assign the match right now." : err.message,
      error: err.message,
    });
  }
};

exports.getAdminMatches = async (req, res) => {
  try {
    const active = await LiveMatch.find({
      "state.status": { $ne: "COMPLETED" },
    }).sort({ createdAt: -1 });
    const completed = await CompletedMatch.find().sort({ completedAt: -1 });
    res.json({ success: true, active, completed });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};

exports.getMatchDetails = async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (match) {
      const ballEvents = await BallEvent.find({ matchId: match._id }).select(BALL_PUBLIC_FIELDS).sort({ sequenceNumber: 1 });
      return res.json({ success: true, type: "LIVE", match, ballEvents, overs: buildOverSummaries(match, ballEvents) });
    }

    // Not a live match — the admin "Completed" tab lists archived matches by
    // their own CompletedMatch._id, which never exists in LiveMatch (either
    // it was deleted on "End Match", or it never had a matching id at all
    // since the archive gets its own _id). Fall back to the archive, the
    // same way the public scorecard endpoint already does.
    const completedMatch =
      (await CompletedMatch.findById(req.params.id).catch(() => null)) ||
      (await CompletedMatch.findOne({ sourceMatchId: req.params.id }).catch(() => null));

    if (completedMatch) {
      return res.json({ success: true, type: "COMPLETED", match: completedMatch, ballEvents: [] });
    }

    res.status(404).json({ success: false, error: "Match not found" });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};

exports.updateMatchState = locked(async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (!match) return res.status(404).json({ success: false, error: "Match not found" });

    const { toss, state, score } = req.body;
    if (match.state.status === "COMPLETED" || match.state.status === "CANCELLED") {
      return res.status(400).json({ success: false, error: "This match can no longer be changed" });
    }
    if (state?.status && !["UPCOMING", "LIVE", "INNINGS_BREAK"].includes(state.status)) {
      return res.status(400).json({ success: false, error: "Invalid live match status" });
    }
    if (toss && (!['Team A', 'Team B'].includes(toss.wonBy) || !['BAT', 'BOWL'].includes(toss.decision))) {
      return res.status(400).json({ success: false, error: "A valid toss winner and decision are required" });
    }
    if (state?.currentInnings !== undefined && ![1, 2].includes(state.currentInnings)) {
      return res.status(400).json({ success: false, error: "The innings must be 1 or 2" });
    }
    if (toss) match.toss = toss;
    // Setting the toss without saying who bats: the toss decides (a client that sends the batting side is unchanged).
    if (toss && !match.state.battingTeamId && !(state && state.battingTeamId)) {
      const batting = toss.decision === "BAT" ? toss.wonBy : otherSlot(toss.wonBy);
      match.state.battingTeamId = batting;
      match.state.bowlingTeamId = otherSlot(batting);
    }
    if (state) {
      if (state.battingTeamId && !["Team A", "Team B"].includes(state.battingTeamId)) {
        return res.status(400).json({ success: false, error: "Invalid batting team" });
      }
      if (state.bowlingTeamId && !["Team A", "Team B"].includes(state.bowlingTeamId)) {
        return res.status(400).json({ success: false, error: "Invalid bowling team" });
      }

      // Merge the simple pass-through fields explicitly (safer than spreading a
      // Mongoose nested path and keeps client from writing internal fields).
      if (state.status !== undefined) match.state.status = state.status;
      if (state.currentInnings !== undefined) match.state.currentInnings = state.currentInnings;
      if (state.battingTeamId !== undefined) match.state.battingTeamId = state.battingTeamId;
      if (state.bowlingTeamId !== undefined) match.state.bowlingTeamId = state.bowlingTeamId;

      const inningsScore =
        match.state.currentInnings === 2 ? match.score.secondInnings : match.score.firstInnings;
      const battingSlot = match.state.battingTeamId;
      const bowlingSlot = match.state.bowlingTeamId;

      // Resolve a striker / non-striker / bowler assignment. Accepts either a
      // typed NAME (matched against the roster, or registered as a new match
      // player when the roster has no such name) or an existing playerId.
      const resolveAssignment = (nameKey, idKey, slot) => {
        if (state[nameKey] !== undefined && cleanText(state[nameKey])) {
          const r = resolveOrCreateRosterPlayer(match, slot, state[nameKey]);
          return r ? r.id : null;
        }
        if (state[idKey] !== undefined) {
          const id = state[idKey] ? String(state[idKey]) : null;
          if (id && !findRosterPlayer(match, slot, id)) return { error: "not-in-team" };
          return id;
        }
        return "skip";
      };

      // --- Swap strike (scorer corrects who is on strike) ---
      if (state.swapStrike === true && match.state.strikerId && match.state.nonStrikerId) {
        const swap = match.state.strikerId;
        match.state.strikerId = match.state.nonStrikerId;
        match.state.nonStrikerId = swap;
      }

      // --- Striker / non-striker selection ---
      for (const [nameKey, idKey] of [
        ["strikerName", "strikerId"],
        ["nonStrikerName", "nonStrikerId"],
      ]) {
        const resolved = resolveAssignment(nameKey, idKey, battingSlot);
        if (resolved === "skip") continue;
        if (resolved && resolved.error === "not-in-team") {
          return res.status(400).json({ success: false, error: "That batter is not in the batting team." });
        }
        const id = resolved || null;
        if (id) {
          const existing = inningsScore.batting.find((b) => String(b.playerId) === id);
          if (existing && existing.isOut) {
            return res.status(400).json({ success: false, error: "That batter is already out." });
          }
          const other = idKey === "strikerId" ? match.state.nonStrikerId : match.state.strikerId;
          if (other && String(other) === id) {
            return res.status(400).json({ success: false, error: "Striker and non-striker must be different players." });
          }
        }
        match.state[idKey] = id;
        if (id) ensureBatter(inningsScore, match, battingSlot, id);
      }

      // --- Bowler selection ---
      {
        const resolved = resolveAssignment("bowlerName", "bowlerId", bowlingSlot);
        if (resolved !== "skip") {
          if (resolved && resolved.error === "not-in-team") {
            return res.status(400).json({ success: false, error: "That bowler is not in the bowling team." });
          }
          const id = resolved || null;
          match.state.bowlerId = id;
          if (id) {
            ensureBowler(inningsScore, match, bowlingSlot, id);
            match.state.awaitingNewBowler = false;
          }
        }
      }

      // Clear the "pick a new batter" prompt once both ends are filled.
      if (match.state.strikerId && match.state.nonStrikerId) {
        match.state.awaitingNewBatter = false;
      }
    }
    if (score) match.score = score;

    // If setting toss, we usually transition from UPCOMING to LIVE
    if (toss && match.state.status === "UPCOMING") {
      match.state.status = "LIVE";
      match.startedAt = match.startedAt || new Date();
    }
    if (state?.status === "LIVE") {
      match.startedAt = match.startedAt || new Date();
    }

    match.markModified("state");
    match.markModified("score");
    await match.save();
    emitToRoom(req, match._id, "match:scoreUpdated", match);
    emitToRoom(req, "global", "match:scoreUpdated", match); // Let dashboard know
    
    res.json({ success: true, match });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

exports.scoreBall = locked(async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (!match) return res.status(404).json({ success: false, error: "Match not found" });

    if (match.state.status !== "LIVE") {
      return res.status(400).json({ success: false, error: "Start or resume the innings before scoring" });
    }

    const { runs = 0, isBoundary = false, extras = null, isWicket = false, wicketDetails, strikerId, nonStrikerId, bowlerId } = req.body;
    const boundary = isBoundary === true;
    const wicketTaken = isWicket === true;
    const hasExtras = extras !== null && extras !== undefined;
    if (hasExtras && (typeof extras !== "object" || Array.isArray(extras) || !extras.type)) {
      return res.status(400).json({ success: false, error: "Invalid extra type" });
    }
    const batRuns = Number(runs);
    const extraType = hasExtras ? extras.type : null;
    const extraRuns = hasExtras ? Number(extras.runs) : 0;
    if (!Number.isInteger(batRuns) || batRuns < 0 || batRuns > 6) {
      return res.status(400).json({ success: false, error: "Runs must be a whole number from 0 to 6" });
    }
    if (extraType && !["WD", "NB", "LB", "B"].includes(extraType)) {
      return res.status(400).json({ success: false, error: "Invalid extra type" });
    }
    if (extraType && (!Number.isInteger(extraRuns) || extraRuns < 1 || extraRuns > 6)) {
      return res.status(400).json({ success: false, error: "Extras must be a whole number from 1 to 6" });
    }
    if (boundary && ![4, 6].includes(batRuns)) {
      return res.status(400).json({ success: false, error: "A boundary must be 4 or 6 runs" });
    }
    // Runs cannot come off the bat on a wide, a bye or a leg bye.
    if (["WD", "B", "LB"].includes(extraType) && batRuns > 0) {
      return res.status(400).json({ success: false, error: "Runs off the bat cannot be scored on a wide, bye or leg bye" });
    }
    if (wicketTaken) {
      const dismissal = (wicketDetails && wicketDetails.type) || "Other";
      if (!DISMISSAL_TYPES.includes(dismissal)) {
        return res.status(400).json({ success: false, error: "Invalid dismissal type" });
      }
      if (extraType === "NB" && !["Run Out", "Retired", "Other"].includes(dismissal)) {
        return res.status(400).json({ success: false, error: "Only a run out is possible on a no-ball" });
      }
      if (extraType === "WD" && !["Stumped", "Run Out", "Hit Wicket", "Retired", "Other"].includes(dismissal)) {
        return res.status(400).json({ success: false, error: "That dismissal is not possible on a wide" });
      }
      if (dismissal !== "Run Out" && batRuns > 0) {
        return res.status(400).json({ success: false, error: "Runs can only be scored on a run out" });
      }
    }
    const currentInningsIndex = match.state.currentInnings === 1 ? "firstInnings" : "secondInnings";
    const inningsScore = match.score[currentInningsIndex];

    // Basic team scoring: a delivery is never blocked on batsman / bowler
    // selection. Clear any stale "waiting for a new batsman / bowler" flags left
    // over from an older player-aware session so the match never gets stuck.
    match.state.awaitingNewBatter = false;
    match.state.awaitingNewBowler = false;

    const battingSlot = match.state.battingTeamId;
    const bowlingSlot = match.state.bowlingTeamId;

    // Resolve the players involved in this delivery from the roster-backed cards.
    const strikerRow = ensureBatter(inningsScore, match, battingSlot, match.state.strikerId);
    const nonStrikerRow = ensureBatter(inningsScore, match, battingSlot, match.state.nonStrikerId);
    const bowlerRow = ensureBowler(inningsScore, match, bowlingSlot, match.state.bowlerId);
    const bowlerName = bowlerRow?.name || rosterPlayerName(match, bowlingSlot, match.state.bowlerId, "Bowler");

    // Calculate sequence and over numbers
    const lastBall = await BallEvent.findOne({ matchId: match._id }).sort({ sequenceNumber: -1 });
    const sequenceNumber = lastBall ? lastBall.sequenceNumber + 1 : 1;
    
    const overNumber = Math.floor(inningsScore.legalBalls / 6);
    const ballNumber = (inningsScore.legalBalls % 6) + 1;

    // Create the ball event
    const ballEvent = new BallEvent({
      matchId: match._id,
      previousState: cloneValue(match.state),
      previousScore: cloneValue(match.score),
      previousTarget: match.target,
      previousWinner: match.winner,
      previousResultText: match.resultText,
      innings: match.state.currentInnings,
      sequenceNumber,
      overNumber,
      ballNumber,
      strikerId: strikerId || match.state.strikerId || "",
      nonStrikerId: nonStrikerId || match.state.nonStrikerId || "",
      bowlerId: bowlerId || match.state.bowlerId || "",
      runsOffBat: batRuns,
      isBoundary: boundary,
      extras: extraType ? { type: extraType, runs: extraRuns } : { type: null, runs: 0 },
      isLegalDelivery: !(extraType === "WD" || extraType === "NB"),
      isWicket: wicketTaken,
      wicket: wicketDetails || { type: null, dismissedPlayerId: null, fielderId: null }
    });

    await ballEvent.save();

    // Update match score
    let totalRuns = batRuns + extraRuns;
    inningsScore.runs += totalRuns;
    
    if (extras) {
      inningsScore.extras += extraRuns;
      if (extraType === "WD") inningsScore.wides = (inningsScore.wides || 0) + extraRuns;
      else if (extraType === "NB") inningsScore.noBalls = (inningsScore.noBalls || 0) + extraRuns;
      else if (extraType === "B") inningsScore.byes = (inningsScore.byes || 0) + extraRuns;
      else if (extraType === "LB") inningsScore.legByes = (inningsScore.legByes || 0) + extraRuns;
    }

    if (ballEvent.isLegalDelivery) {
      inningsScore.legalBalls += 1;
    }
    
    if (wicketTaken) {
      inningsScore.wickets += 1;
    }

    // --- Per-player statistics -------------------------------------------------
    // Batter faces a ball on every delivery except a wide.
    if (strikerRow) {
      if (extraType !== "WD") strikerRow.balls += 1;
      strikerRow.runs += batRuns;
      if (batRuns === 4) strikerRow.fours += 1;
      if (batRuns === 6) strikerRow.sixes += 1;
    }

    // Bowler figures: byes / leg-byes are NOT charged to the bowler.
    if (bowlerRow) {
      if (ballEvent.isLegalDelivery) bowlerRow.legalBalls += 1;
      bowlerRow.runsConceded +=
        batRuns + (extraType === "WD" || extraType === "NB" ? extraRuns : 0);
      if (extraType === "WD") bowlerRow.wides += extraRuns;
      if (extraType === "NB") bowlerRow.noBalls += 1;
    }

    // --- Wicket details -----------------------------------------------------
    let dismissedSlot = null; // "striker" | "nonStriker"
    if (wicketTaken) {
      const dismissalType = (wicketDetails && wicketDetails.type) || "Other";
      // Fielder: accept an existing id, or a typed name (registered on the
      // fielding side's roster when new). Optional — blank is fine.
      let fielderId = (wicketDetails && wicketDetails.fielderId) || null;
      if (!fielderId && wicketDetails && cleanText(wicketDetails.fielderName)) {
        const f = resolveOrCreateRosterPlayer(match, bowlingSlot, wicketDetails.fielderName);
        fielderId = f ? f.id : null;
      }
      const fielderName = fielderId
        ? rosterPlayerName(match, bowlingSlot, fielderId, "")
        : "";

      const requestedOutId = wicketDetails && wicketDetails.dismissedPlayerId
        ? String(wicketDetails.dismissedPlayerId)
        : null;
      let outRow = strikerRow;
      dismissedSlot = "striker";
      if (requestedOutId && nonStrikerRow && String(nonStrikerRow.playerId) === requestedOutId) {
        outRow = nonStrikerRow;
        dismissedSlot = "nonStriker";
      }

      if (outRow) {
        outRow.isOut = true;
        outRow.dismissalType = dismissalType;
        outRow.dismissalText = buildDismissalText(dismissalType, bowlerName, fielderName);
        outRow.bowlerId = bowlerCreditedWicket(dismissalType) ? String(match.state.bowlerId || "") : null;
        outRow.fielderId = fielderId;
      }

      if (bowlerRow && bowlerCreditedWicket(dismissalType)) {
        bowlerRow.wickets += 1;
      }

      inningsScore.fallOfWickets.push({
        wicketNumber: inningsScore.wickets,
        runs: inningsScore.runs,
        oversDisplay: oversDisplay(inningsScore.legalBalls),
        playerOutId: outRow ? String(outRow.playerId) : null,
        playerOutName: outRow ? outRow.name : "",
      });

      // Update the BallEvent so history / undo diagnostics are accurate.
      ballEvent.wicket = {
        type: dismissalType,
        dismissedPlayerId: outRow ? String(outRow.playerId) : (requestedOutId || null),
        fielderId,
      };
      ballEvent.markModified("wicket");
      await ballEvent.save();
    }

    // --- Strike rotation ---------------------------------------------------
    // Rotate on odd runs off the bat AND on odd bye / leg-bye runs.
    // (On a wide the first run is the penalty; only the extra runs actually run change the strike.)
    const runsForRotation = batRuns + (["B", "LB"].includes(extraType) ? extraRuns : 0) + (extraType === "WD" ? Math.max(0, extraRuns - 1) : 0);
    let shouldRotate = false;
    if (runsForRotation % 2 !== 0) shouldRotate = !shouldRotate;

    const overComplete = ballEvent.isLegalDelivery && inningsScore.legalBalls % 6 === 0;
    if (overComplete) {
      shouldRotate = !shouldRotate;
    }

    if (shouldRotate && match.state.strikerId && match.state.nonStrikerId) {
      const temp = match.state.strikerId;
      match.state.strikerId = match.state.nonStrikerId;
      match.state.nonStrikerId = temp;
    }

    // A dismissed batter leaves the crease: free their slot (after any strike
    // rotation above, so we clear whichever end they actually ended up at) and
    // ask the scorer for the incoming batter.
    void dismissedSlot;
    if (wicketTaken) {
      const outId = ballEvent.wicket?.dismissedPlayerId ? String(ballEvent.wicket.dismissedPlayerId) : null;
      if (outId) {
        if (String(match.state.strikerId || "") === outId) match.state.strikerId = null;
        else if (String(match.state.nonStrikerId || "") === outId) match.state.nonStrikerId = null;
        match.state.awaitingNewBatter = true;
      }
    }

    // --- This-over delivery strip ----------------------------------------
    const ballSymbol = ballSymbolFor({ isWicket: wicketTaken, batRuns, extraType, extraRuns });

    if (!Array.isArray(match.state.thisOver)) match.state.thisOver = [];
    // Start a fresh strip once the previous over was fully bowled.
    // (Only when that over really had its 6 legal balls: a wide or no-ball bowled first in an over must stay in the strip.)
    const legalBefore = inningsScore.legalBalls - (ballEvent.isLegalDelivery ? 1 : 0);
    const legalInStrip = match.state.thisOver.filter((sym) => !/^(Wd|Nb)/.test(sym)).length;
    if (legalBefore > 0 && legalBefore % 6 === 0 && legalInStrip >= 6) match.state.thisOver = [];
    match.state.thisOver.push(ballSymbol);
    match.state.lastBallText = ballSymbol;

    // Over finished: credit a maiden and ask for the next bowler.
    if (overComplete) {
      if (bowlerRow && isMaidenStrip(match.state.thisOver)) bowlerRow.maidens = (bowlerRow.maidens || 0) + 1;
      match.state.awaitingNewBowler = true;
    }

    // Check if innings over (all out, or the overs are used up)
    if (inningsScore.wickets >= wicketLimit(match) || inningsScore.legalBalls >= (match.overs * 6)) {
      applyInningsEnd(match, inningsScore);
    }

    // Check if target chased (the side batting second has passed the target)
    if (currentInningsIndex === "secondInnings" && match.state.status !== "COMPLETED" && match.target && inningsScore.runs >= match.target) {
      match.state.status = "COMPLETED";
      const outcome = chaseOutcome(match, {
        runs: inningsScore.runs,
        wickets: inningsScore.wickets,
        chasingSlot: match.state.battingTeamId,
        target: match.target,
      });
      match.winner = outcome.winner;
      match.resultText = outcome.resultText;
    }

    if (match.state.status === "COMPLETED") {
      match.state.awaitingNewBatter = false;
      match.state.awaitingNewBowler = false;
    }

    // `state` is an inline nested object; array mutations inside it (thisOver)
    // are not auto-tracked by Mongoose, so flag it explicitly.
    match.markModified("state");
    match.markModified("score");
    try {
      await match.save();
    } catch (saveErr) {
      // The match could not be saved, so the ball record written above must not stay behind (it would make the next
      // Undo remove the wrong delivery).
      await BallEvent.deleteOne({ _id: ballEvent._id }).catch(() => {});
      throw saveErr;
    }
    await archiveIfCompleted(req, match);
    emitToRoom(req, match._id, "match:scoreUpdated", match);
    emitToRoom(req, "global", "match:scoreUpdated", match);

    res.json({ success: true, match, ballEvent });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

exports.undoLastBall = locked(async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (!match) return res.status(404).json({ success: false, error: "Match not found" });

    const lastBall = await BallEvent.findOne({ matchId: match._id }).sort({ sequenceNumber: -1 });
    if (!lastBall) return res.status(400).json({ success: false, error: "No balls to undo" });

    if (!lastBall.previousState || !lastBall.previousScore) {
      return res.status(400).json({ success: false, error: "This ball cannot be safely undone" });
    }

    // Restore the exact pre-ball snapshot, including innings transitions and
    // every per-player statistic (batting[], bowling[], fallOfWickets[]) and
    // crease state (striker/non-striker/bowler, thisOver) — all of which are
    // nested inside `state` / `score` and captured by the snapshot in scoreBall.
    match.state = lastBall.previousState;
    match.score = lastBall.previousScore;
    match.target = lastBall.previousTarget;
    match.winner = lastBall.previousWinner;
    match.resultText = lastBall.previousResultText;
    match.markModified("state");
    match.markModified("score");

    // If that ball had completed the match, roll the archive back too.
    await CompletedMatch.deleteOne({ sourceMatchId: match._id });

    await lastBall.deleteOne();
    await match.save();

    emitToRoom(req, match._id, "match:scoreUpdated", match);
    emitToRoom(req, "global", "match:scoreUpdated", match);

    res.json({ success: true, match });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// End the current innings early (all the team's batters are done, time is up,
// or the batting side declared). Innings 1 -> innings break with a target;
// innings 2 -> the match result is worked out and the match is archived.
exports.endInnings = locked(async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (!match) return res.status(404).json({ success: false, error: "Match not found" });

    if (match.state.status !== "LIVE") {
      return res.status(400).json({ success: false, error: "Only a live innings can be ended" });
    }

    const inningsScore =
      match.state.currentInnings === 1 ? match.score.firstInnings : match.score.secondInnings;

    applyInningsEnd(match, inningsScore);

    match.markModified("state");
    match.markModified("score");
    await match.save();
    await archiveIfCompleted(req, match);

    emitToRoom(req, match._id, "match:scoreUpdated", match);
    emitToRoom(req, "global", "match:scoreUpdated", match);

    res.json({ success: true, match });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

exports.completeMatch = locked(async (req, res) => {
  try {
    const match = await LiveMatch.findById(req.params.id);
    if (!match) return res.status(404).json({ success: false, error: "Match not found" });

    match.state.status = "COMPLETED";

    // If the match is ended before a natural finish, derive a result from
    // whatever score we have so the "Result" tab still shows something useful.
    // Judged on who actually batted first (the toss decides), not on "Team A". If the side batting second has not faced a
    // ball there is nothing to compare, so the result is "no result" instead of a guessed winner.
    let winner = match.winner;
    let resultText = match.resultText;
    if (!resultText) {
      ({ winner, resultText } = earlyEndOutcome(match));
    }

    match.winner = winner;
    match.resultText = resultText;
    const completedMatch = await archiveCompletedMatch(match);

    // Optionally delete from LiveMatch, or just leave it there and UI filters it
    // Let's delete it so the 'active' collection doesn't grow huge
    await match.deleteOne();
    
    emitToRoom(req, "global", "match:completed", completedMatch);

    res.json({ success: true, match: completedMatch });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// EDIT MATCH — PUT /api/live-matches/:id
// Works whether :id is a LiveMatch (UPCOMING / LIVE / INNINGS_BREAK) or a
// CompletedMatch archive. Only match metadata is touched — never the score,
// innings, ball events or player state. Both docs are kept in sync when a
// naturally-completed match still has a LiveMatch alongside its archive.
// ---------------------------------------------------------------------------
exports.updateMatch = locked(async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: "Invalid match id" });
    }

    const { matchName, format, overs, venue, scheduledAt, teamA, teamB, status } = req.body;

    const nMatchName = cleanText(matchName);
    const nFormat = cleanText(format);
    const nVenue = cleanText(venue);
    const nAName = cleanText(teamA && teamA.name);
    const nAShort = cleanText(teamA && teamA.shortName);
    const nBName = cleanText(teamB && teamB.name);
    const nBShort = cleanText(teamB && teamB.shortName);
    const hasOvers = overs !== undefined && overs !== null && overs !== "";
    const parsedOvers = hasOvers ? Number(overs) : undefined;
    const parsedSchedule = scheduledAt ? new Date(scheduledAt) : undefined;

    if (!nMatchName || nMatchName.length > 120 || !nAName || !nAShort || !nBName || !nBShort) {
      return res.status(400).json({ success: false, message: "Enter a match name and both team names / short names." });
    }
    if (nAName.toLowerCase() === nBName.toLowerCase()) {
      return res.status(400).json({ success: false, message: "Team A and Team B must be different teams." });
    }
    if (nAShort.toLowerCase() === nBShort.toLowerCase()) {
      return res.status(400).json({ success: false, message: "Team short names must be different." });
    }
    if (parsedOvers !== undefined && (!Number.isSafeInteger(parsedOvers) || parsedOvers < 1 || parsedOvers > 100)) {
      return res.status(400).json({ success: false, message: "Overs must be a whole number from 1 to 100." });
    }
    if (parsedSchedule !== undefined && Number.isNaN(parsedSchedule.getTime())) {
      return res.status(400).json({ success: false, message: "Enter a valid match date and time." });
    }

    const completedSet = {
      matchName: nMatchName,
      venueSnapshot: nVenue,
      ...(nFormat ? { format: nFormat } : {}),
      ...(parsedOvers !== undefined ? { overs: parsedOvers } : {}),
      ...(parsedSchedule !== undefined ? { scheduledAt: parsedSchedule } : {}),
      "teamA.nameSnapshot": nAName,
      "teamA.shortNameSnapshot": nAShort,
      "teamB.nameSnapshot": nBName,
      "teamB.shortNameSnapshot": nBShort,
    };
    const liveSet = {
      matchName: nMatchName,
      venue: nVenue,
      ...(nFormat ? { format: nFormat } : {}),
      ...(parsedOvers !== undefined ? { overs: parsedOvers } : {}),
      ...(parsedSchedule !== undefined ? { scheduledAt: parsedSchedule } : {}),
      "teamA.name": nAName,
      "teamA.shortName": nAShort,
      "teamB.name": nBName,
      "teamB.shortName": nBShort,
    };

    // ---- LiveMatch ----
    const liveMatch = await LiveMatch.findById(id);
    if (liveMatch) {
      Object.assign(liveMatch, {
        matchName: nMatchName,
        venue: nVenue,
        ...(nFormat ? { format: nFormat } : {}),
        ...(parsedOvers !== undefined ? { overs: parsedOvers } : {}),
        ...(parsedSchedule !== undefined ? { scheduledAt: parsedSchedule } : {}),
      });
      liveMatch.teamA.name = nAName;
      liveMatch.teamA.shortName = nAShort;
      liveMatch.teamB.name = nBName;
      liveMatch.teamB.shortName = nBShort;

      // Optional status change: only the pre-match UPCOMING <-> CANCELLED
      // transition is allowed here — anything else belongs to the scoring flow.
      if (status && status !== liveMatch.state.status) {
        const safe = ["UPCOMING", "CANCELLED"];
        if (safe.includes(status) && safe.includes(liveMatch.state.status)) {
          liveMatch.state.status = status;
        } else {
          return res.status(400).json({ success: false, message: "Match status can only be changed before the match has started." });
        }
      }

      liveMatch.markModified("teamA");
      liveMatch.markModified("teamB");
      liveMatch.markModified("state");
      await liveMatch.save();

      await CompletedMatch.updateOne({ sourceMatchId: liveMatch._id }, { $set: completedSet });

      emitToRoom(req, "global", "match:updated", liveMatch);
      emitToRoom(req, "global", "match:scoreUpdated", liveMatch);
      return res.json({ success: true, match: liveMatch });
    }

    // ---- CompletedMatch archive ----
    const completed = await CompletedMatch.findById(id);
    if (completed) {
      await CompletedMatch.updateOne({ _id: completed._id }, { $set: completedSet });
      if (completed.sourceMatchId) {
        await LiveMatch.updateOne({ _id: completed.sourceMatchId }, { $set: liveSet });
      }
      const fresh = await CompletedMatch.findById(completed._id);
      emitToRoom(req, "global", "match:updated", fresh);
      emitToRoom(req, "global", "match:completed", fresh);
      return res.json({ success: true, match: fresh });
    }

    return res.status(404).json({ success: false, error: "Match not found" });
  } catch (err) {
    const status = err && (err.name === "ValidationError" || err.name === "CastError") ? 400 : 500;
    res.status(status).json({
      success: false,
      message: status === 500 ? "Unable to update the match right now." : err.message,
      error: err.message,
    });
  }
});

// ---------------------------------------------------------------------------
// DELETE MATCH — DELETE /api/live-matches/:id
// Identifies the match strictly by _id (never by team name). Cleans up the
// related live-scoring data (BallEvent) and the CompletedMatch archive so no
// orphaned documents remain. Tournament / Event / Registration collections
// are NOT touched — LiveMatch/CompletedMatch only carry an optional
// tournamentId reference and own no data on those collections.
// ---------------------------------------------------------------------------
exports.deleteMatch = locked(async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: "Invalid match id" });
    }

    const liveMatch = await LiveMatch.findById(id);
    const completed = liveMatch
      ? await CompletedMatch.findOne({ sourceMatchId: id })
      : await CompletedMatch.findById(id);

    if (!liveMatch && !completed) {
      return res.status(404).json({ success: false, error: "Match not found" });
    }

    // The id that BallEvent.matchId / CompletedMatch.sourceMatchId point at.
    const liveId = liveMatch ? liveMatch._id : (completed && completed.sourceMatchId) || null;

    if (liveId) {
      await BallEvent.deleteMany({ matchId: liveId });
      await LiveMatch.deleteOne({ _id: liveId });
    }
    await CompletedMatch.deleteMany({
      $or: [{ _id: id }, ...(liveId ? [{ sourceMatchId: liveId }] : [])],
    });

    const payload = { _id: String(id), liveMatchId: liveId ? String(liveId) : null };
    emitToRoom(req, "global", "match:deleted", payload);
    res.json({ success: true, deleted: payload });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// --- PUBLIC / USER CONTROLLERS ---

exports.getLiveMatches = async (req, res) => {
  try {
    const matches = await LiveMatch.find({ "state.status": { $in: ["LIVE", "INNINGS_BREAK"] } });
    res.json({ success: true, matches });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};

exports.getUpcomingMatches = async (req, res) => {
  try {
    const matches = await LiveMatch.find({ "state.status": "UPCOMING" });
    res.json({ success: true, matches });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};

exports.getCompletedMatches = async (req, res) => {
  try {
    const matches = await CompletedMatch.find().sort({ completedAt: -1 });
    res.json({ success: true, matches });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};

exports.getMatchScorecard = async (req, res) => {
  try {
    const activeMatch = await LiveMatch.findById(req.params.id);

    // A finished match lingers in LiveMatch next to its archive; show viewers
    // the archived result instead of a "live" scorecard.
    if (activeMatch && activeMatch.state?.status === "COMPLETED") {
      const archived = await CompletedMatch.findOne({ sourceMatchId: activeMatch._id });
      if (archived) return res.json({ success: true, type: "COMPLETED", match: archived });
    }

    if (activeMatch) {
      const ballEvents = await BallEvent.find({ matchId: activeMatch._id }).select(BALL_PUBLIC_FIELDS).sort({ sequenceNumber: 1 });
      return res.json({
        success: true,
        type: "LIVE",
        match: activeMatch,
        ballEvents,
        overs: buildOverSummaries(activeMatch, ballEvents),
      });
    }
    
    const completedMatch = await CompletedMatch.findOne({ sourceMatchId: req.params.id }) || await CompletedMatch.findById(req.params.id);
    if (completedMatch) {
      return res.json({ success: true, type: "COMPLETED", match: completedMatch });
    }
    
    res.status(404).json({ success: false, error: "Match not found" });
  } catch (err) {
    logLiveError(req, err);
    res.status(500).json({ success: false, error: err.message });
  }
};
