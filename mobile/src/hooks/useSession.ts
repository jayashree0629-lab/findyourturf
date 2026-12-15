import { useQuery, useQueryClient } from '@tanstack/react-query';

import { signInWithPhone, signUp, type SignedInPlayer } from '@/services/auth';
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
    async signIn(phone: string) {
      await accept(await signInWithPhone(phone));
    },
    async register(name: string, phone: string) {
      await accept(await signUp(name, phone));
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
