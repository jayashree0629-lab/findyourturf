# Booking safety index (`unique_active_slot`)

One database rule makes double-booking impossible, even when two players press "Book" at the same instant:
the `bookings` collection has a **unique, partial index** on the field `slotKey`.
A booking holds a `slotKey` (turf + day + start time) while it is active and drops it when it is cancelled.

## What the server does at start-up

Every time the backend starts (`backend/utils/bookingIndexGuard.js`), after connecting to the database:

1. It reads the indexes of `bookings`.
2. If `unique_active_slot` is there, it only **checks** it (must be unique and partial). It never changes or drops it.
3. If it is missing, it first looks for **conflicts**: two bookings holding the same `slotKey`.
   If there are any it stops, says how many slots clash (no personal data) and **changes nothing**.
4. Otherwise it creates the index and then **reads the indexes again to confirm** it really exists.

Until the index is confirmed, **creating a booking answers `503` "Online booking is paused"** (`code: BOOKING_PAUSED`).
Everything else (turfs, scores, cancelling, the admin site) keeps working. The server retries every minute, so as soon
as the problem is fixed booking switches back on, with no restart. The reason is written to the server log as
`BOOKING PAUSED: ...` and is also available to a signed-in admin at `GET /api/bookings/safety-status`.

No booking is ever deleted or edited to make the index fit.

## If booking is paused

| Message in the log | What it means | What to do |
|---|---|---|
| `Could not read the list of database indexes` | the database user is not allowed to list indexes | Give the user the standard `readWrite` role in Atlas, or create the index by hand (below) |
| `slot(s) are held by more than one booking` | two active bookings share a slot | In the admin site cancel one booking of each clashing pair; booking resumes within a minute |
| `The unique index ... could not be created` | the database user may not create indexes | Create the index by hand (below) |
| `exists but is not both unique and partial` | someone made a different index on `slotKey` | Drop that index in Atlas and let the server (or you) create the right one |

## How to verify the index in MongoDB Atlas

1. Open Atlas -> **Database** -> your cluster -> **Browse Collections**.
2. Choose the database, then the **`bookings`** collection, then the **Indexes** tab.
3. Find the row named **`unique_active_slot`**. It must show:
   - keys: `slotKey` ascending (`slotKey: 1`)
   - properties: **UNIQUE** and **PARTIAL**
   - partial filter: `{ "slotKey": { "$type": "string" } }`
4. If it is not there, create it: **Create Index** -> fields `{ "slotKey": 1 }` -> options
   `{ "name": "unique_active_slot", "unique": true, "partialFilterExpression": { "slotKey": { "$type": "string" } } }`.
5. After the next start the log shows `Booking safety index "unique_active_slot": present. Booking is enabled.`

Older bookings have no `slotKey`, so they never clash with the index and are never touched by it.
