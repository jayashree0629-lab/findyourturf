// This browser's booking key: a long random secret made once and kept in localStorage. It is sent with booking
// requests (X-Booking-Key) so that, for bookings made from this browser, a phone number alone is no longer enough
// to see or cancel them. Old bookings (made before this) are unaffected and still open with the phone number.
//
// The key is NOT removed on log out: without it this browser's own bookings could not be reached again. If the
// browser's storage is cleared the player must ask the venue to cancel (the venue/admin can always do it).
const NAME = "fyt_booking_key";
const VALID = /^[a-f0-9]{64}$/;

let inMemory = ""; // used when storage is unavailable (for example private browsing): lasts until the tab closes

function makeKey() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getBookingKey() {
  try {
    const stored = localStorage.getItem(NAME);
    if (VALID.test(stored || "")) return stored;
  } catch {
    /* storage unavailable */
  }
  if (!inMemory) inMemory = makeKey();
  try {
    localStorage.setItem(NAME, inMemory);
  } catch {
    /* storage unavailable */
  }
  return inMemory;
}

export const bookingHeaders = () => ({ "X-Booking-Key": getBookingKey() });
