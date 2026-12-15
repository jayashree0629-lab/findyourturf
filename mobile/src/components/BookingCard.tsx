import { Pressable, StyleSheet, View } from 'react-native';

import type { Booking } from '@/services/bookings';
import { colors, spacing } from '@/theme';
import { formatDay, rupees } from '@/utils/booking';
import { AppText, Badge, Card } from './ui';

export function bookingBadge(b: Booking): { label: string; tone: 'success' | 'warning' | 'neutral' | 'primary' } {
  if (b.status === 'Held') return { label: 'Waiting for you to confirm', tone: 'warning' };
  if (b.status === 'Cancelled') return { label: b.cancelReason === 'NoShow' ? 'Missed' : 'Cancelled', tone: 'neutral' };
  if (b.status === 'Pending') return { label: 'Pending', tone: 'primary' };
  return { label: 'Confirmed', tone: 'success' };
}

export function BookingCard({ booking, onPress }: { booking: Booking; onPress: () => void }) {
  const badge = bookingBadge(booking);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${booking.turfName}, ${formatDay(booking.date)}, ${booking.startTime}, ${badge.label}`}
    >
      <Card style={styles.card}>
        <View style={styles.row}>
          <AppText variant="subheading" style={styles.flex} numberOfLines={1}>
            {booking.turfName}
          </AppText>
          <AppText variant="bodyStrong">{rupees(booking.totalAmount)}</AppText>
        </View>
        <AppText variant="body" color={colors.textSecondary}>
          {formatDay(booking.date)} · {booking.startTime} – {booking.endTime}
        </AppText>
        <Badge label={badge.label} tone={badge.tone} />
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
});
