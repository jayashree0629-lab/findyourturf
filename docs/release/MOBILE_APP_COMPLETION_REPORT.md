# Mobile app completion report

Folder: `mobile/` (Expo SDK 57, React Native 0.86, expo-router, react-query). Nothing was run against the live server, a real phone or an emulator.

## 1. Where the code came from
The release copy of `mobile/` only had the turf catalogue. A much fuller app (booking, My bookings, matches, tournaments, profile, tests, `eas.json`, store texts) already existed, uncommitted, in the read-only security copy. I copied it into `mobile/` and **adapted it to the current backend**, because that version was written for a server with a "reserve a slot first" step (`/api/bookings/holds`, `/confirm-venue`, `/api/bookings/config`) that **does not exist** in this backend. The security copy itself was not modified.

## 2. What works now (by code and by the checks in section 4)
| Feature | State |
|---|---|
| Sign up / sign in with a mobile number (`/api/visitors/register`, `/login`), session kept on the phone, **sign out** | built (`src/app/sign-in.tsx`, `services/auth.ts`, `session.ts`, `hooks/useSession.ts`) |
| Turf list, search, sport filter, turf details | built (unchanged API) |
| Availability (booked slots), date and slot picker (30 days), price quote from the server | built |
| Booking creation (pay at turf), confirmation screen | built; the booking is confirmed straight away (the current server has no reserve-first step) |
| Booking key: 64-hex key made on the phone, kept in the Android Keystore / iOS Keychain (`expo-secure-store`), sent as `X-Booking-Key` | built; kept when signing out so the same player can sign back in and see their bookings |
| My bookings (upcoming / past), booking details, cancel (`cancel-mine`, needs phone + key), call venue, directions, refund-due note | built |
| Blocked player (403 `PLAYER_BLOCKED`) and other server refusals | the server's own plain sentence is shown, plus a clear note that existing bookings are unaffected |
| Slot taken (409) | message plus "Pick another time" |
| Profile (name, number, email from the account), sign-out | built |
| Live Matches: live / upcoming / results lists, match detail | built; updates over `socket.io-client` (auto-reconnect, refetch after every reconnect and on returning to the screen); this is how score refresh works, not polling |
| Tournaments: list, details, **in-app team registration** (`POST /api/registrations`: seat, waiting list, duplicate and deadline messages shown) | built; replaces the Google Form link |
| Loading, empty, error and "server is waking up" states on every screen | built |
| Android 16 status-bar overlap | **changed in code** (`components/ui/Screen.tsx`: the status-bar space is now outside the scrolling area). Not retested on a device. The turf-details photo header was left as it is (photo under a shaded status bar by design) |

## 3. Not implemented, and why
| Item | Why |
|---|---|
| Google sign-in | needs Google OAuth client ids for Android/iOS and an auth module in a development build; backend side exists (`/api/visitors/google`). Blocked on credentials and a device build |
| One-time-code (OTP) sign-in | needs an SMS provider (new paid service). Mobile-number sign-in has no code, same as the website; this is stated on the sign-in screen |
| Online payment, split payments, coupons, add-ons in the app | not requested for the first release; backend supports them (see player-site checklist). Bookings are pay-at-turf |
| Player notifications / push | the backend has **no player notification API** (the bell for admins only); push needs a push service. The home bell remains a stub |
| Chat, community, find-players in the app | not in scope |
| "Held slot" countdown | the current server has no holds; the old code paths are inert |
| Store listing, signing, EAS build | needs Expo account, signing keys, an owner decision on the package name `com.findyourturf.app` (proposed only); `eas.json` has a placeholder test URL (`https://set-your-test-server.invalid`) that must be replaced for a test build |
| `store/PRIVACY-POLICY.md` and `PLAY-DATA-SAFETY.md` | copied from the earlier version; must be re-read by the owner because the app now also stores a name, number and account id on the phone |

## 4. How it was verified (honest labels)
Run in a scratch copy of `mobile/` (the release folder has no `node_modules`), with the existing install from the security copy:
| Check | Result |
|---|---|
| `npx tsc --noEmit` | **passed** |
| `npx eslint src` | **passed** |
| `npx expo export --platform android` (offline Android bundle) | **passed** |
| Unit tests `node --test tests/rules.test.mjs` (slots, India time, phone, matches, events, plus new: end-time, booking mapping, refund/unverified payments) | **9 / 9 passed** |
| `tests/smoke-backend.mjs`, the app's own calls against the **local test backend on the test database** (sign up, sign in, unknown number, turf list, slots, quote, booking, my bookings with/without key, cancel with/without key, duplicate slot 409, matches, match detail, events) | **21 / 21 passed** (stand-in/real-test-DB level, not a phone) |
| Emulator / real phone / standalone release build / Android 16 retest | **not done** |
| Google sign-in, push, real payment | **not possible** (see section 3) |

## 5. Commands
```
cd mobile
npm install                      # first time only
set EXPO_PUBLIC_API_URL=http://<your-test-backend>:5000   # PowerShell: $env:EXPO_PUBLIC_API_URL="..."
npx expo start                   # run with Expo Go on a phone
npx tsc --noEmit ; npx eslint src ; npm test
npx expo export --platform android      # offline bundle check
node tests/smoke-backend.mjs     # needs FYT_BASE_URL (a TEST backend) and optionally FYT_TURF
```
The default API address is still the live Render server (`src/config.ts`): **always set `EXPO_PUBLIC_API_URL` for tests.**
EAS build (not run): `npx eas build --platform android --profile preview` after replacing the placeholder URL in `eas.json` and logging in to Expo.

## 6. Files changed (all under `mobile/` except this report)
New: `eas.json`, `store/*`, `tests/*`, `src/app/sign-in.tsx`, `src/app/book/*`, `src/app/booking/[id].tsx`, `src/app/match/[id].tsx`, `src/app/tournament/[id].tsx`, `src/app/tournament/register.tsx`, `src/components/{BackHeader,BookingCard,Field,LoadState,Notice,SignInPrompt}.tsx`, `src/components/ui/AppStatusBar.tsx`, `src/hooks/{useLiveEvents,useMyBookings,useProfile,useSession}.ts`, `src/services/{auth,bookingKey,bookings,events,matches,profile,registrations,session,socket}.ts`, `src/utils/{booking,bookingView,matchView,sampleEvents,slots}.ts`.
Changed: `app.json` (package/bundle id `com.findyourturf.app`, secure-store plugin), `package.json` / `package-lock.json` (adds `expo-secure-store`, `expo-crypto`, `@react-native-async-storage/async-storage`, `socket.io-client`, gesture-handler, reanimated, worklets), icons in `assets/`, the five tab screens, `turf/[id].tsx`, `services/http.ts` (POST/PUT, error code, retry-after), `config.ts`, `Screen.tsx` and the shared UI components.
`src/components/ComingSoon.tsx` is now unused and can be deleted.

## 7. Remaining before a store release
1. Replace the test URL in `eas.json`, confirm the package name, build with EAS and test on a real Android phone (including Android 16 status bar, keyboard on the sign-in and checkout forms).
2. Decide on Google sign-in (client ids) and OTP (SMS provider).
3. Owner review of the privacy policy and Play data-safety texts.
4. Deploy the new backend first: the app depends on the booking-key behaviour and `endTime` being required.
