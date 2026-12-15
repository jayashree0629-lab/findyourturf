# P4 completion report (Steps 1–8)

Branch `p0-security-prep`, local only. Plain-language summary: P4 turned the admin side from "everyone is the same boss" into three roles with a record of who did what, and added the money, player, tournament, add-on, report and alert tools behind it. Everything is built and tested in the backend; the admin screens for it are the teammate's next job.

## 1. Commits (all local, none pushed)
| Step | Commit | What |
|---|---|---|
| 1 | `0c78c2e`, `e981363` | roles on every admin route; activity log; hide revenue from Staff |
| 2 | `3931a53` | team management, temporary passwords, first owner, recovery command |
| 3 | `a87826b` | player search / profile / notes / block |
| 4 | `e037f69`, `579889a` | tournament seats, waiting list, duplicates, fee records, counter repair, archive-not-delete |
| 5 | `73b3ae3` | payment/refund history, add-on orders |
| 6 | `e655d84` | reports and formula-safe CSV exports |
| 7 | `88f0b13` | activity log API, in-app alerts, sign-in locks that survive restarts |
| 8 | see the final report | player-site replay test, release documents |

## 2. Test results (this run, after Step 7)
| Check | Result |
|---|---|
| Backend automated suite (`npm test`, no database) | **458 / 458 passed** |
| P1 booking safety, real test database | 48 / 48 |
| P2 payment ledger, real test database | 44 / 44 |
| P3 Live Match scoring, real test database | 47 / 47 passed, **3 not testable** (test account cannot delete) |
| P4 roles (permission matrix, every route) | 72 / 72 |
| P4 team management | 31 / 31 + orchestrator 18 / 18 |
| P4 players and blocking | 36 / 36 + 10 / 10 |
| P4 registrations and waiting list | 41 / 41 + 13 / 13 |
| P4 payments and add-on orders | 35 / 35 + 8 / 8 |
| P4 reports and exports | 23 / 23 + 4 / 4 |
| P4 activity log / alerts / persistent locks (incl. two server restarts) | 17 / 17 |
| Player-site replay (the site's own calls, 5 simultaneous bookings, 4 simultaneous duplicate registrations) | 32 / 32 + 4 / 4 |
| Stand-in end-to-end (P0-A/B/C, Live Match flow, production-mode lock) | passed |
| Mobile: type check, lint, Android bundle | passed |
| Dependency audit | backend 0, admin 0, player site 11 (see security checklist) |
| Secret scan of all changed files | clean (the only match is a placeholder) |

All real-database runs used the separate test database with made-up players and admins. **Nothing was deleted anywhere**; each run's totals before/after were compared and test records were tidied by cancelling or switching them off. No real admin account or player record was created or changed.

## 3. What could not be tested (never counted as passed)
Index creation, any real deletion (the test account has no such permission), a real Google token, a real browser, Render/Vercel/Atlas settings, a real phone. Full list: `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md` §7.

## 4. Issues found and fixed during Steps 6–8
* CSV writer first allowed a line-separator character inside a pattern; rewritten, and the formula-neutralising rule tested with hostile team names.
* Sign-in lock counters were memory-only: now persisted (hashed) and restored after restart.
* The activity log could technically be edited through the model: now refused in code (append-only).
* `.env.example` did not mention the new `LOGIN_GUARD_SALT` setting: added.
* Test expectations corrected where the real server behaved correctly (503 for Google not configured; double-clicked registrations are kept as Cancelled copies).

## 5. Findings that are **not** code changes (owner decisions)
* `backend/.env` is still tracked in Git with live-looking credentials: rotate and untrack (security checklist A1).
* Public write routes have no per-address rate limit (checklist D).
* Player site: 11 dependency advisories, 3 shipped (react-router, socket client's `ws`); tournament registration is a Google Form, so the new waiting list is not reached by players.

## 6. Hand-off documents
`BACKEND_API_HANDOFF.md`, `ADMIN_UI_INTEGRATION_GUIDE.md`, `TEAMMATE_UI_CHECKLIST.md`, `PLAYER_SITE_REGRESSION_CHECKLIST.md`, `MOBILE_APP_READINESS_REPORT.md`, `SECURITY_AND_DEPLOYMENT_CHECKLIST.md`, `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md`, `DEPLOYMENT_PLAN_AND_ROLLBACK.md`, `FEATURE_CHECKLIST.md`, `FINAL_RELEASE_READINESS_REPORT.md` (all in `docs/release/`), plus the per-step contracts in `backend/docs/`.
