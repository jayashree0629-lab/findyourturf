// Booking and score rules that need no phone. Run with: npm test (Node 24 reads the TypeScript directly).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canDial, countdownLabel, normalisePhone, slotKey } from '../src/utils/booking.ts';
import { toMatch } from '../src/utils/matchView.ts';
import { isSampleEvent } from '../src/utils/sampleEvents.ts';
import { buildSlots, hasConfirmedHours, istDateAfter } from '../src/utils/slots.ts';
import { buildCheckoutHtml, holdCountdown, isWebUrl, parseWebEvent, resultFromStatus, safeJson } from '../src/utils/payment.ts';

const turf = { openingTime: '06:00', closingTime: '09:00', slotMinutes: 60 };
const at = (ist) => Date.parse(`${ist}+05:30`);

test('slots exist only inside confirmed opening hours', () => {
  assert.deepEqual(buildSlots({ ...turf, openingTime: null }, '2027-03-02', [], []), []);
  assert.equal(hasConfirmedHours({ ...turf, closingTime: '25:00' }), false);
  const labels = buildSlots(turf, '2027-03-02', [], [], at('2027-03-01T10:00:00')).map((s) => s.label);
  assert.deepEqual(labels, ['6:00 AM', '7:00 AM', '8:00 AM']);
});

test('closing at 00:00 is midnight: slots run up to it and never past it', () => {
  const slots = (openingTime, closingTime, slotMinutes = 60) =>
    buildSlots({ openingTime, closingTime, slotMinutes }, '2099-01-01', [], []);
  const late = slots('06:00', '00:00');
  assert.equal(late.length, 18);
  assert.deepEqual([late.at(-1).label, late.at(-1).endLabel], ['11:00 PM', '12:00 AM']);
  assert.equal(slots('06:00', '00:00', 90).at(-1).label, '10:30 PM');
  assert.equal(slots('23:30', '00:00').length, 0);
  assert.equal(slots('06:00', '22:00').at(-1).endLabel, '10:00 PM');
});

test('slots are marked passed, being booked or booked, using India time', () => {
  const states = buildSlots(turf, '2027-03-02', ['8:00 AM', '7:00 AM'], ['7:00 AM'], at('2027-03-02T06:00:00'));
  assert.deepEqual(states.map((s) => s.state), ['past', 'held', 'booked']);
  assert.equal(istDateAfter(0, at('2027-03-02T00:10:00')), '2027-03-02');
  assert.equal(istDateAfter(1, at('2027-03-02T23:50:00')), '2027-03-03');
});

test('bookings sort by day, then by clock time', () => {
  const keys = [slotKey('2027-03-02', '9:00 PM'), slotKey('2027-03-02', '12:00 AM'), slotKey('2027-03-02', '12:00 PM')];
  assert.deepEqual(keys.sort(), ['2027-03-02 00:00', '2027-03-02 12:00', '2027-03-02 21:00']);
});

test('phone numbers and countdown', () => {
  assert.equal(normalisePhone('+91 98765 43210'), '9876543210');
  assert.equal(normalisePhone('12345'), null);
  assert.equal(canDial('0422 2345678'), true);
  assert.equal(canDial(''), false);
  assert.equal(countdownLabel(247), '4:07');
});

test('live and archived matches read the same way', () => {
  const live = toMatch({
    _id: 'a',
    teamA: { name: 'Reds' },
    teamB: { name: 'Blues' },
    state: { status: 'LIVE', currentInnings: 2, battingTeamId: 'Team B' },
    score: { firstInnings: { runs: 90, legalBalls: 60 }, secondInnings: { runs: 12, legalBalls: 8 } },
  });
  assert.deepEqual(live.innings.map((i) => [i.team, i.runs, i.overs]), [['Reds', 90, '10.0'], ['Blues', 12, '1.2']]);
  const done = toMatch({ _id: 'b', sourceMatchId: 'a', resultText: 'Reds won', scorecards: { firstInnings: { team: 'Reds', runs: 90 } } });
  assert.equal(done.id, 'a');
  assert.equal(done.status, 'COMPLETED');
  assert.equal(done.innings.length, 1);
});

test('the made-up sample tournaments are hidden, edited ones are not', () => {
  const sample = { eventName: 'Kovai Box Cricket League', sport: 'Box Cricket', location: 'Saravanampatti Turf', firstPrize: 30000, secondPrize: 15000, thirdPrize: 5000 };
  assert.equal(isSampleEvent(sample), true);
  assert.equal(isSampleEvent({ ...sample, firstPrize: 1 }), false);
});

