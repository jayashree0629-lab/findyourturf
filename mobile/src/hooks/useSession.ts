import { useQuery, useQueryClient } from '@tanstack/react-query';

import { signInWithGoogle, signInWithPhone, signUp, type GoogleProfile, type SignedInPlayer } from '@/services/auth';
import { EMPTY_PROFILE, removeProfile, storeProfile } from '@/services/profile';
import { loadSession, removeSession, storeSession } from '@/services/session';

// Who is signed in on this phone. `signedIn` is false until the server has accepted a mobile number.
export function useSession() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['session'], queryFn: loadSession, staleTime: Infinity, gcTime: Infinity });

  async function accept(player: SignedInPlayer) {
    await storeProfile(player.contact);
    const session = { visitorId: player.visitorId, signedInAt: Date.now() };
    await storeSession(session);
    client.setQueryData(['profile'], player.contact);
    client.setQueryData(['session'], session);
    void client.invalidateQueries({ queryKey: ['my-bookings'] });
  }

  return {
    loaded: query.data !== undefined,
    signedIn: Boolean(query.data),
    async signIn(phone: string, phoneProof?: string) {
      await accept(await signInWithPhone(phone, phoneProof));
    },
    async register(name: string, phone: string, phoneProof?: string, googleCredential?: string) {
      await accept(await signUp(name, phone, phoneProof, googleCredential));
    },
    // A known Google account signs in at once (returns null); a new one returns its verified profile so the screen can ask for a number.
    async googleSignIn(credential: string): Promise<GoogleProfile | null> {
      const result = await signInWithGoogle(credential);
      if (result.player) {
        await accept(result.player);
        return null;
      }
      return result.profile;
    },
    // Forgets the account on this phone. Bookings already made are not cancelled; the booking key stays so the same
    // player can sign back in and still see them.
    async signOut() {
      await removeSession();
      await removeProfile();
      client.setQueryData(['session'], null);
      client.setQueryData(['profile'], EMPTY_PROFILE);
      client.removeQueries({ queryKey: ['my-bookings'] });
    },
  };
}
