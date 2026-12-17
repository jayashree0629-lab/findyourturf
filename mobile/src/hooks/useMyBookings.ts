import { useQuery } from '@tanstack/react-query';

import { fetchMyBookings } from '@/services/bookings';
import { normalisePhone } from '@/utils/booking';
import { useProfile } from './useProfile';

export function useMyBookings() {
  const { profile, loaded } = useProfile();
  const phone = normalisePhone(profile.phone);
  const query = useQuery({
    queryKey: ['my-bookings', phone],
    queryFn: () => fetchMyBookings(phone as string),
    enabled: Boolean(phone),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  return { ...query, phone, profileLoaded: loaded };
}
