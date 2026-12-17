// The six demo tournaments from backend/seed/seedTournaments.js have made-up dates and prizes, so the app hides
// them, as the website does (turf/src/utils/sampleEvents.js). An edited, genuine event is shown again.
const SAMPLES: (string | number)[][] = [
  ['Coimbatore Champions Cup', 'Football', 'Peelamedu Arena, Coimbatore', 40000, 20000, 10000],
  ['Kovai Box Cricket League', 'Box Cricket', 'Saravanampatti Turf', 30000, 15000, 5000],
  ['New Year Night Cup', 'Football', 'RS Puram Turf', 20000, 10000, 5000],
  ['Badminton Doubles Open', 'Badminton', 'Gandhipuram Courts', 10000, 5000, 2500],
  ['Inter-College Cricket Cup', 'Cricket', 'Race Course Ground', 25000, 12000, 5000],
  ['Pickleball Mixed Open', 'Pickleball', 'Singanallur Courts', 8000, 4000, 2000],
];

const keyOf = (parts: unknown[]) => parts.map((p) => String(p ?? '').trim().toLowerCase()).join('|');
const KEYS = new Set(SAMPLES.map(keyOf));

export function isSampleEvent(e: {
  eventName?: unknown;
  sport?: unknown;
  location?: unknown;
  firstPrize?: unknown;
  secondPrize?: unknown;
  thirdPrize?: unknown;
}): boolean {
  return KEYS.has(keyOf([e.eventName, e.sport, e.location, e.firstPrize, e.secondPrize, e.thirdPrize]));
}
