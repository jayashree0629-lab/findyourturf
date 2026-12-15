# Play Console "Data safety" form — suggested answers (DRAFT)

Based on the app and server code as of 13 December 2026. You submit the form and are responsible for the answers.
Recheck it whenever a library or a feature is added.

## General questions

| Question | Suggested answer | Note |
|---|---|---|
| Does the app collect or share user data? | Yes | |
| Is all data encrypted in transit? | Yes | True for a production build, which uses HTTPS. |
| Can users request deletion? | Yes, **once a contact exists** | There is no in-app deletion. Publish the privacy contact first. |
| Account creation | No accounts | No password or sign-in. |

## Data collected

| Play category | Data | Required? | Purpose |
|---|---|---|---|
| Personal info: Name | Booking name | Required to book | App functionality |
| Personal info: Phone number | Booking number | Required to book | App functionality; fraud prevention |
| Personal info: Email address | Optional field | Optional | App functionality |
| Financial info: Purchase history | Bookings and prices (paid at the venue) | Required to book | App functionality |
| Device or other IDs | The app's random booking code | Required to book | App functionality; security |

Not collected by the app: location, contacts, photos, files, payment card details, health data, crash reports or
advertising IDs.

Permissions in the built test APK (checked 14 December 2026): internet, network state, vibrate, biometric and
fingerprint, plus one private permission Android adds for the app itself. The biometric ones are added by the secure
storage library; the app does not ask the player for a fingerprint or face. Check the list again on the store build.

## "Shared" with others

The venue receives the player's name and number because the player asks for a booking there. Google's form excludes
transfers the user starts and expects from "sharing", and hosting companies acting for you are excluded too.
Suggested answer: **not shared**. Confirm this against Google's current definitions, and answer "shared" if venues
may use the numbers for anything else.

## Still needed for the store listing

- A public web address for the privacy policy, and a link to it in the app's Profile screen (not added yet, because
  the address does not exist).
- A support email address.
- Phone screenshots and a feature graphic, made with data you are happy to show publicly.
- Content rating questionnaire and target age.
