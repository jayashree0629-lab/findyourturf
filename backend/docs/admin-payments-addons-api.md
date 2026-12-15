# Payment history and add-on orders: API contract (P4 Step 5)

For the admin-site developer. Two parts: **(A) payment / refund history** (read only) and **(B) add-on order management**. Everything older is unchanged and still works (`/api/bookings/*`, `/api/addons/*`). Sign in as usual (`Authorization: Bearer <admin token>`). Roles: **Owner / Manager / Staff** (an old account without a role counts as Owner). The full permission table is `admin-roles.md`.

Errors are `{ success:false, message, code? }` (older routes answer `{ message }`). A role refusal is **403** `code:"FORBIDDEN"`. A bad search is **400** `code:"INVALID_QUERY"`. Page size: `limit` default 20, **max 50**, `page` from 1; lists answer `{ total, page, limit, hasMore }`. Unknown parameters and array/object tricks (`q[$ne]=…`) are ignored, never obeyed. Typed text is plain text, never a pattern.

---

## The money rules (unchanged, read this first)

These come from P2 and **nothing in Step 5 changes them** (see `payments.md`):
* Money counts only when an admin **records** it. A player choosing UPI, a booking being Confirmed, or a teammate saying "I paid" is not money.
* Every payment/refund is **one permanent line** in the booking's ledger; the running totals change in the same database step as the line. Lines are never edited or removed.
* A payment never takes the total above the booking price; no payment on a cancelled booking; a refund never exceeds what was received; a repeated `requestId` is recorded once.
* Recording money is still **only** `POST /api/bookings/:id/payments`, `POST /api/bookings/:id/refunds`, `POST /api/bookings/:id/payments/accept-legacy`, `PUT /api/bookings/:id/split/:phone/paid`.
* An **add-on is part of its booking's price** and is paid through that booking. Nothing in part B changes a price, a payment, a refund or a payment status.

---

# A. Payment and refund history (`/api/admin/payments`) – read only

These routes only read. `POST/PUT/PATCH/DELETE` on them answer 404. Every call is written to the activity log.

| Route | Who | Purpose |
|---|---|---|
| `GET /api/admin/payments` | Owner, Manager, **Staff (own lines only)** | one list of every payment/refund line |
| `GET /api/admin/payments/totals` | Owner, Manager | money recorded per day / turf / method / kind |
| `GET /api/admin/payments/refunds-due` | Owner, Manager | cancelled bookings that still hold money |
| `GET /api/admin/payments/claims` | all roles | "I have paid" claims nobody has checked |
| `GET /api/admin/payments/unverified` | Owner, Manager | older bookings whose "paid" is only a guess |
| `GET /api/admin/payments/reconcile` | Owner, Manager | do the totals equal the sum of the lines? |

## A1. `GET /api/admin/payments`
Query (all optional): `kind=payment|refund`, `method=Cash|UPI|Card|Other`, `source=admin|legacy-import|split-share`, `from=YYYY-MM-DD`, `to=YYYY-MM-DD` (both inclusive, **Coimbatore days**: the day the admin typed the line), `turf=<id>`, `booking=<id>`, `by=<admin id>` (who recorded it), `minAmount`, `maxAmount`, `q=<text>`, `sort=newest|oldest|amount`, `page`, `limit`.
`q` matches the line's reference, the payer's name and the customer's name, and the **exact** phone number (any way of writing it). Owners/managers may also type **part** of a number.

Response:
```json
{ "success": true, "scope": "all", "contactHidden": false,
  "entries": [{ "id", "kind": "payment|refund", "amount", "method", "source", "reference", "note", "payerName", "payerPhone",
                "recordedBy": "admin e-mail", "recordedAt",
                "booking": { "id", "status", "bookingDate", "startTime", "endTime", "turf": {"id","name"}, "totalAmount", "contactName", "contactPhone" } }],
  "total": 6, "page": 1, "limit": 20, "hasMore": false,
  "totals": { "payments": 3700, "paymentCount": 4, "refunds": 600, "refundCount": 2, "net": 3100 } }
```
* `totals` follow the **filters** (all pages), not just the page shown.
* **Staff:** `scope:"own"`: only the lines **they recorded themselves**, whatever `by` they send; `totals:null, totalsHidden:true`; phone numbers masked (`******3210`). Owners and managers see every line and full numbers.
* Older bookings (no payment record) are not in this list; see `unverified`.

