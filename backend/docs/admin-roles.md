# Admin roles and permissions (P4 Step 1)

Enforced on the server for every admin route (`middleware/requirePermission.js`, table in `utils/adminPermissions.js`).
Hiding a button in the admin site is only a courtesy; the server refuses anyway with HTTP 403.
The admin site can read the signed-in admin's role from `POST /api/auth/login` (`admin.role`) or `GET /api/auth/me`.

* An account saved before roles existed has no role and counts as **owner**.
* A role value that is not owner / manager / staff counts as **staff** (fail closed).
* The role is read from the account on every request, so a change applies at once.
* Refusals: `403 { success:false, message, code }` where `code` is `FORBIDDEN` (the role lacks the permission) or `OUT_OF_SCOPE` (the role has it, with a limit it did not meet).
* Staff limits: cancel a booking only if its playing day is **today** (Coimbatore time); change a registration only by setting it to **Confirmed**.
* **Money totals are hidden from Staff** (`finance.view` = owner, manager). On `GET /api/insights/summary` and `GET /api/dashboard/stats` a Staff reply has the same fields, but revenue / booked value / discounts / sales-chart money / per-turf revenue / total still to collect (`pending.amount`) / `stats.totalRevenue` are `null`, and the reply has `financialsHidden: true`. Staff still see each booking's own payment status and history.
* This file is generated from the code; `tests/adminPermissions.test.js` fails if the table, the routes or this matrix drift apart.

## Permissions by role

| Permission | Owner | Manager | Staff |
|---|:--:|:--:|:--:|
| `team.view` | ✔ | – | – |
| `team.manage` | ✔ | – | – |
| `account.self` | ✔ | ✔ | ✔ |
| `dashboard.view` | ✔ | ✔ | ✔ |
| `activity.view` | ✔ | – | – |
| `notifications.view` | ✔ | ✔ | ✔ |
| `reports.view` | ✔ | ✔ | – |
| `exports.run` | ✔ | ✔ | – |
| `system.view` | ✔ | ✔ | – |
| `finance.view` | ✔ | ✔ | – |
| `bookings.view` | ✔ | ✔ | ✔ |
| `bookings.confirm` | ✔ | ✔ | ✔ |
| `bookings.cancel` | ✔ | ✔ | ✔ |
| `bookings.cancelAny` | ✔ | ✔ | – |
| `payments.view` | ✔ | ✔ | ✔ |
| `payments.record` | ✔ | ✔ | ✔ |
| `payments.refund` | ✔ | ✔ | – |
| `payments.acceptLegacy` | ✔ | ✔ | – |
| `turfs.manage` | ✔ | ✔ | – |
| `turfs.delete` | ✔ | ✔ | – |
| `owners.manage` | ✔ | ✔ | – |
| `ownerAlerts.manage` | ✔ | ✔ | ✔ |
| `addons.view` | ✔ | ✔ | ✔ |
| `addons.fulfil` | ✔ | ✔ | ✔ |
| `addons.manage` | ✔ | ✔ | – |
| `coupons.view` | ✔ | ✔ | ✔ |
| `coupons.manage` | ✔ | ✔ | – |
| `coupons.delete` | ✔ | ✔ | – |
| `events.manage` | ✔ | ✔ | – |
| `events.delete` | ✔ | ✔ | – |
| `tournaments.view` | ✔ | ✔ | ✔ |
| `tournaments.score` | ✔ | ✔ | ✔ |
| `tournaments.manage` | ✔ | ✔ | – |
| `registrations.view` | ✔ | ✔ | ✔ |
| `registrations.confirm` | ✔ | ✔ | ✔ |
| `registrations.edit` | ✔ | ✔ | – |
| `registrations.delete` | ✔ | ✔ | – |
| `registrations.fee` | ✔ | ✔ | ✔ |
| `registrations.feeAdjust` | ✔ | ✔ | – |
| `registrations.repair` | ✔ | ✔ | – |
| `liveMatches.run` | ✔ | ✔ | ✔ |
| `liveMatches.delete` | ✔ | ✔ | – |
| `community.moderate` | ✔ | ✔ | ✔ |
| `players.view` | ✔ | ✔ | ✔ |
| `players.contact` | ✔ | ✔ | – |
| `players.notes` | ✔ | ✔ | – |
| `players.block` | ✔ | ✔ | – |
| `players.manage` | ✔ | ✔ | – |
| `enquiries.view` | ✔ | ✔ | ✔ |
| `enquiries.manage` | ✔ | ✔ | ✔ |
| `enquiries.idProof` | ✔ | ✔ | ✔ |
| `enquiries.delete` | ✔ | ✔ | – |

