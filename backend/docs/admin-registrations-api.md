# Tournament registrations: API contract (P4 Step 4)

For the admin-site developer. Everything here is **backward compatible**: the old calls (`/api/registrations…`, `/api/events…`) still work with the same request and response shapes, and only gain the behaviour and optional extras described below. Sign in as usual (`Authorization: Bearer <admin token>`). Roles: **Owner / Manager / Staff** (a legacy account without a role counts as Owner). Staff-only differences are called out per route. The full permission table is in `admin-roles.md`.

Errors are `{ success:false, message, code? }`. Refusals for a role are **403** `code: "FORBIDDEN"`.

---

## 1. How seats, the waiting list and the counter work

* An event allows `maxTeams` teams (default 16).
* A registration in status **Pending** or **Confirmed** *holds a seat*. **Waitlisted** and **Cancelled** do not.
* `event.registrationsCount` is **the number of seat holders** (it used to count every registration ever made, even cancelled ones; old events are corrected automatically the next time someone registers, or in bulk with *repair counters*).
* The seat is taken with one atomic database step that also checks the limit, so many people registering at the same moment can never take more seats than there are.
* When the event is full a new registration is **saved as `Waitlisted`** (first come, first served). The player still gets **201**; the reply says `waitlisted: true` and "…on the waiting list…".
* A freed seat (cancel, delete, move to Waitlisted) is **not** given to the waiting list automatically. An Owner/Manager promotes the next team on purpose (`promote-next`) or edits a status. Nobody is moved without an admin deciding it.
* Moving a team from Waitlisted/Cancelled to Pending/Confirmed needs a free seat, otherwise **409 `EVENT_FULL`** and nothing changes.
* Lowering `maxTeams` below the teams already in changes nobody's place (new teams simply wait).
* **Registration deadline:** unchanged. It is shown to players but still not enforced by the server (enforcing it would change existing behaviour; say if you want it).

## 2. Duplicate registrations

In one event, a **live** registration (Pending, Confirmed or Waitlisted) blocks a second one with the **same team name** (capitals and extra spaces ignored) or the **same captain mobile number** (`98765 43210`, `+91…`, `0…` all count as the same). A Cancelled registration does not block. The same rule applies when an admin edits a team name or captain number (`PUT /api/registrations/:id` → 409). The refusal is **409** `{ success:false, code:"DUPLICATE_REGISTRATION", message }`; the message never shows anything about the other team. Two identical requests arriving together: one is accepted; the other step aside (its record is kept as *Cancelled* with a note, never erased).

## 3. Public: register a team (unchanged request)

`POST /api/registrations` (no sign-in) – same body as before.

| Result | When |
|---|---|
| **201** `{ success, message, waitlisted, registration }` | accepted. `registration.status` is `"Pending"` or `"Waitlisted"`. Internal fields (`feeEntries`, `adminNote`, …) are never in this reply. |
| 400 | bad details (as before) |
| 403 `PLAYER_BLOCKED` | the captain's number is blocked (Step 3) |
| 403 | event is Ongoing / Completed / Cancelled (closed) |
| 404 | unknown event, **or an archived event** |
| **409** `DUPLICATE_REGISTRATION` | see section 2 |

## 4. Admin: list, summary, one registration

### `GET /api/admin/registrations`  (all roles, logged)
Query (all optional): `event=<id>`, `status=Pending|Confirmed|Waitlisted|Cancelled`, `fee=unpaid|received|waived|refund_due`, `q=<text>` (team or captain name; the **exact** captain number in any format; owners/managers may also search part of a number or an e-mail), `archived=true|false` (events that were deleted/archived), `sort=newest|oldest`, `page` (default 1), `limit` (default 20, **max 50**).
Response: `{ success, registrations:[…], total, page, limit, hasMore, contactHidden }`. A bad value is **400** `code:"INVALID_QUERY"`. Typed text is plain text, never a pattern.

