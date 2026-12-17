// Online payment rules that need no phone and no network (so they can be tested). Razorpay Checkout runs inside a WebView;
// this file builds its page and reads what it says. The app NEVER decides that money arrived: the server does (see
// services/payments.ts). Nothing secret is here: only the public key id the server hands out.

export type CheckoutOrder = {
  orderId: string;
  amount: number; // paise
  currency: string;
  keyId: string;
  description?: string;
  prefill?: { name?: string; contact?: string; email?: string };
};

// What the checkout page tells the app.
export type WebEvent =
  | { type: 'success'; orderId: string; paymentId: string; signature: string }
  | { type: 'failed'; description: string }
  | { type: 'dismissed' }
  | { type: 'loaderror' };

// How one payment attempt ended.
export type PayResult =
  | { state: 'paid' }
  | { state: 'failed'; message: string } // refused by the bank / Razorpay: safe to try again
  | { state: 'cancelled'; message: string } // the player closed the window: safe to try again until the hold ends
  | { state: 'pending'; message: string; orderId?: string } // not confirmed yet: check again, do not pay twice
  | { state: 'expired'; message: string } // the payment window ended; the slot was released
  | { state: 'unapplied'; message: string } // money was taken but could not be applied; the venue will refund it
  | { state: 'error'; message: string };

// JSON that is safe inside a <script> block: no "<" can close the tag, and the two line separators cannot end a string.
export function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .split(String.fromCharCode(0x2028)).join('\\u2028')
    .split(String.fromCharCode(0x2029)).join('\\u2029');
}

// The page shown in the WebView. Options come from the server's order; the three callbacks only report what happened.
export function buildCheckoutHtml(order: CheckoutOrder): string {
  const options = {
    key: order.keyId,
    order_id: order.orderId,
    amount: order.amount,
    currency: order.currency,
    name: 'Find Your Turf',
    description: order.description ?? 'Turf booking',
    prefill: order.prefill ?? {},
    theme: { color: '#16a34a' },
    retry: { enabled: true },
  };
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;background:#f6f7f9;font-family:sans-serif;color:#444}p{padding:24px;text-align:center}</style></head>
<body><p>Opening secure payment…</p>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
(function () {
  function post(m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  var options = ${safeJson(options)};
  options.handler = function (r) { post({ type: 'success', orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }); };
  options.modal = { ondismiss: function () { post({ type: 'dismissed' }); }, escape: false };
  window.onload = function () {
    if (!window.Razorpay) { post({ type: 'loaderror' }); return; }
    var rzp = new window.Razorpay(options);
    rzp.on('payment.failed', function (e) { post({ type: 'failed', description: (e && e.error && e.error.description) || '' }); });
    rzp.open();
  };
})();
</script></body></html>`;
}

const ORDER_ID = /^order_[A-Za-z0-9]+$/;
const PAYMENT_ID = /^pay_[A-Za-z0-9]+$/;

// Reads a message from the page. Anything that is not exactly one of our messages is ignored (returns null).
export function parseWebEvent(data: unknown): WebEvent | null {
  let raw: unknown = data;
  if (typeof data === 'string') {
    try {
      raw = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.type === 'success') {
    if (typeof m.orderId === 'string' && ORDER_ID.test(m.orderId) && typeof m.paymentId === 'string' && PAYMENT_ID.test(m.paymentId) && typeof m.signature === 'string') {
      return { type: 'success', orderId: m.orderId, paymentId: m.paymentId, signature: m.signature };
    }
    return null;
  }
  if (m.type === 'failed') return { type: 'failed', description: typeof m.description === 'string' ? m.description.slice(0, 200) : '' };
  if (m.type === 'dismissed') return { type: 'dismissed' };
  if (m.type === 'loaderror') return { type: 'loaderror' };
  return null;
}

// Only web pages open inside the checkout window. Bank apps (upi://, phonepe://, intent://) are handed to the phone.
export function isWebUrl(url: string): boolean {
  return /^(https?:|about:|data:|blob:)/i.test(url);
}

// The server's answer to "what is the state of this order?" turned into a result for the screen.
export function resultFromStatus(status: { state?: string; payment?: { error?: { description?: string } | null } | null }, fallback: PayResult): PayResult {
  switch (status.state) {
    case 'paid':
      return { state: 'paid' };
    case 'unapplied':
      return { state: 'unapplied', message: 'Your payment was received but could not be applied to the booking. The venue will refund it.' };
    case 'expired':
      return { state: 'expired', message: 'The payment window ended and the slot was released. Please book again.' };
    case 'failed':
      return { state: 'failed', message: status.payment?.error?.description || 'The payment failed. You can try again.' };
    default:
      return fallback;
  }
}

// "m:ss" for a hold that ends at a given time (never negative).
export function holdCountdown(expiresAt: number | null, now: number): string | null {
  if (expiresAt === null) return null;
  const left = Math.max(0, Math.round((expiresAt - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
