// The notification list is built on the phone from what the server already tells it (bookings, live matches,
// tournaments). There is no push service; this is the in-app list, the same idea as the website's bell.
import type { Booking } from './bookingView';
import type { Match } from './matchView';
import type { TournamentEvent } from '@/services/events';

export type NotificationKind = 'booking' | 'live' | 'tournament';
export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  // Higher = nearer the top. Bookings today/tomorrow and live matches come first.
  rank: number;
  target: { pathname: '/booking/[id]' | '/match/[id]' | '/tournament/[id]'; params: { id: string } };
};

const dayDiff = (iso: string, now: number): number => {
  const day = Date.parse(`${iso.slice(0, 10)}T00:00:00+05:30`);
  const today = Date.parse(`${new Date(now + 5.5 * 3600000).toISOString().slice(0, 10)}T00:00:00+05:30`);
  return Number.isNaN(day) ? NaN : Math.round((day - today) / 86400000);
};

export function buildNotifications(
  input: { bookings: Booking[]; matches: Match[]; events: TournamentEvent[] },
  now = Date.now(),
  formatDay: (iso: string) => string = (iso) => iso.slice(0, 10),
): AppNotification[] {
  const items: AppNotification[] = [];

  for (const b of input.bookings) {
    const when = `${formatDay(b.date)} at ${b.startTime}`;
    const target = { pathname: '/booking/[id]', params: { id: b.id } } as const;
    if (b.status === 'Cancelled') {
      // Only recent cancellations are news.
      const age = dayDiff(b.date, now);
      if (Number.isNaN(age) || age < -14) continue;
      items.push({
        id: `b-${b.id}`,
        kind: 'booking',
        title: `Booking cancelled: ${b.turfName}`,
        body: b.refundDue > 0 ? `${when}. The venue will return the amount it holds for you.` : when,
        rank: 40,
        target,
      });
      continue;
    }
    if (b.isPast) continue;
    const days = dayDiff(b.date, now);
    if (Number.isNaN(days) || days < 0 || days > 7) continue;
    const label = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
    items.push({
      id: `b-${b.id}`,
      kind: 'booking',
      title: `${label}: ${b.turfName}`,
      body: `${when}${b.amountDue > 0 ? `. ₹${Math.round(b.amountDue)} to pay at the turf.` : '.'}`,
      rank: 100 - days * 5,
      target,
    });
  }

  for (const m of input.matches) {
    if (m.status !== 'LIVE' && m.status !== 'INNINGS_BREAK') continue;
    items.push({
      id: `m-${m.id}`,
      kind: 'live',
      title: `${m.title || 'A match'} is live now`,
      body: 'Open it to follow the score ball by ball.',
      rank: 90,
      target: { pathname: '/match/[id]', params: { id: m.id } },
    });
  }

  for (const e of input.events) {
    if (!e.registrationOpen) continue;
    items.push({
      id: `e-${e.id}`,
      kind: 'tournament',
      title: `Registration open: ${e.name}`,
      body: [e.sport, e.location, e.date ? formatDay(e.date) : ''].filter(Boolean).join(' · '),
      rank: 20,
      target: { pathname: '/tournament/[id]', params: { id: e.id } },
    });
  }

  return items.sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id)).slice(0, 40);
}
