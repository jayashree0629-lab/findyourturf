# Complete feature checklist (backend release candidate)

Legend: **Backend** = built and tested in `backend/`. **Admin UI** / **Player site** / **Mobile** = is it visible/usable there today. ✔ yes, ✗ no, ◐ partly. "Real DB" = replayed against the separate test database. Local commits are on branch `p0-security-prep` (nothing pushed).

| # | Feature | Backend | Real DB | Admin UI | Player site | Mobile | Commit |
|---|---|---|---|---|---|---|---|
| **Security (P0)** | | | | | | | |
| 1 | Admin sign-up closed; users/registrations protected; no default admin password | ✔ | ✔ | ✔ | n/a | n/a | `4f3b16a` |
| 2 | Admin verified on every request; sign-in lock; safe error messages; CORS allow-list; security headers; package updates | ✔ | ✔ (stand-in) | ✔ | ✔ | n/a | `e6131ae` |
| 3 | Booking keys: my-bookings/cancel need the browser's key; old bookings still reachable | ✔ | ✔ | n/a | ✔ (already sends key) | ✗ | `ec6baa4` |
| **Bookings (P1)** | | | | | | | |
| 4 | No double booking (unique slot index, atomic create, 5-at-once test) | ✔ | ✔ | ✔ | ✔ | ✗ | `c1e0e0b`, `da62483` |
| 5 | Date, time, phone, hours validation; slot freed on cancel; coupon and add-on released on cancel | ✔ | ✔ | ✔ | ✔ | ✗ | `c1e0e0b` |
| **Payments (P2)** | | | | | | | |
| 6 | Payment ledger (record payment, refund, held = received − refunded) | ✔ | ✔ | ✗ no forms yet | n/a | ✗ | `cf2fee6` |
| 7 | Correct revenue (money recorded, not guessed); legacy bookings "Not verified" + accept | ✔ | ✔ | ◐ shows old fields | n/a | ✗ | `cf2fee6` |
| 8 | Split payments: claims vs real payments | ✔ | ✔ | ◐ | ✔ | ✗ | `cf2fee6` |
| 9 | Start-up booking-index guard (pauses booking if the index is missing) | ✔ | ✔ (check) | n/a | n/a | n/a | `cf2fee6` |
| **Live Matches (P3)** | | | | | | | |
| 10 | Scoring correctness: runs, wickets, extras, overs, undo, end innings, winner, duplicate-ball safety | ✔ | ✔ (3 checks not testable: need delete) | ✔ | ✔ viewer | ✗ | `27628d9` |
| 11 | Viewer sockets with reconnect | ✔ | ✔ (stand-in + replay) | n/a | ✔ | ✗ | `27628d9` |
| **Admin roles and team (P4)** | | | | | | | |
| 12 | Owner / Manager / Staff on every admin route, route list frozen by a test, old admins = Owner | ✔ | ✔ | ✗ no role handling yet | n/a | n/a | `0c78c2e`, `e981363` |
| 13 | Team management, temporary password, mandatory change, last-owner protection, first-owner setup, recovery command | ✔ | ✔ | ✗ | n/a | n/a | `3931a53` |
| 14 | Player search / profile / notes / block; Staff see masked details | ✔ | ✔ | ✗ | ✔ block enforced | ✗ | `a87826b` |
| 15 | Tournament registrations: seats, waiting list, duplicates (incl. double-click), fee records, promote-next, counter repair, archive-not-delete | ✔ | ✔ | ✗ | ◐ (Google Form) | ✗ | `e037f69`, `579889a` |
| 16 | Payment history, totals, refunds due, claims, unverified, reconcile | ✔ | ✔ | ✗ | n/a | n/a | `73b3ae3` |
| 17 | Add-on orders: list, detail, mark delivered, cancel, reinstate, note | ✔ | ✔ | ✗ | n/a | n/a | `73b3ae3` |
| 18 | Reports (bookings, revenue, payments, refunds, registrations, add-ons) with ledger consistency check | ✔ | ✔ | ✗ | n/a | n/a | `e655d84` |
| 19 | Formula-safe CSV exports (paged, masked contact by default) | ✔ | ✔ | ✗ | n/a | n/a | `e655d84` |
| 20 | Activity log (append-only, Owner only, 12 months) | ✔ | ✔ | ✗ | n/a | n/a | `0c78c2e`, Step 7 |
| 21 | In-app notifications (bell) | ✔ | ✔ | ✗ | n/a | n/a | Step 7 |
| 22 | Sign-in lock-outs saved in the database, survive restarts, hashed | ✔ | ✔ | ✔ (message) | n/a | n/a | Step 7 |
| **Existing features kept** | | | | | | | |
| 23 | Turf browsing, availability, quote, bookings, coupons, add-ons, rewards | ✔ | ✔ | ✔ | ✔ | ◐ browse only | — |
| 24 | Community, chat, find players, zones/enquiries, venue-owner portal and alerts, events, tournaments brackets | ✔ | ✔ (replay of site calls) | ✔ | ✔ | ✗ | — |
| **Not built (deferred)** | Online payments, e-mail/SMS alerts, forgot-password e-mail, player OTP, mobile booking | ✗ | | | | | see `KNOWN_ISSUES_AND_DEFERRED_FEATURES.md` |

**Reading the table:** the backend is complete and tested for rows 1–24. The admin site still needs the new screens (rows 6, 7, 12–21) before admins can use them: see `ADMIN_UI_INTEGRATION_GUIDE.md`.
