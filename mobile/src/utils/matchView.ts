// Turns the two server shapes (a match in progress, or an archived result) into one shape for the screens.
export type BattingRow = { name: string; runs: number; balls: number; fours: number; sixes: number; how: string };
export type BowlingRow = { name: string; overs: string; runs: number; wickets: number };
export type Innings = {
  team: string;
  runs: number;
  wickets: number;
  overs: string;
  batting: BattingRow[];
  bowling: BowlingRow[];
};
export type Match = {
  id: string;
  title: string;
  status: 'LIVE' | 'INNINGS_BREAK' | 'UPCOMING' | 'COMPLETED' | 'CANCELLED';
  venue: string;
  format: string;
  scheduledAt: string;
  teams: [string, string];
  innings: Innings[];
  target: number | null;
  result: string;
  thisOver: string[];
  lastBall: string;
};

type Raw = Record<string, any>;

export const oversOf = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export function toMatch(raw: Raw): Match {
  const archived = Boolean(raw.scorecards);
  const teams: [string, string] = [
    raw.teamA?.name ?? raw.teamA?.nameSnapshot ?? 'Team A',
    raw.teamB?.name ?? raw.teamB?.nameSnapshot ?? 'Team B',
  ];
  const status = archived ? 'COMPLETED' : (raw.state?.status ?? 'UPCOMING');

  let innings: Innings[] = [];
  if (archived) {
    innings = [raw.scorecards.firstInnings, raw.scorecards.secondInnings]
      .filter((i: Raw | undefined) => i?.team)
      .map((i: Raw) => ({
        team: i.team,
        runs: i.runs ?? 0,
        wickets: i.wickets ?? 0,
        overs: i.oversDisplay ?? '0.0',
        batting: (i.batting ?? []).map((b: Raw) => ({
          name: b.playerName ?? '', runs: b.runs ?? 0, balls: b.balls ?? 0, fours: b.fours ?? 0, sixes: b.sixes ?? 0, how: b.dismissal ?? '',
        })),
        bowling: (i.bowling ?? []).map((b: Raw) => ({
          name: b.playerName ?? '', overs: b.overs ?? '0.0', runs: b.runs ?? 0, wickets: b.wickets ?? 0,
        })),
      }));
  } else if (status !== 'UPCOMING' && raw.score) {
    const current = raw.state?.currentInnings === 2 ? 2 : 1;
    const battingNow = raw.state?.battingTeamId === 'Team B' ? 1 : 0;
    const scores = current === 2 ? [raw.score.firstInnings, raw.score.secondInnings] : [raw.score.firstInnings];
    innings = scores.map((i: Raw | undefined, index) => ({
      team: teams[index + 1 === current ? battingNow : 1 - battingNow],
      runs: i?.runs ?? 0,
      wickets: i?.wickets ?? 0,
      overs: oversOf(i?.legalBalls ?? 0),
      batting: (i?.batting ?? []).map((b: Raw) => ({
        name: b.name ?? '', runs: b.runs ?? 0, balls: b.balls ?? 0, fours: b.fours ?? 0, sixes: b.sixes ?? 0,
        how: b.isOut ? (b.dismissalText || 'out') : 'not out',
      })),
      bowling: (i?.bowling ?? []).map((b: Raw) => ({
        name: b.name ?? '', overs: oversOf(b.legalBalls ?? 0), runs: b.runsConceded ?? 0, wickets: b.wickets ?? 0,
      })),
    }));
  }

  return {
    // An archived result is opened by the id of the match it came from.
    id: String(raw.sourceMatchId ?? raw._id),
    title: raw.matchName ?? `${teams[0]} v ${teams[1]}`,
    status,
    venue: raw.venue ?? raw.venueSnapshot ?? '',
    format: raw.format ?? '',
    scheduledAt: String(raw.scheduledAt ?? ''),
    teams,
    innings,
    target: typeof raw.target === 'number' ? raw.target : null,
    result: raw.resultText ?? '',
    thisOver: raw.state?.thisOver ?? [],
    lastBall: raw.state?.lastBallText ?? '',
  };
}
