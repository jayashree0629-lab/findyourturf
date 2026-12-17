# Recommended deployment order and rollback plan

> **Superseded for the order of steps by `RELEASE_RUNBOOK.md`** (the database is now Kanishka's existing one, with its own application user). The rollback table below is still valid.

**Nothing has been deployed or pushed.** The branch `p0-security-prep` exists only on this computer; its push address is disabled on purpose. This plan is for the owner to approve first.

## 0. Before anything (owner)
1. Read `SECURITY_AND_DEPLOYMENT_CHECKLIST.md` and answer its decisions (section G).
2. Take a **backup** of the production database (Atlas snapshot or `mongodump`), stored privately. Check you can restore it.
3. Rotate the exposed secrets (checklist A) **in a quiet period**, in this order: set `PHONE_HASH_SALT` = old `JWT_SECRET`; set the new `JWT_SECRET`; new database password. Admins will be signed out once.
4. Fill the Render environment (checklist B), especially `CLIENT_ORIGINS` with the exact site addresses.
5. Make sure **only** the owner's trusted people have admin accounts (checklist C).

## 1. Order of release
| Step | What | Why this order | Check before moving on |
|---|---|---|---|
| 1 | **Backend** to Render (this branch's `backend/`) | new backend is backward compatible with the current sites; the player site's booking key needs the new backend | Render logs show "MongoDB Atlas Connected Successfully", the "TURF HUB BACKEND" banner, and **no** line saying booking is paused; a line "Restored N saved sign-in counter(s)" appears only when locks were saved. `GET /api/visitors/config` and `GET /api/turfs` answer 200 |
| 2 | Smoke test the live backend with **read-only** calls | prove nothing broke | public list calls 200; an admin signs in and sees the dashboard; no CORS errors from the sites |
| 3 | **Player website** to Vercel | must come **after** step 1 so the booking key is understood | follow `PLAYER_SITE_REGRESSION_CHECKLIST.md` on the preview URL first, then production |
| 4 | **Admin website** (this branch's `admin/`: payments, refunds, players, team, registrations, reports, activity log, notifications) | needs the new backend from step 1; the old admin site keeps working with the new backend but cannot record payments | follow `ADMIN_UI_INTEGRATION_STATUS.md` (sign in as Owner, Manager, Staff and check each page; Staff must not see totals or full phone numbers) |
| 5 | **Mobile app**: optional, after steps 1-4 | the app sends the booking key and `endTime`, so the new backend must be live first; it needs a signed build (Expo account, owner decision on the package name) | `MOBILE_APP_COMPLETION_REPORT.md` |

Why the order matters: if the **player site went first**, it would send `X-Booking-Key` to a backend that ignores it: bookings made in that window have no key and stay reachable only by phone (not lost, just not protected). If the **admin site goes before the backend**, it would call routes that do not exist yet.

## 2. What the new backend does to existing data (nothing destructive)
* No migration script. New fields are optional; old bookings count as the "legacy" payment model (shown "Not verified"); admins without a role count as Owner; old tournaments/registrations keep working (counter repair is a separate, dry-run-by-default tool).
* New collections appear on first use: `adminalerts`, `loginthrottles`; `auditlogs` keeps its history.
* At start the server verifies the Booking unique index and creates it if missing (checklist E). If it cannot (no permission, or clashing old data) it still starts but **refuses new bookings** with 503 and says why in the log; it re-checks every minute, so creating the index by hand (`backend/docs/booking-index.md`) re-opens booking without a restart.

## 3. Rollback plan
| Situation | Action | Data impact |
|---|---|---|
| Backend misbehaves after release | In Render, redeploy the **previous successful deploy** (Render keeps them). The old code ignores the new fields/collections | none lost; alerts and lock list simply unused; anything admins recorded as payments stays in the booking's ledger fields and is ignored by old code (old code would show those bookings with its old `amountPaid` view) |
| Player site problem | In Vercel promote the previous deployment | none |
| Admin locked out | `node scripts/adminRecovery.js restore-owner --email=<address>` (dry run first, then `--apply --confirm-database=<name>`) or ask another Owner for a temporary password | none |
| Wrong secret rotation | restore the old value in Render; `PHONE_HASH_SALT` must stay equal to whatever value was `JWT_SECRET` when players' ids were made | none |
| Database damaged | restore the snapshot from step 0.2 into a **new** cluster, check, then switch `MONGODB_URI` | rollback to snapshot time |
| Index missing | follow `backend/docs/booking-index.md`; new bookings stay paused until fixed (this protects against double bookings); looking, cancelling and the admin site keep working | none |

Rollback of the **code** is always safe; rollback of **data** needs the backup. A rolled-back backend after a player-site release still serves the site (booking key header is ignored).

## 4. After release (first day)
* Watch Render logs for errors; open the Activity log page (Owner) and check sign-in failures look normal.
* Reconcile: `GET /api/admin/payments/reconcile` should say consistent.
* Remove `SEED_ADMIN_PASSWORD` from Render if it was set.
* Ask each admin to change their password.