## Every admin route and the permission it needs

| Route | Permission | Owner | Manager | Staff |
|---|---|:--:|:--:|:--:|
| `GET /api/addons/all` | `addons.view` | ✔ | ✔ | ✔ |
| `GET /api/addons/bookings` | `addons.view` | ✔ | ✔ | ✔ |
| `POST /api/addons` | `addons.manage` | ✔ | ✔ | – |
| `PUT /api/addons/:id` | `addons.manage` | ✔ | ✔ | – |
| `DELETE /api/addons/:id` | `addons.manage` | ✔ | ✔ | – |
| `GET /api/admin/players` | `players.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/players/:id` | `players.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/players/:id/notes` | `players.notes` | ✔ | ✔ | – |
| `POST /api/admin/players/:id/block` | `players.block` | ✔ | ✔ | – |
| `POST /api/admin/players/:id/unblock` | `players.block` | ✔ | ✔ | – |
| `GET /api/admin/registrations` | `registrations.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/registrations/summary` | `registrations.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/registrations/repair-counters` | `registrations.repair` | ✔ | ✔ | – |
| `POST /api/admin/registrations/events/:eventId/promote-next` | `registrations.edit` | ✔ | ✔ | – |
| `GET /api/admin/registrations/:id` | `registrations.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/registrations/:id/fees` | `registrations.fee` | ✔ | ✔ | ✔ |
| `POST /api/admin/registrations/:id/fee-refunds` | `registrations.feeAdjust` | ✔ | ✔ | – |
| `POST /api/admin/registrations/:id/fee-waiver` | `registrations.feeAdjust` | ✔ | ✔ | – |
| `GET /api/admin/payments` | `payments.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/payments/totals` | `finance.view` | ✔ | ✔ | – |
| `GET /api/admin/payments/refunds-due` | `payments.refund` | ✔ | ✔ | – |
| `GET /api/admin/payments/claims` | `payments.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/payments/unverified` | `payments.acceptLegacy` | ✔ | ✔ | – |
| `GET /api/admin/payments/reconcile` | `finance.view` | ✔ | ✔ | – |
| `GET /api/admin/addon-orders` | `addons.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/addon-orders/:id` | `addons.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/addon-orders/:id/complete` | `addons.fulfil` | ✔ | ✔ | ✔ |
| `POST /api/admin/addon-orders/:id/cancel` | `addons.manage` | ✔ | ✔ | – |
| `POST /api/admin/addon-orders/:id/reinstate` | `addons.manage` | ✔ | ✔ | – |
| `POST /api/admin/addon-orders/:id/note` | `addons.manage` | ✔ | ✔ | – |
| `GET /api/admin/reports/overview` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/bookings` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/revenue` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/payments` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/refunds` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/registrations` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/reports/addons` | `reports.view` | ✔ | ✔ | – |
| `GET /api/admin/exports/bookings.csv` | `exports.run` | ✔ | ✔ | – |
| `GET /api/admin/exports/payments.csv` | `exports.run` | ✔ | ✔ | – |
| `GET /api/admin/exports/refunds.csv` | `exports.run` | ✔ | ✔ | – |
| `GET /api/admin/exports/registrations.csv` | `exports.run` | ✔ | ✔ | – |
| `GET /api/admin/exports/addon-orders.csv` | `exports.run` | ✔ | ✔ | – |
| `GET /api/admin/activity` | `activity.view` | ✔ | – | – |
| `GET /api/admin/activity/summary` | `activity.view` | ✔ | – | – |
| `GET /api/admin/notifications` | `notifications.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/notifications/count` | `notifications.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/notifications/read-all` | `notifications.view` | ✔ | ✔ | ✔ |
| `POST /api/admin/notifications/:id/read` | `notifications.view` | ✔ | ✔ | ✔ |
| `GET /api/admin/me` | `account.self` | ✔ | ✔ | ✔ |
| `POST /api/admin/me/sign-out-everywhere` | `account.self` | ✔ | ✔ | ✔ |
| `GET /api/admin/team` | `team.view` | ✔ | – | – |
| `POST /api/admin/team` | `team.manage` | ✔ | – | – |
| `PUT /api/admin/team/:id` | `team.manage` | ✔ | – | – |
| `POST /api/admin/team/:id/deactivate` | `team.manage` | ✔ | – | – |
| `POST /api/admin/team/:id/activate` | `team.manage` | ✔ | – | – |
| `POST /api/admin/team/:id/reset-password` | `team.manage` | ✔ | – | – |
| `POST /api/admin/team/:id/unlock` | `team.manage` | ✔ | – | – |
| `GET /api/auth/me` | `account.self` | ✔ | ✔ | ✔ |
| `POST /api/auth/change-password` | `account.self` | ✔ | ✔ | ✔ |
| `GET /api/bookings` | `bookings.view` | ✔ | ✔ | ✔ |
| `POST /api/bookings/:id/payments` | `payments.record` | ✔ | ✔ | ✔ |
| `POST /api/bookings/:id/refunds` | `payments.refund` | ✔ | ✔ | – |
| `GET /api/bookings/:id/payments` | `payments.view` | ✔ | ✔ | ✔ |
| `POST /api/bookings/:id/payments/accept-legacy` | `payments.acceptLegacy` | ✔ | ✔ | – |
| `PUT /api/bookings/:id/split/:phone/paid` | `payments.record` | ✔ | ✔ | ✔ |
| `GET /api/bookings/safety-status` | `system.view` | ✔ | ✔ | – |
| `GET /api/bookings/:id` | `bookings.view` | ✔ | ✔ | ✔ |
| `PUT /api/bookings/:id/cancel` | `bookings.cancel` | ✔ | ✔ | ✔ |
| `PUT /api/bookings/:id/confirm` | `bookings.confirm` | ✔ | ✔ | ✔ |
| `GET /api/chat/admin-messages` | `community.moderate` | ✔ | ✔ | ✔ |
| `DELETE /api/chat/admin-messages/:id` | `community.moderate` | ✔ | ✔ | ✔ |
| `GET /api/community/admin-posts` | `community.moderate` | ✔ | ✔ | ✔ |
| `POST /api/community/admin-posts` | `community.moderate` | ✔ | ✔ | ✔ |
| `PUT /api/community/admin-posts/:id` | `community.moderate` | ✔ | ✔ | ✔ |
| `DELETE /api/community/admin-posts/:id` | `community.moderate` | ✔ | ✔ | ✔ |
| `GET /api/coupons` | `coupons.view` | ✔ | ✔ | ✔ |
| `POST /api/coupons` | `coupons.manage` | ✔ | ✔ | – |
| `PUT /api/coupons/:id` | `coupons.manage` | ✔ | ✔ | – |
| `DELETE /api/coupons/:id` | `coupons.delete` | ✔ | ✔ | – |
| `GET /api/dashboard/stats` | `dashboard.view` | ✔ | ✔ | ✔ |
| `POST /api/events` | `events.manage` | ✔ | ✔ | – |
| `PUT /api/events/:id` | `events.manage` | ✔ | ✔ | – |
| `DELETE /api/events/:id` | `events.delete` | ✔ | ✔ | – |
| `POST /api/events/:id/restore` | `events.delete` | ✔ | ✔ | – |
| `GET /api/insights/summary` | `dashboard.view` | ✔ | ✔ | ✔ |
| `POST /api/live-matches` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `GET /api/live-matches/admin` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `GET /api/live-matches/admin/:id` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `POST /api/live-matches/:id/state` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `POST /api/live-matches/:id/score` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `POST /api/live-matches/:id/undo` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `POST /api/live-matches/:id/end-innings` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `POST /api/live-matches/:id/complete` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `PUT /api/live-matches/:id` | `liveMatches.run` | ✔ | ✔ | ✔ |
| `DELETE /api/live-matches/:id` | `liveMatches.delete` | ✔ | ✔ | – |
| `GET /api/owners` | `owners.manage` | ✔ | ✔ | – |
| `PUT /api/owners/turf/:turfId` | `owners.manage` | ✔ | ✔ | – |
| `POST /api/owners/turf/:turfId/regenerate-link` | `owners.manage` | ✔ | ✔ | – |
| `DELETE /api/owners/turf/:turfId` | `owners.manage` | ✔ | ✔ | – |
| `GET /api/owners/notifications` | `ownerAlerts.manage` | ✔ | ✔ | ✔ |
| `PUT /api/owners/notifications/:id/sent` | `ownerAlerts.manage` | ✔ | ✔ | ✔ |
| `POST /api/owners/notifications/mark-all-sent` | `ownerAlerts.manage` | ✔ | ✔ | ✔ |
| `GET /api/players/admin/all` | `community.moderate` | ✔ | ✔ | ✔ |
| `PUT /api/players/admin/:id/status` | `community.moderate` | ✔ | ✔ | ✔ |
| `GET /api/registrations` | `registrations.view` | ✔ | ✔ | ✔ |
| `GET /api/registrations/event/:eventId` | `registrations.view` | ✔ | ✔ | ✔ |
| `GET /api/registrations/:id` | `registrations.view` | ✔ | ✔ | ✔ |
| `PUT /api/registrations/:id` | `registrations.confirm` | ✔ | ✔ | ✔ |
| `DELETE /api/registrations/:id` | `registrations.delete` | ✔ | ✔ | – |
| `GET /api/tournaments/:eventId/admin` | `tournaments.view` | ✔ | ✔ | ✔ |
| `POST /api/tournaments/:eventId` | `tournaments.manage` | ✔ | ✔ | – |
| `PUT /api/tournaments/:eventId/team` | `tournaments.manage` | ✔ | ✔ | – |
| `DELETE /api/tournaments/:eventId/team/:teamName` | `tournaments.manage` | ✔ | ✔ | – |
| `POST /api/tournaments/:eventId/match` | `tournaments.manage` | ✔ | ✔ | – |
| `PUT /api/tournaments/:eventId/match/:matchId/score` | `tournaments.score` | ✔ | ✔ | ✔ |
| `PUT /api/tournaments/:eventId/match/:matchId/winner` | `tournaments.score` | ✔ | ✔ | ✔ |
| `PUT /api/tournaments/:eventId/match/:matchId` | `tournaments.manage` | ✔ | ✔ | – |
| `DELETE /api/tournaments/:eventId/match/:matchId` | `tournaments.manage` | ✔ | ✔ | – |
| `POST /api/turfs` | `turfs.manage` | ✔ | ✔ | – |
| `PUT /api/turfs/:id` | `turfs.manage` | ✔ | ✔ | – |
| `DELETE /api/turfs/:id` | `turfs.delete` | ✔ | ✔ | – |
| `POST /api/users` | `players.manage` | ✔ | ✔ | – |
| `GET /api/users` | `players.view` | ✔ | ✔ | ✔ |
| `GET /api/users/:id` | `players.view` | ✔ | ✔ | ✔ |
| `GET /api/visitors` | `players.view` | ✔ | ✔ | ✔ |
| `GET /api/zones/enquiries` | `enquiries.view` | ✔ | ✔ | ✔ |
| `GET /api/zones/enquiries/:id/id-proof` | `enquiries.idProof` | ✔ | ✔ | ✔ |
| `PUT /api/zones/enquiries/:id` | `enquiries.manage` | ✔ | ✔ | ✔ |
| `POST /api/zones/enquiries/:id/approve` | `enquiries.manage` | ✔ | ✔ | ✔ |
| `DELETE /api/zones/enquiries/:id` | `enquiries.delete` | ✔ | ✔ | – |

Routes that are not listed above are public (players, venue owners, the website) and unchanged.
