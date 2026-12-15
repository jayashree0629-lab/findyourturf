# Activity log, notifications and sign-in security: API contract (P4 Step 7)

For the admin-site developer. Sign in as usual (`Authorization: Bearer <admin token>`). Errors: `{ success:false, message, code? }`; refusal = **403** `FORBIDDEN`; bad search = **400** `INVALID_QUERY`; not signed in = **401**. Roles: Owner / Manager / Staff (an old account without a role counts as Owner). Table: `admin-roles.md`.

| Route | Who | Purpose |
|---|---|---|
| `GET /api/admin/activity` | **Owner** | the activity log, newest first, paged, filtered |
| `GET /api/admin/activity/summary` | **Owner** | counts for the last hours, who was refused what |
| `GET /api/admin/notifications` | all roles | my in-app alerts (only those meant for my role) |
| `GET /api/admin/notifications/count` | all roles | my unread count (poll every minute or so for a bell badge) |
| `POST /api/admin/notifications/read-all` | all roles | mark all my alerts read (affects only me) |
| `POST /api/admin/notifications/:id/read` | all roles | mark one alert read (affects only me) |

---

# A. Activity log (`/api/admin/activity`) – Owner only

**Why Owner only:** the log names admins, their roles and their refused attempts, like the team list.

### `GET /api/admin/activity?from&to&admin&action&outcome&target&page&limit`
* `from`, `to`: `YYYY-MM-DD`, inclusive, Coimbatore days. `admin`: an admin id. `action`: a permission name such as `payments.refund`, or `auth.login` / `auth.lock` (letters, digits, `.`, `_`, `-`, up to 60). `outcome`: `success|failed|denied`. `target`: the 24-character id of a booking, registration, admin, … that the action was about. `page`, `limit` (max 50).
* Response: `{ success, entries:[…], total, page, limit, hasMore, retentionMonths: 12 }`.
* Entry: `{ id, at, admin:{id,email,role}, action, method, route, targets:{<name>:<id>}, outcome, status, fields:[names], amount?, detail, reason, ip }`.
  * `action` is the permission name (what was attempted). `outcome`: `success`, `failed` (the action was allowed but the server answered an error), `denied` (the role was not allowed, or a sign-in was refused).
  * `fields` are the **names** of the fields that were sent (never the values). `amount` only for money actions. `detail`/`reason` are fixed wording written by the server, for example `role staff -> manager`, `add-on order cancelled`, `export downloaded: bookings (120 rows)`, `locked after repeated wrong passwords`.
  * `ip` is shortened (`203.0.113.x`).
* Reading the log is itself recorded (`activity.view`, detail `activity log viewed`).

### `GET /api/admin/activity/summary?hours=24` (1–168)
`{ hours, since, totals:{ success, failed, denied, failedSignIns, signInLocks }, deniedByAction:[{action,count,admins}], note }`. Good for an "unusual activity" card: show it when `denied` or `failedSignIns` is high.

