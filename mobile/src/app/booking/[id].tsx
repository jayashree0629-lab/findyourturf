import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { bookingBadge } from '@/components/BookingCard';
import { LoadState } from '@/components/LoadState';
import { Notice } from '@/components/Notice';
import { AppText, Badge, Button, Card, EmptyState, Screen } from '@/components/ui';
import { BOOKING_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { useMyBookings } from '@/hooks/useMyBookings';
import { cancelBooking } from '@/services/bookings';
import { fetchBookingPayments } from '@/services/payments';
import { usePayOnline } from '@/hooks/usePayOnline';
import { holdCountdown } from '@/utils/payment';
import { colors, spacing } from '@/theme';
import { canDial, formatDay, rupees } from '@/utils/booking';
import { actionMessage } from '@/utils/describeError';
import { mapsLink, phoneLink } from '@/utils/format';

const open = (url: string) =>
  Linking.openURL(url).catch(() => Alert.alert("Couldn't open that", 'No app on this phone can open it.'));

export default function BookingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const client = useQueryClient();
  const { data, phone, isError, error, refetch, isRefetching, profileLoaded } = useMyBookings();
  const booking = data?.find((b) => b.id === id);
  const [busy, setBusy] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [payNote, setPayNote] = useState<{ tone: 'success' | 'danger'; message: string } | null>(null);
  const { pay, element: payElement } = usePayOnline();
  const waitingForPayment = booking?.status === 'Held';
  const payments = useQuery({
    queryKey: ['booking-payments', id, phone],
    queryFn: () => fetchBookingPayments(id, phone as string),
    enabled: Boolean(phone && booking && (booking.paidOnline || waitingForPayment)),
    staleTime: 15 * 1000,
  });

  useEffect(() => {
    if (!waitingForPayment) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingForPayment]);

  useLiveEvents(BOOKING_EVENTS, (payload) => {
    const changed = payload as { _id?: string } | undefined;
    if (phone && (!changed || changed._id === id)) void refetch();
  });

  // The server decides whether the money arrived; this only shows its answer.
  async function payNow() {
    if (busy || !phone) return;
    setBusy(true);
    setPayNote(null);
    try {
      const result = await pay(id, phone);
      if (result.state === 'paid') setPayNote({ tone: 'success', message: 'Payment received and verified. Your booking is confirmed.' });
      else setPayNote({ tone: 'danger', message: 'message' in result ? result.message : 'The payment was not completed.' });
    } finally {
      await refetch();
      void payments.refetch();
      void client.invalidateQueries({ queryKey: ['slots'] });
      setBusy(false);
    }
  }

  async function cancel() {
    if (busy || !phone) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await cancelBooking(id, phone);
      setAskCancel(false);
      setDone(result.refundDue > 0 ? result.message : 'Your booking is cancelled and the slot is open for others again.');
    } catch (e) {
      setFailure(actionMessage(e));
    } finally {
      await refetch();
      void client.invalidateQueries({ queryKey: ['slots'] });
      setBusy(false);
    }
  }

  if (!booking) {
    return (
      <Screen bottomInset>
        <BackHeader title="Booking" />
        {failure ? <Notice tone="danger" message={failure} /> : null}
        {data || (profileLoaded && !phone) ? (
          <Card>
            <EmptyState
              icon="ticket-outline"
              title="Booking not found"
              message="It may have expired, or it was made on another phone or with another mobile number."
              actionLabel="My bookings"
              onAction={() => router.navigate('/bookings')}
            />
          </Card>
        ) : (
          <LoadState loading={!isError} error={error} what="Booking" onRetry={() => void refetch()} />
        )}
      </Screen>
    );
  }

  const active = booking.status === 'Confirmed' || booking.status === 'Pending' || booking.status === 'Held';
  const badge = bookingBadge(booking);

  return (
    <Screen bottomInset refreshing={isRefetching} onRefresh={() => void refetch()}>
      <BackHeader title="Booking" subtitle={booking.turfName} />

      {booking.status === 'Confirmed' && !booking.isPast ? (
        <Notice tone="success" message={booking.paidOnline ? 'Your booking is confirmed and paid online.' : 'Your booking is confirmed. Pay at the turf.'} />
      ) : null}
      {waitingForPayment ? (
        <Notice tone="danger" message={`Your slot is held for ${holdCountdown(booking.holdExpiresAt, now) ?? '0:00'}. Pay now to confirm it; otherwise it is released and nothing is charged.`} />
      ) : null}
      {payNote ? <Notice tone={payNote.tone} message={payNote.message} /> : null}
      {done ? <Notice tone="success" message={done} /> : null}
      {failure ? <Notice tone="danger" message={failure} /> : null}

      <Card style={styles.card}>
        <Badge label={badge.label} tone={badge.tone} />
        <AppText variant="title">{booking.turfName}</AppText>
        {booking.turfArea ? (
          <AppText variant="body" color={colors.textMuted}>
            {booking.turfArea}
          </AppText>
        ) : null}
        <AppText variant="subheading">
          {formatDay(booking.date)} · {booking.startTime} – {booking.endTime}
        </AppText>
        <AppText variant="body" color={colors.textSecondary}>
          {booking.players} {booking.players === 1 ? 'player' : 'players'} · {rupees(booking.totalAmount)}
          {active && booking.amountDue > 0 ? ` · ${rupees(booking.amountDue)} due ${booking.paidOnline || waitingForPayment ? 'online' : 'at the turf'}` : ''}
        </AppText>
        {booking.addons.length > 0 ? (
          <AppText variant="body" color={colors.textSecondary}>
            Add-ons: {booking.addons.map((a) => `${a.name}${a.quantity > 1 ? ` ×${a.quantity}` : ''}`).join(', ')}
          </AppText>
        ) : null}
        {booking.split ? (
          <View style={{ gap: spacing.xs }}>
            <AppText variant="bodyStrong">Split: {rupees(booking.split.share)} each</AppText>
            {booking.split.members.map((m) => (
              <AppText key={m.phone} variant="body" color={m.paid ? colors.success : colors.textSecondary}>
                {m.name || m.phone} · {m.paid ? 'paid' : m.claimed ? 'says paid, venue will confirm' : 'not paid yet'}
              </AppText>
            ))}
            {booking.status === 'Pending' ? (
              <AppText variant="caption" color={colors.textMuted}>
                The booking is confirmed once everyone has paid and the venue has recorded it.
              </AppText>
            ) : null}
          </View>
        ) : null}
        {booking.discountAmount > 0 ? (
          <AppText variant="body" color={colors.success}>
            Coupon {booking.couponCode} saved you {rupees(booking.discountAmount)}.
          </AppText>
        ) : null}
        {(payments.data ?? []).length > 0 ? (
          <View style={{ gap: spacing.xs }}>
            <AppText variant="bodyStrong">Online payments</AppText>
            {(payments.data ?? []).map((p) => (
              <AppText key={p.id} variant="body" color={p.counted ? colors.success : colors.textSecondary}>
                {rupees(p.amount)} · {p.status === 'captured' ? (p.counted ? 'paid' : 'received, to be refunded') : p.status === 'failed' ? 'failed' : 'not completed'}
                {p.refunded > 0 ? ` · refunded ${rupees(p.refunded)}` : ''}
                {p.receiptNo ? ` · receipt ${p.receiptNo}` : ''}
              </AppText>
            ))}
          </View>
        ) : null}
        {booking.refundDue > 0 ? (
          <AppText variant="body" color={colors.warning}>
            {rupees(booking.refundDue)} will be returned by the venue.
          </AppText>
        ) : null}
      </Card>

      {waitingForPayment ? (
        <Button title={`Pay now · ${rupees(booking.amountDue)}`} fullWidth loading={busy} disabled={busy} onPress={() => void payNow()} />
      ) : null}

      {booking.status !== 'Cancelled' ? (
        <View style={styles.actions}>
          {canDial(booking.contactNumber) ? (
            <Button
              title="Call venue"
              variant="secondary"
              icon="call-outline"
              onPress={() => void open(phoneLink(booking.contactNumber))}
            />
          ) : null}
          {booking.latitude !== null && booking.longitude !== null ? (
            <Button
              title="Directions"
              variant="secondary"
              icon="navigate-outline"
              onPress={() => void open(mapsLink(booking.latitude as number, booking.longitude as number))}
            />
          ) : null}
        </View>
      ) : null}

      {booking.canCancel ? (
        askCancel ? (
          <Card style={styles.card}>
            <AppText variant="bodyStrong">Cancel this booking?</AppText>
            <View style={styles.actions}>
              <Button
                title="Yes, cancel it"
                loading={busy}
                disabled={busy}
                onPress={() => void cancel()}
              />
              <Button title="Keep it" variant="secondary" onPress={() => setAskCancel(false)} />
            </View>
          </Card>
        ) : (
          <Button title="Cancel booking" variant="ghost" fullWidth onPress={() => setAskCancel(true)} />
        )
      ) : active && !booking.isPast ? (
        <Notice message="It is too late to cancel online. Please contact the venue." />
      ) : null}

      {booking.status === 'Cancelled' && booking.turfId ? (
        <Button
          title="Book again"
          fullWidth
          onPress={() => router.push({ pathname: '/book/[turfId]', params: { turfId: booking.turfId } })}
        />
      ) : null}
      {payElement}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
});
