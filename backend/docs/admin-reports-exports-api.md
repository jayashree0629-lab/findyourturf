# Reports and CSV exports: API contract (P4 Step 6)

For the admin-site developer. Everything here is **read only** and for **Owner and Manager** only (an old account without a role counts as Owner). **Staff get 403 on every route**: they see no revenue totals or financial summaries. Sign in as usual (`Authorization: Bearer <admin token>`). Permissions: `reports.view` (reports) and `exports.run` (CSV). Full table: `admin-roles.md`.

Errors: `{ success:false, message, code? }`. Refusal = **403** `FORBIDDEN`; bad search = **400** `INVALID_QUERY`; not signed in = **401**. Query values must be plain text: arrays or objects are ignored, never obeyed.

## Common query parameters
| Name | Meaning |
|---|---|
| `from`, `to` | `YYYY-MM-DD`, both inclusive, **Coimbatore days**. At most **366 days**. `to` must not be before `from`. |
| `turf` | a turf id |
| reports: no `from`/`to` | the last **30 days** up to today (the answer's `range` tells you). Registrations report: no default range. |
| exports: no `from`/`to` | everything |

What `from`/`to` mean depends on the report: **playing day** (bookings, revenue, add-ons), **day the line was recorded** (payments, refunds cash book), **day the team registered** (registrations). Each answer has `notes` in plain words; show them as a footnote.

## Money rules (same as the P2 ledger and docs/payments.md)
* Only money an admin **recorded** is money. *Held* = recorded payments − recorded refunds (never below 0), for ledger bookings. Older bookings count **0** until accepted (they show as `unverified`).
* **Held** (follows bookings whose playing day is in the range) and **cash book** (lines typed in during the range) are different questions and are reported separately. Over everything, `cashBook.net = held + refundDue`.
* Every report that adds money re-checks the bookings it read: `consistency: { checked, mismatched, ok }`. `ok:false` means a booking's running totals disagree with its lines: tell a developer.
* Entry fees of tournaments are record keeping only, reported separately. Add-on money is already inside the booking price.
* At most 20,000 rows are read per request; `truncated:true` means the range had more (narrow it).

---

# A. Reports (`/api/admin/reports`)

All answers: `{ success:true, report, range:{from,to}, … , truncated, notes:[…] }`.

### `GET /overview?from&to&turf`
```json
{ "bookings": { "total", "byStatus": {"Pending","Confirmed","Cancelled"}, "bookedValue", "held", "refundDue", "unverifiedCount", "unverifiedAmount" },
  "cashBook": { "payments", "paymentCount", "refunds", "refundCount", "net" },
  "registrations": { "total", "byStatus": {"Pending","Confirmed","Waitlisted","Cancelled"}, "entryFeesNet", "note" },
  "addonOrders": { "total", "byStatus": {"Confirmed","Completed","Cancelled"}, "value", "note" },
  "consistency": { "checked", "mismatched", "ok" } }
```
`bookedValue` and `held` ignore cancelled bookings; `refundDue` = money still held on cancelled bookings.

### `GET /bookings?groupBy=status|turf|day|paymentStatus`
`groups:[{ key, label? (turf name), bookings, bookedValue, held }]`, `totals:{ bookings, bookedValue, held }`. Default `status`. `paymentStatus` keys: `Paid`, `Partially paid`, `Unpaid`, `Unverified`, `Refund due`, `Refunded`, `Partially refunded`, `Cancelled`.

### `GET /revenue?groupBy=day|turf`
`groups:[{ key, label?, bookings, bookedValue, held, refundDue, couponDiscount, addonsValue }]` (days oldest first; turfs biggest `held` first), `totals`, `cashBook:{payments,refunds,net}`, `consistency`.

### `GET /payments?groupBy=method|day|turf` and `GET /refunds?groupBy=…`
The cash book: `groups:[{ key, label?, count, amount }]`, `totals:{count,amount}`. `/refunds` also has `refundsDue:{ bookings, amount, truncated }` (cancelled bookings that still hold money; the list is `GET /api/admin/payments/refunds-due`).

### `GET /registrations?event=<id>&from&to`
`events:[{ event:{id,eventName,sport,eventDate,entryFee,maxTeams}, teams, Pending, Confirmed, Waitlisted, Cancelled, seatsTaken, feeReceived, feeRefunded, feeNet, feeWaived }]`, `totals`.

### `GET /addons?from&to&turf`
`services:[{ service, serviceName, type, orders, Confirmed, Completed, Cancelled, quantity, value }]`, `totals`. `value` ignores cancelled orders.

---

# B. CSV exports (`/api/admin/exports`)

| Route | Filters (besides `from`, `to`) |
|---|---|
| `GET /bookings.csv` | `turf`, `status=Pending|Confirmed|Cancelled` |
| `GET /payments.csv` | `turf`, `method=Cash|UPI|Card|Other`, `source=admin|legacy-import|split-share`, `kind=payment|refund` |
| `GET /refunds.csv` | `turf`, `method`, `source` (kind is fixed to refund) |
| `GET /registrations.csv` | `event=<id>`, `status=Pending|Confirmed|Waitlisted|Cancelled` |
| `GET /addon-orders.csv` | `turf`, `status`, `type=photography|videography|coach|equipment`, `service=<id>` |

**Paging:** `page` (from 1) and `limit` (default **1000**, max **5000**). Rows come back in a fixed order, so pages never overlap. Page past the end = header row only.

**Response:** `200`, body = CSV (UTF-8 with a byte-order mark so Excel shows accents; CRLF lines; every text cell quoted). Headers:
* `Content-Type: text/csv; charset=utf-8`
* `Content-Disposition: attachment; filename="bookings-2031-03-01-page1.csv"`
* `X-Total-Count` (rows matching all pages), `X-Page`, `X-Has-More` (`true`/`false`)
* `Cache-Control: no-store`

These headers are exposed to the browser (CORS `Access-Control-Expose-Headers`). Because the call needs the `Authorization` header, the admin site must fetch it with `fetch`, make a Blob from the answer and download that (a plain link will not carry the token). To download everything: keep requesting `page+1` while `X-Has-More` is `true`.

**Privacy:** phone numbers and e-mails are **masked** (`******3210`, `a***@x.com`) unless the request has `contact=full` **and** the role may see contact details (Owner/Manager). `contact` can only be `masked` or `full`. Each full-contact download is written to the activity log.

**Formula safety:** every cell goes through one shared writer (`utils/csv.js`). A text cell that starts with `=`, `+`, `-`, `@`, `|`, a tab or a carriage return (also after spaces, and the full-width forms) gets a single quote in front, so a spreadsheet shows it as text and never runs it. Control characters become spaces. Numbers (money, counts) stay real numbers; dates are ISO text.

**Columns** (header row, in this order)
* bookings: Booking ID, Playing day, Start, End, Turf, Status, Payment status, Payment plan, Players, Total, Coupon, Discount, Add-ons amount, Received, Refunded, Held, Refund due, Unverified (older booking), Customer, Phone, Email, Created
* payments / refunds: Line ID, Recorded at, Kind, Amount, Method, Source, Reference, Note, Payer, Payer phone, Recorded by, Booking ID, Booking status, Playing day, Turf, Customer, Customer phone
* registrations: Registration ID, Event, Event ID, Team, Captain, Captain phone, Captain email, Team size, Status, Source, Entry fee received / refunded / net / waived, Registered
* add-on orders: Order ID, Booking ID, Playing day, Start, Turf, Type, Service, Quantity, Unit price, Line total, Status, Completed at, Customer, Phone, Email, Created

Older bookings (no payment ledger) are in `bookings.csv` with Received/Refunded/Held = 0 and their guessed amount in "Unverified"; they have no lines in `payments.csv`.

## Activity log
Each report view and each download is recorded with admin, role and fixed wording, never with data: `export downloaded: bookings (120 rows)`, `export downloaded: bookings (120 rows, full contact)`. Refusals are recorded as `denied`.

## Screens and states for the admin UI
* **Reports page** (Owner/Manager only; hide the menu item for Staff): date range picker (max 366 days), turf filter, tabs per report. *Loading*: spinner; *empty*: "No bookings in this range" (all totals 0, `groups:[]`); *failure*: 400 `INVALID_QUERY` message under the picker, 403 hides the page, 5xx "Something went wrong. Please try again."
* **Consistency banner**: show a red banner when `consistency.ok` is `false`; show "report is partial, narrow the dates" when `truncated` is `true`.
* **Export buttons** per list: choose filters, press Download; show progress per page while `X-Has-More` is `true`; an "include full phone numbers" checkbox only for Owner/Manager.

## Limits
* Reports read up to 20,000 rows per request in the server (no database index yet); fine at today's volume.
* The cash book date range is the day a line was recorded, so it will not equal the dashboard's revenue (money held on bookings that are not cancelled).
* Exports are page based, not streamed; the maximum per request is 5,000 rows.
