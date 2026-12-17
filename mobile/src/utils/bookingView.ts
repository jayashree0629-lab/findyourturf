// Turns the server's booking record into what the screens show. No React and no storage here, so it can be tested.

export type BookingStatus = 'Pending' | 'Confirmed' | 'Cancelled' | 'Held';

export type Booking = {
  id: string;
  turfId: string;
  turfName: string;
  turfArea: string;
  contactNumber: string;
  latitude: number | null;
  longitude: number | null;
  date: string; // "2027-01-05"
  startTime: string;
  endTime: string;
  status: BookingStatus;
  cancelReason: string;
  players: number;
  totalAmount: number;
  couponCode: string;
  discountAmount: number;
  addons: { name: string; quantity: number; lineTotal: number }[];
  split: { share: number; members: { name: string; phone: string; paid: boolean; claimed: boolean }[] } | null;
  amountDue: number; // still to be paid at the turf (0 for older bookings whose payment was never verified)
  refundDue: number; // money the venue still holds for a cancelled booking
  paymentStatus: string; // the server's word: Unpaid, Partially paid, Paid, Refund due ...
  isPast: boolean;
  canCancel: boolean;
  holdExpiresAt: number | null; // an online booking waiting for its payment: the slot is held until then
  paidOnline: boolean; // money for this booking came in through Razorpay (verified by the server)
};

export type RawBooking = {
  _id: string;
  turf?: string | { _id?: string; name?: string; location?: string; contactNumber?: string; latitude?: number; longitude?: number };
  bookingDate?: string;
  startTime?: string;
  endTime?: string;
  status?: BookingStatus;
  cancelReason?: string;
  players?: number;
  totalAmount?: number;
  couponCode?: string;
  discountAmount?: number;
  addons?: { serviceName?: string; quantity?: number; lineTotal?: number }[];
  paymentPlan?: string;
  perPersonAmount?: number;
  splitMembers?: { name?: string; phone?: string; paid?: boolean; claimedAt?: string | null }[];
  payment?: { amountPending?: number; amountPaid?: number; verified?: boolean; refundDue?: number; paymentStatus?: string };
  isPast?: boolean;
  canCancel?: boolean;
  holdRemainingSeconds?: number;
  paymentMethod?: string;
};

export function toBooking(raw: RawBooking, now = Date.now()): Booking {
  const turf = typeof raw.turf === 'object' && raw.turf ? raw.turf : undefined;
  const payment = raw.payment;
  // An online booking that is unpaid and still inside its payment window is the app's "Held" state (the server keeps it as Pending).
  const held = raw.status === 'Held' || (raw.status === 'Pending' && raw.paymentMethod === 'Online' && (raw.holdRemainingSeconds ?? 0) > 0 && (payment?.amountPending ?? 0) > 0);
  return {
    id: String(raw._id),
    turfId: String(turf?._id ?? (typeof raw.turf === 'string' ? raw.turf : '')),
    turfName: turf?.name ?? 'Turf',
    turfArea: turf?.location ?? '',
    contactNumber: turf?.contactNumber ?? '',
    latitude: turf?.latitude ?? null,
    longitude: turf?.longitude ?? null,
    date: String(raw.bookingDate ?? '').slice(0, 10),
    startTime: raw.startTime ?? '',
    endTime: raw.endTime ?? '',
    status: held ? 'Held' : (raw.status ?? 'Pending'),
    cancelReason: raw.cancelReason ?? '',
    players: raw.players ?? 1,
    totalAmount: raw.totalAmount ?? 0,
    couponCode: raw.couponCode ?? '',
    discountAmount: raw.discountAmount ?? 0,
    addons: (raw.addons ?? []).map((a) => ({ name: a.serviceName || 'Add-on', quantity: a.quantity ?? 1, lineTotal: a.lineTotal ?? 0 })),
    // Older bookings have no verified payment trail, so no "amount due" is claimed for them.
    split:
      raw.paymentPlan === 'split'
        ? {
            share: raw.perPersonAmount ?? 0,
            members: (raw.splitMembers ?? []).map((m) => ({
              name: m.name ?? '',
              phone: m.phone ?? '',
              paid: Boolean(m.paid),
              claimed: Boolean(m.claimedAt),
            })),
          }
        : null,
    amountDue: payment && payment.verified !== false ? (payment.amountPending ?? 0) : 0,
    refundDue: payment?.refundDue ?? 0,
    paymentStatus: payment?.paymentStatus ?? '',
    isPast: Boolean(raw.isPast),
    canCancel: Boolean(raw.canCancel),
    holdExpiresAt: held && typeof raw.holdRemainingSeconds === 'number' ? now + raw.holdRemainingSeconds * 1000 : null,
    paidOnline: raw.paymentMethod === 'Online' && (payment?.amountPaid ?? 0) > 0,
  };
}

// "6:00 PM" + 60 -> "7:00 PM"; null when the time is not in that form.
export function addMinutes(label: string, minutes: number): string | null {
  const match = /^(\d{1,2}):([0-5]\d) (AM|PM)$/.exec(label.trim());
  if (!match) return null;
  const start = ((Number(match[1]) % 12) + (match[3] === 'PM' ? 12 : 0)) * 60 + Number(match[2]);
  const end = (start + minutes) % 1440;
  const h = Math.floor(end / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(end % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}
