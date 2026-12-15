# FindYourTurf backend: API handoff (release candidate)

For: the teammate who owns the admin site, the player-site owner, and whoever deploys.
Branch: `p0-security-prep` (local only, not pushed). Everything below is already built and tested in `backend/`.

This is the **index**. The detailed request/response contracts live next to the code in `backend/docs/`. Read them in this order:

| File | What it covers |
|---|---|
| `backend/docs/admin-roles.md` | The three roles and the permission needed by **every** admin route (generated from the code, always current) |
| `backend/docs/payments.md` | The money rules: ledger, payments, refunds, split-payment claims, older (legacy) bookings |
| `backend/docs/admin-team-api.md` | Sign-in, temporary password, my account, team management |
| `backend/docs/admin-players-api.md` | Player search, profile, notes, block / unblock |
| `backend/docs/admin-registrations-api.md` | Tournament seats, waiting list, duplicates, entry-fee records, counter repair |
| `backend/docs/admin-payments-addons-api.md` | Payment history/totals/refunds due/claims/reconcile and add-on orders |
| `backend/docs/admin-reports-exports-api.md` | Reports and CSV downloads |
| `backend/docs/admin-activity-notifications-api.md` | Activity log, in-app alerts, sign-in lock-outs that survive restarts |
| `backend/docs/booking-index.md` | The unique-slot index that makes double booking impossible |
| `docs/release/ADMIN_UI_INTEGRATION_GUIDE.md` | Screen-by-screen guide for the admin site |

## 1. Authentication and roles (summary)

