import { useRouter } from 'expo-router';
import { View } from 'react-native';

import { LoadState } from '@/components/LoadState';
import { TurfCard } from '@/components/TurfCard';
import { Card, EmptyState, Screen, ScreenHeader } from '@/components/ui';
import { useTurfs } from '@/hooks/useTurfs';
import { spacing } from '@/theme';
import { hasConfirmedHours } from '@/utils/slots';

export default function BookScreen() {
  const router = useRouter();
  const { data, isError, error, refetch, isRefetching } = useTurfs();
  // Only turfs with a confirmed price and opening hours can be booked in the app.
  const turfs = (data ?? []).filter((t) => t.bookable && t.pricePerHour !== null && hasConfirmedHours(t));

  return (
    <Screen refreshing={isRefetching} onRefresh={() => void refetch()}>
      <ScreenHeader title="Book a turf" subtitle="Pick a date, choose a slot, confirm." />
      {!data ? (
        <LoadState loading={!isError} error={error} what="Turf list" onRetry={() => void refetch()} />
      ) : turfs.length === 0 ? (
        <Card>
          <EmptyState
            icon="calendar-outline"
            title="Nothing to book online yet"
            message="No turf has a confirmed price and opening hours at the moment."
            actionLabel="Browse all turfs"
            onAction={() => router.navigate('/')}
          />
        </Card>
      ) : (
        <View style={{ gap: spacing.lg }}>
          {turfs.map((turf) => (
            <TurfCard
              key={turf.id}
              turf={turf}
              onPress={() => router.push({ pathname: '/turf/[id]', params: { id: turf.id } })}
              onBook={() => router.push({ pathname: '/book/[turfId]', params: { turfId: turf.id } })}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}
