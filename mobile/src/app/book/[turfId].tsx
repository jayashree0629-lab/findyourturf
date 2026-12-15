import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { LoadState } from '@/components/LoadState';
import { Notice } from '@/components/Notice';
import { AppText, Button, Card, Chip, EmptyState, Screen } from '@/components/ui';
import { BOOKING_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { useTurf } from '@/hooks/useTurf';
import { BOOKING_CONFIG, fetchTakenSlots } from '@/services/bookings';
import { colors, radius, spacing } from '@/theme';
import { formatDay } from '@/utils/booking';
import { buildSlots, hasConfirmedHours, istDateAfter, type Slot } from '@/utils/slots';

const STATE_LABEL: Record<Slot['state'], string> = { free: 'Free', held: 'Being booked', booked: 'Booked', past: 'Passed' };

export default function PickSlotScreen() {
  const { turfId } = useLocalSearchParams<{ turfId: string }>();
  const router = useRouter();
  const { turf, isError, error, refetch } = useTurf(turfId);
  const [date, setDate] = useState(() => istDateAfter(0));
  const [picked, setPicked] = useState<string | null>(null);

  // Never trust cached availability: ask again on every visit, on return to the app and every 30 seconds.
  const taken = useQuery({
    queryKey: ['slots', turfId, date],
    queryFn: () => fetchTakenSlots(turfId, date),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });

  useLiveEvents(BOOKING_EVENTS, (payload) => {
    const changed = payload as { turf?: string } | undefined;
    if (!changed || changed.turf === turfId) void taken.refetch();
  });

  if (!turf || !turf.isComplete) {
    return (
      <Screen bottomInset>
        <BackHeader title="Pick a slot" />
        <LoadState loading={!isError} error={error} what="Turf" onRetry={() => void refetch()} />
      </Screen>
    );
  }

  if (!turf.bookable || turf.pricePerHour === null || !hasConfirmedHours(turf)) {
    return (
      <Screen bottomInset>
        <BackHeader title="Pick a slot" subtitle={turf.name} />
        <Card>
          <EmptyState
            icon="calendar-outline"
            title="Online booking unavailable"
            message="This turf's price or opening hours are not confirmed yet."
          />
        </Card>
      </Screen>
    );
  }

  const days = Array.from({ length: BOOKING_CONFIG.maxAdvanceDays + 1 }, (_, i) => istDateAfter(i));
  const slots = taken.data ? buildSlots(turf, date, taken.data.taken, taken.data.held) : [];
  // A picked slot that somebody else has just taken stops being picked.
  const chosen = slots.find((s) => s.label === picked && s.state === 'free');
  const anyFree = slots.some((s) => s.state === 'free');

  return (
    <Screen bottomInset refreshing={taken.isRefetching} onRefresh={() => void taken.refetch()}>
      <BackHeader title="Pick a slot" subtitle={turf.name} />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.days}>
        {days.map((day, i) => (
          <Chip
            key={day}
            label={i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : formatDay(day)}
            selected={day === date}
            onPress={() => {
              setDate(day);
              setPicked(null);
            }}
          />
        ))}
      </ScrollView>

      {!taken.data ? (
        <LoadState loading={!taken.isError} error={taken.error} what="Slot list" onRetry={() => void taken.refetch()} />
      ) : (
        <>
          {taken.isError ? <Notice tone="warning" message="Couldn't refresh. Some slots may have changed." /> : null}
          {!anyFree ? <Notice message="No free slots on this day. Try another date." /> : null}
          <View style={styles.grid}>
            {slots.map((slot) => {
              const selected = slot.label === chosen?.label;
              const free = slot.state === 'free';
              return (
                <Pressable
                  key={slot.label}
                  disabled={!free}
                  onPress={() => setPicked(slot.label)}
                  accessibilityRole="button"
                  accessibilityLabel={`${slot.label}, ${STATE_LABEL[slot.state]}`}
                  accessibilityState={{ selected, disabled: !free }}
                  style={[styles.slot, !free && styles.slotOff, selected && styles.slotOn]}
                >
                  <AppText variant="bodyStrong" color={selected ? colors.onPrimary : free ? colors.text : colors.placeholder}>
                    {slot.label}
                  </AppText>
                  <AppText variant="caption" color={selected ? colors.onPrimary : free ? colors.success : colors.placeholder}>
                    {selected ? 'Selected' : STATE_LABEL[slot.state]}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        </>
      )}

      <Button
        title={chosen ? `Continue · ${chosen.label} – ${chosen.endLabel}` : 'Choose a time'}
        fullWidth
        disabled={!chosen}
        onPress={() => chosen && router.push({ pathname: '/book/checkout', params: { turfId, date, start: chosen.label, end: chosen.endLabel } })}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  days: { gap: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  slot: {
    flexBasis: '31%',
    flexGrow: 1,
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  slotOff: { backgroundColor: colors.background, borderColor: colors.border },
  slotOn: { backgroundColor: colors.primary, borderColor: colors.primary },
});
