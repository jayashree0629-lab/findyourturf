// Small booking rules and formatting used by several screens. No React here, so it can be tested.

// "9876543210", "+91 98765 43210" -> "9876543210"; anything that is not an Indian mobile -> null.
export function normalisePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const local =
    digits.length === 12 && digits.startsWith('91')
      ? digits.slice(2)
      : digits.length === 11 && digits.startsWith('0')
        ? digits.slice(1)
        : digits;
  return /^[6-9]\d{9}$/.test(local) ? local : null;
}

// Whether a number can really be dialled (venue numbers may be landlines, so this is looser than above).
export function canDial(number: string): boolean {
  return /^\+?\d{10,13}$/.test(number.replace(/[\s()-]/g, ''));
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "2027-01-05" (or a full ISO timestamp) -> "Tue, 5 Jan"
export function formatDay(iso: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

export const rupees = (amount: number) => `₹${Math.round(amount).toLocaleString('en-IN')}`;

// "4:07" left on a hold.
export function countdownLabel(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

// Sortable form of a booking's day and start time: "2027-01-05", "6:00 PM" -> "2027-01-05 18:00".
export function slotKey(date: string, start: string): string {
  const match = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(start);
  if (!match) return `${date} ${start}`;
  const hour = (Number(match[1]) % 12) + (match[3] === 'PM' ? 12 : 0);
  return `${date} ${String(hour).padStart(2, '0')}:${match[2]}`;
}
