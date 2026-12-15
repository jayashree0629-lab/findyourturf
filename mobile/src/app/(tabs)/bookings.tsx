import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BookingCard } from '@/components/BookingCard';
import { LoadState } from '@/components/LoadState';
import { Notice } from '@/components/Notice';
import { AppText, Card, Chip, EmptyState, Screen, ScreenHeader } from '@/components/ui';
import { BOOKING_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { SignInPrompt } from '@/components/SignInPrompt';
import { useMyBookings } from '@/hooks/useMyBookings';
import { useSession } from '@/hooks/useSession';
import { colors, spacing } from '@/theme';
import { slotKey } from '@/utils/booking';

export default function BookingsScreen() {
  const router = useRouter();
  const { data, phone, profileLoaded, isError, error, refetch, isRefetching } = useMyBookings();
  const { signedIn, loaded: sessionLoaded } = useSession();
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');

  useLiveEvents(BOOKING_EVENTS, () => {
    if (phone) void refetch();
  });

  const list = (data ?? []).filter((b) => {
    const upcoming = b.status !== 'Cancelled' && !b.isPast;
    return tab === 'upcoming' ? upcoming : !upcoming;
  });
  // Next game first in "upcoming", latest first in "past".
  list.sort((a, b) => (tab === 'upcoming' ? 1 : -1) * slotKey(a.date, a.startTime).localeCompare(slotKey(b.date, b.startTime)));

  function body() {
    if (sessionLoaded && profileLoaded && (!signedIn || !phone)) {
      return <SignInPrompt message="Sign in with your mobile number to see the bookings made on this phone." />;
    }
    if (!data) {
      return <LoadState loading={!isError} error={error} what="Booking list" onRetry={() => void refetch()} />;
    }
    return (
      <View style={styles.list}>
        {isError ? <Notice tone="warning" message="Couldn't refresh. Showing the last loaded bookings." /> : null}
        {list.length === 0 ? (
          <Card>
            <EmptyState
              icon="ticket-outline"
              title={tab === 'upcoming' ? 'No upcoming games' : 'No past bookings'}
              message={tab === 'upcoming' ? 'Book a turf and it will show up here.' : 'Finished and cancelled bookings show up here.'}
              actionLabel={tab === 'upcoming' ? 'Find a turf' : undefined}
              onAction={tab === 'upcoming' ? () => router.navigate('/book') : undefined}
            />
          </Card>
        ) : (
          list.map((b) => (
            <BookingCard key={b.id} booking={b} onPress={() => router.push({ pathname: '/booking/[id]', params: { id: b.id } })} />
          ))
        )}
        <AppText variant="caption" color={colors.textMuted}>
          Only bookings made on this phone are shown. For any other booking, contact the venue.
        </AppText>
      </View>
    );
  }

  return (
    <Screen refreshing={isRefetching} onRefresh={() => phone && void refetch()}>
      <ScreenHeader title="My bookings" subtitle="Your upcoming and past games." />
      <View style={styles.tabs}>
        <Chip label="Upcoming" selected={tab === 'upcoming'} onPress={() => setTab('upcoming')} />
        <Chip label="Past" selected={tab === 'past'} onPress={() => setTab('past')} />
      </View>
      {body()}
    </Screen>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: spacing.sm },
  list: { gap: spacing.md },
});
