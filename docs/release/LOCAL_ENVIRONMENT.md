# Local environment (which database and API each app uses on this computer)

| App | Local settings file (all git-ignored) | Points at |
|---|---|---|
| Backend | `backend/.env.local` | the intended main database: Atlas project `Find_Your_Turf`, Cluster0, database **`test`**, user `fyt_app`; port 5000 |
| Player site | `turf/.env.development.local` | `http://127.0.0.1:5000` |
| Admin site | `admin/.env.development.local` | `http://127.0.0.1:5000` |
| Mobile app | `mobile/.env.local` | `http://127.0.0.1:5000` (emulator: run `adb reverse tcp:5000 tcp:5000` once) |

* `backend/.env.local` is read **before** the committed `backend/.env`, so it wins. Real environment variables (Render) win over both. The committed `backend/.env` still points at the **old** cluster and is only a fallback: without `.env.local`, a local server would hit the old cluster.
* `MONGODB_URI` in `.env.local` is left **empty** until you fill it. An empty value makes the server refuse to start instead of falling back to the old cluster.
* **`findyourturf_test` is for automated tests only.** Tests and the guarded test launchers set their own address; never put it in `.env.local` (the tool refuses it).
* Local development against the main database **writes real data** (bookings, players). Use it to look and to test admin screens; do not create real players or bookings from a local server (their anonymous ids depend on `PHONE_HASH_SALT`, which is only chosen on Render). Never set `STARTUP_SEEDS` locally.

## Save the database address (once) - the password stays in your hands
In your password manager build `mongodb+srv://fyt_app:<password>@<cluster-host>/test?retryWrites=true&w=majority`, then in PowerShell:
```powershell
cd D:\turf\findyourturf-release\backend
$s = Read-Host "fyt_app connection string (hidden, not shown or saved anywhere else)" -AsSecureString
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
$env:LOCAL_MONGODB_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)
node scripts/localDatabase.js set
Remove-Item Env:LOCAL_MONGODB_URI
node scripts/localDatabase.js check
```
`set` refuses a wrong database, another user, `findyourturf_test`, or the old cluster, and never prints the password. `check` connects the way the server does and reports the cluster, database, user, roles and record counts; it writes nothing.

## Start things locally
```powershell
cd D:\turf\findyourturf-release\backend; npm run dev        # backend on http://localhost:5000
cd D:\turf\findyourturf-release\turf;    npm run dev        # player site
cd D:\turf\findyourturf-release\admin;   npm run dev        # admin site
```
