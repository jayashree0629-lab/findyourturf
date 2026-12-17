import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { Contact } from '@/services/bookings';
import { EMPTY_PROFILE, loadProfile, removeProfile, storeProfile } from '@/services/profile';

export function useProfile() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['profile'], queryFn: loadProfile, staleTime: Infinity, gcTime: Infinity });

  return {
    profile: query.data ?? EMPTY_PROFILE,
    loaded: query.data !== undefined,
    async save(profile: Contact) {
      await storeProfile(profile);
      client.setQueryData(['profile'], profile);
    },
    async clear() {
      await removeProfile();
      client.setQueryData(['profile'], EMPTY_PROFILE);
      client.removeQueries({ queryKey: ['my-bookings'] });
    },
  };
}
