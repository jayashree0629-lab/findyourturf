# Release handover (final pass, local workspace only - nothing pushed or deployed)

Workspace `D:\turf\findyourturf-release`, branch `p0-security-prep`. All four apps use ONE backend per environment; see `LOCAL_ENVIRONMENT.md` for the local files and `RELEASE_RUNBOOK.md` for the ordered, approval-gated release steps.

## What the four apps do now
| App | Done |
|---|---|
| Backend | Auth + roles, turfs, bookings (10-minute hold, unique slot index, venue bookings confirm at once), coupons, add-ons, payment ledger (only recorded payments count as money), split-payment claims, refunds as records, notifications + Socket.IO, dashboard/reports/exports, activity log, rate limits, CORS list, read-only smoke test |
| Player site | Registration/sign-in, profile, search/filter, turf details, slots, add-ons, coupons, split, My bookings, cancel/refund notice, notifications, live scores, tournaments, community |
| Admin site | Owner/Manager/Staff roles, dashboard, turfs, bookings, players, coupons, add-ons, payments/refunds, reports + CSV, activity log, notifications, live scoring, honest connection status |
| Mobile | Everything above that a player needs, including (this pass) add-ons, coupons, split payment, booking detail with those, notifications list |

## Config rules
* Backend reads `backend/.env.local` first, then `backend/.env`; real environment variables win. Secrets live only in git-ignored files.
* Player/admin sites: `VITE_API_URL` (dev default `http://localhost:5000`); mobile: `EXPO_PUBLIC_API_URL` (dev default `http://10.0.2.2:5000`). Production builds default to the live backend address; no development run falls back to it.
* `findyourturf_test` is for automated tests only. The main database is `test` on the intended cluster, application user `fyt_app` (8 permissions).
* Examples (`backend/.env.example`, `admin/.env.example`, `turf/.env.example`, `mobile/.env.example`) hold placeholders only.

## Checks (this workspace)
Backend 476/476 (database access blocked); admin 5/5 + build; player build; mobile type check, lint, 15 tests, Android bundle; mobile-to-backend script 28/28 on the test database; read-only smoke test 14/14 on the local backend; audits: backend/admin/player 0 findings, mobile 6 (3 high, 3 moderate) need a breaking Expo upgrade (not done on purpose).

## Not built, and why
Online payment / real refunds (gateway account), Google sign-in on mobile (client ids), SMS/e-mail/push alerts and password-reset mail (providers), store build (Expo account + signing), reopening a finished live match (needs an owner decision on the archive), bulk admin actions, custom roles. Details: `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md`.

## Before release (owner steps, in `RELEASE_RUNBOOK.md`)
Answer the GitHub/Render/Vercel questions in step 1; approve push, Render environment (NODE_ENV=production, CLIENT_ORIGINS, new JWT_SECRET and PHONE_HASH_SALT, the `fyt_app` address); merge/deploy; switch database; verify with the smoke test; later untrack `backend/.env`.

## Online payments (Razorpay test mode)

See RAZORPAY_SETUP.md (setup steps, rules, tests, what was not tested). Nothing was pushed or deployed. New backend env variables: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET (+ optional BOOKING_HOLD_SECONDS, BOOKING_SWEEPER_SECONDS). Before deploying, set them on Render only after the keys are test keys you intend to use.

## Google sign-in, one-time codes, e-mail (2026-12-16)
Code is complete and tested with fake providers; it stays off until you add credentials. Follow AUTH_AND_EMAIL_SETUP.md (what to get from Google, an SMS provider and an e-mail provider, which setting goes where, how to check).
