// Booking and score rules that need no phone. Run with: npm test (Node 24 reads the TypeScript directly).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canDial, countdownLabel, normalisePhone, slotKey } from '../src/utils/booking.ts';
import { toMatch } from '../src/utils/matchView.ts';
import { isSampleEvent } from '../src/utils/sampleEvents.ts';
import { buildSlots, hasConfirmedHours, istDateAfter } from '../src/utils/slots.ts';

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