// ---- booking record mapping and end times (added with the booking / sign-in work) ----
import { addMinutes, toBooking } from '../src/utils/bookingView.ts';

test('an end time is worked out from the start and the slot length', () => {
  assert.equal(addMinutes('6:00 PM', 60), '7:00 PM');
  assert.equal(addMinutes('11:30 PM', 60), '12:30 AM');
  assert.equal(addMinutes('12:00 PM', 90), '1:30 PM');
  assert.equal(addMinutes('noon', 60), null);
});

test('a server booking becomes what the screens show (payment, cancel, refund)', () => {
  const raw = {
    _id: 'b1',
    turf: { _id: 't1', name: 'Green Arena', location: 'Testville', contactNumber: '9000000000', latitude: 11, longitude: 77 },
    bookingDate: '2027-03-02T00:00:00.000Z',
    startTime: '6:00 PM',
    endTime: '7:00 PM',
    status: 'Confirmed',
    players: 4,
    totalAmount: 800,
    payment: { amountPending: 800, verified: true, refundDue: 0, paymentStatus: 'Unpaid' },
    isPast: false,
    canCancel: true,
  };
  const b = toBooking(raw);
  assert.deepEqual([b.id, b.turfId, b.date, b.amountDue, b.canCancel, b.paymentStatus], ['b1', 't1', '2027-03-02', 800, true, 'Unpaid']);
  // an older booking whose payment was never verified claims nothing is due
  assert.equal(toBooking({ ...raw, payment: { amountPending: 800, verified: false } }).amountDue, 0);
  // a cancelled booking that still holds money shows the refund
  const cancelled = toBooking({ ...raw, status: 'Cancelled', canCancel: false, payment: { amountPending: 0, verified: true, refundDue: 400, paymentStatus: 'Refund due' } });
  assert.deepEqual([cancelled.status, cancelled.refundDue, cancelled.canCancel], ['Cancelled', 400, false]);
  // a turf that was removed still renders
  assert.equal(toBooking({ _id: 'b2' }).turfName, 'Turf');
});

// ---- add-ons, coupons and the notification list ----
import { addonPayload, chooseAddon, normaliseCode, payableTotal, pruneSelection, setEquipmentQuantity, toAddon } from '../src/utils/extras.ts';
import { buildNotifications } from '../src/utils/notifications.ts';

const addon = (id, type, price = 100) => toAddon({ _id: id, type, name: id, price });

test('add-on rows from the server: bad rows are dropped, good rows keep their price', () => {
  assert.equal(toAddon({ _id: 'a', type: 'balloons', price: 5 }), null);
  assert.equal(toAddon({ _id: 'a', type: 'coach', price: -1 }), null);
  assert.equal(toAddon({ type: 'coach', price: 5 }), null);
  assert.equal(addon('p1', 'photography', 500).price, 500);
});

test('only one photographer / videographer / coach; equipment can be several', () => {
  const all = [addon('p1', 'photography'), addon('p2', 'photography'), addon('e1', 'equipment')];
  let sel = chooseAddon({}, all[0], all);
  sel = chooseAddon(sel, all[1], all);
  assert.deepEqual(sel, { p2: 1 });
  sel = chooseAddon(sel, all[2], all);
  sel = setEquipmentQuantity(sel, 'e1', 3);
  assert.deepEqual(addonPayload(sel), [{ serviceId: 'e1', quantity: 3 }, { serviceId: 'p2', quantity: 1 }]);
  assert.deepEqual(chooseAddon(sel, all[1], all), { e1: 3 }); // choosing it again removes it
  assert.equal(setEquipmentQuantity({ e1: 2 }, 'e1', 0).e1, undefined);
  assert.equal(setEquipmentQuantity({}, 'e1', 999).e1, 20);
});

test('an add-on that disappeared is removed from the request', () => {
  assert.deepEqual(pruneSelection({ a: 1, gone: 2 }, [addon('a', 'coach')]), { a: 1 });
});

test('a coupon never makes the price negative, and codes are tidied', () => {
  assert.equal(payableTotal(1000, 250), 750);
  assert.equal(payableTotal(100, 500), 0);
  assert.equal(payableTotal(100, -50), 100);
  assert.equal(payableTotal(100, Number.NaN), 100);
  assert.equal(normaliseCode('  save 10 '), 'SAVE10');
});

