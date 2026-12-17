import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { LoadState } from '@/components/LoadState';
import { AppText, Badge, Card, EmptyState, Screen } from '@/components/ui';
import { BOOKING_EVENTS, EVENT_EVENTS, MATCH_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { useMyBookings } from '@/hooks/useMyBookings';
import { fetchEvents } from '@/services/events';
import { fetchMatches } from '@/services/matches';
import { colors, spacing } from '@/theme';
import { formatDay } from '@/utils/booking';
import { buildNotifications, type NotificationKind } from '@/utils/notifications';

const TONE = { booking: 'primary', live: 'warning', tournament: 'success' } as const;
const LABEL: Record<NotificationKind, string> = { booking: 'Booking', live: 'Live', tournament: 'Tournament' };

export default function NotificationsScreen() {
  const router = useRouter();
  const bookings = useMyBookings();
  // Matches and tournaments are public; a failure in one list must not hide the others.
  const matches = useQuery({ queryKey: ['notify-matches'], queryFn: () => fetchMatches('live'), staleTime: 30_000 });
  const events = useQuery({ queryKey: ['notify-events'], queryFn: fetchEvents, staleTime: 60_000 });

  useLiveEvents(BOOKING_EVENTS, () => void bookings.refetch());
  useLiveEvents(MATCH_EVENTS, () => void matches.refetch());
  useLiveEvents(EVENT_EVENTS, () => void events.refetch());

  const loading = (bookings.isLoading && Boolean(bookings.phone)) || matches.isLoading || events.isLoading;
  const allFailed = matches.isError && events.isError && (bookings.isError || !bookings.phone);

  const items = buildNotifications(
    { bookings: bookings.data ?? [], matches: matches.data ?? [], events: events.data ?? [] },
    undefined, // "now" defaults to the current time inside the helper
    formatDay,
  );

  function retry() {
    void bookings.refetch();
    void matches.refetch();
    void events.refetch();
  }

  return (
    <Screen>
      <BackHeader title="Notifications" subtitle="Your bookings, live matches and tournaments." />
      {loading ? (
        <LoadState loading error={null} what="Notifications" onRetry={retry} />
      ) : allFailed ? (
        <LoadState loading={false} error={matches.error} what="Notifications" onRetry={retry} />
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            icon="notifications-outline"
            title="Nothing new"
            message="Upcoming bookings, live matches and open tournaments will show up here."
          />
        </Card>
      ) : (
        <View style={styles.list}>
          {items.map((n) => (
            <Pressable key={n.id} accessibilityRole="button" accessibilityLabel={n.title} onPress={() => router.push(n.target)}>
              <Card style={styles.card}>
                <Badge label={LABEL[n.kind]} tone={TONE[n.kind]} />
                <AppText variant="bodyStrong">{n.title}</AppText>
                {n.body ? (
                  <AppText variant="body" color={colors.textSecondary}>
                    {n.body}
                  </AppText>
                ) : null}
              </Card>
            </Pressable>
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({ list: { gap: spacing.md }, card: { gap: spacing.xs, alignItems: 'flex-start' } });
