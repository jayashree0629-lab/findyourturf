# Payments and revenue

**Money counts only when an admin records it.** Choosing UPI or Card at checkout, a booking being "Confirmed", or a
teammate saying "I paid" is not money until an admin records the payment.

Each new booking carries an append-only list of payments and refunds (`payments`, shown only by the admin payment
routes) and two running totals, `receivedTotal` and `refundedTotal`, changed in the same database operation that adds
the line. The limits are checked inside that same operation, so two admins (or a double click) cannot overpay:

- a payment can never take the total received above the booking price;
- no payment can be recorded on a cancelled booking;
- a refund can never exceed what was received;
- a repeated request (same `requestId`) is recorded once.

Revenue (dashboard, insights, owner portal "collected") = received minus refunded, on bookings that are not cancelled.
A cancelled booking that still holds money shows **Refund due** until the refund is recorded.

## Admin API (sign-in required)

| Route | Purpose |
|---|---|
| `POST /api/bookings/:id/payments` | record money received `{amount, method: Cash/UPI/Card/Other, reference?, note?, payerPhone?, payerName?, requestId?}` |
| `POST /api/bookings/:id/refunds` | record money given back (same body) |
| `GET /api/bookings/:id/payments` | history, totals check (`consistent`), pending teammate claims |
| `POST /api/bookings/:id/payments/accept-legacy` | accept an older booking's guessed "paid" status as real money (once) |
| `PUT /api/bookings/:id/split/:phone/paid` | teammate's share received (records the share for new bookings) |
| `GET /api/bookings/safety-status` | whether booking is switched on (see booking-index.md) |

`POST /api/bookings/:id/split-payments` (public) is now only a **claim**: it tells the venue "I paid" and changes no
money, status or revenue.

## Older bookings

Bookings made before this change have no payment record. They show as **Unverified**: the old guess is displayed, but
nothing is counted as revenue until an admin accepts it (`accept-legacy`) or records the real payment.

## History and add-on orders (P4 Step 5)

Read-only history, totals, refunds due, claims, unverified and ledger-check routes, and add-on order management, are described in `admin-payments-addons-api.md`. They never change money.

## Reports and exports (P4 Step 6)

Reports and CSV exports use the same ledger figures; see `admin-reports-exports-api.md`.

## Activity log, alerts, sign-in locks (P4 Step 7)

See `admin-activity-notifications-api.md`.
