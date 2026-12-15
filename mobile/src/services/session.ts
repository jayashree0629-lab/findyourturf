import AsyncStorage from '@react-native-async-storage/async-storage';

// "Signed in" means this phone has checked a mobile number with the server (sign-in or sign-up). The player's name and
// number are kept in the profile (services/profile.ts); the visitor id is only kept so the app can tell who signed in.
// The booking key (services/bookingKey.ts) is NOT touched by signing out: it is what lets this phone reach its own
// bookings again after signing back in.
const KEY = 'fyt.session';

export type Session = { visitorId: string; signedInAt: number };

export async function loadSession(): Promise<Session | null> {
  try {
    const stored = await AsyncStorage.getItem(KEY);
    const parsed = stored ? (JSON.parse(stored) as Partial<Session>) : null;
    return parsed && typeof parsed.visitorId === 'string' ? { visitorId: parsed.visitorId, signedInAt: Number(parsed.signedInAt) || 0 } : null;
  } catch {
    return null;
  }
}

export const storeSession = (session: Session) => AsyncStorage.setItem(KEY, JSON.stringify(session));
export const removeSession = () => AsyncStorage.removeItem(KEY);
