// Razorpay Standard Checkout for the player site (TEST MODE keys only; the server refuses live keys).
//
// What this file does NOT do: it never decides that a payment worked. The checkout window only hands back three values
// (order id, payment id, signature); we send them to OUR server, which checks the signature and asks Razorpay itself.
// The booking is shown as paid only when that answer says so. No secret key ever reaches the browser.
import { createPaymentOrder, verifyOnlinePayment, getOnlinePaymentStatus } from "./api";

const SCRIPT_SRC = "https://checkout.razorpay.com/v1/checkout.js";
let scriptPromise = null;

export function loadCheckoutScript() {
  if (typeof window !== "undefined" && window.Razorpay) return Promise.resolve(true);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve) => {
    const el = document.createElement("script");
    el.src = SCRIPT_SRC;
    el.async = true;
    el.onload = () => resolve(Boolean(window.Razorpay));
    el.onerror = () => { scriptPromise = null; resolve(false); };
    document.body.appendChild(el);
  });
  return scriptPromise;
}

// Result of one payment attempt:
//   { state: "paid", payment, booking }      verified by the server: money received, booking confirmed (or share counted)
//   { state: "failed", message }             the bank / Razorpay refused it. Safe to try again.
//   { state: "cancelled", message }          the player closed the window. Safe to try again until the hold ends.
//   { state: "pending", message }            we could not confirm yet (slow bank, lost connection). Do NOT pay again blindly: check again.
//   { state: "expired", message }            the payment window ended; the slot was released.
//   { state: "unapplied", message }          money was taken but could not be applied (e.g. hold ended). The venue will refund it.
//   { state: "error", message }              could not start (gateway off, script blocked, network).
export async function payOnline({ bookingId, phone, turfName }) {
  let order;
  try {
    order = await createPaymentOrder({ bookingId, phone });
  } catch (err) {
    if (err.data && err.data.code === "ALREADY_PAID") return { state: "paid", message: "This booking is already paid." };
    if (err.data && err.data.code === "HOLD_EXPIRED") return { state: "expired", message: "The payment window for this booking ended and the slot was released. Please book again." };
    return { state: "error", message: err.message || "Could not start the payment." };
  }

  const ready = await loadCheckoutScript();
  if (!ready) return { state: "error", message: "The payment window could not be loaded. Check your connection or ad blocker and try again.", orderId: order.orderId };

  return new Promise((resolve) => {
    let finished = false;
    let lastFailure = null;
    let verifying = false; // the window closes by itself after a success: that close must not be read as "cancelled"
    const done = (value) => { if (!finished) { finished = true; resolve({ ...value, orderId: order.orderId }); } };

    const checkStatus = async (fallback) => {
      try {
        const st = await getOnlinePaymentStatus({ orderId: order.orderId, phone });
        if (st.state === "paid") return done({ state: "paid", payment: st.payment, booking: st.booking });
        if (st.state === "unapplied") return done({ state: "unapplied", message: "Your payment was received but could not be applied to the booking. The venue will refund it." });
        if (st.state === "expired") return done({ state: "expired", message: "The payment window ended and the slot was released." });
        if (st.state === "failed") return done({ state: "failed", message: (st.payment && st.payment.error && st.payment.error.description) || (lastFailure && lastFailure.description) || "The payment failed." });
      } catch { /* fall through to the fallback */ }
      return done(fallback);
    };

    const options = {
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: "Find Your Turf",
      description: order.description || turfName || "Turf booking",
      prefill: order.prefill || {},
      notes: { bookingId: String(bookingId) },
      theme: { color: "#4058f5" },
      retry: { enabled: true },
      handler: async (response) => {
        verifying = true;
        try {
          const out = await verifyOnlinePayment({
            orderId: response.razorpay_order_id,
            paymentId: response.razorpay_payment_id,
            signature: response.razorpay_signature,
            phone,
          });
          if (out.state === "paid") return done({ state: "paid", payment: out.payment, booking: out.booking });
          if (out.state === "unapplied") return done({ state: "unapplied", message: "Your payment was received but could not be applied to the booking. The venue will refund it.", payment: out.payment });
          return done({ state: "pending", message: "We are still confirming your payment with Razorpay. Check again in a moment; do not pay twice." });
        } catch (err) {
          // The money may have been taken even though our answer was lost. Never call this a failure: ask the server.
          const code = err.data && err.data.code;
          if (code === "PAYMENT_MISMATCH") return done({ state: "failed", message: "The payment did not match this booking, so it was not counted." });
          return checkStatus({ state: "pending", message: "We could not confirm your payment yet. If money was deducted it will be checked automatically; check again in a minute." });
        }
      },
      modal: {
        escape: true,
        ondismiss: () => !verifying && checkStatus({ state: "cancelled", message: "Payment cancelled. Your slot is held for a few minutes; you can try again." }),
      },
    };

    try {
      const rzp = new window.Razorpay(options);
      rzp.on("payment.failed", (event) => { lastFailure = (event && event.error) || null; });
      rzp.open();
    } catch {
      done({ state: "error", message: "The payment window could not be opened." });
    }
  });
}

// Used after a "pending" answer: ask the server what Razorpay says now.
export async function checkOnlinePayment({ orderId, phone }) {
  try {
    const st = await getOnlinePaymentStatus({ orderId, phone });
    return { state: st.state, payment: st.payment, booking: st.booking };
  } catch (err) {
    return { state: "error", message: err.message || "Could not check the payment." };
  }
}