Each item: `id, event:{id,eventName,sport,eventDate,archived}, teamName, captainName, captainPhone, captainEmail, contactHidden, teamSize, playersListed, status, source, fee, createdAt, updatedAt`.
`fee` = `{ fee, received, refunded, net, due, status, waived }` where `status` is one of `No fee, Unpaid, Partly paid, Paid, Waived, Refund due, Refunded, Cancelled`.
**Staff:** `captainPhone` is `******3210` and `captainEmail` is `a***@x.com` in the list (`contactHidden:true`).

### `GET /api/admin/registrations/:id`  (all roles, logged)
The list item plus: `players:[{name,phone}]`, `waitlistPosition` (1 = longest waiting, or null), `fee.entries:[{id,kind,amount,method,reference,note,by,at}]`, and `adminNote` (**Owner/Manager only**).
**Staff** see the captain's number and e-mail in full here (front-desk work) but the other team members' numbers are masked. Unknown or malformed id → 404.

### `GET /api/admin/registrations/summary`  (all roles, logged)
Query: `event=<id>`, `archived=exclude|include|only` (default `exclude`), `page`, `limit` (max 50).
Response: `{ success, events:[{ event:{id,eventName,sport,eventDate,status,entryFee,archived,archivedAt}, seats:{max,taken,free,full}, counts:{pending,confirmed,waitlisted,cancelled,total}, counter:{stored,actual,drift}, fees:{received,refunded,held,waived} }], total, page, limit, hasMore }`.
`counter.drift:true` means the stored number is wrong (use *repair counters*). **Staff:** `fees` is `{ received:null, …, financialsHidden:true }` (no money totals).

## 5. Admin: change a registration (existing route, extended)

`PUT /api/registrations/:id`  
* `registrations.edit` (Owner/Manager): `teamName, captainName, captainEmail, captainPhone, teamSize, players, status, adminNote` (≤ 500 characters, "" clears it). `status` may now also be `"Waitlisted"`.
* **Staff** may send exactly `{ "status": "Confirmed" }` and nothing else (as before). Confirming a team that has no seat while the event is full is refused (409 `EVENT_FULL`).
* Seat rules (section 1) apply. **409** `CHANGED` = someone else changed it a moment ago; reload and retry.

`DELETE /api/registrations/:id` (Owner/Manager) – unchanged (hard delete of one registration), but a seat is given back only if the team held one, and the counter never goes below 0. Prefer **Cancelled** for history.

`GET /api/registrations` and `GET /api/registrations/event/:eventId` – unchanged full lists. New optional `?status=` and `?page=&limit=` (limit ≤ 200); when paging, the total is in the `X-Total-Count` response header. (The new `/api/admin/registrations` list is the better one for screens.)

### Waiting list: `POST /api/admin/registrations/events/:eventId/promote-next`  (Owner/Manager)
Moves the team that has waited longest to **Pending** if a seat is free. 200 `{ registration }`; **409** `EVENT_FULL` (no free seat) or `NO_WAITLIST`.

## 6. Entry fee record-keeping (no online payment)

Nothing here charges anyone. An admin **records** money that was handed over or given back. Each record is a permanent line (who, when, how much, method `Cash|UPI|Card|Other`, reference ≤ 80, note ≤ 200); totals change in the same database step as the line. Fee = the event's `entryFee`.

| Call | Who | Body |
|---|---|---|
| `POST /api/admin/registrations/:id/fees` | **all roles** | `{ amount, method?, reference?, note?, payerName?, requestId? }` |
| `POST /api/admin/registrations/:id/fee-refunds` | Owner/Manager | same |
| `POST /api/admin/registrations/:id/fee-waiver` | Owner/Manager | `{ waived: true|false, note? }` |

