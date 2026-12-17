# Release runbook (2026-12-16): GitHub push, database switch, Render and Vercel

This is the **current** plan. It replaces the order in `DEPLOYMENT_PLAN_AND_ROLLBACK.md` and `GITHUB_PUSH_CHECKLIST.md` (those still hold the background and the rollback table). Nothing in it has been done yet: every step below marked **APPROVAL** waits for the owner.

## Where things stand
| Item | State |
|---|---|
| Code | branch `p0-security-prep`, all work committed locally, **not pushed**; push address still disabled |
| Target database | Atlas project `Find_Your_Turf`, Cluster0, database `test` (Kanishka's existing data, 63 records) |
| Backup of that database | verified exact copy on this computer (re-verified today: 63 of 63 documents equal Atlas); **only one copy** |
| Application database user | `fyt_app` (custom role, 8 actions on `test`), permission probe PASS |
| Old live cluster | dummy data, not migrated, to be deleted by its owner at the end |
| Git history | the 29 unpushed commits were cleaned of the Atlas owner e-mail, admin user name and both cluster ids; a **local-only** backup branch `backup/p0-security-prep-before-clean` holds the old version: **never push it** |
| Tests | backend 470/470, admin 5/5, mobile 9/9 + production bundle + Expo doctor 21/21, builds pass (see `FINAL_TEST_RESULTS.md`) |

## Rules that stay in force
* Push **only** `p0-security-prep` to `jayashree0629-lab/findyourturf`. Never `git push --all`, `--mirror` or `--force`; never to anyone else's repository.
* Never type a password or connection string into chat; paste secrets only into the host's own settings page.
* Keep Atlas Network Access `0.0.0.0/0` until a fixed address exists (Render's free plan has none).

## Step 1 - facts only the owner can read (no changes) - **you**
Open each page, change nothing, and tell me the answers (no secret values):
1. **GitHub** repository `jayashree0629-lab/findyourturf`: Public or Private? Settings > Branches: is `main` protected?
2. **Render** service for the backend: Settings > *Branch* (which branch deploys?), *Auto-Deploy* (on/off), *Root Directory* (should be `backend`), and the **names** of the environment variables that exist. Is `MONGODB_URI` among them? (If not, the live server is reading the committed `backend/.env`, which changes how step 7 must be done.)
3. **Vercel**: the two projects (player site, admin site): which branch is Production, and is `VITE_API_URL` set (name only) for Production **and** Preview?

## Step 2 - push the branch - **APPROVAL**
A new branch only; it changes neither `main` nor the saved remote setting:
```powershell
cd D:\turf\findyourturf-release
git push https://github.com/jayashree0629-lab/findyourturf.git p0-security-prep:p0-security-prep
```
Git asks for your GitHub sign-in itself. Risk: none to the live sites **unless** Render or Vercel is set to deploy this branch (step 1 answers). Vercel may build *preview* deployments of the branch; that is harmless. Undo: delete the branch on GitHub.

## Step 3 - open the pull request, do not merge - **you / me**
On GitHub open a pull request `p0-security-prep` -> `main`, read the file list, check the Vercel preview of the player and admin sites loads. Merging is step 5.

## Step 4 - Render settings needed **before** the merge - **APPROVAL, you type the values**
Merging deploys new code with `NODE_ENV=production` rules: only websites in `CLIENT_ORIGINS` may call the API. If it is empty the live sites stop working. So first add (Render > Environment):
| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `CLIENT_ORIGINS` | the exact player-site and admin-site web addresses, comma separated, no trailing slash |
| `TRUST_PROXY_HOPS` | leave unset (production default is 1, correct for Render) |
Do **not** set `STARTUP_SEEDS` or `SEED_ADMIN_*`. Do not touch `MONGODB_URI` or `JWT_SECRET` yet: this step deploys the new code on the **old** database first, so a problem can be rolled back without any data question.

## Step 5 - merge, deploy the backend on the old database - **APPROVAL**
1. Merge the pull request. Render builds the backend; Vercel builds both sites.
2. Watch Render's log for "MongoDB Atlas Connected Successfully" and the booking-index line.
3. Verify (I run this; it only reads):
```powershell
cd D:\turf\findyourturf-release\backend
node scripts/smokeReadOnly.js --base=https://<your-render-address> --origin=https://<your-player-site> --production
```
4. Rollback if anything fails: Render > Deploys > redeploy the previous deploy; Vercel > promote the previous deployment. No data is lost (the new code only adds optional fields).

## Step 6 - make the one existing admin safe **before** the switch - **APPROVAL**
The database to move to holds exactly one admin, created by the old code with its published default password. Once the live server points there, that password would be public. Right after step 5 and **before** step 7, issue it a temporary password with the official tool (this changes one existing record, so it needs your OK). The dry run shows what it would do:
```powershell
cd D:\turf\findyourturf-release\backend
Set-Content "$env:TEMP\fyt-dns.js" "require('dns').setServers(['8.8.8.8','1.1.1.1'])"
$s = Read-Host "fyt_app connection string (hidden)" -AsSecureString
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
$env:MONGODB_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)
node -r "$env:TEMP\fyt-dns.js" scripts/adminRecovery.js status
node -r "$env:TEMP\fyt-dns.js" scripts/adminRecovery.js issue-temp-password --email=<the admin e-mail from status>
# only after reading the dry run, and only with approval:
node -r "$env:TEMP\fyt-dns.js" scripts/adminRecovery.js issue-temp-password --email=<the admin e-mail> --apply --confirm-database=test
Remove-Item Env:MONGODB_URI; Remove-Item "$env:TEMP\fyt-dns.js"
```
Note the temporary password in your password manager; it must be changed at first sign-in.

## Step 7 - switch Render to the new database - **APPROVAL, you type the values**
Generate each secret locally and copy it straight into Render (nothing is shown on screen):
```powershell
-join ((1..48) | ForEach-Object { '{0:x2}' -f ([System.Security.Cryptography.RandomNumberGenerator]::GetInt32(256)) }) | Set-Clipboard
```
Run it once per secret, paste, then run again for the next one.
| Variable | Value |
|---|---|
| `MONGODB_URI` | `mongodb+srv://fyt_app:<password>@<cluster-host>/test?retryWrites=true&w=majority`, built in your password manager |
| `JWT_SECRET` | new random value (signs admin sign-ins; everyone is signed out once) |
| `PHONE_HASH_SALT` | new random value, set **once**, never changed again (the new database holds no player records yet, so nothing is orphaned) |
Remove `MONGODB_USERNAME` / `MONGODB_PASSWORD` if they exist. Saving redeploys the backend.

### Optional integrations - leave ALL of these unset until you have the credentials and say so
Names only (set in Render > Environment, values never in Git). Without them each feature stays off and says so on screen. Details: `AUTH_AND_EMAIL_SETUP.md`, `RAZORPAY_SETUP.md`.
| Feature | Render variables | Site / app variables |
|---|---|---|
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID` | Player site (Vercel): `VITE_GOOGLE_CLIENT_ID`; app: `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` |
| Text-message codes | `SMS_PROVIDER` + `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` **or** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`; later `PLAYER_OTP_REQUIRED=true` | none |
| E-mail | `EMAIL_PROVIDER`, `RESEND_API_KEY` **or** `BREVO_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `ADMIN_SITE_URL` | none |
| Razorpay (test keys only) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | none |
Never set `SMS_PROVIDER=mock`, `EMAIL_PROVIDER=mock`, `RAZORPAY_MOCK` or `FYT_TEST_MODE` on Render: the server refuses them in production.

## Step 8 - production verification - **me, read-only**
1. `smokeReadOnly.js` as in step 5 (all checks pass).
2. Public turf list shows Kanishka's venues (23 expected) instead of the old 33.
3. Sign in to the admin site with the temporary password, change it, open Dashboard, Payments, Players, Registrations, Settings (it now shows the real server address and "Remote server").
4. Admin > Dashboard > system: booking safety status says the Booking unique index exists (created at first start; if not, bookings pause with a clear message; see `backend/docs/booking-index.md`).
5. Reconcile: `GET /api/admin/payments/reconcile` says consistent.
No test booking is made on the live database; make one yourself only if you want.

## Step 9 - rollback of the switch
Put the previous `MONGODB_URI`, `JWT_SECRET` and (if it was set) `PHONE_HASH_SALT` back in Render. Nothing was written to the old database during the switch; the new database only gained the three new collections and indexes.

## Step 10 - afterwards
* Separate pull request: stop tracking `backend/.env` (`git rm --cached backend/.env` and ignore it). Only after Render holds every variable, because Render may be reading that file today (step 1).
* The old cluster's owner deletes it (its password is in the public history of `main`; deleting the cluster is the real fix).
* Make a **second** copy of the backup on a different disk or cloud drive. Atlas free tier has no automatic backups: repeat `scripts/backupExport.js` before risky changes.
* Mobile app: needs an Expo account, a project id and a signing key before a store build (`MOBILE_APP_COMPLETION_REPORT.md`); not required for the website release.
