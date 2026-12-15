# Final release-readiness report

**Verdict in one line:** the **backend is ready to be released** once the owner has done the security actions below. The **admin site and the mobile app are not ready** to use the new features, and the player site works with the new backend unchanged. **Nothing has been pushed, merged or deployed.**

## 1. Readiness by part
| Part | Ready? | Why |
|---|---|---|
| Backend (`backend/`) | **Yes, after the owner's security actions** | 458 automated tests and 11 real-database regression runs pass; backward compatible with the current sites and data |
| Player website (`turf/`) | **Yes, unchanged** (deploy after the backend) | all of its calls replayed against the new backend (32/32); needs a person to click through on a preview; 11 dependency advisories await a decision |
| Admin website (`admin/`) | **Works as before, but cannot use the new features** | no role handling, payment/refund forms or new pages yet; revenue shows ~0 for new bookings until the forms exist. Guide and checklist are ready for the teammate |
| Mobile app (`mobile/`) | **Catalogue preview only** | turf list and details work; booking, sign-in, Live Matches are placeholders |
| Security of the repository | **Not yet** | tracked `backend/.env` holds credentials: rotate first |

## 2. What is complete
P0 security, P1 booking safety, P2 payment ledger, P3 Live Match correctness, P4 roles/team/players/registrations/payments/add-on orders/reports/exports/activity log/alerts/persistent sign-in locks, plus the release documents. Details: `FEATURE_CHECKLIST.md`, `P4_COMPLETION_REPORT.md`.

## 3. What is incomplete
1. Admin UI screens for all P1–P4 backend features (teammate).
2. Player-site registration still goes to a Google Form.
3. Mobile booking, sign-in and Live Matches.
4. Deferred (need outside services): e-mail/SMS alerts, forgot-password by e-mail, player OTP, online payments.
5. Public write-route rate limits (decision), `npm audit fix` for the player site (decision).

## 4. Test evidence
See the table in `P4_COMPLETION_REPORT.md` §2. Not testable and **not claimed**: index creation, real deletions (3 Live Match checks), real Google token, real browser, production hosts, real phone.

## 5. Must be done by the owner before release (in order)
1. Approve this plan; take a database backup (`DEPLOYMENT_PLAN_AND_ROLLBACK.md` §0).
2. Rotate the database password and `JWT_SECRET` (after setting `PHONE_HASH_SALT` to the old secret); set `CLIENT_ORIGINS` and the other Render settings (`SECURITY_AND_DEPLOYMENT_CHECKLIST.md` A, B).
3. Decide and then untrack `backend/.env` (A1) once Render has every variable.
4. Review existing admin accounts (C); decide the open questions (G).
5. Deploy backend → check → player site → (later) admin site.

## 6. Local commits
`0c78c2e`, `e981363`, `3931a53`, `a87826b`, `e037f69`, `579889a`, `73b3ae3`, `e655d84`, `88f0b13`, and the Step 8 commit that adds the player-site replay test and these documents (hash in the chat report).