## A2. `GET /api/admin/payments/totals`  (Owner, Manager)
Query: `groupBy=day|turf|method|kind` (default `day`), `from`, `to` (default: the last 30 days; **at most 366 days**), `turf`.
Response: `{ groupBy, from, to, totals:{payments,paymentCount,refunds,refundCount,net}, groups:[{key, label?, payments, paymentCount, refunds, refundCount, net}], note }`. `label` is the turf name for `groupBy=turf`. Days are Coimbatore days and come oldest first.
**Not the same number as the dashboard's revenue**: this is a cash book (money recorded in the range); the dashboard is the money currently held on bookings that are not cancelled.

## A3. `GET /api/admin/payments/refunds-due`  (Owner, Manager)
Cancelled bookings that still hold money. Query: `turf`, `page`, `limit`.
`{ bookings:[{id,status,bookingDate,startTime,endTime,turf,totalAmount,contactName,contactPhone,received,refunded,refundDue}], total, page, limit, hasMore, totalRefundDue, truncated }`. Record the refund with `POST /api/bookings/:id/refunds`; the booking then leaves this list. (`truncated:true` = more than 5,000 bookings were examined; narrow with `turf`.)

## A4. `GET /api/admin/payments/claims`  (all roles)
A teammate pressed "I paid" on a split booking and nobody has recorded it yet. A claim is **not money**. `{ claims:[{ booking:{…}, memberName, memberPhone, claimedAt, share }], total, … , note }`, oldest first. Staff see masked numbers. Record the payment with `PUT /api/bookings/:id/split/:phone/paid` (or the payment route).

## A5. `GET /api/admin/payments/unverified`  (Owner, Manager)
Older bookings (made before the payment ledger) whose old "paid" status is only a guess. `{ bookings:[{…booking, shownAsPaid, stillToPay}], total, …, note }`. Nothing counts as revenue until an admin accepts it (`POST /api/bookings/:id/payments/accept-legacy`) or records the real payment.

## A6. `GET /api/admin/payments/reconcile`  (Owner, Manager)
Checks every ledger booking: do `receivedTotal` / `refundedTotal` equal the sum of its lines? `{ checked, consistent, inconsistent, bookings:[{booking, receivedTotal, refundedTotal, linesPayments, linesRefunds}] (first 50), truncated }`. `consistent:false` means something changed a total without a line; tell a developer.

---

# B. Add-on order management (`/api/admin/addon-orders`)

An **order** is one add-on (photographer, videographer, coach, equipment) attached to one booking. Status: **Confirmed → Completed** (delivered) or **Confirmed → Cancelled**; a cancelled order can be brought back. Each change is one permanent history line (who, when, from → to, reason).

| Route | Who |
|---|---|
| `GET /api/admin/addon-orders` | all roles |
| `GET /api/admin/addon-orders/:id` | all roles |
| `POST /api/admin/addon-orders/:id/complete` | **all roles** (mark delivered) |
| `POST /api/admin/addon-orders/:id/cancel` | Owner, Manager |
| `POST /api/admin/addon-orders/:id/reinstate` | Owner, Manager |
| `POST /api/admin/addon-orders/:id/note` | Owner, Manager |