* `POST /api/auth/login { email, password }` → `{ token, admin:{ id, name, email, role, mustChangePassword } }`. Token = JWT valid one day, sent as `Authorization: Bearer …`. The server re-reads the admin on **every** request, so a switched-off admin or a changed role takes effect immediately.
* Roles: **owner** (everything), **manager** (everything except the team page, the activity log and a few owner-only repairs), **staff** (front desk: view, record payments, mark add-ons delivered, score matches, cancel *today's* bookings; no refunds, no revenue, masked contact details, no delete). An older account with no role counts as **owner** so nothing breaks.
* Errors always look like `{ success:false, message, code? }`. Codes: `FORBIDDEN`, `OUT_OF_SCOPE`, `PASSWORD_CHANGE_REQUIRED`, `TEMP_PASSWORD_EXPIRED`, `LAST_OWNER`, `INVALID_QUERY`, `INVALID_REASON`, `OVERPAYMENT`, `ALREADY_PAID`, `OVER_REFUND`, `BOOKING_CANCELLED`, `NOT_FOUND`, `DUPLICATE_REGISTRATION`, `PLAYER_BLOCKED`, `TOO_EARLY`, `CHANGED` and a few more described in each contract. 401 = sign in again, 429 = too many tries (`Retry-After`).
* The server never returns stack traces, database messages, passwords, tokens or secrets.

## 2. Public (player and mobile) API: what is open and what it is protected by

The player website and the mobile app call only the routes in section 4 (public list). Protections:
* **Booking keys.** A browser-made 64-character key is sent as `X-Booking-Key` when booking. Only a hash is stored. "My bookings" and "cancel my booking" need the key **plus** the phone number. Bookings from before keys existed stay reachable by phone number alone until `BOOKING_LEGACY_PHONE_ACCESS=false` is set (a decision for the owner, not yet taken).
* **No double booking.** A unique slot index plus a start-up check (the server refuses to take bookings if the index is missing). Five simultaneous requests for one slot give exactly one booking (tested against the real test database).
* **Blocked players** (`403 PLAYER_BLOCKED`) cannot make new bookings, posts, comments, chat messages, player requests or tournament registrations. Existing bookings stay valid.
* **Tournament registration**: a full event puts the next team on the **waiting list** (`201` with `waitlisted:true`); the same team name twice is `409 DUPLICATE_REGISTRATION`.
* **Split payments**: a teammate's "I have paid" is only a **claim**; only an admin can record money.
* **CORS**: in production only the sites listed in `CLIENT_ORIGINS` can call the API from a browser.

## 3. Permission table, every admin route

Y = allowed, - = refused (403). Generated from the running code (`tests/adminPermissions.test.js` freezes this list: adding an admin route without a permission fails the test).

#### /api/addons

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/addons/all` | `addons.view` | Y | Y | Y |
| `GET /api/addons/bookings` | `addons.view` | Y | Y | Y |
| `POST /api/addons` | `addons.manage` | Y | Y | - |
| `PUT /api/addons/:id` | `addons.manage` | Y | Y | - |
| `DELETE /api/addons/:id` | `addons.manage` | Y | Y | - |

#### /api/admin/activity

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/activity` | `activity.view` | Y | - | - |
| `GET /api/admin/activity/summary` | `activity.view` | Y | - | - |

#### /api/admin/addon-orders

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/addon-orders` | `addons.view` | Y | Y | Y |
| `GET /api/admin/addon-orders/:id` | `addons.view` | Y | Y | Y |
| `POST /api/admin/addon-orders/:id/complete` | `addons.fulfil` | Y | Y | Y |
| `POST /api/admin/addon-orders/:id/cancel` | `addons.manage` | Y | Y | - |
| `POST /api/admin/addon-orders/:id/reinstate` | `addons.manage` | Y | Y | - |
| `POST /api/admin/addon-orders/:id/note` | `addons.manage` | Y | Y | - |

#### /api/admin/exports

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/exports/bookings.csv` | `exports.run` | Y | Y | - |
| `GET /api/admin/exports/payments.csv` | `exports.run` | Y | Y | - |
| `GET /api/admin/exports/refunds.csv` | `exports.run` | Y | Y | - |
| `GET /api/admin/exports/registrations.csv` | `exports.run` | Y | Y | - |
| `GET /api/admin/exports/addon-orders.csv` | `exports.run` | Y | Y | - |

#### /api/admin/me

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/me` | `account.self` | Y | Y | Y |
| `POST /api/admin/me/sign-out-everywhere` | `account.self` | Y | Y | Y |

#### /api/admin/notifications

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/notifications` | `notifications.view` | Y | Y | Y |
| `GET /api/admin/notifications/count` | `notifications.view` | Y | Y | Y |
| `POST /api/admin/notifications/read-all` | `notifications.view` | Y | Y | Y |
| `POST /api/admin/notifications/:id/read` | `notifications.view` | Y | Y | Y |

#### /api/admin/payments

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/payments` | `payments.view` | Y | Y | Y |
| `GET /api/admin/payments/totals` | `finance.view` | Y | Y | - |
| `GET /api/admin/payments/refunds-due` | `payments.refund` | Y | Y | - |
| `GET /api/admin/payments/claims` | `payments.view` | Y | Y | Y |
| `GET /api/admin/payments/unverified` | `payments.acceptLegacy` | Y | Y | - |
| `GET /api/admin/payments/reconcile` | `finance.view` | Y | Y | - |

#### /api/admin/players

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/players` | `players.view` | Y | Y | Y |
| `GET /api/admin/players/:id` | `players.view` | Y | Y | Y |
| `POST /api/admin/players/:id/notes` | `players.notes` | Y | Y | - |
| `POST /api/admin/players/:id/block` | `players.block` | Y | Y | - |
| `POST /api/admin/players/:id/unblock` | `players.block` | Y | Y | - |

#### /api/admin/registrations

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/registrations` | `registrations.view` | Y | Y | Y |
| `GET /api/admin/registrations/summary` | `registrations.view` | Y | Y | Y |
| `POST /api/admin/registrations/repair-counters` | `registrations.repair` | Y | Y | - |
| `POST /api/admin/registrations/events/:eventId/promote-next` | `registrations.edit` | Y | Y | - |
| `GET /api/admin/registrations/:id` | `registrations.view` | Y | Y | Y |
| `POST /api/admin/registrations/:id/fees` | `registrations.fee` | Y | Y | Y |
| `POST /api/admin/registrations/:id/fee-refunds` | `registrations.feeAdjust` | Y | Y | - |
| `POST /api/admin/registrations/:id/fee-waiver` | `registrations.feeAdjust` | Y | Y | - |

#### /api/admin/reports

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/reports/overview` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/bookings` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/revenue` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/payments` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/refunds` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/registrations` | `reports.view` | Y | Y | - |
| `GET /api/admin/reports/addons` | `reports.view` | Y | Y | - |

#### /api/admin/team

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/admin/team` | `team.view` | Y | - | - |
| `POST /api/admin/team` | `team.manage` | Y | - | - |
| `PUT /api/admin/team/:id` | `team.manage` | Y | - | - |
| `POST /api/admin/team/:id/deactivate` | `team.manage` | Y | - | - |
| `POST /api/admin/team/:id/activate` | `team.manage` | Y | - | - |
| `POST /api/admin/team/:id/reset-password` | `team.manage` | Y | - | - |
| `POST /api/admin/team/:id/unlock` | `team.manage` | Y | - | - |

#### /api/auth

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/auth/me` | `account.self` | Y | Y | Y |
| `POST /api/auth/change-password` | `account.self` | Y | Y | Y |

#### /api/bookings

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/bookings` | `bookings.view` | Y | Y | Y |
| `POST /api/bookings/:id/payments` | `payments.record` | Y | Y | Y |
| `POST /api/bookings/:id/refunds` | `payments.refund` | Y | Y | - |
| `GET /api/bookings/:id/payments` | `payments.view` | Y | Y | Y |
| `POST /api/bookings/:id/payments/accept-legacy` | `payments.acceptLegacy` | Y | Y | - |
| `PUT /api/bookings/:id/split/:phone/paid` | `payments.record` | Y | Y | Y |
| `GET /api/bookings/safety-status` | `system.view` | Y | Y | - |
| `GET /api/bookings/:id` | `bookings.view` | Y | Y | Y |
| `PUT /api/bookings/:id/cancel` | `bookings.cancel` | Y | Y | Y |
| `PUT /api/bookings/:id/confirm` | `bookings.confirm` | Y | Y | Y |

#### /api/chat

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/chat/admin-messages` | `community.moderate` | Y | Y | Y |
| `DELETE /api/chat/admin-messages/:id` | `community.moderate` | Y | Y | Y |

#### /api/community

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/community/admin-posts` | `community.moderate` | Y | Y | Y |
| `POST /api/community/admin-posts` | `community.moderate` | Y | Y | Y |
| `PUT /api/community/admin-posts/:id` | `community.moderate` | Y | Y | Y |
| `DELETE /api/community/admin-posts/:id` | `community.moderate` | Y | Y | Y |

#### /api/coupons

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/coupons` | `coupons.view` | Y | Y | Y |
| `POST /api/coupons` | `coupons.manage` | Y | Y | - |
| `PUT /api/coupons/:id` | `coupons.manage` | Y | Y | - |
| `DELETE /api/coupons/:id` | `coupons.delete` | Y | Y | - |

#### /api/dashboard

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/dashboard/stats` | `dashboard.view` | Y | Y | Y |

#### /api/events

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `POST /api/events` | `events.manage` | Y | Y | - |
| `PUT /api/events/:id` | `events.manage` | Y | Y | - |
| `DELETE /api/events/:id` | `events.delete` | Y | Y | - |
| `POST /api/events/:id/restore` | `events.delete` | Y | Y | - |

#### /api/insights

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/insights/summary` | `dashboard.view` | Y | Y | Y |

#### /api/live-matches

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `POST /api/live-matches` | `liveMatches.run` | Y | Y | Y |
| `GET /api/live-matches/admin` | `liveMatches.run` | Y | Y | Y |
| `GET /api/live-matches/admin/:id` | `liveMatches.run` | Y | Y | Y |
| `POST /api/live-matches/:id/state` | `liveMatches.run` | Y | Y | Y |
| `POST /api/live-matches/:id/score` | `liveMatches.run` | Y | Y | Y |
| `POST /api/live-matches/:id/undo` | `liveMatches.run` | Y | Y | Y |
| `POST /api/live-matches/:id/end-innings` | `liveMatches.run` | Y | Y | Y |
| `POST /api/live-matches/:id/complete` | `liveMatches.run` | Y | Y | Y |
| `PUT /api/live-matches/:id` | `liveMatches.run` | Y | Y | Y |
| `DELETE /api/live-matches/:id` | `liveMatches.delete` | Y | Y | - |

#### /api/owners

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/owners` | `owners.manage` | Y | Y | - |
| `PUT /api/owners/turf/:turfId` | `owners.manage` | Y | Y | - |
| `POST /api/owners/turf/:turfId/regenerate-link` | `owners.manage` | Y | Y | - |
| `DELETE /api/owners/turf/:turfId` | `owners.manage` | Y | Y | - |
| `GET /api/owners/notifications` | `ownerAlerts.manage` | Y | Y | Y |
| `PUT /api/owners/notifications/:id/sent` | `ownerAlerts.manage` | Y | Y | Y |
| `POST /api/owners/notifications/mark-all-sent` | `ownerAlerts.manage` | Y | Y | Y |

#### /api/players

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/players/admin/all` | `community.moderate` | Y | Y | Y |
| `PUT /api/players/admin/:id/status` | `community.moderate` | Y | Y | Y |

#### /api/registrations

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/registrations` | `registrations.view` | Y | Y | Y |
| `GET /api/registrations/event/:eventId` | `registrations.view` | Y | Y | Y |
| `GET /api/registrations/:id` | `registrations.view` | Y | Y | Y |
| `PUT /api/registrations/:id` | `registrations.confirm` | Y | Y | Y |
| `DELETE /api/registrations/:id` | `registrations.delete` | Y | Y | - |

#### /api/tournaments

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/tournaments/:eventId/admin` | `tournaments.view` | Y | Y | Y |
| `POST /api/tournaments/:eventId` | `tournaments.manage` | Y | Y | - |
| `PUT /api/tournaments/:eventId/team` | `tournaments.manage` | Y | Y | - |
| `DELETE /api/tournaments/:eventId/team/:teamName` | `tournaments.manage` | Y | Y | - |
| `POST /api/tournaments/:eventId/match` | `tournaments.manage` | Y | Y | - |
| `PUT /api/tournaments/:eventId/match/:matchId/score` | `tournaments.score` | Y | Y | Y |
| `PUT /api/tournaments/:eventId/match/:matchId/winner` | `tournaments.score` | Y | Y | Y |
| `PUT /api/tournaments/:eventId/match/:matchId` | `tournaments.manage` | Y | Y | - |
| `DELETE /api/tournaments/:eventId/match/:matchId` | `tournaments.manage` | Y | Y | - |

#### /api/turfs

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `POST /api/turfs` | `turfs.manage` | Y | Y | - |
| `PUT /api/turfs/:id` | `turfs.manage` | Y | Y | - |
| `DELETE /api/turfs/:id` | `turfs.delete` | Y | Y | - |

#### /api/users

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `POST /api/users` | `players.manage` | Y | Y | - |
| `GET /api/users` | `players.view` | Y | Y | Y |
| `GET /api/users/:id` | `players.view` | Y | Y | Y |

#### /api/visitors

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/visitors` | `players.view` | Y | Y | Y |

#### /api/zones

| Route | Permission | Owner | Manager | Staff |
|---|---|---|---|---|
| `GET /api/zones/enquiries` | `enquiries.view` | Y | Y | Y |
| `GET /api/zones/enquiries/:id/id-proof` | `enquiries.idProof` | Y | Y | Y |
| `PUT /api/zones/enquiries/:id` | `enquiries.manage` | Y | Y | Y |
| `POST /api/zones/enquiries/:id/approve` | `enquiries.manage` | Y | Y | Y |
| `DELETE /api/zones/enquiries/:id` | `enquiries.delete` | Y | Y | - |

## 4. Public routes (no sign-in)

These are open to the player site and the mobile app. Several have their own protections (booking key, phone-number match, rate limit, blocked-player check); the contracts for the ones the site uses are summarised in `PLAYER_SITE_REGRESSION_CHECKLIST.md`.

| Public route |
|---|
| `GET /api/addons` |
| `GET /api/addons/availability` |
| `GET /api/addons/availability-batch` |
| `POST /api/auth/login` |
| `GET /api/bookings/booked-slots` |
| `GET /api/bookings/availability` |
| `POST /api/bookings/quote` |
| `GET /api/bookings/mine` |
| `POST /api/bookings` |
| `POST /api/bookings/:id/split-payments` |
| `PUT /api/bookings/:id/cancel-mine` |
| `GET /api/chat/rooms` |
| `GET /api/chat/me` |
| `GET /api/chat/:room/messages` |
| `POST /api/chat/:room/messages` |
| `GET /api/community/posts` |
| `POST /api/community/posts` |
| `POST /api/community/posts/:id/like` |
| `POST /api/community/posts/:id/comments` |
| `POST /api/community/posts/:id/delete` |
| `POST /api/coupons/validate` |
| `GET /api/coupons/mine` |
| `GET /api/rewards/summary` |
| `POST /api/rewards/redeem` |
| `GET /api/events` |
| `GET /api/events/:id` |
| `GET /api/live-matches/live` |
| `GET /api/live-matches/upcoming` |
| `GET /api/live-matches/results` |
| `GET /api/live-matches/:id` |
| `GET /api/owner-portal/:token` |
| `GET /api/players` |
| `POST /api/players` |
| `POST /api/players/:id/join` |
| `POST /api/players/:id/leave` |
| `GET /api/players/:id/contacts` |
| `POST /api/players/:id/close` |
| `POST /api/registrations` |
| `GET /api/tournaments/:eventId` |
| `GET /api/turfs/:id/weather` |
| `GET /api/turfs` |
| `GET /api/turfs/:id` |
| `GET /api/visitors/config` |
| `POST /api/visitors/google` |
| `POST /api/visitors/login` |
| `POST /api/visitors/register` |
| `POST /api/zones/enquiries` |
| `GET /api/zones/enquiries/mine` |

## 5. Behaviour changes in older routes (for both front-ends)

| Route | Change | Who must care |
|---|---|---|
| `POST /api/bookings` | needs a valid date/time/phone; answers 409 for a taken slot; `X-Booking-Key` stored as a hash; blocked players get 403 | player site, mobile |
| `GET /api/bookings/mine`, `PUT /:id/cancel-mine` | need the booking key (older bookings: phone only) | player site |
| `GET /api/bookings` (admin) | each booking has a `payment` summary from the ledger; Staff get masked contacts and no money totals | admin UI |
| `PUT /api/bookings/:id/cancel` | Staff: same-day only; refund-due is raised as an alert when money is held | admin UI |
| `POST /api/bookings/:id/split-payments` | records a **claim**, not money | player site, admin UI |
| `POST /api/registrations` | seats, waiting list (201 `waitlisted:true`), duplicate 409, blocked 403 | player site (if used), admin UI |
| `/api/dashboard/stats`, `/api/insights/summary` | revenue = money recorded and still held; hidden for Staff | admin UI |
| `/api/admin/*` | all guarded by a permission; 403 `FORBIDDEN` for a role that lacks it | admin UI |
| Sign-in (`/api/auth/login`) | per-account lock after repeated wrong passwords (saved in database), `mustChangePassword` flag | admin UI |
| Socket events | unchanged: `new-live-match`, `match:scoreUpdated`, `match:completed`, booking and chat events | admin UI, site |

## 6. How the contract is protected
* `backend/tests/adminPermissions.test.js` freezes the list of guarded and public routes: a new route without a permission, or a route that quietly became public, fails the test.
* 458 automated tests run with `npm test` in `backend/` (no database needed).
* Integration scripts in `backend/tests/integration/` replay each area against a **test** database (see `FINAL_RELEASE_READINESS_REPORT.md` for the latest results).
