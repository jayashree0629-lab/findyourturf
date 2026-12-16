// Calls the same endpoints the app calls, against a TEST backend, and checks the answers still map onto what the screens read.
// NOT part of `npm test`. Usage:  FYT_BASE_URL=http://127.0.0.1:5014 FYT_TURF=<turf id> node tests/smoke-backend.mjs
// Uses only made-up data. Never point it at the live server.
import crypto from 'node:crypto';
import { toBooking, addMinutes } from '../src/utils/bookingView.ts';
import { toMatch } from '../src/utils/matchView.ts';
import { normalisePhone } from '../src/utils/booking.ts';
import { buildSlots } from '../src/utils/slots.ts';
import { addonPayload, chooseAddon, toAddon } from '../src/utils/extras.ts';
import { buildNotifications } from '../src/utils/notifications.ts';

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

// ---- add-ons, coupon check and split payment (the same requests the checkout screen sends) ----
const addonList = await call('GET', '/api/addons?turfSports=' + encodeURIComponent((turf.sports ?? []).join(',')));
const addons = (Array.isArray(addonList.json) ? addonList.json : []).map((r) => toAddon(r)).filter(Boolean);
check('add-on list answers an array the app can read', addonList.status === 200 && Array.isArray(addonList.json));
const date2 = istDay(6);
const slots2 = await call('GET', `/api/bookings/booked-slots?turf=${turf._id}&date=${date2}`);
const free2 = buildSlots({ openingTime: turf.openingTime, closingTime: turf.closingTime, slotMinutes: turf.slotDurationMinutes }, date2, slots2.json.bookedSlots, []).find((s) => s.state === 'free');
const oneAddon = addons.find((a) => a.type !== 'equipment') ?? addons[0];
if (free2 && oneAddon) {
  const sel = addonPayload(chooseAddon({}, oneAddon, addons));
  const q2 = await call('POST', '/api/bookings/quote', { body: { turf: turf._id, date: date2, startTime: free2.label, players: 3, useFloodlight: false, equipment: [], addons: sel } });
  check('quote with an add-on includes addonsAmount and the larger total', q2.status === 200 && q2.json.addonsAmount === oneAddon.price && q2.json.totalAmount >= q2.json.baseAmount + oneAddon.price, q2.status + JSON.stringify(q2.json).slice(0, 120));
  const bad = await call('POST', '/api/coupons/validate', { body: { code: 'NOT-A-REAL-CODE', phone, subtotal: q2.json.totalAmount } });
  check('an unknown coupon is refused with a message the app can show', bad.status === 400 && typeof bad.json.message === 'string', bad.status);
  const mate = [{ name: 'Mate A', phone: '9' + String(crypto.randomInt(0, 1e9)).padStart(9, '0').slice(0, 9) }, { name: '', phone: '8' + String(crypto.randomInt(0, 1e9)).padStart(9, '0').slice(0, 9) }];
  const wrong = await call('POST', '/api/bookings', { key, body: { turf: turf._id, bookingDate: date2, startTime: free2.label, endTime: free2.endLabel, players: 3, useFloodlight: false, equipment: [], addons: sel, paymentMethod: 'Venue', paymentPlan: 'split', splitMembers: mate.slice(0, 1), contact: { name, phone, email: '' } } });
  check('split with a teammate missing is refused (400)', wrong.status === 400, wrong.status);
  const sb = await call('POST', '/api/bookings', { key, body: { turf: turf._id, bookingDate: date2, startTime: free2.label, endTime: free2.endLabel, players: 3, useFloodlight: false, equipment: [], addons: sel, paymentMethod: 'Venue', paymentPlan: 'split', splitMembers: mate, contact: { name, phone, email: '' } } });
  check('split booking with add-on is created and waits for the shares (Pending)', sb.status === 201 && sb.json.booking?.status === 'Pending' && sb.json.booking?.paymentPlan === 'split', sb.status + JSON.stringify(sb.json).slice(0, 150));
  const mine2 = await call('GET', `/api/bookings/mine?phone=${phone}`, { key });
  const m2 = (mine2.json.bookings ?? []).map((b) => toBooking(b)).find((b) => b.id === sb.json.booking?._id);
  check('"my bookings" maps the add-on lines and the split shares', Boolean(m2) && m2.addons.length === 1 && m2.addons[0].lineTotal === oneAddon.price && m2.split?.members.length === 2 && m2.split.share === Math.ceil(m2.totalAmount / 3), JSON.stringify(m2 && { a: m2.addons, s: m2.split }).slice(0, 200));
  const n = buildNotifications({ bookings: m2 ? [m2] : [], matches: [], events: [] }, Date.now());
  check('the notification list can be built from that booking without error', Array.isArray(n));
  await call('PUT', `/api/bookings/${sb.json.booking?._id}/cancel-mine`, { key, body: { phone } });
} else console.log('SKIP  no free second slot or no add-on on this test backend');

