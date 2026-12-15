// Calls the same endpoints the app calls, against a TEST backend, and checks the answers still map onto what the screens read.
// NOT part of `npm test`. Usage:  FYT_BASE_URL=http://127.0.0.1:5014 FYT_TURF=<turf id> node tests/smoke-backend.mjs
// Uses only made-up data. Never point it at the live server.
import crypto from 'node:crypto';
import { toBooking, addMinutes } from '../src/utils/bookingView.ts';
import { toMatch } from '../src/utils/matchView.ts';
import { normalisePhone } from '../src/utils/booking.ts';
import { buildSlots } from '../src/utils/slots.ts';

const BASE = process.env.FYT_BASE_URL;
const TURF = process.env.FYT_TURF;
if (!BASE || /onrender\.com/.test(BASE)) { console.error('Set FYT_BASE_URL to a TEST backend (never the live one).'); process.exit(2); }
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   <-- ' + String(detail).replace(/\d{10}/g, '[phone]').slice(0, 200)}`); };
const call = async (method, url, { body, key } = {}) => {
  const r = await fetch(BASE + url, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'X-Booking-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j };
};
const key = crypto.randomBytes(32).toString('hex');
const phone = '9' + String(crypto.randomInt(0, 1e9)).padStart(9, '0').slice(0, 9);
const name = 'MobileSmoke ' + crypto.randomBytes(2).toString('hex');
const istDay = (n) => new Date(Date.now() + 330 * 60000 + n * 86400000).toISOString().slice(0, 10);

const reg = await call('POST', '/api/visitors/register', { body: { name, phone } });
check('sign up by mobile number returns a visitor with id, name, phone', [200, 201].includes(reg.status) && reg.json.visitor?.id && reg.json.visitor.phone === phone, reg.status);
const login = await call('POST', '/api/visitors/login', { body: { phone } });
check('sign in with the same number returns the same visitor', login.status === 200 && login.json.visitor?.id === reg.json.visitor?.id, login.status);
const unknown = await call('POST', '/api/visitors/login', { body: { phone: '6000000000' } });
check('an unknown number is refused with a plain message (4xx)', unknown.status >= 400 && unknown.status < 500 && typeof unknown.json.message === 'string', unknown.status);
check('normalisePhone accepts the number the server stored', normalisePhone(login.json.visitor?.phone ?? '') === phone);

const turfs = await call('GET', '/api/turfs?activeOnly=1');
check('turf list is an array', turfs.status === 200 && Array.isArray(turfs.json));
const turf = (Array.isArray(turfs.json) ? turfs.json : []).find((t) => t._id === TURF) ?? turfs.json[0];
const date = istDay(5);
const slots = await call('GET', `/api/bookings/booked-slots?turf=${turf._id}&date=${date}`);
check('booked-slots answers { bookedSlots: [] }', slots.status === 200 && Array.isArray(slots.json.bookedSlots));
const free = buildSlots({ openingTime: turf.openingTime, closingTime: turf.closingTime, slotMinutes: turf.slotDurationMinutes }, date, slots.json.bookedSlots, []).find((s) => s.state === 'free');
check('the app finds a free slot from the turf hours', Boolean(free));
const start = free.label; const end = free.endLabel;
check('end time worked out by the app equals the slot builder end', addMinutes(start, turf.slotDurationMinutes || 60) === end, `${start} ${end}`);
const quote = await call('POST', '/api/bookings/quote', { body: { turf: turf._id, date, startTime: start, players: 2, useFloodlight: false, equipment: [], addons: [] } });
check('quote has the amounts the checkout screen reads', quote.status === 200 && typeof quote.json.baseAmount === 'number' && typeof quote.json.totalAmount === 'number', quote.status + JSON.stringify(quote.json).slice(0, 100));
const book = await call('POST', '/api/bookings', { key, body: { turf: turf._id, bookingDate: date, startTime: start, endTime: end, players: 2, useFloodlight: false, equipment: [], addons: [], paymentMethod: 'Venue', paymentPlan: 'full', splitMembers: [], contact: { name, phone, email: '' } } });
check('booking is created (201) and confirmed', book.status === 201 && book.json.booking?.status === 'Confirmed', book.status + JSON.stringify(book.json).slice(0, 150));
const id = book.json.booking?._id;
const mine = await call('GET', `/api/bookings/mine?phone=${phone}`, { key });
const mapped = (mine.json.bookings ?? []).map((b) => toBooking(b)).find((b) => b.id === id);
check('"my bookings" with this phone\'s key lists it and maps to the screen fields', Boolean(mapped) && mapped.startTime === start && mapped.turfName === turf.name && mapped.canCancel === true && mapped.amountDue > 0, JSON.stringify(mapped));
const noKey = await call('GET', `/api/bookings/mine?phone=${phone}`);
check('without the key the booking is not listed', !(noKey.json.bookings ?? []).some((b) => b._id === id));
const cancelNoKey = await call('PUT', `/api/bookings/${id}/cancel-mine`, { body: { phone } });
check('cancel without the key is refused', cancelNoKey.status >= 400 && cancelNoKey.status < 500, cancelNoKey.status);
const dup = await call('POST', '/api/bookings', { key: crypto.randomBytes(32).toString('hex'), body: { turf: turf._id, bookingDate: date, startTime: start, endTime: end, players: 2, paymentMethod: 'Venue', paymentPlan: 'full', contact: { name: 'Other', phone: '9876500000', email: '' } } });
check('the same slot is refused (409) with a message', dup.status === 409 && typeof dup.json.message === 'string', dup.status);
const cancel = await call('PUT', `/api/bookings/${id}/cancel-mine`, { key, body: { phone } });
check('cancel with the key and phone works (200)', cancel.status === 200 && typeof cancel.json.message === 'string', cancel.status + JSON.stringify(cancel.json).slice(0, 100));
const after = await call('GET', `/api/bookings/mine?phone=${phone}`, { key });
check('the booking now shows as Cancelled', (after.json.bookings ?? []).some((b) => b._id === id && b.status === 'Cancelled'));

for (const list of ['live', 'upcoming', 'results']) {
  const r = await call('GET', `/api/live-matches/${list}`);
  const ok = r.status === 200 && Array.isArray(r.json.matches);
  let mapped2 = true; try { (r.json.matches ?? []).map(toMatch); } catch { mapped2 = false; }
  check(`live-matches/${list} answers and maps onto the match screens`, ok && mapped2, r.status);
}
const any = [...((await call('GET', '/api/live-matches/live')).json.matches ?? []), ...((await call('GET', '/api/live-matches/upcoming')).json.matches ?? [])][0];
if (any) {
  const one = await call('GET', `/api/live-matches/${any._id}`);
  let ok = one.status === 200 && Boolean(one.json.match); try { toMatch(one.json.match); } catch { ok = false; }
  check('one match opens (match detail) and maps', ok, one.status);
} else console.log('SKIP  no live or upcoming match on this test backend');
const ev = await call('GET', '/api/events');
check('events list answers { events: [] }', ev.status === 200 && Array.isArray(ev.json.events));

console.log(`\nSMOKE: ${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
