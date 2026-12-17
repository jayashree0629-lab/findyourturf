# Player website: regression checklist

**Status of the review:** the player site (`turf/`) was **not changed** for P4. It was compared with the updated backend and replayed against the **test database** with a script that makes the same calls as the site (`backend/tests/integration/playerSiteCompat.integration.js`, result in `FINAL_RELEASE_READINESS_REPORT.md`). Anything marked **[browser]** has not been clicked through in a real browser in this review and must be checked by a person on a staging/preview deployment before release.

## 0. Deployment order (important)
1. Deploy the **backend first**. The player site already sends `X-Booking-Key`; an old backend ignores it, a new backend needs it for "my bookings" / cancel.
2. Deploy the player site after the backend answers `GET /api/visitors/config`.
3. If the order is reversed: new bookings made before the new backend is live have no key and are only reachable by phone number (legacy path stays on by default), so nothing is lost, but they are not protected.

## 1. How the site uses the backend (checked against the code)

| Area | Site call | Backend result today | Status |
|---|---|---|---|
| Google sign-in | `GET /api/visitors/config`, `POST /api/visitors/google` | works; bad token → 4xx message, no leak | replayed [V]; real Google token [N] (needs the live Google client id) |
| Mobile sign-up / sign-in | `POST /api/visitors/register`, `/login` | works; unknown number told to sign up | [V] |
| Turf list / detail | `GET /api/turfs`, `/api/turfs/:id` | full turf record (venue phone is public by design) | [V] |
| Availability | `GET /api/bookings/availability`, `/booked-slots` | works | [V] |
| Price quote | `POST /api/bookings/quote` | server total incl. add-ons and per-person split | [V] |
| Create booking | `POST /api/bookings` + `X-Booking-Key` | 201; same slot → 409; 5 at once → exactly 1 | [V] |
| My bookings | `GET /api/bookings/mine?phone=` + key | found with key; **not** found without/with wrong key | [V] |
| Cancel booking | `PUT /api/bookings/:id/cancel-mine` + key | right key 200 (slot, add-on and coupon released); wrong/no key refused | [V] |
| Coupons | `POST /api/coupons/validate`, `GET /api/coupons/mine` | discount returned; coupon given back on cancel | [V] |
| Split payment claim | `POST /api/bookings/:id/split-payments` | 200 `claimed:true`, money still 0; unknown phone 404 | [V] |
| Add-ons | `GET /api/addons`, `/availability`, `/availability-batch` | works; order list is not public | [V] |
| Find players | `/api/players` (list, create, join, contacts) | works; only host sees contacts | [V] |
| Community / chat | `/api/community/posts`, `/api/chat/*` | works; feed has no phone numbers | [V] |
| Events / bracket | `GET /api/events`, `/api/tournaments/:id` | public; archived event's bracket → 404 (site shows an empty bracket) | [V] |
| Tournament registration | the **button opens a Google Form** (`REGISTRATION_FORM_URL` in `App.jsx`) | the API path (`POST /api/registrations`) exists with waiting list/duplicate rules, but the site does not call it | [V] API; site path = external form |
| Live Matches | `GET /api/live-matches/live|upcoming|results|:id` + socket | works; admin routes closed | [V]; socket reconnect [V] (stand-in) |
| Blocked player | 403 `PLAYER_BLOCKED` with a plain message | site shows `data.message` in its error area | [V] API; wording shown [browser] |

## 2. Findings (none need a backend change; two need a decision)

1. **Tournament registration does not use the backend.** The "Register" button opens a Google Form. So the waiting list, duplicate check and fee tracking built in P4 Step 4 are **not reached by players** until the site posts to `POST /api/registrations`. Decision for the owner/teammate: keep the form (admins copy teams in by hand) or switch the button to an in-site form. The backend contract is `backend/docs/admin-registrations-api.md` §3. Nothing breaks if left as is.
2. **Messages for new error cases.** The site shows the server's `message` for every failure, so a blocked player sees "Your account cannot make new bookings right now…" style text without any change. If the teammate wants a nicer screen they can check `error.data.code === "PLAYER_BLOCKED"`. A waitlisted registration is a success (`201`, `waitlisted:true`): when the site starts using the API, show the server's message ("You are on the waiting list…") rather than "registered".
3. **Phone number is still the only player identity** (no OTP). Rewards, contacts, chat and "my coupons" can be asked for by anyone who knows the number. This is the known limitation recorded since P0; it is not new and not fixed here.
4. **Dependencies**: `npm audit` for `turf/` reports 11 findings (1 critical, 6 high, 4 moderate). Only `react-router-dom`/`react-router`, `socket.io-client`→`engine.io-client`/`ws` are shipped to browsers; the rest (vite, eslint, cross-spawn, minimatch, source-map-js, zod) are build tools. The advisories for react-router concern server-side rendering, which this site does not use. `npm audit fix` is available but changes `package-lock.json`, so it is listed for approval (see the security checklist), not applied.

## 3. Manual regression run (person with a browser, on a preview deployment of this branch)

Use a **test** phone number and the **test** backend. Tick each box.

**Sign-in**
- [ ] Sign up with a mobile number; sign out; sign in again with the same number.
- [ ] "Continue with Google" appears only if the backend has `GOOGLE_CLIENT_ID`; a new Google user is asked for a mobile number.

**Booking**
- [ ] Pick a turf, date, time; the price shown equals the quote.
- [ ] Book with Venue payment; the confirmation shows the booking.
- [ ] Open "My bookings" in the **same browser**: the booking is there.
- [ ] Open "My bookings" in a **private window** with the same phone: the new booking is **not** listed (this is the privacy change). Older bookings still show.
- [ ] Cancel inside the allowed window; the slot is bookable again; the coupon (if used) works again.
- [ ] Try to book the same slot from two browsers at the same moment: one succeeds, one sees "slot already booked".
- [ ] Coupon: valid code reduces the price; wrong code shows the message.
- [ ] Add-ons: add a photographer; unavailable ones are greyed with the reason.
- [ ] Split payment: create a split booking, open the teammate link, press "I have paid": the screen says it is waiting for the host/venue to confirm, not "paid".

**Community**
- [ ] Post, like, comment, delete my own post; chat send/receive in a room; find-players create/join/close.
- [ ] After an admin **blocks** the test number: new post / chat / booking show a clear message; existing bookings still show; after unblock all work again.

**Tournaments and Live Matches**
- [ ] Events list, event details, bracket display; an event an admin deleted (archived) no longer shows a bracket.
- [ ] "Register" opens the registration form (Google Form today).
- [ ] Live Matches: list, open a live match, watch a ball being scored from the admin console, turn the network off and on: the score catches up by itself.

**General**
- [ ] No page shows raw errors such as "Failed to fetch" while the backend is up; with the backend stopped a friendly "Unable to reach server" message appears.
- [ ] Browser console shows no CORS error from the deployed site address (the address must be in `CLIENT_ORIGINS`).
