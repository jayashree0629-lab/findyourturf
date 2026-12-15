# Admin UI integration guide (for the teammate who owns the admin site)

**You own the look and layout.** Nothing in this guide changes styling. Keep the existing green / light theme and the current components (`admin/src/components`). This guide only says which **screens and API calls** the new backend needs, what each answer looks like, who may use it, and how each state (loading, empty, success, failure) should behave.

The backend is finished and tested for all of this (see `BACKEND_API_HANDOFF.md`). The admin site today uses only the *old* endpoints (bookings, turfs, add-ons, coupons, events, tournaments, live matches, owners, community, enquiries, visitors/users, dashboard, insights). **None of the new P1–P4 endpoints are used by the UI yet.** Everything in section 3 is missing UI.

Contract files (all in `backend/docs/`): `admin-roles.md`, `admin-team-api.md`, `admin-players-api.md`, `admin-registrations-api.md`, `admin-payments-addons-api.md`, `admin-reports-exports-api.md`, `admin-activity-notifications-api.md`, `payments.md` (the money rules). This guide points to them; it does not repeat every field.

---

## 1. Rules that apply to every screen

| Topic | What to do |
|---|---|
| Token | `Authorization: Bearer <token>` on every `/api/admin/*` call and on the protected `/api/bookings`, `/api/addons`, `/api/turfs` … calls. Tokens last one day. |
| Role | The sign-in answer is `{ token, admin: { id, name, email, role, mustChangePassword? } }` and `GET /api/auth/me` returns the same. `role` is `owner`, `manager` or `staff`. Keep it in your auth state. **Hide menu items and buttons the role cannot use** (the server refuses anyway). An old account with no role comes back as `owner`. |
| 401 | Token missing, expired, or the account was switched off or signed out everywhere. Clear the token and show the sign-in screen. |
| 403 `FORBIDDEN` | The role may not do this. Show the message from the server; do not retry. |
| 403 `OUT_OF_SCOPE` | Staff trying something outside their limit (cancelling a booking for another day). Show the server's sentence. |
| 403 `PASSWORD_CHANGE_REQUIRED` | The password is temporary. Send the admin to the "choose a new password" screen (`POST /api/auth/change-password`). Every other route is closed until then. |
| 400 `INVALID_QUERY` / validation | Show `message` next to the filter or field. |
| 409 | Something changed a moment ago (`CHANGED`, `NOT_AVAILABLE`, `OVER_REFUND` …). Show the message and **reload** the data. |
| 429 | Sign-in locked or too many requests. Show `retryAfterSeconds` (also `Retry-After` header). |
| 5xx | "Something went wrong. Please try again." (the server never sends internal details). |
| Money | Amounts are rupees as numbers (up to two decimals). **Never calculate "paid" yourself**: use the `payment` object the server sends. Never show a player's "I paid" claim as money. |
| Lists | Paged with `page`/`limit` (max 50, or 5000 for CSV) and `hasMore`. Show "Load more" or pager. |
| Dates | `YYYY-MM-DD` Coimbatore days. A booking's `bookingDate` is a date at midnight UTC of that day; show it as the date only. |
| Personal data | Staff get masked phone/e-mail (`******3210`, `a***@x.com`) almost everywhere. Show masked text as is; do not try to unmask. |
| Double submit | Disable the submit button while a money request is in flight. Send a `requestId` (a fresh random string per form) on payments/refunds/fees so an accidental repeat is recorded once. |
| Confirm | Ask "Are you sure?" before refunds, cancelling, blocking, switching an admin off, applying repairs. |

### State patterns (use the same on every screen)
* **Loading:** the existing Skeleton component; buttons disabled.
* **Empty:** the existing EmptyState with a sentence that names the filter ("No payments recorded in these dates").
* **Success:** toast with the server's `message`, then refresh the affected data.
* **Failure:** inline error under the form/filter (400/409) or toast (5xx); keep the user's typed values.

---

## 2. Screens that need building (all new, all use existing components)

Each block lists: **who**, **calls**, **states**.

