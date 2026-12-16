# Razorpay online payments (TEST MODE) — setup and how it works

Status: **built and tested with a fake gateway. Not yet tried against the real Razorpay test servers**, because no Razorpay
test keys were available while this was built. Turning it on takes the steps in section 2.

## 1. What a player now sees

* **Player website / mobile app, at checkout:** "Pay online now" (Razorpay) or "Pay at the turf". Pay-at-turf works exactly as before.
* Choosing online creates the booking as **held for 10 minutes** (`BOOKING_HOLD_SECONDS`, default 600). The slot is locked for that time
  (nobody else can book it). Razorpay's window opens. A countdown shows the time left.
* The booking becomes **Confirmed only after OUR server has checked the payment with Razorpay** (signature + Razorpay's own record: status
  captured, right order, right amount, right currency). The screen showing "success" is never trusted.
* If the player closes the window, the card fails, or the network drops: the slot stays held, the player can **try again** (same booking, same
  Razorpay order). If the time runs out, the slot is released and nothing is charged.
* If money was taken but our answer was lost (closed tab, dead network), the **webhook** or the next status check completes it.
* My bookings shows "Pay now" for a held booking, the payment history and a printable receipt (website) / receipt number (app).
* Split bookings: one online payment = one share. The booking confirms when all shares are in.

## 2. Exact steps to switch it on (Test Mode)

1. Create a free Razorpay account (razorpay.com) and, in the Dashboard, switch the toggle to **Test Mode**.
2. Dashboard → Account & Settings → **API Keys** → Generate Test Key. You get a **Key Id** (starts `rzp_test_`) and a **Key Secret**.
3. Put them in `backend/.env.local` on your computer (this file is git-ignored, never commit it):
   ```
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxx
   RAZORPAY_KEY_SECRET=the-secret-you-were-shown-once
   ```
   On Render (later, when you decide to deploy) set the same two variables in the service's Environment tab. Never put the secret in any website or app setting.
4. Restart the backend. Open `http://localhost:5000/api/payments/razorpay/config` — it must say `"enabled":true,"mode":"test"`.
   (If you used a live key by mistake it says `live_keys_refused` and online payment stays OFF. Live keys are never accepted.)
5. **Webhook** (so interrupted payments and refunds complete by themselves): Dashboard → Account & Settings → Webhooks → Add:
   * URL: `https://<your public backend address>/api/payments/razorpay/webhook`
   * Events: `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`
   * Secret: type any long random string and put the same value in `RAZORPAY_WEBHOOK_SECRET` (in `.env.local` / Render).
   Razorpay cannot reach `localhost`. For local testing use a tunnel (for example ngrok or the Cloudflare tunnel) and use its https address.
   Without the webhook everything still works while the player's phone/browser stays connected; only the "closed the tab mid-payment" rescue is missing.
6. Test with Razorpay's test cards/UPI (Dashboard → Test Mode → "Test card details": e.g. card 4111 1111 1111 1111, any future expiry, any CVV, OTP `1234`;
   UPI `success@razorpay` succeeds, `failure@razorpay` fails). **No real money moves in Test Mode.**
7. Website needs no setting (it asks the backend). Mobile: nothing to configure (the app asks the backend for the public key). Restart the app if it was open.

Optional settings (all in `backend/.env.example`): `BOOKING_HOLD_SECONDS` (10–1800), `BOOKING_SWEEPER_SECONDS` (default 60),
`RATE_LIMIT_PAY_ORDER_MAX`, `RATE_LIMIT_PAY_VERIFY_MAX`, `RATE_LIMIT_PAY_STATUS_MAX`.

With no keys set, online payment is simply off: the checkout shows only the old pay-at-turf choices and nothing else changes.

## 3. How the money rules are enforced (backend)

