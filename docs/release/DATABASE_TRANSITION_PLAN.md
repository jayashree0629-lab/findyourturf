# Plan: make Kanishka's database the main FindYourTurf database

> Published copy: the Atlas owner e-mail, the full-admin user name and the new cluster id are replaced by placeholders. The complete version is kept privately by the owner.

Target (decided by the owner): Atlas `the Atlas owner account`, project `Find_Your_Turf`, `Cluster0` (host ending `<new-cluster-id>`), database `test`. The old live cluster (`<old-cluster-id>`) holds dummy data and is **not** migrated. **Nothing in this plan has been done.** Render, Atlas credentials and the live application are unchanged. Every step marked **[APPROVAL]** waits for the owner's exact "yes" for that step. No secret appears in this document; secrets are typed only into Atlas and Render by the owner.

## 1. Compatibility check (read-only, done 2026-12-16) [V]
| Check | Result |
|---|---|
| Collections in the database without an app model | none (20 collections, all known) |
| Records checked against the current app schemas (in memory, nothing written) | **63 of 63 valid**, no unknown fields |
| Collections the app creates on first use | `adminalerts`, `auditlogs`, `loginthrottles` (new in P1-P4; additive) |
| Data: 23 turfs (match the app's verified list exactly), 17 add-on services, 4 bookings, 6 events, 1 visitor, 1 admin, 2 chat messages, 4 owner notifications, 5 add-on bookings | all readable by the app |
| Bookings: 4, all old-style (no `slotKey`), 0 clashes | the Booking safety index can be created without touching them; payment ledger fields absent so they show as "Not verified" (expected) |
| Booking safety index `unique_active_slot` | **missing in this database** (only the old non-unique helper index exists). The server creates it itself at start if the database user may create indexes; it is additive and never deletes data. Until it exists, new bookings answer 503 "paused" |
| Admin accounts | 1 account, valid e-mail, no role (the app treats a missing role as Owner). Its password is **not known to me**; see section 4 |
| Atlas network access | `0.0.0.0/0` (anywhere) plus one named test address; Render can connect, but it relies on the password alone |
| Atlas database users | `fyt_readonly` (read), `fyt_test_readonly`, `fyt_test_writer` (limited role), `the Atlas full-admin user` (**atlasAdmin**). **No user suited to the app exists**; the app must not use the admin user |
| Atlas plan | Free (512 MB, 9.65 MB used), **Backups OFF** |

## 2. The start-up seed problem, now fixed in code
The turf and add-on seed scripts ran on **every** start and could delete duplicate turf rows, overwrite a venue's weather location, reset statuses and re-create venues or add-ons an admin had removed or renamed. That conflicts with "never delete or overwrite Kanishka's records". Fixed (`utils/startupSeeds.js`, `server.js`, 2 tests, full suite 466/466): they now run **only** when `STARTUP_SEEDS=on` is set on purpose. Left unset (the plan), the server logs "start-up seeds are off" and does not touch turfs or add-ons. The first-owner seed already did nothing when an admin exists. Against this data the seeds would currently have changed almost nothing (23 of 23 turf names and 17 of 17 add-ons already present, no duplicates), but the switch removes the risk for later.
**Important order:** the new code must be live **before** Render is pointed at the new database, otherwise the old code would run its seeds on Kanishka's data.

## 3. Render settings to prepare (names only; values are entered by the owner in Render)
| Variable | Action |
|---|---|
| `MONGODB_URI` | **new** address of `<new-cluster-id>` with the **new app user** (section 5, step 2) and the database name `/test` written explicitly in the address |
| `JWT_SECRET` | **new** random value, 64+ characters (the old one is public) |
| `PHONE_HASH_SALT` | **new** random value, set once and **never changed again** (see section 4) |
| `CLIENT_ORIGINS` | exact addresses of the player site and the admin site, comma separated, no trailing slash |
| `NODE_ENV` | `production` |
| `TRUST_PROXY_HOPS` | leave unset (default 1 is right for Render); verify afterwards |
| `STARTUP_SEEDS` | **do not set** |
| `SEED_ADMIN_*` | do not set (an admin already exists) |
| `MONGODB_USERNAME`, `MONGODB_PASSWORD` | remove if present (unused by the app, old leaked login) |

## 4. How sessions and `PHONE_HASH_SALT` are preserved or not
* **Players have no JWT.** Players are identified by mobile number plus the saved profile in their browser. `JWT_SECRET` only signs **admin** sign-in tokens (`routes/authRoutes.js`, `middleware/authMiddleware.js`). Changing it signs admins out once; no player session is affected.
* **`PHONE_HASH_SALT`** (`utils/phone.js`) turns a mobile number into the anonymous player id used for community posts, chat and find-players. The id must stay the same forever or players lose "my posts / my chats". Today's data in the target database that depends on it is tiny (2 chat messages, 0 posts, 0 player requests), and the old live data is dummy. So the safe rule is: **set `PHONE_HASH_SALT` explicitly now to a new random value, write it down in a private place, never change it.** Because it is separate from `JWT_SECRET`, `JWT_SECRET` can be rotated at any time afterwards without touching player ids. (If the 2 existing chat messages matter, tell me and I will check which salt created them before you pick the value.)
* After the switch every admin token from the old database is invalid (the ids do not exist), so **all admins must sign in again**. The target has one admin account whose password I do not know. If nobody knows it, an Owner temporary password is issued with the recovery command `node scripts/adminRecovery.js issue-temp-password` (dry run first; the apply step writes one account and needs your approval).
* Players from the old live site (dummy data) are not in the new database: they sign up again with their number. Their saved bookings and registrations on the old site are gone from view. Accepted by the owner.

## 5. Sequence. Each numbered step needs its own approval; nothing is started
0. **Export a backup of the target** (read-only, no production change). Instructions: `ATLAS_MANUAL_BACKUP_INSTRUCTIONS.md`. Verify it ends with `VERIFY PASSED`; keep two private copies. *Atlas has no snapshot to fall back on, so this is the only restore point.* **[APPROVAL: to run it with the existing read-only user into a private folder you name]**
1. **Atlas: create the app database user** `fyt_app`: built-in role `readWrite` on database `test` only, with a strong generated password that only goes into Render. **[APPROVAL; Atlas change, adds a user, touches no data]**
2. **Push the code** (backend with the seed switch, plus admin and player sites) to `jayashree0629-lab/findyourturf` and **deploy the backend first, still pointing at the old database** (new code, old data, seeds off). Check Render logs: starts, "start-up seeds are off", no errors. **[APPROVAL: push, then deploy; follow `GITHUB_PUSH_CHECKLIST.md`]**
3. **Render: change the variables in section 3 in one save** (one restart). **[APPROVAL; production change]**
4. **Read the Render log** (no secrets shown): expect "MongoDB Atlas Connected Successfully", "start-up seeds are off", the booking index created or present, **no** "BOOKING PAUSED", the "TURF HUB BACKEND" banner.
5. **Read-only smoke test:** the turf list returns 23 turfs, the visitor config answers, an admin signs in. Creating a test booking is a write into the main database: only with your approval, and it is cancelled afterwards.
6. **Deploy the player and admin sites** (they already point to the same Render address) and click through `PLAYER_SITE_REGRESSION_CHECKLIST.md`. **[APPROVAL]**
7. **Tighten Atlas:** replace `0.0.0.0/0` with Render's outbound address ranges for the service's region, and stop using the `atlasAdmin` user for anything the app does. **[APPROVAL]**
8. **Old cluster `<old-cluster-id>`:** its login is public. Ask whoever owns that Atlas account to delete the cluster (or change its password). Not done by this project.

## 6. Rollback
* Before step 3: nothing changed; stop.
* After step 3 if anything is wrong: in Render put the **old** `MONGODB_URI` (and old secrets) back and save: the old cluster is untouched, the site returns to what it was. Anything written to the new database in between stays there (nothing is deleted).
* Deleting or restoring data in the new database is never part of rollback. A restore from the section 5 step 0 export goes into a **new empty** database after a separate approval.

## 7. Free-tier cautions
* No automatic backups: repeat the export before every release and at least weekly.
* Free clusters may pause after a long period without activity and have a 512 MB limit and 500 connections.
* Moving to a paid cluster with continuous backups is the real fix when real customers arrive.

## 8. Progress (2026-12-16)
| Step | State |
|---|---|
| 0 Backup of the target database | **done and verified** (20 collections, 63 documents, exact match against Atlas; folder outside every project and Git folder) |
| 1 Application user | **done**: custom role `fyt_app_role` (8 actions on `test`) and user `fyt_app` (that role only, Cluster0 only); permission probe **PASS** (`MISSING: none`, `EXTRA: none`) |
| 2 Push the code, deploy the backend first (still on the old database) | **next, waiting for approval** |
| 3 to 8 | not started |
Note: `dotenv` loads the committed `backend/.env` as a fallback and never overrides real Render variables, so `MONGODB_URI` must be set explicitly in Render at step 3. Untrack `backend/.env` only after Render holds every variable.
