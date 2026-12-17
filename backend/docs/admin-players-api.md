# Admin players API (P4 Step 3) — contract for the admin UI

Everything here is enforced by the server. Use `permissions` in the profile reply to show or hide buttons; hiding is never the protection.

Base path: `/api/admin/players`. All calls send `Authorization: Bearer <token>`. Errors look like `{ "success": false, "message": "plain sentence", "code": "SOME_CODE" }` (see `admin-team-api.md` for the common 401 / 403 codes, including `PASSWORD_CHANGE_REQUIRED`).

A **player** is a registered website visitor. Their bookings, tournament registrations and add-on orders are matched by **mobile number** (the player app has no login).

## Who may do what

| | Owner | Manager | Staff |
|---|:--:|:--:|:--:|
| Search players, open a profile (`players.view`) | ✔ | ✔ | ✔ |
| See full phone number and e-mail; search by part of a number or by e-mail (`players.contact`) | ✔ | ✔ | – (hidden, see below) |
| Read and add private notes; see why a player is blocked (`players.notes`) | ✔ | ✔ | – |
| Block / unblock (`players.block`) | ✔ | ✔ | – |
| Lifetime money figures in a profile (`finance.view`) | ✔ | ✔ | – (`null`) |

### Hidden personal details (staff)
* Phone: `******3210` (last 4 digits). E-mail: `a***@example.com`. Replies carry `contactHidden: true`.
* Staff can still **find** a player by typing the **full 10-digit number** (front-desk need). Part of a number or an e-mail finds nothing for staff, so numbers cannot be read out digit by digit.
* The same hiding now applies to the older lists `GET /api/visitors` and `GET /api/users` (+ `/:id`). Bookings lists are unchanged (front desk needs the contact on a booking).

## Search — `GET /api/admin/players`

Query (all optional): `q` (name; also full phone for everyone; part of phone / e-mail for owner and manager; max 60 characters), `blocked=true|false`, `page` (default 1, max 1000), `limit` (default 20, **max 50**). Newest visit first. Search text is plain text (no patterns). More than one `q`, or a non-text value → 400 `INVALID_QUERY`.

```json
{
  "success": true,
  "players": [
    { "id": "…", "name": "Asha Kumar", "phone": "9876543210", "email": "asha@example.com", "contactHidden": false,
      "signedUpWithGoogle": true, "registeredAt": "…", "lastVisitedAt": "…", "blocked": false, "blockedAt": null }
  ],
  "total": 1, "page": 1, "limit": 20, "hasMore": false, "contactHidden": false
}
```

## Profile — `GET /api/admin/players/:id`

404 for an unknown or malformed id.

```json
{
  "success": true,
  "player": {
    "id": "…", "name": "…", "phone": "…", "email": "…", "contactHidden": false, "blocked": true, "blockedAt": "…",
    "blockedReason": "Repeated no-shows", "blockedBy": "manager@example.com",
    "notes": [ { "id": "…", "text": "Prefers evenings", "at": "…", "by": "owner@example.com", "system": false } ],
    "notesCount": 1
  },
  "permissions": { "seeContact": true, "notes": true, "block": true },
  "bookings": { "total": 12, "cancelled": 2, "totalBooked": 9600, "totalPaidRecent": 4000, "basedOnLatest": 12,
                "recent": [ { "id": "…", "turf": { "id": "…", "name": "Green Turf" }, "bookingDate": "…", "startTime": "6:00 PM", "endTime": "7:00 PM",
                              "status": "Confirmed", "totalAmount": 800, "createdAt": "…",
                              "payment": { "status": "Partially paid", "amountPaid": 300, "amountPending": 500 } } ] },
  "registrations": { "total": 1, "recent": [ { "id": "…", "teamName": "Asha XI", "status": "Pending", "event": "Winter Cup", "createdAt": "…" } ] },
  "addonOrders": { "total": 1, "recent": [ { "id": "…", "name": "Photographer", "type": "photography", "date": "…", "startTime": "6:00 PM", "quantity": 1, "total": 1500, "status": "Confirmed" } ] },
  "community": { "posts": 1, "gamesHosted": 1, "recentPosts": [ { "id": "…", "text": "first 120 characters", "sport": "Cricket", "at": "…", "hidden": false } ] }
}
```

* Each list shows the latest 20 bookings / 10 registrations / 10 add-on orders / 5 posts; `total` is the full count.
* **Staff** get the same shape **without** `blockedReason`, `blockedBy`, `notes`, `notesCount`; `bookings.totalBooked` / `totalPaidRecent` are `null` with `bookings.financialsHidden: true`; add-on `total` is `null`. Phone and e-mail are hidden. They still see `blocked`, and each booking's `payment` (what a front desk needs).
* A teammate's phone number from a split payment is never included.

## Notes — `POST /api/admin/players/:id/notes`  (owner, manager)

Body `{ "text": "…" }` (2–500 characters). → **201** `{ success, message, note: {id,text,at,by,system:false}, notesCount }`. Notes can only be **added**: there is no edit or delete. At most 200 per player (409 `NOTES_FULL`). 400 `INVALID_NOTE`.

## Block / unblock (owner, manager)

* `POST /api/admin/players/:id/block` — body `{ "reason": "…" }` (required, 3–200 characters; 400 `INVALID_REASON`). → 200 `{ success, message, player }` ("Existing bookings are not changed"). Blocking twice changes nothing (the original reason stays). A system note "Blocked: …" is added to the notes.
* `POST /api/admin/players/:id/unblock` — body `{ "reason": "…" }` optional. → 200 `{ success, message, player }`. A system note "Unblocked…" is added.

### What a block does (and does not do)
A blocked number **cannot make anything new**; the server answers **403** `{ code: "PLAYER_BLOCKED", message }` on:
* `POST /api/bookings` (new booking)
* `POST /api/community/posts` and `POST /api/community/posts/:id/comments`
* `POST /api/chat/:room/messages`
* `POST /api/players` (host a game) and `POST /api/players/:id/join`
* `POST /api/registrations` (tournament registration)

It does **not** cancel or change any existing booking, registration or post; the player can still sign in, see their bookings and cancel their own. The player app should show the `message` it receives. The number is matched however it is written (`+91 98765 43210`, `09876543210`). A block follows the **mobile number** (there is no player login), and only players who have a visitor record can be blocked.

> **Known limitation (accepted for now):** because a block follows the mobile number, **a person who uses a different mobile number is not blocked**; they can register, book and post under the new number. The block also does not stop someone typing another person's number. Stronger protection (verified phone numbers / sign-in with a code) is a later step.

## Older lists — optional paging (additive)

`GET /api/users` and `GET /api/bookings` accept `?page=1&limit=50` (limit max 200); the total is in the `X-Total-Count` header. **Without** `page`/`limit` the reply is the whole list exactly as before. `GET /api/visitors` (already paged) now also returns `blocked` per visitor and `contactHidden`.

## Activity log (append-only, 12 months)

Written for: every profile view and search (`players.view`, with the player id for profiles; never what was searched for), notes (`note added`), blocks (`player blocked`, `already blocked (no change)`), unblocks (`player unblocked`), and refused attempts (`denied`, with the role). The log never holds a phone number, e-mail, note text or block reason.

## Suggested screens
1. **Players** page: search box + "blocked only" toggle, table from the search reply, "—" for hidden contact details.
2. **Player profile**: details, booking list with payment status, registrations, add-ons, community; for owner/manager the notes box and Block / Unblock button (ask for the reason); for staff a "Blocked" badge only.
3. Show `message` from any `PLAYER_BLOCKED` reply on the player side (booking, post, chat, join).