### What the log records
Every request that changes something (`POST/PUT/PATCH/DELETE` on an admin route), every view of sensitive data (payment history, reports, exports, players' contact details, the activity log itself), every **refused** attempt (a role without permission, or outside its limits such as staff cancelling a booking for another day), and **sign-ins**:

| action | meaning |
|---|---|
| `auth.login` outcome `success` | an admin signed in |
| `auth.login` outcome `failed` | wrong password / switched-off account (names the account) / unknown account (**no e-mail kept**) |
| `auth.login` outcome `denied` | refused because the account is locked |
| `auth.lock` outcome `denied` | the wrong password that caused the lock (one line) |

**Never stored:** passwords (right or wrong), tokens, request bodies or typed values, phone numbers, the typed e-mail of an unknown account, payment references or notes, personal data of players.
**Append-only:** there is no route that edits or deletes a line, and the log model itself refuses `update*`, `delete*`, `replace*` and `save` on an existing line. Lines are removed by the database 12 months after they were written (an expiry index; if the database account cannot build indexes this clean-up has to be set up by whoever administers the database).

---

# B. Notifications (`/api/admin/notifications`) – in-app only

There is **no e-mail, SMS, WhatsApp or push**: none of these need an outside provider. The admin site shows them in a bell/list. Poll `GET /count` about once a minute.

### Alert types (fixed wording, ids only)
| type | severity | who sees it | raised when |
|---|---|---|---|
| `refund_due` | warning | Owner, Manager | a booking is cancelled while it still holds recorded money (target `booking`) |
| `payment_claim` | info | all | a teammate pressed "I paid" on a split booking (target `booking`) |
| `new_registration` | info | all | a team registered for an event (targets `registration`, `event`) |
| `waitlisted_team` | info | all | the event was full and a team joined the waiting list |
| `sign_in_locked` | critical | **Owner** | an admin account was locked after repeated wrong passwords (target `admin` when the account exists; no e-mail in the alert) |
| `ledger_mismatch` | critical | Owner, Manager | the ledger check found a booking whose totals disagree with its lines (target `booking`) |

An alert holds `title`, `detail`, `severity`, `targets` (ids to open the right screen), `createdAt`, and `read` (for the asking admin). The same event raises **one** alert (a duplicate is ignored). Alerts are removed after 90 days. They never contain names, phone numbers, e-mails or amounts typed by anyone.

### `GET /api/admin/notifications?unread=1&type=&page=&limit=`
`{ notifications:[{ id, type, severity, title, detail, targets, read, createdAt }], total, unreadCount, page, limit, hasMore }`. `unread` is `0` or `1`; `type` one of the table; `limit` max 50. Each role gets only the alerts meant for it.

### `GET /count` → `{ success, unread }`
### `POST /read-all` → `{ success, marked }`; `POST /:id/read` → `{ success }` (404 for an unknown id or an alert meant for another role)
Reading is **per admin**: one admin reading an alert does not hide it from the others. Marking read is not written to the activity log (it changes nothing but your own read mark).

### Screens and states for the admin UI
* **Bell** in the header (all roles): badge = `unread`, hidden at 0. *Loading*: badge hidden; *failure*: keep the last badge silently.
* **Notifications list**: newest first, unread in bold, "Mark all read". Tapping an alert marks it read and opens the screen for its `targets` (booking → booking details / refunds; registration or event → registrations; admin → team page; booking with `ledger_mismatch` → payment history). *Empty*: "You're all caught up". *Failure*: "Something went wrong. Please try again."
* **Activity page** (Owner only; hide for others): filters (date range, admin, action, outcome), table with the entry fields, paging, a summary card. *Empty*: "No activity found for these filters".
* On the sign-in screen a locked account answers **429** with `retryAfterSeconds` (and a `Retry-After` header): show "Too many failed attempts. Try again in N minutes."

---

# C. Sign-in lock-outs that survive a restart

Rules (unchanged): 5 wrong passwords for one account from one address lock that pair for 15 minutes; 30 for one account from anywhere in an hour lock the account for 15 minutes; 60 from one address in an hour lock the address for 15 minutes. A correct password clears the counters of that account/address pair. An owner can unlock an account (`POST /api/admin/team/:id/unlock`).

**New:** the counters are now also saved in the database (collection `loginthrottles`) and loaded again when the server starts, so restarting or redeploying the server no longer clears a lock.
* Saved: a keyed one-way hash of the e-mail/address pair, the count, the end of the counting window, the end of the lock. **Not** saved: the e-mail, the IP address, the password.
* The hash key is `LOGIN_GUARD_SALT` if set, otherwise `JWT_SECRET`. Rotating that secret makes old saved locks stop matching (they would have expired within an hour anyway). Changing it is therefore safe but resets locks.
* Clearing a lock (correct sign-in, owner unlock) sets the saved row to zero; nothing is deleted.
* If the database is unreachable, sign-in keeps working from memory exactly as before (the problem is printed in the server log, without secrets).
* Limit: with more than one server instance, each keeps its own counters in memory and only loads the saved ones at start. The deployment today is one instance; a shared check on every attempt would be needed for several.
* Existing sessions and tokens are unchanged: the token format, one-day lifetime, `tokenVersion` and the `mustChangePassword` flow are as before.

---

# D. Deferred (needs an outside provider or a decision)

| Feature | Why deferred |
|---|---|
| E-mail alerts to admins (new refunds due, lock-outs) | needs an e-mail provider (SMTP / Resend / SES) and its credentials |
| SMS / WhatsApp to players or admins | needs an SMS/WhatsApp provider and approved templates |
| Browser or phone push notifications | needs a push service (FCM / web-push keys) |
| Forgot-password by e-mail (decision D6) | needs an e-mail provider; today an owner resets passwords (`POST /api/admin/team/:id/reset-password`) |
| Real-time bell updates | can be added over the existing socket; polling `GET /count` is enough for now |
| Sign-in lock shared by several server instances | needs a read on every attempt (or Redis) |
| Alerts for "unverified older bookings" and venue-owner events | not requested yet; the data is available in `GET /api/admin/payments/unverified` |

The alert code (`utils/adminAlerts.js`) has one place where alerts are written; adding an e-mail sender later means calling it from there, with no change to the routes that raise alerts.

## Indexes (for whoever deploys)
Two new collections: `adminalerts` (unique sparse index on `dedupeKey`, expiry index on `createdAt`) and `loginthrottles` (expiry index on `expireAt`). The server builds them automatically when its database account may. The code **works without them** (the expiry only tidies; duplicates would be harmless) but old rows would stay. See the release checklist.
