# Manual backup of the Atlas database (Free tier has no automatic backups)

Cluster: Atlas project `Find_Your_Turf`, `Cluster0` on the **Free** tier, **Backups: OFF** (checked 2026-12-16 in the Atlas console, read-only). A Free cluster can never have snapshots, so the only safety net is an export you make yourself. **Make one before any password change, database switch or deployment.**

## What the tool does
`backend/scripts/backupExport.js` (new, read-only) writes one file per collection plus `manifest.json` (document counts, checksums, index list), then `verify` re-reads the files and compares them. It only uses find / count / list-collections, so it cannot change or delete data. It never prints, saves or logs the connection address. `mongodump` is not installed on this computer, which is why this Node tool exists.

## Before you start
* Use a database user that has **read** permission. In Atlas: Database Access -> a user with the built-in role "Read any database" or read on the one database. (Creating a new read-only user is an Atlas change: do it only with your approval. It does not touch any data.)
* In Atlas, Network Access must allow the address of the computer you run this on (Add IP address -> "Add current IP address"). Remove that entry afterwards if you do not need it.
* The export holds real personal data (names, phone numbers, password hashes, bookings). Keep it on a private drive, **outside the project folder** (the tool refuses a folder inside it), and never upload, e-mail or commit it.

## Steps (PowerShell, from the `backend` folder)
1. Put the address in an environment variable **for this terminal only** (copy it from Atlas -> Connect -> Drivers; replace the password placeholder with the real one yourself). Typing it in the terminal keeps it out of any file and out of chat:
```powershell
$env:BACKUP_MONGODB_URI = Read-Host "Paste the connection string (it will not be saved)"
```
2. Export (replace the database name; Kanishka's copy uses `test`):
```powershell
node scripts/backupExport.js export --db=test --out="D:\private-backups"
```
3. Verify the folder it printed:
```powershell
node scripts/backupExport.js verify --db=test --out="D:\private-backups\test-<date-and-time>"
```
It must end with `VERIFY PASSED`. Any `FAILED` line means: do not trust this backup, export again.
4. Close the terminal (or run `Remove-Item Env:BACKUP_MONGODB_URI`) so the address is forgotten.
5. Copy the folder to a second private place (another drive or private cloud folder). One copy on one disk is not a backup.

## What a backup lets you do
Restoring is **not** part of this tool on purpose (a restore writes data). If a disaster happens, the files are standard JSON lines; a restore into a **new, empty** database is prepared and tested first, and only after your approval. Never restore over the live database.

## Tested
Run on 2026-12-16 against the read-only copy in `Cluster0` (database `test`): 20 collections, verify passed, and the output-inside-project refusal worked. The test export was written to a temporary scratch folder, not into the project.
