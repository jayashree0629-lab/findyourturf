# Admin website: backend integration status

Scope: `admin/` only (Vite + React). Existing theme and layout are kept. No new npm packages, no new CSS.

## How each result was checked

- **Lint / build / unit test**: ran and passed (details below).
- **Browser, signed in as Owner and Staff (clicked by the project lead against the local test backend, made-up test accounts): DONE for the items listed in the next section. Manager: NOT clicked.**
- Rows marked "lint+build only" and not named in the next section are still untested in a browser.

## Automated results

| Check | Result |
|---|---|
| `npm run build` | passes (new pages are lazy-loaded chunks) |
| `node --test tests/usersApi.test.mjs` | 2 of 2 pass |
| `npm run lint` | 39 errors + 2 warnings, **identical to the baseline before my work** (same files, same counts). All new files are lint-clean. Pre-existing errors were not mass-fixed. |

## Pages

| Page / feature | Code | Tested |
|---|---|---|
| Role-aware menu (Owner/Manager/Staff), role label, Turfs/Settings hidden without permission | done | lint+build only |
| Temporary-password screen (`mustChangePassword`), also forced by a 403 `PASSWORD_CHANGE_REQUIRED` | done | lint+build only |
| 401 sign-out, 403, 429 ("try again in N minutes"), 5xx and network messages | done (`services/adminApi.js`) | lint+build only |
| Notification bell: count poll every 60 s, list, mark read, mark all read, jump to item | done | lint+build only |
| Payments: history, totals, refunds due, waiting claims, not verified, ledger check | done | lint+build only |
| Bookings: new payment chips, ledger, record payment, record refund, accept legacy, refund-due banner, "says paid (not checked)" chip, staff same-day cancel rule, staff cannot see Collected / pending money | done | lint+build only |
| Add-on orders: status tabs, filters, detail, mark delivered, cancel/bring back/note (Owner, Manager), money note | done | lint+build only |
| Players: search, blocked filter, profile, private notes, block/unblock with reason (masked contact for Staff) | done | lint+build only |
| Team (Owner): add admin with show-once temporary password, edit role, new password, unlock, switch off/on | done | lint+build only |
| Registrations: events with seats and waiting count, promote next, all teams with filters, detail, status change, fee record / refund / waiver, repair counters (dry run, then confirm `apply-repair`), archived events, restore | done | lint+build only |
| Reports: 7 reports, date range, turf, group-by, mismatch banner, truncated note, footnotes | done | lint+build only |
| CSV exports (5 files) via fetch + token + Blob, "next part" when more rows remain, full phone numbers option for Owner/Manager | done | lint+build only |
| Activity log (Owner): summary, filters, table | done | lint+build only |
| Dashboard overview: money tiles hidden for Staff (`financialsHidden`) | done | lint+build only |
| Events: Create/Edit/Delete hidden by permission; delete asks before archiving an event that has registrations | done | lint+build only |
| Live matches: delete button hidden without `liveMatches.delete` | done | lint+build only |

Money buttons are disabled while a request is in flight, and every payment, refund and fee post carries one `requestId` per opened form.

## Browser walkthrough (Owner and Staff)

| Check | Result |
|---|---|
| Owner sign-in; dashboard; menu with Payments, Add-on orders, Reports, Players, Registrations, Admin team, Activity log | works; theme and layout unchanged; **no console errors** |
| Owner: Payments history (totals, 163 payment / 106 refund lines), Refunds due list, Add-on orders, Reports, Players, Registrations, Admin team, Activity log pages open and show data | works |
| Owner: Bookings list, booking details with ledger; **record ₹900 on a ₹800 booking** | clear red message "That is more than the amount still to pay (₹800)" |
| Owner: record ₹300 partial payment | booking shows "Partially paid · ₹500 left", ledger line added, Paid ₹300 / Pending ₹500 |
| Owner: cancel that booking (confirmation dialog) | cancelled; the ₹300 appears under refunds due |
| Staff sign-in; menu | shorter (no Reports, Admin team, Activity log, Settings, Turfs); dashboard Revenue shows "–" ("Shown to owners and managers") |
| Staff: Bookings | no Collected card, no money totals, no Record payment button |
| Staff: Players | mobile numbers masked ("******8853"), message that contact details are hidden |
| Staff: Payments | only "My entries"; no totals (message: totals are for owners and managers) |
| Not clicked | Manager role, CSV downloads, Team create/edit, registration promote/repair, notification bell actions, record refund form |

## New files (all under `admin/src`)

`services/adminApi.js`, `services/adminSession.js`, `components/admin/{kit.jsx, helpers.js, navigation.js, BookingMoney.jsx, ExtraTabs.jsx, NotificationBell.jsx, ChangePasswordScreen.jsx}`, `pages/admin/{PaymentsPage, AddonOrdersPage, PlayersPage, TeamPage, RegistrationsPage, ReportsPage, ActivityPage}.jsx`.

## Existing teammate-owned files touched (small, additive)

- `src/App.jsx`: re-reads the stored admin on auth events; shows the change-password screen while `mustChangePassword` is set.
- `src/components/layout/Sidebar.jsx`: adds the new menu groups, filters items by permission, shows the role.
- `src/components/layout/TopNavbar.jsx`: the static bell becomes `NotificationBell`.
- `src/pages/AdminDashboard.jsx`: lists the new tabs and titles, listens for `admin-navigate`, hides event Create/Edit/Delete by permission, archive-confirm on delete of an event that has registrations.
- `src/pages/LiveMatches.jsx`: Delete button shown only with the `liveMatches.delete` permission.
- `src/pages/BookingsManagement.jsx`: payment chip from the new status, `BookingMoneyPanel` in the detail dialog, Staff cannot see money cards or cancel other days, opens a booking when navigated to from another page.
- `src/components/common/DashboardOverview.jsx`: shows "–" and hides money charts when financials are hidden.
- `src/services/api.js`: `deleteEvent` accepts `{archive:true}` (sends `?confirm=archive`).

## Remaining gaps

1. **Manager role and the items under "Not clicked" have not been run in a browser.**
2. Hiding Add-ons / Coupons manage buttons for Staff was not edited (the server already answers 403 for Staff).
3. Edit/Delete on turfs for Staff: the Turfs menu item is hidden, but I did not check other entry points.
4. The archive prompt on event delete matches the server contract (409 `EVENT_HAS_REGISTRATIONS`, then `?confirm=archive`) and the existing `request()` helper keeps the response body in `err.data`; checked by reading source only, not run.
5. Added dev launch entry `admin-release-5180` to `D:\findyourturf\.claude\launch.json` (port 5180, API `http://127.0.0.1:5014`). Dev server was stopped afterwards.
