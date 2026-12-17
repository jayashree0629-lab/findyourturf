# Known issues and deferred features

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
4. Tournament registration on the website and in the mobile app is now **in-site** (seat, waiting list, duplicate and deadline rules apply). Old registrations made through the Google Form are not in the database; the organiser must enter them by hand if still needed.
5. Duplicate-team detection compares team name and captain number only.
6. Public write routes have a per-address limit (default 120 writes / 10 minutes; chat 300). Many people behind one address (college, office) may need a higher value set on Render.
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
4. The admin Settings page used to show fixed labels ("v2.4 SaaS Production", "Active & Connected"); it now shows the real server address, the real socket state and whether the server is local or remote (fixed in the final pass). The admin site (`admin/`) now uses the P1-P4 endpoints (see `ADMIN_UI_INTEGRATION_STATUS.md`). Clicked through in a browser as **Owner** and **Staff** against the local test backend; **Manager** was not clicked through. Hiding the Add-ons / Coupons "manage" buttons for Staff is not done in the screens (the server already refuses Staff with 403).
5. No bulk actions.

## 5. Live Matches
1. Scoring, undo, end innings and complete are tested (P3). Three checks (End Match winner wording twice, undo restoring the exact ball) could **not** be run on the test database because the test account cannot delete: they are tested offline only.
2. Viewers' scores refresh over sockets with automatic reconnect; no push notifications.
3. **Reopening a finished match is not possible**: no backend route exists (completing a match moves it to the archive). Workaround: use *Undo* before pressing End Match. Deferred: it needs a new backend route, tests and an owner decision on what happens to the archived copy.

## 6. Mobile app
Built: sign-in by mobile number, turf search and details, slot booking with **add-ons, coupons and split payment**, My bookings (shows add-ons, coupon, split shares) and cancel, in-app **notifications list** (upcoming bookings, live matches, open tournaments), profile, Live Matches, tournament registration. Checked by type check, lint, 15 unit tests, an Android production bundle, and a 28-check script against the local test backend. A development run with no `EXPO_PUBLIC_API_URL` now talks to the computer (10.0.2.2:5000), never the live server.
**Not built (needs an outside service or account):** Google sign-in (needs the Google client ids), one-time-code sign-in (SMS provider), push notifications (push service and device tokens), online payment (gateway; the app records "pay at the turf" like the website), a signed store build (Expo account and signing keys). Notifications are an in-app list, not push messages. The new checkout and notification screens were **not clicked through on an emulator** in the final pass (the emulator stopped answering taps); they are covered by the checks above.

## 7. Things that could not be tested here (never claim they passed)
| Not tested | Why |
|---|---|
| Creating the Booking unique index and the new lookup indexes | the test database account cannot create indexes; **checking** for the index and the paused state were tested |
| Real delete paths (event/turf/addon "force" delete, archive clean-ups, 3 Live Match checks) | the test account cannot delete; tested offline with stand-ins |
| Google sign-in with a real Google token | needs the live Google client id and a real account |
| Real browser click-through of **everything** | done by me for the main player flows (register for a tournament, book with an add-on, cancel, live lists) and for the admin Owner and Staff screens against the local test backend; **not** done: community/chat/find-players screens, Manager role, Google sign-in, any production or preview deployment |
| Production CORS list, `TRUST_PROXY_HOPS` on Render, Render/Vercel/Atlas settings | no production access (by rule) |
| Real phone / store build of the mobile app | needs Expo account and signing keys |
| Atlas backups and restore | no Atlas access |
| Load / stress beyond 5 simultaneous booking attempts | not in scope |

## 8. Money and old data
* **Historical payment verification:** bookings made before the payment ledger cannot be proven; they show "Not verified" and count as 0 revenue until an Owner/Manager accepts the amount. We never guess or edit real data.
* Players' "I have paid" (split payment) is a claim only.

## 9. Security items that only the owner can do (see `SECURITY_AND_DEPLOYMENT_CHECKLIST.md`)
Rotate the database password and `JWT_SECRET` (set `PHONE_HASH_SALT` first), fill Render's environment, stop tracking `backend/.env`, decide on rewriting Git history, check Atlas network access and backups.

## 10. Small known items
* `npm run lint` in `admin/` (39 errors, 2 warnings) and `turf/` (22 errors + 1 warning, the same count as `origin/main`) shows old problems that were there before this work; new files are lint-clean.
* The player site's JavaScript bundle is large (build warning).
* The Booking collection's unique index cannot be created by the test database account; it is checked, and created by the server itself where permitted.

## Online payment (Razorpay, test mode) — added 2026-12-16

* Needs Razorpay TEST keys and (for interrupted-payment rescue) a public webhook address: see RAZORPAY_SETUP.md. Without keys online payment is off and everything else is unchanged.
* The real Razorpay servers and Checkout window have not been exercised (no keys were available). First real test payment may need small field-name fixes.
* The 10-minute payment hold did not exist in this workspace (it lives only in the older security workspace), so a hold was built here **for online bookings only**: status stays Pending with a hold time.
  Pay-at-turf bookings still confirm immediately.
* Money that Razorpay captured but that could not be applied (hold ended, booking cancelled) appears as "refund needed" in Admin → Payments → Online. An admin must refund it; nothing refunds automatically.
* The player site still offers the old UPI/Card "preference" choices only when online payment is OFF.
* Mobile uses Razorpay Checkout inside a WebView (react-native-webview, no native change). Not run on a device; UPI app hand-off inside the WebView is untested.
* Live keys are refused on purpose. Going live needs a separate, deliberate change and Razorpay KYC.

## Google sign-in, one-time codes, e-mail — added 2026-12-16
* All three are **off until credentials are added** — see AUTH_AND_EMAIL_SETUP.md. You must obtain: Google OAuth client ids (web, Android, optionally iOS), an SMS provider account (MSG91 or Twilio, with India DLT approval), an e-mail provider account (Resend or Brevo) with a verified sender.
* Never run against the real Google, SMS or e-mail services: only fake providers and a locally generated Google key were used in tests. First real use may need small adjustments (for example the MSG91 template or the Android SHA-1).
* Google sign-in does not run inside Expo Go; it needs a development or store build. Not run on a device or emulator (no client id exists).
* Until `PLAYER_OTP_REQUIRED=true` with a working SMS provider, anyone who knows a player's number can still sign in with it (as before).
* Existing mobile-number accounts can link Google only after proving the number with a code; with no SMS provider that linking is refused.
* Only players with an e-mail on the booking get e-mails. E-mails that fail for a temporary reason are retried by the running server (timer); if the server is asleep (free Render plan) they go out after it wakes.
* Admin password reset by e-mail needs the e-mail provider and ADMIN_SITE_URL; otherwise an owner issues a temporary password as before.