test('notifications: near bookings and live matches first, old and far things left out', () => {
  const now = Date.parse('2027-03-02T10:00:00+05:30');
  const booking = (id, date, extra = {}) => ({ id, turfName: 'Arena', date, startTime: '6:00 PM', status: 'Confirmed', isPast: false, amountDue: 0, refundDue: 0, ...extra });
  const list = buildNotifications(
    {
      bookings: [
        booking('today', '2027-03-02'),
        booking('far', '2027-03-20'),
        booking('past', '2027-03-01', { isPast: true }),
        booking('oldcancel', '2027-01-01', { status: 'Cancelled' }),
        booking('newcancel', '2027-03-01', { status: 'Cancelled' }),
      ],
      matches: [{ id: 'm1', title: 'A v B', status: 'LIVE' }, { id: 'm2', title: 'C v D', status: 'UPCOMING' }],
      events: [{ id: 'e1', name: 'Cup', sport: 'Cricket', location: 'CBE', date: '', registrationOpen: true }, { id: 'e2', name: 'Shut', registrationOpen: false }],
    },
    now,
  );
  assert.deepEqual(list.map((n) => n.id), ['b-today', 'm-m1', 'b-newcancel', 'e-e1']);
  assert.equal(list[0].title, 'Today: Arena');
});

import { checkSplit, shareOf } from '../src/utils/split.ts';

test('split payment: one valid, different number per teammate; shares cover the total', () => {
  const row = (phone, name = '') => ({ name, phone });
  assert.equal(checkSplit(1, '9876543210', []).ok, false);
  assert.equal(checkSplit(3, '9876543210', [row('9123456789')]).ok, false); // one teammate missing
  assert.equal(checkSplit(2, '9876543210', [row('12345')]).ok, false); // not a mobile number
  assert.equal(checkSplit(3, '9876543210', [row('9123456789'), row('+91 91234 56789')]).ok, false); // repeated
  assert.equal(checkSplit(2, '9876543210', [row('9876543210')]).ok, false); // your own number
  const ok = checkSplit(3, '9876543210', [row('9123456789', ' A '), row('+91 98765 00000')]);
  assert.deepEqual(ok.members, [{ name: 'A', phone: '9123456789' }, { name: '', phone: '9876500000' }]);
  assert.equal(shareOf(1000, 3), 334);
  assert.ok(shareOf(1000, 3) * 3 >= 1000);
});

// ---- online payment (Razorpay in a WebView) ----
const order = { orderId: 'order_AbC123', amount: 60000, currency: 'INR', keyId: 'rzp_test_abcdef123456', prefill: { name: '</script><script>alert(1)</script>', contact: '+919000012345' } };

test('checkout page: options are escaped so a name cannot break out of the script, and no secret is in it', () => {
  const html = buildCheckoutHtml(order);
  assert.equal(html.includes('</script><script>alert(1)'), false);
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(html.includes('"order_id":"order_AbC123"') && html.includes('"amount":60000'));
  assert.ok(html.includes('https://checkout.razorpay.com/v1/checkout.js'));
  assert.equal(/secret/i.test(html.replace(/escape/g, '')), false);
  assert.equal(safeJson({ a: '<b>' + String.fromCharCode(0x2028) }).includes('<'), false);
});

test('messages from the checkout page: only exact, well-formed ones are accepted', () => {
  const ok = { type: 'success', orderId: 'order_AbC123', paymentId: 'pay_XyZ987', signature: 'abc' };
  assert.deepEqual(parseWebEvent(JSON.stringify(ok)), ok);
  assert.deepEqual(parseWebEvent(JSON.stringify({ type: 'dismissed' })), { type: 'dismissed' });
  assert.deepEqual(parseWebEvent(JSON.stringify({ type: 'failed', description: 'Card declined' })), { type: 'failed', description: 'Card declined' });
  for (const bad of ['not json', '{}', JSON.stringify({ type: 'success', orderId: 'x', paymentId: 'pay_1', signature: 's' }), JSON.stringify({ type: 'success', orderId: 'order_1', paymentId: 'pay_1' }),
    JSON.stringify({ type: 'paid' }), 'null', 42, null, undefined]) assert.equal(parseWebEvent(bad), null);
});

test('only web pages load inside the payment window; bank apps open outside it', () => {
  assert.equal(isWebUrl('https://api.razorpay.com/v1/checkout'), true);
  assert.equal(isWebUrl('about:blank'), true);
  for (const url of ['upi://pay?pa=x@y', 'phonepe://pay', 'intent://pay#Intent;end', 'tez://upi/pay']) assert.equal(isWebUrl(url), false);
});

