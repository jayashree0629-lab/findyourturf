# Which database does the app use? (read-only findings, 2026-12-16)

No connection string, password or secret was displayed. Only cluster ids and database names are listed.

## What the owner decided
Atlas account `the Atlas owner account`, project `Find_Your_Turf`, `Cluster0` (host ending `<new-cluster-id>`), database `test`: the database Kanishka copied and told the team to connect to. This is the intended target. It is on the **Free** tier with **Backups OFF**.

## What was found
| Place | Cluster id | Database |
|---|---|---|
| `backend/.env` in the release copy and in the original folder (this file is tracked in Git, commit `bcb0c2f`) | `<old-cluster-id>` | none named, so MongoDB's default `test` |
| Security copy `backend/.env.newdb` (read-only user) | `<new-cluster-id>` | `test` |
| Render environment | **not readable by me** (no Render access, by rule) | unknown |
| What the live site actually serves | compared by data, see next row | |

**Data comparison (read-only counts):** the live site `/api/turfs` returns **33** turfs. Kanishka's copy (`<new-cluster-id>`, `test`) holds **23** turfs. **No turf id appears in both.** The copy also has only 4 bookings, 1 visitor, 1 admin, 6 events, 0 registrations. So the live site is **not** reading this copy: it serves a different, larger dataset. That agrees with the note from 2026-12-14 that Render points to `<old-cluster-id>`.

## Why this matters
If Render's `MONGODB_URI` is changed to `<new-cluster-id>`, the live site would immediately show the **copy's** data: different turfs, almost no bookings and players. Real bookings and player accounts on the current live database would not be visible, and nothing is moved automatically. The password in the leaked file belongs to the `<old-cluster-id>` cluster, so rotating *that* password requires access to the Atlas account that owns it.

## Decisions needed from the owner (nothing changed yet)
1. Is the live data on `<old-cluster-id>` still needed (real bookings, players, registrations)? If yes, the data must be exported from there and loaded into `<new-cluster-id>` **before** switching Render, or the switch must not happen.
2. If the live data is not needed (the copy is meant to be the new start), confirm in writing that switching Render to `<new-cluster-id>` and starting from the copy's data is intended.
3. Either way: a manual export first (`ATLAS_MANUAL_BACKUP_INSTRUCTIONS.md`), a new database user for `<new-cluster-id>` with its own new password, and the old leaked cluster's password changed or the cluster switched off by whoever owns it.