| Rule | Where |
| --- | --- |
| Order is created on the server for the **server's** price (full balance, or one share). The browser sends only the booking id. | `utils/onlinePayments.js` `createOrder` |
| Only the booking's owner (phone + the phone's booking key) can start or check a payment. | `loadOwnedBooking` |
| Checkout signature = HMAC-SHA256(`order_id|payment_id`, key secret), compared in constant time. | `utils/razorpay.js` |
| After the signature, Razorpay's API is asked. Only `captured` for the same order, amount and currency counts. `authorized` payments are captured through the API; a mismatch is refused and never counted. | `processGatewayPayment` |
| Money is added to the booking ledger once (request id `rzp_<payment id>`): double click, retry, webhook + browser at the same time all give one entry. | `applyCaptured`, `appendLedgerEntry` |
| Webhook: signature over the **raw** body, event-id recorded so repeats are ignored; a failed handling is forgotten so Razorpay's retry runs. Handles `payment.captured`, `payment.failed`, `order.paid` (+ refund events). The numbers inside a webhook body are never trusted: Razorpay's API is asked. | `routes/razorpayRoutes.js` |
| 10-minute hold: Pending + `holdExpiresAt`; released by a sweeper (every 60 s) and whenever someone looks at the slot. It never cancels a booking that has received money. Pay-at-turf bookings have no hold. | `expireHolds` |
| Money that arrives after the hold ended (or for a cancelled booking) is **not** put in the ledger; it is flagged "refund needed" for the admin. | `applyState: unapplied` |
| Refund: admin only (`payments.refund`), full or partial, one request id = one refund, amount reserved atomically so two clicks cannot exceed the payment, ledger line added **only after Razorpay says `processed`**; pending/failed are tracked and can be re-checked. | `requestRefund`, `syncRefund` |
| Live keys refused; the fake gateway exists only with `FYT_TEST_MODE=1` + `RAZORPAY_MOCK=1` and never on Render / in production. | `getConfig`, `mockAllowed` |

## 4. Admin website

Payments → **Online (Razorpay)**: every online attempt with status (paid · counted / failed with Razorpay's reason / authorised only / received but refund needed),
Razorpay payment and order ids, the booking and customer it belongs to, search by `pay_…`, `order_…` or booking id, filters, totals split into
**online (verified)** versus **pay at turf (recorded)**, and a Details window with the refund form (full or partial, reason), refund state and "Check with Razorpay".
Revenue figures include only verified, ledger-recorded money.

## 5. Tests

* `backend/tests/razorpay.test.js` (11 tests, no database): config, live-key refusal, fake-gateway gating, both signatures (tampering), REST client, webhook refusals and duplicate delivery.
* `backend/tests/integration/razorpay.integration.js` (51 checks, TEST database only, fake gateway): success, failed, cancelled/dismissed, duplicate verify, duplicate webhook
  event, interrupted checkout completed by webhook, wrong signature, tampered amount, authorised-only, late payment after the hold, hold expiry, split share, partial/duplicate/over/simultaneous
  refunds, pending then processed refund, failed refund, cancel + refund, admin list/search/summary/permissions, no secret in any answer.
  How to run it: see the comment at the top of the file (needs a backend on a test database started with the fake gateway).
* Existing 476 backend tests still pass (487 in total now). Mobile: 21 unit tests, smoke script 34 checks against the test backend, TypeScript + lint clean, Android bundle builds.

## 6. What was NOT tested (be honest)

* No call to the real `api.razorpay.com` was made (no keys). The REST client is tested with a fake `fetch`; the exact Razorpay field names follow their public API
  documentation (Orders, Payments capture, Refunds, Webhooks) and must be confirmed with the first real test payment.
* The real Razorpay Checkout window was not opened (the website test used a stand-in for it; the mobile WebView page was never run on a phone/emulator).
  UPI "open in app" links inside the mobile WebView are handed to the phone but were not tried on a device.
* Webhook delivery from Razorpay itself was not tried (needs a public address). Signature and duplicate handling are tested.
* Nothing was run against the main Atlas `test` database. All integration runs used `findyourturf_test` only.