### 2.1 Sign-in and first password (existing page, extend)
* **Who:** everyone. **Calls:** `POST /api/auth/login`, `POST /api/auth/change-password`, `GET /api/auth/me`.
* Store `role`. If `admin.mustChangePassword` is true go straight to "Choose a new password" (new password at least 12 characters; the server returns the rules in the 400 message).
* Failure: 401 "Invalid email or password" (same text for wrong e-mail or password), 429 locked (show the wait), 403 `TEMP_PASSWORD_EXPIRED` ("Ask an owner for a new temporary password").

### 2.2 Bookings: payment and refund actions (extend the Bookings page)
* **Who:** record payment: all roles. Refund: Owner/Manager. Accept older payment: Owner/Manager. Cancel any date: Owner/Manager; Staff only today's bookings.
* **Calls:** `GET /api/bookings` (each booking has `payment: { paymentStatus, amountPaid, amountPending, refundDue, verified, unverifiedPaid }`), `GET /api/bookings/:id/payments` (the ledger lines), `POST /api/bookings/:id/payments`, `POST /api/bookings/:id/refunds`, `POST /api/bookings/:id/payments/accept-legacy`, `PUT /api/bookings/:id/split/:phone/paid`, `PUT /api/bookings/:id/confirm`, `PUT /api/bookings/:id/cancel`. Rules in `docs/payments.md`.
* **Record payment form:** amount (required, 0.01 to 1,000,000), method (Cash/UPI/Card/Other), reference, note, payer name/phone, hidden `requestId`. Errors: 409 `OVERPAYMENT` ("more than the balance"), `ALREADY_PAID`, and `BOOKING_CANCELLED` for a cancelled booking.
* **Refund form (Owner/Manager):** amount (at most what is held), method, reference, note. Error 409 `OVER_REFUND`. Show "Refund due: ₹x" on cancelled bookings (`payment.refundDue`).
* **Status chip:** show `payment.paymentStatus` (`Unpaid`, `Partially paid`, `Paid`, `Partially refunded`, `Refund due`, `Refunded`, `Cancelled`, `Unverified`). `Unverified` = an older booking: show "Not verified" with an "Accept ₹x as received" button for Owner/Manager.
* **Split payments:** show who has "claimed" payment (`splitMembers[].claimedAt`) separately from who is paid. A claim is not money. Button "Record payment" for that member.
* **States:** empty ledger "No payments recorded yet"; failure keeps the form open.

### 2.3 Payment history and refunds due (new page "Payments", Owner/Manager; Staff see "My entries")
* **Calls:** `GET /api/admin/payments` (filters kind, method, source, from, to, turf, booking, by, minAmount, maxAmount, q, sort), `/totals`, `/refunds-due`, `/claims`, `/unverified`, `/reconcile`. Contract: `admin-payments-addons-api.md` part A.
* Tabs: *History*, *Totals* (Owner/Manager), *Refunds due* (Owner/Manager), *Waiting claims* (all), *Not verified* (Owner/Manager).
* Staff: the list shows only their own entries and `totals` is `null` (do not show totals, show "Totals are for owners and managers").
* A red banner when `GET /reconcile` says `consistent:false`.
* **States:** empty "No payments in these dates"; 400 INVALID_QUERY shows under filters.

### 2.4 Add-on orders (new page, or a tab on Add-ons)
* **Who:** view and mark delivered: all. Cancel, bring back, note: Owner/Manager.
* **Calls:** `GET /api/admin/addon-orders`, `GET /:id`, `POST /:id/complete|cancel|reinstate|note`. Contract: `admin-payments-addons-api.md` part B.
* Status tabs from `statusCounts`. "Mark delivered" only on the playing day (409 `TOO_EARLY` message otherwise). After cancelling show the server's money hint ("The booking's price was not changed. To give money back, record a refund on the booking") with a link to the refund form (`money.refundRoute`).
* Staff see masked contact in the list and the full number on the detail page (front desk).

