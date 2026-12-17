# Security and deployment checklist (for the owner to review and approve)

**Nothing here has been done.** No production database, Render or Vercel account, or Git remote was touched. Every action below is an instruction for the owner, to be done only after approval, in the order given. Do not paste any secret into chat, a ticket or a document; enter secrets only in the host's own settings screen.

Legend: **[done in code]** already in the release branch and tested; **[owner action]** needs the owner/someone with access; **[decision]** a choice only the owner can make.

## A. Secrets that were exposed (do these first, before anything else is deployed)

| # | Item | Why | Action |
|---|---|---|---|
| A1 | `backend/.env` was **tracked in Git** and the repository history still holds it (database address with password, JWT secret). Also a public copy was found earlier | Anyone who ever cloned the repository can read it | **[owner action]** treat every value as leaked. Rotate (A2, A3). Removing the file from the branch does not remove it from history: **history stays** unless it is rewritten, which is a separate, risky decision (**[decision]**: rewrite history with a tool such as `git filter-repo` and force-push, or accept that old values are dead because they were rotated). Rotation makes the leaked values useless, so rotation is the real fix. **Checked in this review (values not read): `backend/.env` is STILL TRACKED in this branch** (added in commit `bcb0c2f`; it holds the database user name, password and address, and the JWT secret). `.gitignore` lists `.env`, but that does not affect a file already tracked. It was **not** removed here because production may be reading it as a fallback: first make sure every variable in section B is set in Render's dashboard, then run `git rm --cached backend/.env` and commit (the local file stays). This is one of the first things to approve |
| A2 | MongoDB Atlas database password | leaked | **[owner action]** In Atlas: Database Access → edit the database user → new password (or create a new user, switch the app, delete the old user). Put the new connection string only in Render's environment (`MONGODB_URI`). Check Network Access: remove `0.0.0.0/0` if present, allow Render's outbound addresses. Check Atlas "Access List" and the audit/activity feed for unknown connections |
| A3 | `JWT_SECRET` | leaked; anyone with it can forge an admin token | **[owner action]** generate a new long random value (64+ random characters) and set it on Render. **Before changing it, set `PHONE_HASH_SALT` to the OLD `JWT_SECRET` value exactly** (otherwise every player's public id changes and they lose the link to their posts and chats). Changing `JWT_SECRET` signs every admin out once. It also makes saved sign-in locks unreadable (harmless: they just reset) |
| A4 | `LOGIN_GUARD_SALT` (new, optional) | scrambles saved lock-out keys | **[owner action]** optional: set a random value; left empty, `JWT_SECRET` is used |
| A5 | Google client id / other keys | check they were not in the leaked file | **[owner action]** if a Google client *secret* or any API key was ever in the file, rotate it in its console |

## B. Render environment (backend)

| Variable | Required | Value / note |
|---|---|---|
| `MONGODB_URI` | yes | new connection string (A2) |
| `JWT_SECRET` | yes | new (A3) |
| `PHONE_HASH_SALT` | **yes, set before rotating A3** | the old `JWT_SECRET` value |
| `CLIENT_ORIGINS` | yes | the exact deployed addresses of the player site and the admin site, comma separated, no trailing slash. If empty, **no website can call the API** |
| `TRUST_PROXY_HOPS` | no | default is right for Render (1). Check that the "address" shown in a failed-sign-in activity line is a visitor's real address and not Render's. If every visitor shares one address, the sign-in lock would hit everyone: then fix this number |
| `NODE_ENV=production` | recommended | Render also sets `RENDER=true`, which has the same effect |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`, `SEED_ADMIN_PASSWORD` | only for a **brand-new empty** database | creates the first owner, who must change the password at first sign-in. **Remove `SEED_ADMIN_PASSWORD` afterwards.** Ignored whenever any admin exists |
| `GOOGLE_CLIENT_ID` | optional | must match `VITE_GOOGLE_CLIENT_ID` on the player site |
| `BOOKING_LEGACY_PHONE_ACCESS` | no | leave unset (old bookings stay reachable by phone) until you decide (see G) |
| `RATE_LIMIT_*`, `BOOKING_MAX_DAYS_AHEAD`, `OWNER_NOTIFY_WEBHOOK_URL`, `CORS_ALLOW_LOCALHOST` | no | leave unset; `CORS_ALLOW_LOCALHOST` must **not** be `true` in production |
| `BOOKING_INDEX_GUARD` | never | cannot switch the safety check off on a production host |

## C. Admin accounts
* **Existing/default/legacy admins [owner action]:** the old default admin password was removed in P0-A (no default exists any more). Still: sign in as each existing admin; every account without a `role` is an **Owner** (decision D1). Run the read-only command `node scripts/adminRecovery.js status` (with `MONGODB_URI` set in that one terminal) to list admins and roles. Switch off any account nobody recognises (Team page, or `fix-legacy-roles` for roles). Check for accounts named `admin`, `test`, `demo`.
* **Passwords:** new passwords need 12+ characters, no common passwords, not the e-mail; new/reset passwords are one-time temporary passwords that must be changed at first sign-in. Ask every existing admin to change their password once after deployment (there is no forced change for old accounts: **[decision]** whether to force it by running `issue-temp-password` per account).
* **Recovery:** `scripts/adminRecovery.js` (`status`, `fix-legacy-roles`, `restore-owner`, `issue-temp-password`) is dry-run by default and needs `--apply --confirm-database=<name>`. Keep it for emergencies; it needs the database address, so only the owner can run it.
* Forgot-password by e-mail **does not exist** (decision D6). A locked-out owner uses the recovery command.

## D. Public route protection

| Route group | Rate limit today | Recommendation |
|---|---|---|
| Admin sign-in | **yes**: per address 10 min + account lock after repeated wrong passwords, **now stored in the database** and survives restarts | none |
| Booking look-up, self-cancel, split claims | **yes** (90 / 20 / 30 per 10 min) | none |
| Booking create, quote, coupons/validate, visitors register/login/google, community post/like/comment, chat send, find-players, zone enquiries, registration status lookup | **yes, [done in code]** (commit `c18f966` and later): one limiter per address, default 120 writes per 10 minutes (`RATE_LIMIT_PUBLIC_WRITE_MAX`), chat 300 (`RATE_LIMIT_CHAT_MAX`). A test walks every public write route and fails if one is neither covered nor on its own limit | **[owner decision]** only the numbers: a college or office sharing one address may need a higher value; set the two variables on Render if so |
| Body size | Express default (100 KB) for most routes, 1 MB for zone enquiries | keep |

## E. Required database indexes and start-up guards
* **Booking**: a unique index on the booking slot key is **required**. The server checks it at start and refuses bookings if it is missing (`docs/booking-index.md`). `autoIndex` is off for Booking on purpose. At every start the server checks the index and, if it is missing and the database user is allowed, **creates it itself** after looking for clashes; if the user may not create indexes (as with the test account), or old data clashes, booking is **paused** (answers 503, a clear line in the log, retried every minute) until the index is created by hand in Atlas (**[owner action]** if that happens). Tested: the check against the real test database; the creation path offline only (the test account cannot create indexes).
* **New collections** created automatically on first write (no action, but note them for backups): `adminalerts` (unique sparse `dedupeKey`, 90-day TTL on `createdAt`), `loginthrottles` (TTL on `expireAt`), existing `auditlogs` (append-only in code; **[decision]** also use a database role that has no update/delete on `auditlogs` for real tamper-resistance).
* Startup: the server connects, checks the booking index, restores saved sign-in locks, then listens. If the lock restore fails it logs a warning and continues (locks stay in memory only until the next restart).
* After rotating the database user, make sure the new user can read/write the app database; it also needs permission to create indexes at least for the first start (or create the index by hand, see `backend/docs/booking-index.md`).

## F. Backup and recovery readiness
* **[owner action]** Atlas: confirm continuous backups / daily snapshots are on and test a restore into a **separate** cluster before release. The free tier (M0) has **no** automatic backups: take a manual export (`mongodump`) first.
* Before deploying: export the production database once and keep it somewhere private. No migration is run by the new code; new fields are optional and old bookings/admins keep working (legacy payment model, missing role = owner).
* Rollback of code is safe (see `DEPLOYMENT_PLAN_AND_ROLLBACK.md`); new collections are ignored by the old version.

## G. Decisions waiting for the owner
1. Keep `BOOKING_LEGACY_PHONE_ACCESS` on (default, old bookings reachable by phone) or switch off after the old ones expire.
2. Rewrite Git history to remove the leaked file, or rely on rotation only (A1).
3. Public write-route rate limits are now in the code (section D); only the numbers are for the owner to confirm.
4. Force every existing admin to change their password.
5. `npm audit fix` was applied to `turf/` on this branch (no breaking upgrades): `npm audit` now reports **0** findings in `backend/`, `admin/` and `turf/`; `vite build` passes and the checkout/booking/registration pages were clicked through in a browser against the test backend. A fresh `npm ci` + build on Vercel preview is still the real proof.
6. Phone-number identity for players (no OTP) remains: adding OTP needs an SMS provider (new external service).

## H. Secret scan result
Scanned the 28 changed and new files of this branch (code, tests, docs) for connection strings with credentials, JWT-shaped strings, private keys, cloud keys and long secret assignments: **nothing found** [V] (the only match is the placeholder `replace-with-a-long-random-string` in `backend/.env.example`). **Exception, already in Git:** the tracked `backend/.env` described in A1 (not part of this branch's changes, found by listing tracked files; values never opened). Test-run launchers keep test settings outside the repository.

## I. Preparing to stop tracking `backend/.env` (not done; owner approval needed)
Verified: `backend/.env` is **still tracked** in Git (first added in commit `bcb0c2f`) even though `.gitignore` lists `.env`. Values were never read or printed. Steps, in this order, only after A2 and A3 (rotation) are finished:
1. Make sure every value the app needs is saved in Render's environment (so the live service does not depend on the file in the repository).
2. On the release branch run `git rm --cached backend/.env` and commit. This stops tracking the file and keeps the copy on disk. **Do not run it before step 1**, because a later deploy would then start without the file.
3. Anyone who already cloned still has the old file; rotation (A2, A3) is what makes it harmless. Rewriting history (`git filter-repo`) is a separate, risky step that changes every commit id and needs a force-push; it is **not** being done without the owner's written approval.
4. Add `backend/.env.example` (already present, placeholders only) to the README as the way to set up a new computer.

## J. Reviewed in this release pass
* Registration deadline is now enforced on the server (open through the end of the deadline day, India time; `403 DEADLINE_PASSED`).
* The player site no longer says money was taken online: checkout now says "Confirm booking", "No money is taken online", and the receipt says "Payment due at the venue" until an admin records a payment.
* Player site dates now use the visitor's local calendar day (a bug showed yesterday's date between 00:00 and 05:30 India time).
* Real Google sign-in, rotation of any secret, Render/Atlas/Vercel settings and the Git history decision remain **owner actions** (sections A, B, E, F).