test('what the SERVER says decides the result, the page never does', () => {
  const waiting = { state: 'pending', message: 'wait' };
  assert.deepEqual(resultFromStatus({ state: 'paid' }, waiting), { state: 'paid' });
  assert.equal(resultFromStatus({ state: 'expired' }, waiting).state, 'expired');
  assert.equal(resultFromStatus({ state: 'unapplied' }, waiting).state, 'unapplied');
  assert.deepEqual(resultFromStatus({ state: 'failed', payment: { error: { description: 'Insufficient funds' } } }, waiting), { state: 'failed', message: 'Insufficient funds' });
  assert.deepEqual(resultFromStatus({ state: 'pending' }, waiting), waiting);
  assert.deepEqual(resultFromStatus({}, waiting), waiting, 'an unknown answer is never read as paid');
});

test('hold countdown', () => {
  assert.equal(holdCountdown(null, 0), null);
  assert.equal(holdCountdown(125_000, 0), '2:05');
  assert.equal(holdCountdown(1000, 5000), '0:00');
});

test('an unpaid online booking inside its window is the app\'s Held state; paid and venue bookings are not', () => {
  const base = { _id: 'b1', turf: 't1', bookingDate: '2027-01-05T00:00:00.000Z', startTime: '7:00 PM', endTime: '8:00 PM', totalAmount: 600, players: 1 };
  const held = toBooking({ ...base, status: 'Pending', paymentMethod: 'Online', holdRemainingSeconds: 300, payment: { amountPending: 600, amountPaid: 0 } }, 1_000_000);
  assert.equal(held.status, 'Held');
  assert.equal(held.holdExpiresAt, 1_000_000 + 300_000);
  assert.equal(held.paidOnline, false);
  const paid = toBooking({ ...base, status: 'Confirmed', paymentMethod: 'Online', payment: { amountPending: 0, amountPaid: 600 } });
  assert.deepEqual([paid.status, paid.holdExpiresAt, paid.paidOnline], ['Confirmed', null, true]);
  const venue = toBooking({ ...base, status: 'Confirmed', paymentMethod: 'Venue', payment: { amountPending: 600, amountPaid: 0 } });
  assert.deepEqual([venue.status, venue.paidOnline], ['Confirmed', false]);
  const expired = toBooking({ ...base, status: 'Pending', paymentMethod: 'Online', holdRemainingSeconds: 0, payment: { amountPending: 600 } });
  assert.equal(expired.status, 'Pending', 'a window that ended is not shown as held');
  const splitShare = toBooking({ ...base, status: 'Pending', paymentMethod: 'Online', payment: { amountPending: 300, amountPaid: 300 } });
  assert.deepEqual([splitShare.status, splitShare.paidOnline], ['Pending', true]);
});

import { codeProblem, googleAvailable, isSixDigits, NO_AUTH_OPTIONS, readAuthConfig } from '../src/utils/authFlow.ts';

test('sign-in options: anything the server does not clearly switch on is off', () => {
  assert.deepEqual(readAuthConfig(null), NO_AUTH_OPTIONS);
  assert.deepEqual(readAuthConfig('x'), NO_AUTH_OPTIONS);
  assert.deepEqual(readAuthConfig({ googleEnabled: 'yes', otpEnabled: 1 }), NO_AUTH_OPTIONS);
  assert.deepEqual(readAuthConfig({ googleEnabled: true, otpEnabled: true, otpRequired: true }), { googleEnabled: true, otpEnabled: true, otpRequired: true });
});

test('the Google button needs the server AND a client id for this platform', () => {
  const on = { googleEnabled: true, otpEnabled: false, otpRequired: false };
  assert.equal(googleAvailable(on, 'android', { android: 'a.apps.googleusercontent.com' }), true);
  assert.equal(googleAvailable(on, 'android', { ios: 'i' }), false);
  assert.equal(googleAvailable(on, 'ios', { ios: 'i' }), true);
  assert.equal(googleAvailable(on, 'web', { web: 'w' }), true);
  assert.equal(googleAvailable(on, 'android', {}), false);
  assert.equal(googleAvailable(NO_AUTH_OPTIONS, 'android', { android: 'a' }), false);
});

test('one-time code wording: a short wait is spelled out, everything else uses the server sentence', () => {
  assert.equal(codeProblem('OTP_WAIT', 12, 'server text'), 'Please wait 12 seconds before asking for another code.');
  assert.equal(codeProblem('OTP_WAIT', 3000, 'server text'), 'server text');
  assert.equal(codeProblem('OTP_INVALID', undefined, 'wrong code'), 'wrong code');
  assert.equal(isSixDigits('123456'), true);
  for (const bad of ['12345', '1234567', 'abcdef', '12 456', '']) assert.equal(isSixDigits(bad), false);
});
