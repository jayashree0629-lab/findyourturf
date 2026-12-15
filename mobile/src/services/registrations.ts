import { apiPost } from './http';

export type TeamRegistration = { teamName: string; captainName: string; captainEmail: string; captainPhone: string; teamSize: number };

export type RegistrationResult = { waitlisted: boolean; message: string; status: string };

// Sends a team to the tournament. The server decides: a seat (status Pending, an organiser confirms it later) or the waiting
// list when the tournament is full. Errors the screen should show as they are: 409 DUPLICATE_REGISTRATION, 403 deadline /
// closed / PLAYER_BLOCKED.
export async function registerTeam(eventId: string, team: TeamRegistration): Promise<RegistrationResult> {
  const data = await apiPost<{ message?: string; waitlisted?: boolean; registration?: { status?: string } }>('/api/registrations', {
    event: eventId,
    ...team,
  });
  return {
    waitlisted: Boolean(data.waitlisted),
    status: data.registration?.status ?? (data.waitlisted ? 'Waitlisted' : 'Pending'),
    message: data.message ?? 'Your team is registered.',
  };
}