### 2.5 Players (new page, all roles; actions Owner/Manager)
* **Calls:** `GET /api/admin/players`, `GET /:id`, `POST /:id/notes`, `POST /:id/block`, `POST /:id/unblock`. Contract: `admin-players-api.md`. (The old `/api/visitors` and `/api/users` lists remain; the new page replaces them.)
* Search by name/phone/e-mail (Staff: exact phone only). Profile shows bookings, registrations, community activity. Staff see "Blocked: yes/no" but not notes or reason.
* Block form needs a reason (400 `INVALID_REASON`). Explain in the confirm dialog: blocked players cannot make new bookings, posts, comments, chat messages, join requests or registrations; existing bookings stay.

### 2.6 Admin team (new page, Owner only)
* **Calls:** `GET/POST /api/admin/team`, `PUT /:id`, `POST /:id/deactivate|activate|reset-password|unlock`. Contract: `admin-team-api.md`.
* "Add admin" shows the **one-time temporary password once** (the server never shows it again; offer Copy). Role dropdown (owner, manager, staff). The last active owner cannot be switched off or demoted (409 `LAST_OWNER`).
* Hide the menu item for non-owners.

### 2.7 Tournament registrations (new page; extends Tournament management)
* **Calls:** `GET /api/admin/registrations` (+ `/summary`, `/:id`), `PUT /api/registrations/:id` (status/details), `POST /api/admin/registrations/:id/fees|fee-refunds|fee-waiver`, `POST /events/:eventId/promote-next`, `POST /repair-counters` (dry run first). Contract: `admin-registrations-api.md`.
* Columns: team, captain (masked for Staff), status (`Pending`, `Confirmed`, `Waitlisted`, `Cancelled`), seat usage "3 of 4", fee status. Waiting-list filter and "Promote next" button (Owner/Manager).
* Fee forms (record-keeping only, no online payment): record: all roles; refund and waive: Owner/Manager. Staff can only set a registration to Confirmed.
* Repair counters: show the dry-run result; the "Apply" button needs a confirm dialog and sends `{ dryRun:false, confirm:"apply-repair" }`.
* An archived event (deleted with registrations) shows "Archived". Deleting never deletes registrations.
* Bracket for an archived event: `GET /api/tournaments/:eventId/admin` (the public one answers 404).

### 2.8 Reports and exports (new page, Owner/Manager)
* **Calls:** `GET /api/admin/reports/overview|bookings|revenue|payments|refunds|registrations|addons`, `GET /api/admin/exports/*.csv`. Contract: `admin-reports-exports-api.md`.
* Date range picker (max 366 days) and turf filter on top; cards for the overview, tables for the groups. Show `notes` as footnotes.
* **Download buttons:** call with `fetch` + the token, read the answer as a Blob and save it as the file name in `Content-Disposition`. While `X-Has-More` is `true`, offer "Download next part". Checkbox "Include full phone numbers" sets `contact=full` (it is logged).
* Banners: `consistency.ok === false` (red: "Totals do not match, ask a developer"), `truncated === true` ("Showing part of the data, narrow the dates").

### 2.9 Notifications bell (header, all roles)
* **Calls:** `GET /api/admin/notifications/count` every ~60 s, `GET /api/admin/notifications`, `POST /:id/read`, `POST /read-all`. Contract: `admin-activity-notifications-api.md` part B.
* Tapping an alert opens the screen for its `targets` (booking, registration/event, admin). Types: `refund_due`, `payment_claim`, `new_registration`, `waitlisted_team`, `sign_in_locked` (Owner), `ledger_mismatch`.
* States: badge hidden at 0; "You're all caught up".

### 2.10 Activity log (new page, Owner only)
* **Calls:** `GET /api/admin/activity`, `/summary`. Filters: date range, admin, action, outcome. Show admin e-mail and role, action, outcome chip (success / failed / denied), time, `detail`/`reason`. Never expect personal data in it.
* Summary card: refused attempts and failed sign-ins in the last day.

