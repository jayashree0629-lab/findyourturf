import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { Field } from '@/components/Field';
import { LoadState } from '@/components/LoadState';
import { Notice } from '@/components/Notice';
import { AppText, Button, Card, Chip, Screen, SectionHeader } from '@/components/ui';
import { SignInPrompt } from '@/components/SignInPrompt';
import { useProfile } from '@/hooks/useProfile';
import { useSession } from '@/hooks/useSession';
import { useTurf } from '@/hooks/useTurf';
import { BOOKING_CONFIG, createBooking, fetchMyBookings, fetchQuote, type Contact } from '@/services/bookings';
import { fetchPaymentConfig } from '@/services/payments';
import { usePayOnline } from '@/hooks/usePayOnline';
import { holdCountdown, type PayResult } from '@/utils/payment';
import { fetchAddons, fetchMyCoupons, validateCoupon } from '@/services/extras';
import { ApiError } from '@/services/http';
import { colors, spacing } from '@/theme';
import { formatDay, normalisePhone, rupees } from '@/utils/booking';
import { actionMessage } from '@/utils/describeError';
import { checkSplit, shareOf, type SplitMember } from '@/utils/split';
import {
  ADDON_TYPE_LABEL,
  type AddonSelection,
  type AddonType,
  type Discount,
  chooseAddon,
  normaliseCode,
  payableTotal,
  pruneSelection,
  setEquipmentQuantity,
} from '@/utils/extras';

const currentTime = () => Date.now(); // outside the component: the lint rule only allows the clock in event handlers

