import type { Contact } from './bookings';
import { apiPost } from './http';

type RawVisitor = { id?: string; name?: string; phone?: string; email?: string };

export type SignedInPlayer = { visitorId: string; contact: Contact };

function toPlayer(visitor: RawVisitor | undefined): SignedInPlayer {
  if (!visitor || !visitor.id) throw new Error('The server did not return your account.');
  return {
    visitorId: String(visitor.id),
    contact: { name: visitor.name ?? '', phone: visitor.phone ?? '', email: visitor.email ?? '' },
  };
}

// An existing player signs in with the mobile number alone (no one-time code: that needs an SMS service).
export async function signInWithPhone(phone: string): Promise<SignedInPlayer> {
  const data = await apiPost<{ visitor?: RawVisitor }>('/api/visitors/login', { phone });
  return toPlayer(data.visitor);
}

export async function signUp(name: string, phone: string): Promise<SignedInPlayer> {
  const data = await apiPost<{ visitor?: RawVisitor }>('/api/visitors/register', { name, phone });
  return toPlayer(data.visitor);
}