### 2.11 Dashboard (existing)
* `GET /api/dashboard/stats` and `/api/insights/summary` hide revenue and financial numbers for Staff (fields are removed, not zero). Render missing fields as hidden cards, not "0".
* "Revenue" is money actually recorded and still held on bookings that are not cancelled. It will differ from the cash-book figure on the reports page by design; label each clearly.

### 2.12 Live Matches (existing, check these)
* Roles: create, edit, score, finish: all roles. Delete: Owner/Manager.
* The scoring console sends a request for every ball (these are not written to the activity log individually).
* Public viewers get updates over the socket events `new-live-match`, `match:scoreUpdated`, `match:completed`; the website reconnects by itself. Nothing for the admin UI to change, but test "score a ball, undo it, end innings, complete" with a Staff account (allowed) and "delete" with Staff (must be hidden/403).

### 2.13 Other existing pages (no change needed, but role-aware)
* Add-ons catalogue (`/api/addons/all`): create/edit/delete Owner/Manager only; Staff view only.
* Coupons: view all; create/edit Owner/Manager; delete Owner/Manager.
* Turfs: manage/delete Owner/Manager. Venue-owner links (`/api/owners`): Owner/Manager (the links are credentials). Owner alerts: all roles.
* Community moderation, enquiries: all roles; deleting enquiries Owner/Manager.
* `GET /api/addons/bookings` still returns the same array; **Staff now get masked phone/e-mail** in it.

---

## 3. Missing UI functionality (summary for planning)

| # | Missing in the admin UI today | Backend ready | Priority |
|---|---|---|---|
| 1 | Role handling (hide/disable by role, handle 403 / `mustChangePassword`) | yes (P4 Step 1–2) | **Required before release** |
| 2 | **Record payment** / **refund** forms and ledger view on a booking | yes (P2) | **Required**: the old UI still shows `amountPaid` only; without forms admins cannot record money, so revenue stays 0 |
| 3 | "Not verified" (older bookings) chip and accept button | yes (P2) | **Required** |
| 4 | Payment history, totals, refunds-due, claims pages | yes (Step 5) | High |
| 5 | Add-on orders page (mark delivered / cancel / note) | yes (Step 5) | High |
| 6 | Players page with block/unblock and notes | yes (Step 3) | High |
| 7 | Admin team page (Owner) incl. temporary-password display | yes (Step 2) | High |
| 8 | Registrations page with waiting list, fee records, promote, repair | yes (Step 4) | High |
| 9 | Reports and CSV downloads | yes (Step 6) | Medium |
| 10 | Notifications bell | yes (Step 7) | Medium |
| 11 | Activity log page (Owner) | yes (Step 7) | Medium |
| 12 | Live Matches: role-aware delete button; keep scoring console as is | yes | Check |
| 13 | Booking list: payment status, "refund due" and cancel-by-role rules (Staff same-day only) | yes | **Required** |

**Not in the backend (no UI needed):** online payment, e-mail/SMS/push alerts, forgot-password by e-mail, players' own accounts or OTP. See `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md`.

---

## 4. Suggested order of work
1. Auth + role in state; 401/403/429 handling; password change screen. (1)
2. Booking money: record payment, refund, ledger view, status chips, cancel rules. (2, 3, 13)
3. Team page and Players page. (7, 6)
4. Registrations and Add-on orders. (8, 5)
5. Payments pages, Reports/exports. (4, 9)
6. Bell and Activity log. (10, 11)

Each step can be released on its own. The backend is deployed first (see `DEPLOYMENT_PLAN_AND_ROLLBACK.md`); none of the old screens break while the new ones are added.

## 5. Test accounts and checks for your side
* Use a **test database** and test admins (an Owner, a Manager, a Staff). Do not test against production data.
* Check each screen with all three roles: hidden items, 403 handling, masked phone numbers for Staff.
* Check the failure states by stopping the backend (network error toast) and by sending a bad filter (400 message).
* Money checks: record a payment, repeat the same click twice quickly (one entry only), try to refund more than was received (409 message shown), cancel a paid booking (shows "Refund due").
