# FindYourTurf: final project completion report (2026-12-16)

Branch `p0-security-prep` in `D:\turf\findyourturf-release`. **Nothing was pushed, merged, deployed, rotated or run against production.** The original folders (`D:\turf\findyourturf`, `D:\turf\findyourturf-security`, `D:\fyt-backup`) were not modified.

**Is it production-ready?** **Not yet.** The code is finished and tested as far as a test database allows, but release is blocked by owner-only steps (secret rotation, Render settings, Git history decision, real Google sign-in check, a first deployment preview). See category 2.

## 1. COMPLETED: implemented and verified
| Area | What | Evidence level (details in `FINAL_TEST_RESULTS.md`) |
|---|---|---|
| Backend security (P0) | secrets scan, admin-account safety, stricter CORS, sign-in rate limit with locks kept in the database, booking index guard | automated + real test DB |
| Admin roles (P1) | Owner / Manager / Staff enforced on every admin route, activity log | 464 backend tests; real test DB 48 + 72 |
| Payments (P2) | ledger, partial / full payments, refunds, double-click protection, "Not verified" for old bookings | real test DB 44 + 35 |
| Add-ons and Live Matches (P3) | photography, videography, coach, equipment; scoring correctness | real test DB 47 (3 checks not testable) |
| Admin team, players, registrations, add-on orders, reports/CSV, activity log, notifications | P4 steps 1 to 8 | real test DB: 31, 36, 41, 23, 17 and more |
| Registration deadline (server) and public write-route rate limits | new in this pass | backend tests + real test DB |
| **Tournament registration on the player site and mobile app** (replaces Google Form): capacity, waiting list, duplicate and full handling, status lookup, deadline message | new | real test DB (4 simultaneous duplicates -> 1) and browser |
| Player site: honest payment wording (no money taken online), IST date bug fix, dependency fixes (0 audit findings) | new | browser + build |
| **Admin site connected to the new backend**: payments, refunds, players, team, registrations, reports and CSV, activity log, add-on orders, notification bell, role-aware menu; theme kept | new (built by a helper, reviewed and clicked by me as Owner and Staff) | browser: Owner and Staff; build; lint unchanged |
| **Mobile app**: mobile-number sign-in and sign-out, turf browsing, booking, confirmation, my bookings, cancel with booking key, profile, Live Matches (socket + refetch), tournament registration | new | type check, lint, 9 unit tests, Android bundle, 21 script checks against the local test backend |
| Final documents | this folder | n/a |

## 2. BLOCKED: needs the owner, a teammate, production access or an outside service
| Item | Why blocked | What is needed |
|---|---|---|
| Rotate MongoDB password and `JWT_SECRET`; set `PHONE_HASH_SALT` to the old `JWT_SECRET` first; fill Render environment (`MONGODB_URI`, `CLIENT_ORIGINS`, `TRUST_PROXY_HOPS` check) | needs Atlas and Render access; touching them could log everyone out or break the database connection | owner does it using `SECURITY_AND_DEPLOYMENT_CHECKLIST.md` A and B, in a quiet period, after a backup |
| Stop tracking `backend/.env` (still tracked in Git, commit `bcb0c2f`) and decide on rewriting Git history | rewriting history needs written approval; untracking first needs the Render variables set | checklist section I |
| Push, merge, deploy | forbidden without approval; push address is disabled | `GITHUB_PUSH_CHECKLIST.md`, then `DEPLOYMENT_PLAN_AND_ROLLBACK.md` (backend first) |
| Real Google sign-in test | needs the live Google client id and a real account | owner or teammate tests on a preview deployment |
| Manager role, CSV download, team create/edit, registration promote/repair in the browser | I clicked Owner and Staff only | 15-minute click-through using the status document |
| Mobile: emulator / phone test, Google and one-time-code sign-in, push, signed build | needs a device, Google ids, SMS provider, push service, Expo account, package-name decision | `MOBILE_APP_COMPLETION_REPORT.md` |
| Booking unique index creation, real delete paths, 3 Live Match checks | the test database account cannot create indexes or delete | check on a safe copy by someone with permission; the server creates the index itself where allowed |
| Atlas backups and a restore test | no Atlas access | owner |

## 3. DEFERRED: not necessary for the first release
Online payment gateway and real refunds; e-mail/SMS/WhatsApp/push alerts and forgot-password by e-mail; player one-time-code sign-in; automatic reminders; custom roles and bulk actions; **reopening a finished Live Match** (no backend route; use Undo before End Match); add-ons, coupons, split payments, chat and community inside the mobile app; hiding Staff-forbidden "manage" buttons for Add-ons/Coupons (server already refuses them); fixing old lint errors in `admin/` and `turf/`. Reasons and details: `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md`.

## Files changed
Backend: registration deadline and status routes, `utils/publicWriteLimit.js`, tests (plus the earlier P0 to P4 work). Player site (`turf/`): `TournamentRegistration` form, `services/registrations.js`, `utils/localDate.js`, `Checkout.jsx` wording, date fixes in four files, `package-lock.json`. Admin (`admin/`): 7 new pages, 7 shared components, 2 service files, 8 small edits to existing files. Mobile (`mobile/`): sign-in, booking, booking details, matches, tournaments screens, services, hooks, tests, `eas.json`, store texts. Docs: this folder.

## Local commits since the last report (none pushed)
`c18f966` registration deadline and write-route limits; `c564985` registration status lookup and extended replay test; `07591ed` player-site registration, payment wording, date fix, audit fixes; `577fb56` admin site integration; `f975b68` mobile app; plus a documents commit. Earlier: `0c78c2e` through `0c204d2` (P1 to P4).

## Security status
Secret scan of every changed file: clean (only a placeholder in `.env.example`). `npm audit`: 0 findings in backend, admin and player site. Public write routes now rate limited. No secret was printed or stored in the documents. **Still open:** leaked values in Git history (rotation pending), `backend/.env` tracked.

## External dependencies
Atlas, Render, Vercel (owner access); Google OAuth client ids; Expo account and signing keys; SMS and push providers (only if those features are wanted).

## Production risks
1. Rotating `JWT_SECRET` without setting `PHONE_HASH_SALT` first changes every player's id.
2. Deploying the player site or mobile app before the backend means bookings lack the booking key.
3. Many users behind one address (college, office) may hit the public write limit (default 120 writes / 10 minutes): raise `RATE_LIMIT_PUBLIC_WRITE_MAX`.
4. If `TRUST_PROXY_HOPS` is wrong on Render, all visitors look like one address and the sign-in lock hits everyone.
5. The first start with a database user that cannot create indexes pauses new bookings (503) until the Booking index exists.
6. Players' phone-number identity (no one-time code) is a known weak point.

## Exact remaining actions before release
1. Take an Atlas backup and check restore. 2. Rotate secrets and set Render variables (checklist A, B). 3. Decide on `.env` untracking and history (I). 4. Approve and do the push to the owner's repository (`GITHUB_PUSH_CHECKLIST.md`). 5. Deploy backend, then check Render logs and read-only calls. 6. Deploy player site preview, run `PLAYER_SITE_REGRESSION_CHECKLIST.md`, including a real Google sign-in. 7. Deploy admin site and click through Owner, Manager, Staff. 8. Then promote to production, watch logs for a day, reconcile payments, remove `SEED_ADMIN_PASSWORD`. 9. Mobile: separate decision (build and device test).
