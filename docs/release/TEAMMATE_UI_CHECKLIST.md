# Admin UI integration checklist (tick as you go)

Details for every item are in `ADMIN_UI_INTEGRATION_GUIDE.md`. Do not change styling or layout rules: reuse the existing components (Modal, Badge, StatCard, EmptyState, Skeleton, PageBanner) and the green / light theme. Use a **test** backend and test admins only.

## Foundation
- [ ] Keep `role` from the sign-in answer; hide menu items the role cannot use (Team, Activity: Owner only; Reports, Payments totals: Owner/Manager).
- [ ] Handle 401 (sign in again), 403 `FORBIDDEN` / `OUT_OF_SCOPE` (show message), 403 `PASSWORD_CHANGE_REQUIRED` (go to change-password), 429 (show wait), 5xx (friendly text).
- [ ] "Choose a new password" screen (`POST /api/auth/change-password`), shown when `mustChangePassword`.
- [ ] Every list has Loading (Skeleton), Empty (EmptyState with the filter named), Error (message + retry).
- [ ] Money buttons are disabled while the request runs; a `requestId` is sent with payments/refunds/fees.

## Bookings
- [ ] Payment status chip from `payment.paymentStatus` (incl. Unverified, Refund due).
- [ ] Record payment form (amount, method, reference, note, payer) with `OVERPAYMENT` / `ALREADY_PAID` / `BOOKING_CANCELLED` messages.
- [ ] Refund form (Owner/Manager only) with `OVER_REFUND` message; "Refund due" shown on cancelled bookings.
- [ ] Payment ledger list on the booking (`GET /:id/payments`).
- [ ] "Accept ₹x as received" for unverified older bookings (Owner/Manager).
- [ ] Split bookings: show "claimed" separately from "paid".
- [ ] Cancel: Staff can cancel only today's bookings (handle `OUT_OF_SCOPE`).
- [ ] Staff see masked phone/e-mail; no revenue figures anywhere for Staff.

## New pages
- [ ] Payments (history, totals, refunds due, waiting claims, not verified, reconcile banner).
- [ ] Add-on orders (statuses, mark delivered, cancel, reinstate, note; link to refund form).
- [ ] Players (search, profile, notes, block/unblock with reason and confirm text).
- [ ] Team (list, add with one-time temporary password, change role/name, switch off/on, reset password, unlock).
- [ ] Registrations (list/filters/summary, waiting list, promote next, fee records, repair counters dry-run then confirm).
- [ ] Reports (date range ≤ 366 days, turf filter, tables, `truncated` and `consistency` banners) and CSV download buttons (fetch with token → file; "next part" while `X-Has-More`).
- [ ] Notification bell (count poll ~60 s, list, mark read / read all, open the related screen).
- [ ] Activity log (Owner only: filters, outcome chips, summary).

## Existing pages to re-check with all three roles
- [ ] Dashboard: missing money fields for Staff are hidden, not shown as 0.
- [ ] Live Matches: Staff can score and finish; delete hidden for Staff (Owner/Manager only).
- [ ] Add-ons, Coupons, Turfs, Owner links: create/edit/delete buttons hidden for Staff.
- [ ] Tournament page: archived events' brackets via the admin bracket route.

## Done when
- [ ] Each page works for Owner, Manager and Staff as described; refused actions show the server's message.
- [ ] Nothing was tested against production data.
