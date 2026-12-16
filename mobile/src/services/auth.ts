import type { Contact } from './bookings';
import { apiGet, apiPost } from './http';
import { readAuthConfig, type AuthConfig } from '@/utils/authFlow';

type RawVisitor = { id?: string; name?: string; phone?: string; email?: string };

export type SignedInPlayer = { visitorId: string; contact: Contact };
export type GoogleProfile = { name: string; email: string; picture: string };

function toPlayer(visitor: RawVisitor | undefined): SignedInPlayer {
  if (!visitor || !visitor.id) throw new Error('The server did not return your account.');
  return {
    visitorId: String(visitor.id),
    contact: { name: visitor.name ?? '', phone: visitor.phone ?? '', email: visitor.email ?? '' },
  };
}

// Which sign-in options the server has switched on. A failure just means "none": the number-only form still works.
export async function fetchAuthConfig(): Promise<AuthConfig> {
  try {
    return readAuthConfig(await apiGet<unknown>('/api/visitors/config'));
  } catch {
    return readAuthConfig(null);
  }
}

// One-time code by text message. The server gives the same answer for any valid number.
export async function sendPhoneCode(phone: string): Promise<void> {
  await apiPost<unknown>('/api/visitors/otp/send', { phone });
}

// Returns a short-lived proof that this number was confirmed. Send it with sign-in / sign-up.
export async function verifyPhoneCode(phone: string, code: string): Promise<string> {
  const data = await apiPost<{ phoneProof?: string }>('/api/visitors/otp/verify', { phone, code });
  if (!data.phoneProof) throw new Error('The server did not confirm the code.');
  return data.phoneProof;
}

// An existing player signs in with the mobile number (plus the code proof when the server asks for it).
export async function signInWithPhone(phone: string, phoneProof?: string): Promise<SignedInPlayer> {
  const data = await apiPost<{ visitor?: RawVisitor }>('/api/visitors/login', { phone, phoneProof });
  return toPlayer(data.visitor);
}

export async function signUp(name: string, phone: string, phoneProof?: string, googleCredential?: string): Promise<SignedInPlayer> {
  const data = await apiPost<{ visitor?: RawVisitor }>('/api/visitors/register', { name, phone, phoneProof, googleCredential });
  return toPlayer(data.visitor);
}

// The Google ID token is checked on OUR server. Known Google account -> the player; new one -> the verified profile only.
export async function signInWithGoogle(credential: string): Promise<{ player: SignedInPlayer | null; profile: GoogleProfile }> {
  const data = await apiPost<{ visitor?: RawVisitor | null; profile?: Partial<GoogleProfile> }>('/api/visitors/google', { credential });
  const profile = { name: data.profile?.name ?? '', email: data.profile?.email ?? '', picture: data.profile?.picture ?? '' };
  return { player: data.visitor ? toPlayer(data.visitor) : null, profile };
}
