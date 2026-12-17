# Final test results (2026-12-16, refreshed after the final pass)

**Final pass (later the same day):** backend `npm test` **470 / 470** (466 + 4 for the new read-only smoke-test script); admin tests 5/5 (3 new for the real backend/environment display); mobile tsc, eslint, 9 tests, production Android bundle and `expo-doctor` 21/21 all pass; admin and player site builds pass. Lint on the player site is **22 errors + 1 warning, exactly the same as on `origin/main`** (measured on a copy of `main`; the "2 errors" figure below was wrong). `npm audit` (production dependencies): backend 0, admin 0, player site 0, mobile 6 (16 before the safe fixes; the rest need a breaking Expo change). The sections below are the earlier run.

Only results that **ran and passed** are marked passed. Test database = `findyourturf_test` through guarded launchers; **nothing was run against production**. The test database account cannot delete, list collections or create indexes, so those paths are listed as "not tested".

Legend: **[A]** automated unit/integration test (no database); **[R]** real test database through a local server; **[S]** stand-in (in-memory store); **[B]** manual browser click-through (me, local test backend); **[C]** compile / lint / bundle check.

## 1. Backend
| Check | Level | Result |
|---|---|---|
| `npm test` (backend) | [A]/[S] | **464 / 464 passed** (earlier run; 470 / 470 in the final pass above) |
| Registrations (open, full, waiting list, duplicates, deadline, status lookup) | [R] | 41/41 + orchestrator 13/13 |
| P1 admin roles & sign-in rules | [R] | 48/48 |
| P2 payments, refunds, ledger | [R] | 44/44 |
| P3 add-ons, Live Match scoring | [R] | 47/47; **3 not tested** (End Match winner wording x2, undo restores exact ball: test account cannot delete) |
| Role permission matrix (Owner / Manager / Staff / legacy) | [R] | 72/72 |
| Team management, lockouts | [R] | 31/31 + 18/18 |
| Players, notes, blocking | [R] | 36/36 + 10/10 |
| Payments & refunds, double-click protection, concurrency | [R] | 35/35 + 8/8 |
| Reports and CSV | [R] | 23/23 + 4/4 |
| Activity log, alerts, persistent lockouts | [R] | 17/17 |
| Player-site replay (sign-up, booking key, 5 simultaneous bookings -> 1 winner, coupons, split claims, add-ons, blocking, 4 simultaneous duplicate registrations -> 1 created, waiting-list status, deadline, socket reconnect, "nothing deleted") | [R] | **34/34** + orchestrator 4/4 |
| Whole-flow stand-in end-to-end (production-mode switches, sign-in lock, CORS, booking key, live-match flow) | [S] | ran to the end; its output is observations that I read, not a counted pass/fail |
| `npm audit` backend / admin / turf | - | 0 / 0 / 0 (turf was 11 before `npm audit fix`) |

## 2. Admin site
| Check | Level | Result |
|---|---|---|
| `npm run build` | [C] | passed |
| `node --test tests/usersApi.test.mjs` | [A] | 2/2 |
| `npm run lint` | [C] | 39 errors + 2 warnings, **identical to before** (old code); new files clean |
| Owner and Staff walkthrough (dashboard, bookings, record payment incl. over-payment refusal, cancel, payments, players, registrations, reports pages, activity log; Staff restrictions) | [B] | passed (see `ADMIN_UI_INTEGRATION_STATUS.md`) |
| Manager role, CSV downloads, team create/edit, registration promote/repair, notification bell | - | **not clicked** |

## 3. Player site
| Check | Level | Result |
|---|---|---|
| `npx vite build` | [C] | passed (chunk-size warning only) |
| `npm run lint` | [C] | 22 errors + 1 warning, **identical to `origin/main`** (old code: set-state-in-effect, unused variables); no new problems from this work |
| Register for a tournament, see status, duplicate refused, closed event refused | [B] | passed |
| Book with add-on, confirmation wording, My Bookings, cancel | [B] | passed |
| Live Matches lists (live empty state, upcoming, results) | [B] | passed |
| Real Google sign-in, community/chat/find-players screens, a match scored live | - | **not tested** |

## 4. Mobile app
| Check | Level | Result |
|---|---|---|
| `tsc --noEmit` | [C] | passed (re-run by me) |
| `eslint src` | [C] | passed (re-run by me) |
| Unit tests `tests/rules.test.mjs` | [A] | 9/9 (re-run by me) |
| `expo export --platform android` | [C] | passed (re-run by me) |
| `tests/smoke-backend.mjs` against the local test backend | [R] | 21/21 (run by the mobile helper) |
| Emulator, real phone, signed build, Google sign-in, push | - | **not possible here** |

## 5. Not possible without production access or outside services
Creating the Booking index with the test account; real delete paths; production CORS / `TRUST_PROXY_HOPS`; Render/Vercel/Atlas settings; backups and restore; Google OAuth with a real token; SMS one-time codes; payment gateway; store build.

## Final completion pass (mobile features, config, lint)
| Check | Result |
|---|---|
| Backend `npm test` (database access blocked) | 476 / 476 |
| Admin tests + build / player build | 5/5, builds OK |
| Mobile type check, lint, unit tests | OK, OK, 15/15 |
| Mobile Android production bundle (`expo export`) | OK |
| `mobile/tests/smoke-backend.mjs` on the local TEST backend (add-ons, coupon refusal, split, notifications) | 28 / 28 |
| Read-only smoke test on the local backend (main database, GET/OPTIONS only) | 14 / 14 |
| Lint baseline | player 22 -> 18 errors, admin 39 -> 30 (unused imports removed; the rest are the old "setState in effect" style findings) |
| Emulator click-through of the new checkout / notification screens | NOT done (emulator stopped answering taps) |

## Razorpay online payments (2026-12-16)

* Backend: 487/487 tests (476 existing + 11 new Razorpay unit tests).
* Razorpay integration run (fake gateway, test database `findyourturf_test` only): 51/51 checks, run three times in a row (one date-collision flake fixed).
* Player website: build OK; lint 18 errors (same as before); real browser run against the test backend: dismiss -> held countdown -> retry -> verified paid -> receipt (with a stand-in for the Razorpay window).
* Admin website: build OK, 5/5 tests, lint 30 errors (same as before); browser run: online list, summary, details, partial refund processed.
* Mobile: TypeScript clean, lint clean, 21 unit tests, smoke script 34/34 against the test backend, Android bundle builds. Not clicked through on the emulator.
* Not tested: the real Razorpay API / Checkout window / webhooks (no keys).

## Google sign-in, one-time codes, e-mail (2026-12-16)
* Backend: 519/519 tests (487 before + 32 new: Google token checks 10, one-time codes / SMS adapter 14, e-mail 8).
* Real-database run (fake SMS + fake e-mail + locally generated Google key, test database `findyourturf_test` only): 57/57 checks with codes optional, 37/37 with codes required. Covers wrong audience / issuer / expiry / signature / unverified e-mail, account linking and takeover attempts, code limits, no account leak, admin sign-in regression, admin e-mail reset, booking / payment / cancel e-mails sent once, provider outage, no address.
* Mobile smoke against the test backend with nothing configured: 34/34. Mobile: tsc clean, `expo lint` clean, 24/24 unit tests, Android bundle builds.
* Player website: build OK, lint 18 errors (unchanged); browser run of the code step (wrong code refused, right code signs in). Admin: build OK, 5/5 tests, lint 30 errors (unchanged); browser run of "Forgot your password?" (honest "not switched on" message) and the reset page.
* Not tested: real Google, real SMS, real e-mail delivery, Google button inside the app (needs a client id and a build).
