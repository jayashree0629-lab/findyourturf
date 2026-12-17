# Mobile app: readiness report

Folder: `mobile/` (Expo SDK 57, React Native, expo-router, react-query). Reviewed without changing any app file and without touching production.

## 1. What the app is today (honest summary)

**A read-only turf catalogue.** It can list turfs and show a turf's details. Nothing else works yet.

| Screen | State |
|---|---|
| Home / turf list (`app/(tabs)/index`) | **Working**: loads `GET /api/turfs`, shows name, area, sports, price, rating, tags, photo |
| Turf details (`app/turf/[id]`) | **Working**: loads `GET /api/turfs/:id` (price, hours, facilities, equipment, gallery, map position) |
| Book (`book.tsx`) | **Placeholder** ("Coming soon") |
| My bookings (`bookings.tsx`) | **Placeholder** |
| Matches / Live Matches (`matches.tsx`) | **Placeholder** |
| Profile (`profile.tsx`) | **Placeholder** |

Not in the app at all: sign-in (phone or Google), creating or cancelling a booking, booking keys, coupons, split payments, add-ons, community, chat, tournaments, **Live Matches** and notifications. The HTTP helper (`src/services/http.ts`) can only send `GET` requests. **Do not describe the app as able to book turfs or show live scores.**

## 2. Compatibility with the updated backend

* `/api/turfs` and `/api/turfs/:id` were not changed by P1–P4, and every field the app reads (`_id`, name, location, address, description, pricePerHour, sportType, sports, rating, reviewsCount, roofType, floodlightChargePerHour, facilities, equipment, opening/closing time, slot length, contactNumber, latitude, longitude, images, status, available) exists in the turf model. The player-site replay confirmed the list/detail answers [V on the test database]. The app's own code was **not** run against the test backend in an emulator in this pass [N].
* The app's default API address is the **production** Render URL (`src/config.ts`); `EXPO_PUBLIC_API_URL` overrides it. For testing always set it to a test backend so no test run touches production.
* Because the app is GET-only and sends no booking key, none of the P0-C booking-key rules affect it today. When booking is added, it must create a 64-character key on the phone, keep it in secure storage and send `X-Booking-Key` exactly as the website does (`turf/src/services/bookingKey.js`).

## 3. Checks run (in a scratch copy, so the release folder gets no `node_modules`)

| Check | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | **passed** [V] |
| ESLint (`eslint src`) | **passed** [V] |
| Android bundle export (`expo export --platform android`, offline Metro build) | **passed**, 2.6 MB Hermes bundle [V] |
| Automated tests | **none exist** (no test script in `package.json`) [N] |
| Standalone release build (`.apk` / `.aab` via EAS) | **not attempted** (needs an Expo account and signing keys: a user decision) [N] |
| Real phone / production backend | **not tested** by design [N] |
| Emulator run against the test backend | earlier emulator run (2026-12-13) showed list and details working; **not repeated** in this pass [N] |

## 4. Known issues
1. **Android 16 status bar**: on scrolled screens content slides under the status bar (`Screen.tsx`, `turf/[id].tsx`). Open since the earlier emulator test; not fixed here (UI work, mobile owner).
2. Production API is the default address (see above).
3. No offline handling beyond react-query defaults, no error screen test.
4. No app-level security items yet because there is no sign-in or stored data.

## 5. What is needed before the app can take bookings (for planning, not done)
1. Player sign-in (phone number with the same limits as the website, and Google) and secure storage of the booking key.
2. Availability + quote + `POST /api/bookings` screens (backend contracts exist and are tested: see the player-site table in `PLAYER_SITE_REGRESSION_CHECKLIST.md`).
3. "My bookings" with cancel (needs the booking key saved on the phone; a reinstalled app cannot see its old bookings, same as clearing a browser).
4. Live Matches list/detail with socket reconnect (backend ready and tested).
5. Automated tests, a decision on EAS builds, store listing.

**Verdict:** the catalogue is releasable as a read-only preview; booking, sign-in and Live Matches are **not implemented**.
