// Hooks and small helpers for the new admin pages (kept apart from the components so fast refresh stays happy).
import { useCallback, useEffect, useRef, useState } from "react";

// Runs an async loader; returns { data, loading, error, reload }. Re-runs when `deps` change (compared by value).
// Stale answers are ignored. Nothing is set synchronously inside the effect.
export function useLoad(loader, deps, { enabled = true } = {}) {
  const key = JSON.stringify(deps);
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState({ id: "", data: null, error: "" });
  const loaderRef = useRef(loader);
  useEffect(() => {
    loaderRef.current = loader;
  });
  const id = `${key}#${tick}`;

  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    loaderRef
      .current()
      .then((data) => alive && setResult({ id, data, error: "" }))
      .catch((err) => alive && setResult((r) => ({ id, data: r.data, error: err.message || "Something went wrong." })));
    return () => {
      alive = false;
    };
  }, [enabled, id]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: result.data, error: result.id === id ? result.error : "", loading: enabled && result.id !== id, reload };
}

export const dash = (v) => (v === null || v === undefined || v === "" ? "–" : v);
export const rupees = (n) => (n === null || n === undefined ? "–" : `₹${Number(n).toLocaleString("en-IN")}`);
export const METHODS = ["Cash", "UPI", "Card", "Other"];

// Today (Coimbatore) as YYYY-MM-DD, and N days away.
export const istDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

// "FYT-AB12CD" style reference used on the bookings page.
export const bookingRef = (id) => `FYT-${String(id).slice(-6).toUpperCase()}`;

const TONE = {
  Paid: "green", "Partially paid": "amber", Unpaid: "red", Unverified: "slate", "Refund due": "red",
  Refunded: "slate", "Partially refunded": "amber", Cancelled: "red",
};

// Status chip from the server's payment summary (same words as the API: Paid, Partially paid, Unpaid, Unverified, Refund due...).
export function paymentChip(booking) {
  const p = booking.payment || {};
  if (!p.paymentStatus) return null;
  let text = p.paymentStatus === "Unverified" ? "Not verified" : p.paymentStatus;
  if (["Unpaid", "Partially paid"].includes(p.paymentStatus) && p.amountPending > 0) text += ` · ${rupees(p.amountPending)} left`;
  if (p.paymentStatus === "Refund due") text += ` · ${rupees(p.refundDue)}`;
  return { tone: TONE[p.paymentStatus] || "slate", text };
}

