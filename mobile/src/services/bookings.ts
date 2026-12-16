import { toBooking, type Booking, type RawBooking } from '@/utils/bookingView';
import { bookingHeaders } from './bookingKey';
import { addonPayload, type AddonSelection } from '@/utils/extras';
import { apiGet, apiPost, apiPut } from './http';

export type { Booking, BookingStatus } from '@/utils/bookingView';

// Pay at the turf books the slot straight away. Pay online books it as "Held" for a few minutes, until the payment is verified.
export type BookingConfig = { maxAdvanceDays: number; maxPlayers: number };
export const BOOKING_CONFIG: BookingConfig = { maxAdvanceDays: 30, maxPlayers: 50 };

export async function fetchTakenSlots(turfId: string, date: string) {
  const data = await apiGet<{ bookedSlots?: string[]; heldSlots?: string[] }>(
    `/api/bookings/booked-slots?turf=${encodeURIComponent(turfId)}&date=${encodeURIComponent(date)}`,
  );
  return { taken: data.bookedSlots ?? [], held: data.heldSlots ?? [] };
}

export type BookingChoice = {
  turfId: string;
  date: string;
  startTime: string;
  endTime: string;
  players: number;
  useFloodlight: boolean;
  equipment: string[];
  addons?: AddonSelection;
  couponCode?: string;
  // Teammates to split the cost with; empty or missing = one person pays everything.
  split?: { name: string; phone: string }[];
};

export type Quote = {
  baseAmount: number;
  floodlightAmount: number;
  equipmentAmount: number;
  addonsAmount: number;
  totalAmount: number;
};

export async function fetchQuote(c: BookingChoice): Promise<Quote> {
  return apiPost<Quote>('/api/bookings/quote', {
    turf: c.turfId,
    date: c.date,
    startTime: c.startTime,
    players: c.players,
    useFloodlight: c.useFloodlight,
    equipment: c.equipment,
    addons: addonPayload(c.addons ?? {}),
  });
}

export type Contact = { name: string; phone: string; email: string };

export type PayMethod = 'Venue' | 'Online';

const bookingBody = (c: BookingChoice, contact: Contact, method: PayMethod) => ({
  turf: c.turfId,
  bookingDate: c.date,
  startTime: c.startTime,
  endTime: c.endTime,
  players: c.players,
  useFloodlight: c.useFloodlight,
  equipment: c.equipment,
  addons: addonPayload(c.addons ?? {}),
  ...(c.couponCode ? { couponCode: c.couponCode } : {}),
  paymentMethod: method, // 'Venue' = pay at the turf (staff record the money); 'Online' = Razorpay, held until the server verifies the payment
  paymentPlan: c.split && c.split.length > 0 ? 'split' : 'full',
  splitMembers: c.split ?? [],
  contact,
});

// Never retried automatically: a repeat could book twice. The booking key (sent as a header) is what lets only this
// phone see and cancel the booking later.
export async function createBooking(c: BookingChoice, contact: Contact, method: PayMethod = 'Venue'): Promise<Booking> {
  const data = await apiPost<{ booking: RawBooking }>('/api/bookings', bookingBody(c, contact, method), await bookingHeaders());
  return toBooking(data.booking);
}

// Needs the same phone number as the booking AND this phone's booking key.
export async function cancelBooking(id: string, phone: string): Promise<{ message: string; refundDue: number }> {
  const data = await apiPut<{ message?: string; refundDue?: number }>(
    `/api/bookings/${encodeURIComponent(id)}/cancel-mine`,
    { phone },
    await bookingHeaders(),
  );
  return { message: data.message ?? 'Booking cancelled.', refundDue: data.refundDue ?? 0 };
}

// Only bookings made on this phone (with this phone's booking key) come back.
export async function fetchMyBookings(phone: string): Promise<Booking[]> {
  const data = await apiGet<{ bookings?: RawBooking[] }>(
    `/api/bookings/mine?phone=${encodeURIComponent(phone)}`,
    await bookingHeaders(),
  );
  return (data.bookings ?? []).map((b) => toBooking(b));
}