## B1. List: `GET /api/admin/addon-orders`
Query: `status=Confirmed|Completed|Cancelled`, `type=photography|videography|coach|equipment`, `service=<id>`, `turf=<id>`, `booking=<id>`, `from`, `to` (the **playing day**, `YYYY-MM-DD`, inclusive), `q`, `sort=newest|oldest|date`, `page`, `limit`.
`q` matches the customer's name and the service name, and the exact phone number; owners/managers may also type part of a number or an e-mail.
Response: `{ orders:[…], total, page, limit, hasMore, statusCounts:{Confirmed,Completed,Cancelled}, contactHidden }` (`statusCounts` ignore the `status` filter so tabs can show counts).
Order: `{ id, status, type, serviceName, service, turf:{id,name}, booking:{id, bookingStatus, paymentStatus, verified [, totalAmount, amountPaid, amountPending, refundDue]}, bookingDate, startTime, endTime, quantity, unitPrice, lineTotal, contactName, contactPhone, contactEmail, contactHidden, completedAt, createdAt, updatedAt [, adminNote] }`.
* **Staff:** phone `******3210`, e-mail `a***@x.com` in lists; payment **status** only (`paymentStatus`, no amounts); no `adminNote`. Owners/managers: full numbers, amounts, `adminNote`.

## B2. One order: `GET /api/admin/addon-orders/:id`
Same order plus `history:[{from,to,at,by,reason}]`. **Staff see the customer's contact in full here** (front-desk work), but not `adminNote` or `money`. Owners/managers also get `money`: `{ lineTotal, bookingHolds, note [, suggestedRefundUpTo, refundRoute] }` (the last two only for a cancelled order that has money to give back).

## B3. Actions (all return `{ success, message, order [, money] [, unchanged:true] }`)
Optional body `{ "reason": "≤ 200 characters" }` (a note in the history). Repeating an action that already happened answers 200 with `unchanged:true` and adds no history line.

* **complete** – Confirmed → Completed. Refused with 409: `TOO_EARLY` (the playing day is later than today in Coimbatore), `ORDER_CANCELLED`, `BOOKING_CANCELLED`.
* **cancel** – Confirmed → Cancelled; frees the slot / stock for other players. 409 `ALREADY_COMPLETED` if it was delivered. The answer has `money:{ priceChanged:false, lineTotal, bookingHolds, suggestedRefundUpTo?, refundRoute? }`.
  **It does not lower the booking's price and does not refund anything.** If money must go back for the add-on, an Owner/Manager records an ordinary refund with `POST /api/bookings/:id/refunds` (the ledger still caps it at what was received). `suggestedRefundUpTo` = the smaller of the add-on's price and what the booking holds, a hint only.
* **reinstate** – Cancelled → Confirmed, only if the booking is not cancelled, the service still exists and is free for that slot (409 `BOOKING_CANCELLED`, `SERVICE_UNAVAILABLE`, `NOT_AVAILABLE`). If two admins bring back orders for the last unit at the same moment, at most one succeeds (the other stays cancelled, 409 `NOT_AVAILABLE`).
* **note** – body `{ "text": "≤ 300 characters" }` (`""` clears). Private to Owner/Manager.
* Other errors: 404 unknown id; 400 `INVALID_NOTE`; 409 `CHANGED` (someone else changed it a moment ago: reload).

## B4. Changes to existing behaviour
* `GET /api/addons/bookings` (the old list): same array. **Staff now get the phone and e-mail masked.**
* Cancelling a whole **booking** now cancels only the add-ons still to come; one already delivered (Completed) stays Completed. Each cancelled add-on gets a history line "The booking was cancelled".
* Order status has a new value, **Completed**. Screens that only know Confirmed/Cancelled should treat it like Confirmed (it still holds its slot).

## Activity log
Every action, refusal and view is recorded with admin, role and target, in fixed wording (for example `add-on order cancelled`, `payment history viewed`, `own payment lines viewed`, `ledger check: 0 of 12 booking(s) disagree`), and **never** phone numbers, e-mails, references, notes or reasons.

## Limits
* The history covers **booking** payments. Tournament entry fees are in the registrations API (`docs/admin-registrations-api.md`).
* `refunds-due`, `claims`, `unverified` and `reconcile` examine at most 5,000 bookings (`truncated` says so).
* The history reads straight from the bookings' ledger (no separate index yet); it is fast at today's volume. Large volumes would want an index on the line date.