export default function CheckoutScreen() {
  const { turfId, date, start, end } = useLocalSearchParams<{ turfId: string; date: string; start: string; end: string }>();
  const router = useRouter();
  const client = useQueryClient();
  const { turf } = useTurf(turfId);
  const { profile, loaded, save } = useProfile();
  const { signedIn, loaded: sessionLoaded } = useSession();

  const [players, setPlayers] = useState(1);
  const [useFloodlight, setUseFloodlight] = useState(false);
  const [equipment, setEquipment] = useState<string[]>([]);
  const [addons, setAddons] = useState<AddonSelection>({});
  const [codeInput, setCodeInput] = useState('');
  const [coupon, setCoupon] = useState<Discount | null>(null);
  const [couponBusy, setCouponBusy] = useState(false);
  const [splitOn, setSplitOn] = useState(false);
  const [teammates, setTeammates] = useState<SplitMember[]>([]);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [edits, setEdits] = useState<Partial<Contact>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; code?: string; status?: number } | null>(null);
  // Online payment: the booking made for it (held until paid) and how the last attempt ended.
  const [payOnline, setPayOnline] = useState(true);
  const [held, setHeld] = useState<{ id: string; expiresAt: number } | null>(null);
  const [payIssue, setPayIssue] = useState<PayResult | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { pay, element: payElement } = usePayOnline();
  const paymentConfig = useQuery({ queryKey: ['payment-config'], queryFn: fetchPaymentConfig, staleTime: 60 * 1000 });
  const online = paymentConfig.data?.enabled === true && payOnline;

  useEffect(() => {
    if (!held) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [held]);

  const contact: Contact = { ...profile, ...edits };
  const addonList = useQuery({
    queryKey: ['addons', turf?.sports ?? []],
    queryFn: () => fetchAddons(turf?.sports ?? []),
    enabled: Boolean(turf),
    staleTime: 5 * 60 * 1000,
  });

  // An add-on switched off while this screen is open must not stay in the request.
  const activeAddons = addonList.data ? pruneSelection(addons, addonList.data) : addons;
  const choice = { turfId, date, startTime: start, endTime: end, players, useFloodlight, equipment, addons: activeAddons };
  // The server works out the price; the app only shows it.
  const quote = useQuery({ queryKey: ['quote', choice], queryFn: () => fetchQuote(choice), staleTime: 0 });

  const phone = normalisePhone(contact.phone);
  const splitCheck = splitOn ? checkSplit(players, phone, teammates) : null;

  const myCoupons = useQuery({
    queryKey: ['my-coupons', phone],
    queryFn: () => fetchMyCoupons(phone as string),
    enabled: Boolean(phone) && signedIn,
    staleTime: 60 * 1000,
  });


  // A coupon has a minimum order: check it again whenever the price moves (add-on added or removed).
  const subtotal = quote.data?.totalAmount ?? 0;
  const appliedCode = coupon?.code;
  useEffect(() => {
    if (!appliedCode || !phone || !(subtotal > 0)) return;
    let current = true;
    validateCoupon(appliedCode, phone, subtotal)
      .then((result) => current && setCoupon(result))
      .catch((error) => {
        if (!current) return;
        setCoupon(null);
        setCouponError(`${appliedCode} was removed: ${actionMessage(error)}`);
      });
    return () => {
      current = false;
    };
  }, [appliedCode, phone, subtotal]);

  async function applyCoupon(raw: string) {
    const code = normaliseCode(raw);
    if (!code || !phone || !(subtotal > 0)) {
      setCouponError(phone ? 'Enter a coupon code.' : 'Add your mobile number first: coupons belong to it.');
      return;
    }
    setCouponBusy(true);
    setCouponError(null);
    try {
      setCoupon(await validateCoupon(code, phone, subtotal));
      setCodeInput('');
    } catch (error) {
      setCoupon(null);
      setCouponError(actionMessage(error));
    } finally {
      setCouponBusy(false);
    }
  }

  const discount = coupon ? Math.min(coupon.discount, subtotal) : 0;
  const payable = payableTotal(subtotal, discount);
  const nameError = contact.name.trim().length < 2 ? 'Enter your name.' : undefined;
  const phoneError = phone ? undefined : 'Enter a 10-digit mobile number.';
  const maxPlayers = BOOKING_CONFIG.maxPlayers;

  async function submit() {
    setShowErrors(true);
    setFailure(null);
    if (nameError || !phone || sending) return;
    if (splitCheck && !splitCheck.ok) return;
    setSending(true);
    const details = { name: contact.name.trim(), phone, email: contact.email.trim() };
    try {
      await save(details);
      if (online && held) {
        await payFor(held.id, phone); // trying again for the booking we already made: no second booking, same slot
        return;
      }
      const booking = await createBooking({ ...choice, couponCode: coupon?.code, split: splitCheck?.ok ? splitCheck.members : undefined }, details, online ? 'Online' : 'Venue');
      if (online) {
        setHeld({ id: booking.id, expiresAt: booking.holdExpiresAt ?? currentTime() + (paymentConfig.data?.holdSeconds ?? 600) * 1000 });
        await payFor(booking.id, phone);
        return;
      }
      finish(booking.id);
    } catch (error) {
      // The reply may have been lost after the server saved the booking: look before giving up.
      const lost = error instanceof ApiError && error.kind !== 'client';
      const found = lost
        ? await fetchMyBookings(phone)
            .then((list) =>
              list.find((b) => b.turfId === turfId && b.date === date && b.startTime === start && b.status !== 'Cancelled'),
            )
            .catch(() => undefined)
        : undefined;
      if (found) finish(found.id);
      else setFailure({ message: actionMessage(error), code: error instanceof ApiError ? error.code : undefined, status: error instanceof ApiError ? error.status : undefined });
    } finally {
      setSending(false);
    }
  }

  // Opens Razorpay. Only the server's verified answer counts as paid; anything else leaves the slot held and lets the player retry.
  async function payFor(id: string, phoneNumber: string) {
    setPayIssue(null);
    const result = await pay(id, phoneNumber);
    if (result.state === 'paid') {
      setHeld(null);
      finish(id);
    } else if (result.state === 'expired' || result.state === 'unapplied') {
      setHeld(null);
      setPayIssue(result);
      void client.invalidateQueries({ queryKey: ['slots', turfId] });
    } else {
      setPayIssue(result);
    }
  }

  function finish(id: string) {
    void client.invalidateQueries({ queryKey: ['my-bookings'] });
    void client.invalidateQueries({ queryKey: ['slots', turfId] });
    router.dismissAll();
    router.push({ pathname: '/booking/[id]', params: { id } });
  }

  const slotGone = failure?.code === 'SLOT_TAKEN' || failure?.status === 409;
  const blocked = failure?.code === 'PLAYER_BLOCKED';

  if (sessionLoaded && !signedIn) {
    return (
      <Screen bottomInset>
        <BackHeader title="Your booking" subtitle={turf?.name} />
        <SignInPrompt message="Sign in with your mobile number to book this slot." />
      </Screen>
    );
  }

  return (
    <Screen bottomInset>
      <BackHeader title="Your booking" subtitle={turf?.name} />

      <Card style={styles.gap}>
        <AppText variant="subheading">{turf?.name ?? 'Turf'}</AppText>
        <AppText variant="body" color={colors.textSecondary}>
          {formatDay(date)} · {start}
        </AppText>
      </Card>

      <SectionHeader title="Players" />
      <View style={styles.stepper}>
        <Button title="−" variant="secondary" size="sm" disabled={players <= 1} onPress={() => setPlayers(players - 1)} />
        <AppText variant="heading">{players}</AppText>
        <Button title="+" variant="secondary" size="sm" disabled={players >= maxPlayers} onPress={() => setPlayers(players + 1)} />
      </View>

      {turf?.floodlightCharge || (turf?.equipment.length ?? 0) > 0 ? (
        <>
          <SectionHeader title="Extras" />
          <View style={styles.chips}>
            {turf?.floodlightCharge ? (
              <Chip
                label={`Floodlights +${rupees(turf.floodlightCharge)}/hr`}
                selected={useFloodlight}
                onPress={() => setUseFloodlight(!useFloodlight)}
              />
            ) : null}
            {turf?.equipment.map((item) => (
              <Chip
                key={item.name}
                label={item.rentalCharge > 0 ? `${item.name} +${rupees(item.rentalCharge)}` : item.name}
                selected={equipment.includes(item.name)}
                onPress={() =>
                  setEquipment((list) => (list.includes(item.name) ? list.filter((n) => n !== item.name) : [...list, item.name]))
                }
              />
            ))}
          </View>
        </>
      ) : null}

      {(addonList.data?.length ?? 0) > 0 ? (
        <>
          <SectionHeader title="Add-ons" subtitle={online ? 'Optional. Priced by the venue and included in the online payment.' : 'Optional. Priced by the venue; paid at the turf with the rest.'} />
          {(['photography', 'videography', 'coach', 'equipment'] as AddonType[]).map((type) => {
            const items = (addonList.data ?? []).filter((a) => a.type === type);
            if (!items.length) return null;
            return (
              <View key={type} style={styles.gap}>
                <AppText variant="label" color={colors.textSecondary}>
                  {ADDON_TYPE_LABEL[type]}
                </AppText>
                <View style={styles.chips}>
                  {items.map((a) => (
                    <Chip
                      key={a.id}
                      label={`${a.name} +${rupees(a.price)}${a.priceUnit ? ` / ${a.priceUnit}` : ''}`}
                      selected={Boolean(addons[a.id])}
                      onPress={() => setAddons((current) => chooseAddon(current, a, addonList.data ?? []))}
                    />
                  ))}
                </View>
                {type === 'equipment'
                  ? items
                      .filter((a) => addons[a.id])
                      .map((a) => (
                        <View key={a.id} style={styles.stepper}>
                          <AppText variant="body" style={styles.grow}>
                            {a.name}
                          </AppText>
                          <Button
                            title="−"
                            variant="secondary"
                            size="sm"
                            onPress={() => setAddons((c) => setEquipmentQuantity(c, a.id, (c[a.id] ?? 1) - 1))}
                          />
                          <AppText variant="bodyStrong">{addons[a.id]}</AppText>
                          <Button
                            title="+"
                            variant="secondary"
                            size="sm"
                            onPress={() => setAddons((c) => setEquipmentQuantity(c, a.id, (c[a.id] ?? 1) + 1))}
                          />
                        </View>
                      ))
                  : null}
              </View>
            );
          })}
        </>
      ) : null}

      <SectionHeader title="Your details" subtitle="The venue uses this number to reach you." />
      {loaded ? (
        <View style={styles.form}>
          <Field
            label="Name"
            value={contact.name}
            onChangeText={(name) => setEdits((e) => ({ ...e, name }))}
            autoComplete="name"
            error={showErrors ? nameError : undefined}
          />
          <Field
            label="Mobile number"
            value={contact.phone}
            onChangeText={(value) => setEdits((e) => ({ ...e, phone: value }))}
            keyboardType="phone-pad"
            autoComplete="tel"
            editable={false}
            error={showErrors ? phoneError : undefined}
          />
          <Field
            label="Email (optional)"
            value={contact.email}
            onChangeText={(email) => setEdits((e) => ({ ...e, email }))}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
          />
        </View>
      ) : null}

      {players > 1 ? (
        <>
          <SectionHeader title="Split the cost" subtitle="Each teammate's share is recorded by the venue when they pay." />
          <Card style={styles.gap}>
            <Chip label={splitOn ? `Splitting: ${rupees(shareOf(payable, players))} each` : 'Split with teammates'} selected={splitOn} onPress={() => setSplitOn(!splitOn)} />
            {splitOn
              ? Array.from({ length: players - 1 }, (_, i) => (
                  <View key={i} style={styles.form}>
                    <Field
                      label={`Teammate ${i + 1} name (optional)`}
                      value={teammates[i]?.name ?? ''}
                      onChangeText={(name) => setTeammates((t) => Object.assign([], t, { [i]: { name, phone: t[i]?.phone ?? '' } }))}
                    />
                    <Field
                      label={`Teammate ${i + 1} mobile number`}
                      value={teammates[i]?.phone ?? ''}
                      onChangeText={(value) => setTeammates((t) => Object.assign([], t, { [i]: { name: t[i]?.name ?? '', phone: value } }))}
                      keyboardType="phone-pad"
                    />
                  </View>
                ))
              : null}
            {showErrors && splitCheck && !splitCheck.ok ? <Notice tone="danger" message={splitCheck.message} /> : null}
          </Card>
        </>
      ) : null}

      <SectionHeader title="Coupon" />
      <Card style={styles.gap}>
        {coupon ? (
          <View style={styles.line}>
            <AppText variant="bodyStrong" color={colors.success} style={styles.grow}>
              {coupon.code} applied: you save {rupees(discount)}
            </AppText>
            <Button title="Remove" variant="ghost" size="sm" onPress={() => setCoupon(null)} />
          </View>
        ) : (
          <>
            <Field
              label="Coupon code"
              value={codeInput}
              onChangeText={setCodeInput}
              autoCapitalize="characters"
              autoCorrect={false}
              error={couponError ?? undefined}
            />
            <Button
              title="Apply"
              variant="secondary"
              size="sm"
              loading={couponBusy}
              disabled={couponBusy || !codeInput.trim() || !quote.data}
              onPress={() => void applyCoupon(codeInput)}
            />
            {(myCoupons.data ?? []).length > 0 ? (
              <View style={styles.chips}>
                {(myCoupons.data ?? []).map((c) => (
                  <Chip key={c.code} label={c.label ? `${c.code} · ${c.label}` : c.code} onPress={() => void applyCoupon(c.code)} />
                ))}
              </View>
            ) : null}
          </>
        )}
      </Card>

      <Card style={styles.gap}>
        {quote.data ? (
          <>
            <Line label="Turf" value={rupees(quote.data.baseAmount)} />
            {quote.data.floodlightAmount > 0 ? <Line label="Floodlights" value={rupees(quote.data.floodlightAmount)} /> : null}
            {quote.data.equipmentAmount > 0 ? <Line label="Equipment" value={rupees(quote.data.equipmentAmount)} /> : null}
            {quote.data.addonsAmount > 0 ? <Line label="Add-ons" value={rupees(quote.data.addonsAmount)} /> : null}
            {discount > 0 ? <Line label={`Coupon ${coupon?.code ?? ''}`} value={`− ${rupees(discount)}`} /> : null}
            <Line label={online ? 'Total, pay online' : 'Total, pay at the turf'} value={rupees(payable)} strong />
          </>
        ) : quote.isError ? (
          <>
            <AppText variant="body" color={colors.danger}>
              {actionMessage(quote.error)}
            </AppText>
            <Button title="Try again" size="sm" variant="secondary" onPress={() => void quote.refetch()} />
          </>
        ) : (
          <LoadState loading error={null} what="Price" onRetry={() => void quote.refetch()} />
        )}
      </Card>

      {paymentConfig.data?.enabled ? (
        <>
          <SectionHeader title="How would you like to pay?" subtitle={online ? 'Secure payment by Razorpay (test mode: no real money). The booking is confirmed only after the payment is verified.' : 'Pay in cash or UPI when you arrive; the venue records it.'} />
          <View style={styles.chips}>
            <Chip label="Pay online now" selected={payOnline} onPress={() => !held && setPayOnline(true)} />
            <Chip label="Pay at the turf" selected={!payOnline} onPress={() => !held && setPayOnline(false)} />
          </View>
        </>
      ) : null}

      {held ? (
        <Notice tone="danger" message={`Your slot is held for ${holdCountdown(held.expiresAt, now) ?? '0:00'}. Finish the payment to confirm it; otherwise it is released and nothing is charged.`} />
      ) : null}
      {payIssue && payIssue.state !== 'paid' ? <Notice tone="danger" message={payIssue.message} /> : null}
      {held && payIssue?.state === 'pending' ? (
        <Button title="View booking and check payment" variant="secondary" fullWidth onPress={() => finish(held.id)} />
      ) : null}
      {failure ? <Notice tone="danger" message={failure.message} /> : null}
      {slotGone ? <Button title="Pick another time" variant="secondary" fullWidth onPress={() => router.back()} /> : null}
      {blocked ? <Notice message="Your account cannot make new bookings right now. Existing bookings are not affected. Please contact the venue or FindYourTurf support." /> : null}

      <Button
        title={online ? (held ? `Try payment again · ${rupees(splitCheck?.ok ? shareOf(payable, players) : payable)}` : `Pay ${rupees(splitCheck?.ok ? shareOf(payable, players) : payable)} now`) : 'Confirm booking · pay at turf'}
        fullWidth
        loading={sending}
        disabled={!quote.data || !loaded || !end}
        onPress={() => void submit()}
      />
      {payElement}
    </Screen>
  );
}

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.line}>
      <AppText variant={strong ? 'bodyStrong' : 'body'} color={strong ? colors.text : colors.textSecondary}>
        {label}
      </AppText>
      <AppText variant={strong ? 'heading' : 'body'}>{value}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: spacing.sm },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  form: { gap: spacing.md },
  grow: { flex: 1 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md },
});