// ---- online payment (needs a test backend started with the FAKE gateway: FYT_TEST_MODE=1 RAZORPAY_MOCK=1; skipped otherwise) ----
const pcfg = await call('GET', '/api/payments/razorpay/config');
if (pcfg.json.enabled && pcfg.json.mode === 'mock') {
  const pdate = istDay(9);
  const pslots = await call('GET', `/api/bookings/booked-slots?turf=${turf._id}&date=${pdate}`);
  const pfree = buildSlots({ openingTime: turf.openingTime, closingTime: turf.closingTime, slotMinutes: turf.slotDurationMinutes }, pdate, pslots.json.bookedSlots, []).find((s) => s.state === 'free');
  const pkey = crypto.randomBytes(32).toString('hex');
  const pb = await call('POST', '/api/bookings', { key: pkey, body: { turf: turf._id, bookingDate: pdate, startTime: pfree.label, endTime: pfree.endLabel, players: 2, useFloodlight: false, equipment: [], addons: [], paymentMethod: 'Online', paymentPlan: 'full', splitMembers: [], contact: { name, phone, email: '' } } });
  const pid = pb.json.booking?._id;
  const heldView = toBooking({ ...(pb.json.booking ?? {}), holdRemainingSeconds: pb.json.booking?.holdExpiresAt ? 300 : 0, payment: { amountPending: pb.json.booking?.totalAmount, amountPaid: 0 } });
  check('online booking is created Pending and the app shows it as Held with a window', pb.status === 201 && pb.json.booking?.status === 'Pending' && heldView.status === 'Held' && heldView.holdExpiresAt !== null, pb.status + JSON.stringify(pb.json).slice(0, 120));
  const ord = await call('POST', '/api/payments/razorpay/order', { key: pkey, body: { bookingId: pid, phone } });
  check('order has what the WebView needs (order id, paise amount, currency, public key id) and no secret', ord.status === 201 && /^order_/.test(ord.json.orderId) && ord.json.amount === Math.round(pb.json.booking.totalAmount * 100) && ord.json.currency === 'INR' && /^rzp_test_/.test(ord.json.keyId) && !JSON.stringify(ord.json).toLowerCase().includes('secret'), ord.status + JSON.stringify(ord.json).slice(0, 150));
  const pay = await call('POST', '/api/payments/razorpay/_mock/pay', { body: { orderId: ord.json.orderId, outcome: 'captured' } });
  const bad = await call('POST', '/api/payments/razorpay/verify', { key: pkey, body: { orderId: ord.json.orderId, paymentId: pay.json.id, signature: '0'.repeat(64), phone } });
  check('verify with a wrong signature is refused', bad.status === 400 && bad.json.code === 'SIGNATURE_INVALID', bad.status);
  const good = await call('POST', '/api/payments/razorpay/verify', { key: pkey, body: { orderId: ord.json.orderId, paymentId: pay.json.id, signature: pay.json.signature, phone } });
  check('verify with the real signature: server says paid', good.status === 200 && good.json.state === 'paid', good.status + JSON.stringify(good.json).slice(0, 120));
  const pm = await call('GET', `/api/bookings/mine?phone=${phone}`, { key: pkey });
  const pmapped = (pm.json.bookings ?? []).map((b) => toBooking(b)).find((b) => b.id === pid);
  check('"my bookings" then shows it Confirmed and paid online', pmapped?.status === 'Confirmed' && pmapped.paidOnline === true && pmapped.holdExpiresAt === null, JSON.stringify(pmapped && { s: pmapped.status, p: pmapped.paidOnline }));
  const lines = await call('GET', `/api/payments/razorpay/booking/${pid}/payments?phone=${phone}`, { key: pkey });
  check('payment lines for the screen: counted, with a receipt number', lines.json.payments?.[0]?.counted === true && /^FYT-/.test(lines.json.payments[0].receiptNo), lines.status);
  await call('PUT', `/api/bookings/${pid}/cancel-mine`, { key: pkey, body: { phone } });
} else console.log('SKIP  online payment is off or not the fake gateway on this backend');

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
