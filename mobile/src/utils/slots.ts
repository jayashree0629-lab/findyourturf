// Bookable time slots. Same rules as the website (turf/src/services/slots.js) and the server: only a turf
// with both opening and closing times has any. All dates and times are India time.
type Hours = { openingTime: string | null; closingTime: string | null; slotMinutes: number | null };

export type Slot = {
  label: string; // "6:00 PM", also the value sent to the server
  endLabel: string;
  startMinutes: number;
  state: 'free' | 'held' | 'booked' | 'past';
};

const IST_OFFSET_MS = 330 * 60_000;

function minutesOf(value: string | null): number | null {
  const match = typeof value === 'string' ? /^(\d{1,2}):([0-5]\d)$/.exec(value.trim()) : null;
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : null;
  return minutes !== null && minutes <= 1440 ? minutes : null;
}

export function to12h(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(minutes % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

export function hasConfirmedHours(turf: Hours): boolean {
  return minutesOf(turf.openingTime) !== null && minutesOf(turf.closingTime) !== null;
}

// "2027-01-05": the India-time date `days` days from today.
export function istDateAfter(days: number, nowMs = Date.now()): string {
  return new Date(nowMs + IST_OFFSET_MS + days * 86_400_000).toISOString().slice(0, 10);
}

export function buildSlots(turf: Hours, date: string, taken: string[], held: string[], nowMs = Date.now()): Slot[] {
  const open = minutesOf(turf.openingTime);
  let close = minutesOf(turf.closingTime);
  if (open === null || close === null) return [];
  const step = turf.slotMinutes && turf.slotMinutes >= 15 ? turf.slotMinutes : 60;
  if (close === 0) close = 1440; // a "00:00" closing time is midnight at the end of the day
  if (close <= open) close = open + step;
  const lastEnd = close === 1440 ? 1440 : close + 1; // "23:59" holds an 11 PM slot; nothing runs past midnight

  const now = new Date(nowMs + IST_OFFSET_MS);
  const today = now.toISOString().slice(0, 10);
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();

  const slots: Slot[] = [];
  for (let start = open; start + step <= lastEnd; start += step) {
    const label = to12h(start);
    const past = date < today || (date === today && start <= nowMinutes);
    const state = past ? 'past' : held.includes(label) ? 'held' : taken.includes(label) ? 'booked' : 'free';
    slots.push({ label, endLabel: to12h(start + step), startMinutes: start, state });
  }
  return slots;
}
