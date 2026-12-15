import { toMatch, type Match } from '@/utils/matchView';
import { apiGet } from './http';

export type MatchList = 'live' | 'upcoming' | 'results';

export async function fetchMatches(list: MatchList): Promise<Match[]> {
  const data = await apiGet<{ matches?: object[] }>(`/api/live-matches/${list}`);
  return (data.matches ?? []).map(toMatch);
}

export async function fetchMatch(id: string): Promise<Match> {
  const data = await apiGet<{ match: object }>(`/api/live-matches/${encodeURIComponent(id)}`);
  return toMatch(data.match);
}
