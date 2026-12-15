# Known limitations and deferred features

Everything below is **true today** and is deliberately left as is, or needs an outside service or an owner decision.

## 1. Deferred because they need a new outside service (not built, decision D6)
| Feature | Why deferred | What it needs |
|---|---|---|
| Forgot-password by e-mail / reset link | needs an e-mail sender | e-mail provider account; until then a locked-out admin uses the owner (temporary password) or the server-side recovery command |
| E-mail / SMS / WhatsApp / push alerts to admins | needs a provider | the in-app bell exists; `OWNER_NOTIFY_WEBHOOK_URL` already lets venue-owner alerts reach an automation |
| Player sign-in with one-time code (OTP) | needs an SMS provider | until then a mobile number is the only player identity |
| Online payment and real refunds | needs a payment gateway | money is **record-keeping only**: admins record what was received/returned (decision D9 for tournament fees) |
| Automatic reminders (booking, tournament) | needs a scheduler plus a provider | not built |

## 2. Player-facing limits
1. **Phone number = identity** (no OTP). Anyone who knows a number can view that number's rewards, coupons, community "mine" lists and contact lists. Booking look-up/cancel is the exception: it also needs the browser's booking key.
2. A **booking key lives in one browser**. A new browser/phone/cleared storage cannot see bookings made earlier from another one (older, pre-key bookings stay reachable by phone; `BOOKING_LEGACY_PHONE_ACCESS=false` would end that).
3. **Blocking follows the mobile number**: a blocked person can use another number.
4. Tournament registration on the website is a **Google Form**, so waiting list and duplicate checks apply only to the API/admin path (see player checklist).
5. Duplicate-team detection compares team name and captain number only.
6. Public write routes (booking create, community, chat, visitors, find-players) have no per-address rate limit yet (security checklist D).
7. Split payments: a teammate's "I have paid" is a **claim**; money counts only when an admin records it.

## 3. Money and reports
1. Older bookings (made before the ledger) show **"Not verified"** until an Owner/Manager accepts the amount; until then they add **0** to revenue. Real data was **not** modified.
2. Revenue on the dashboard = money recorded and still held on bookings that are not cancelled; the cash-book revenue on the reports page counts every line by its date. They can legitimately differ (labelled in the API).
3. Reports scan at most 20,000 records per request and say `truncated:true`; CSV exports are paged (max 5,000 rows per file).
4. Reports and exports are **Owner/Manager only**; Staff never see revenue or financial summaries.
5. Refunds are bookkeeping: the app records that a refund was paid out; it cannot pay it.

## 4. Admin
1. Roles are fixed (owner, manager, staff); no custom roles.
2. The activity log is Owner-only, kept 12 months, append-only **in code**. A database user that can edit the collection can still change it (use a restricted database role for real tamper-resistance).
3. Sign-in locks are stored per account and per address; address detection depends on `TRUST_PROXY_HOPS` being right on Render.
4. The admin UI does not use any of the P1–P4 endpoints yet (see `ADMIN_UI_INTEGRATION_GUIDE.md`); until it does, admins cannot record payments or use the new pages, and **dashboard revenue stays near 0** for new bookings.
5. No bulk actions.

## 5. Live Matches
1. Scoring, undo, end innings and complete are tested (P3). Three checks (End Match winner wording twice, undo restoring the exact ball) could **not** be run on the test database because the test account cannot delete: they are tested offline only.
2. Viewers' scores refresh over sockets with automatic reconnect; no push notifications.

## 6. Mobile app
Turf catalogue only; no sign-in, booking, bookings list, Live Matches or profile (see `MOBILE_APP_READINESS_REPORT.md`).

## 7. Things that could not be tested here (never claim they passed)
| Not tested | Why |
|---|---|
| Creating the Booking unique index and the new lookup indexes | the test database account cannot create indexes; **checking** for the index and the paused state were tested |
| Real delete paths (event/turf/addon "force" delete, archive clean-ups, 3 Live Match checks) | the test account cannot delete; tested offline with stand-ins |
| Google sign-in with a real Google token | needs the live Google client id and a real account |
| Real browser click-through of the player site and admin site | no deployment of this branch; checklists are provided |
| Production CORS list, `TRUST_PROXY_HOPS` on Render, Render/Vercel/Atlas settings | no production access (by rule) |
| Real phone / store build of the mobile app | needs Expo account and signing keys |
| Atlas backups and restore | no Atlas access |
| Load / stress beyond 5 simultaneous booking attempts | not in scope |
