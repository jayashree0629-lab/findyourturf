import { isSampleEvent } from '@/utils/sampleEvents';
import { ApiError, apiGet } from './http';

export type TournamentEvent = {
  id: string;
  name: string;
  sport: string;
  location: string;
  date: string;
  deadline: string;
  status: string;
  teamSize: string;
  entryFee: number | null;
  prizes: number[];
  description: string;
  rules: string;
  contactPhone: string;
  registrationOpen: boolean;
};

type RawEvent = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

function toEvent(raw: RawEvent): TournamentEvent {
  const status = text(raw.status) || 'Upcoming';
  const deadline = text(raw.registrationDeadline);
  // The deadline day itself still counts.
  const passed = deadline !== '' && new Date(deadline).getTime() < new Date().setHours(0, 0, 0, 0);
  return {
    id: text(raw._id),
    name: text(raw.eventName) || 'Tournament',
    sport: text(raw.sport),
    location: text(raw.location),
    date: text(raw.eventDate),
    deadline,
    status,
    teamSize: text(raw.teamSize),
    entryFee: typeof raw.entryFee === 'number' ? raw.entryFee : null,
    prizes: [raw.firstPrize, raw.secondPrize, raw.thirdPrize].filter((p): p is number => typeof p === 'number' && p > 0),
    description: text(raw.description),
    rules: text(raw.rules),
    contactPhone: text(raw.contactPhone),
    registrationOpen: !['Ongoing', 'Completed', 'Cancelled'].includes(status) && !passed,
  };
}

export async function fetchEvents(): Promise<TournamentEvent[]> {
  const data = await apiGet<{ events?: RawEvent[] }>('/api/events');
  return (data.events ?? []).filter((e) => !isSampleEvent(e)).map(toEvent);
}

export async function fetchEvent(id: string): Promise<TournamentEvent> {
  const data = await apiGet<{ event?: RawEvent }>(`/api/events/${encodeURIComponent(id)}`);
  if (!data.event || isSampleEvent(data.event)) throw new ApiError('client', 'Tournament not found', 404);
  return toEvent(data.event);
}