* Payment: only for **Pending/Confirmed** teams, never more than the fee still to receive, not while waived.
* Refund: never more than received minus already refunded; allowed after the team was cancelled (shows as **Refund due** until paid back).
* Waiver: only while no money is held; can be undone.
* `requestId` (6–64 letters, digits, `_`, `-`) makes a request safe to repeat: the second one answers **200** `{ duplicate:true }` and records nothing.
* Success: **201** (or 200 when repeated/no change) `{ success, message, registration }` with the same detail shape as `GET /:id`.
* Refusals (409 unless noted): `NO_FEE` (event has no fee), `NOT_ACTIVE` (waitlisted/cancelled), `OVER_FEE` / `FEE_PAID` (+ `maxAllowed`), `FEE_WAIVED`, `OVER_REFUND` (+ `maxAllowed`), `MONEY_HELD` (waiver while money held); 400 `INVALID_AMOUNT`, `INVALID_WAIVER`.

## 7. Repair the seat counter (Owner/Manager)

`POST /api/admin/registrations/repair-counters` body `{ eventId?, dryRun?, confirm? }` (no `eventId` = every event).

* **It is a DRY RUN by default**: with no body, `{}`, or `dryRun:true` it only reports what it would change.
* To apply, send **both** `dryRun:false` **and** `confirm:"apply-repair"`. Anything else that asks to apply (`dryRun:false` alone, another confirm word) is refused with **400 `CONFIRMATION_REQUIRED`** and nothing changes.
* Response `{ success, dryRun, checked, changed, events:[{eventId,eventName,before,after}], message }`. Recounts Pending+Confirmed per event. Dry runs and real runs are both written to the activity log (counts only, never personal details).
* Staff: 403.

## 8. Deleting an event never deletes registrations

`DELETE /api/events/:id` (Owner/Manager, `events.delete`):

| Situation | Result |
|---|---|
| No registrations at all | event removed (as before) → 200 `{ archived:false }` |
| Only cancelled registrations | event **archived**, registrations kept → 200 `{ archived:true, registrationsKept }` |
| Live registrations (Pending/Confirmed/Waitlisted) | **409** `EVENT_HAS_REGISTRATIONS` `{ registrations:{live,total} }`, nothing changed. Repeat with **`?confirm=archive`** after an admin has seen the numbers → archived. |

An **archived** event is hidden from players (`GET /api/events` omits it, `GET /api/events/:id` is 404) and closed to new registrations, but its registrations and personal details stay in the database and stay readable by admins (`GET /api/admin/registrations?archived=true`, `/summary?archived=include|only`). The matching tournament record is kept too. **The public tournament bracket of an archived event is hidden as well**: `GET /api/tournaments/:eventId` answers 404 for it (also by direct id). Signed-in admins of any role read it with `GET /api/tournaments/:eventId/admin` (permission `tournaments.view`); the admin write routes keep following their own permissions.
`POST /api/events/:id/restore` (Owner/Manager) brings it back (404 if it is not archived).

`POST /api/events` and `PUT /api/events/:id` now **ignore** `registrationsCount`, `deletedAt`, `deletedBy` in the body (the server owns them).

## 9. Privacy and the activity log

* Staff never see a captain's phone/e-mail in lists or search; one opened registration shows the captain's contact (front desk) but not team members' numbers or the private note.
* Searching by part of a number or by e-mail is for Owner/Manager only.
* Writes, refusals and views are written to the append-only activity log with a fixed wording (for example `entry fee payment recorded`, `status Pending -> Confirmed`, `event archived, 3 registration(s) kept`, `repaired seat counters: 1 of 4 event(s) needed a fix`) and **never** phone numbers, e-mails, team names, references or notes.

## 10. Known limits

* Blocking a player (Step 3) follows the mobile number: another number can bypass it.
* Duplicate detection compares team name and captain number only, not team members.
* New lookup indexes (`event + status + createdAt`, `captainPhoneKey`) are declared on the model; they are built when the real server starts (the test database account cannot create indexes, so they were not exercised there). Until they exist, lookups still work, just slower on very large lists.
