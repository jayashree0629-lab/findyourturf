# Player website completion report

Folder: `turf/` (Vite + React). All checks below ran against a **local test backend on the test database**, never production. Labels: **[A]** automated test passed, **[T]** real test database (script), **[B]** clicked through in a real browser (by me, against the local test backend), **[N]** not tested.

## 1. What changed in this pass
| Area | Change | Evidence |
|---|---|---|
| Tournament registration | The Google Form link is gone. "Register" opens an in-site form (team name, captain name, e-mail, mobile, team size; prefilled from the saved profile). The backend decides seat / waiting list. Shows "Pending", "Waitlisted (place N)", duplicate ("This mobile number has already registered a team"), full, and "deadline passed" messages in plain words. A player can reopen the form and see the status of their team (new public `POST /api/registrations/status`, which returns only team name, status and waiting-list place, no personal details). | [B] register, see status, second team refused, closed event refused; [T] 4 simultaneous duplicate registrations -> 1 created, 3 refused; waiting-list status; deadline; [A] backend tests |
| Registration deadline | Enforced on the server (open to the end of the deadline day, India time). | [A] 2 tests, [T] |
| Honest payment wording | No gateway exists, so checkout no longer says "Pay", "Paid" or "Confirmed & Paid". It says "Confirm booking", "No money is taken online. Pay at the venue; your payment shows as received once the venue records it", receipt "Total amount", status "Booking confirmed - Payment due at the venue". Split bookings say a share counts only when the venue records it. My Bookings already showed "₹X still to pay" from the server's recorded payments. | [B] full flow: book with add-on -> confirmation -> My Bookings -> cancel |
| Date bug | "Today / Tomorrow" chips produced the previous day's date between 00:00 and 05:30 India time (used UTC). Now uses the visitor's local day (`utils/localDate.js`), also in turf cards, slot "is today" and the zone page. | [B] chip showed "Wed, 16 Dec" for TODAY 16 Dec |
| Dependencies | `npm audit fix` (no breaking upgrades): 11 findings -> 0. | `npm audit` 0; `vite build` passes; pages clicked after the update [B] |

## 2. Checklist from the request
| Requirement | State |
|---|---|
| Google sign-in | Button shows only when both the site (`VITE_GOOGLE_CLIENT_ID`) and the backend (`GOOGLE_CLIENT_ID`) are set; if not, the site says Google is unavailable and offers name + mobile number. Backend rejects bad tokens (checked [T]: 503 when not configured). **[N] a real Google sign-in** (needs the live client id and a Google account) |
| Sign-up / sign-in / logout / protected pages | [B] sign-up, logout dialog present; [T] register/login/unknown number; booking needs a signed-in profile (quick-register gate) |
| Turf list, details, availability, slots, booking, confirmation | [B] list, details, slot pick, checkout, confirmation; [T] 5 simultaneous bookings of one slot -> exactly 1 wins |
| Booking key, lookup, cancel | [T] key stored hashed, lookup with/without key, cancel; [B] cancel from My Bookings ("slot is open for others again") |
| Coupons, split-payment claims, payment status | [T] coupon applied and given back on cancel; a teammate's "I have paid" is a **claim** (shown as waiting) and only the admin-recorded ledger counts; the site text now says so |
| Add-ons (photography, videography, coach, equipment) | [B] photographer added to a booking (total, split per player); [T] order created with booking, cancelled with booking |
| Profile, community, chat, find-players, hosting/joining | existing code not changed except date helper; [T] API paths covered by the replay (visitors, community, chat limits); **[N] browser click-through of community/chat/find-players** |
| Player blocking | [T] blocked player gets 403 `PLAYER_BLOCKED` with the server sentence; existing bookings unaffected |
| Live Matches | [B] Live / Upcoming / Results lists load (2 upcoming, 83 archived results); [T] socket reconnect refetches; **[N] a match being scored live in the browser** |

## 3. Known limits (also in KNOWN_ISSUES_AND_DEFERRED_FEATURES.md)
* A phone number is the player's identity (no one-time code).
* The booking key lives in one browser; a new browser sees older bookings only through the phone path.
* `npm run lint` in `turf/` still reports two old react-hooks errors (`App.jsx`, `TournamentsPage.jsx`) that exist in the original code; the new files are clean. The page chunk is large (build warning only).
