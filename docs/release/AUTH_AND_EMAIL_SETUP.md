# Google sign-in, one-time codes and e-mail — setup guide

Written 2026-12-16. Everything below is **off until you add the settings**. With no settings the site behaves exactly as before
(sign in with a mobile number, no text messages, no e-mails) and the screens say so honestly. Nothing here needs a code change:
only settings in git-ignored files (`backend/.env.local`, `mobile/.env.local`, `turf/.env.production.local` or the Vercel / Render dashboards).
Never paste keys into chat, commits or documents.

## What the server now does

| Feature | Where | Switched on by |
|---|---|---|
| Google sign-in for players (website + app). Admin sign-in is **not** connected to Google. | `POST /api/visitors/google` | `GOOGLE_CLIENT_ID` (+ `GOOGLE_ANDROID_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID` for the app) |
| One-time code by text message | `POST /api/visitors/otp/send`, `/otp/verify` | `SMS_PROVIDER` + that provider's keys |
| Codes **required** for every sign-in / sign-up | same | `PLAYER_OTP_REQUIRED=true` (ignored unless a provider works) |
| E-mails: welcome (Google), booking received, booking confirmed, payment received (split / part), payment failed, booking cancelled / payment window ended, refund processed | `utils/playerEmails.js` | `EMAIL_PROVIDER` + key + `EMAIL_FROM_ADDRESS` |
| Admin "Forgot your password?" by e-mail | `POST /api/auth/forgot-password`, `/reset-password` | the e-mail settings **plus** `ADMIN_SITE_URL` |

Security rules built in (all tested):
* Google: the ID token is checked on the server against Google's published keys (signature), your client id (audience), issuer, expiry and "e-mail verified". The server never trusts an e-mail or name sent by the browser.
* A player is recognised by the **Google account id**, never by e-mail alone. A Google account can be attached to an existing mobile-number account **only** by someone who proves the number with a code. Without a working SMS provider such linking is refused (the person signs in with the number instead).
* Codes: 6 digits from the system's secure random source, stored only as a keyed hash, valid 5 minutes, 5 wrong guesses then dead, one use, a new code replaces the old one, 30 seconds between codes, 5 codes per number per hour, plus a per-address limit. Asking for a code gives the same answer for numbers with and without an account.
* A confirmed number becomes a 15-minute signed "phone proof" sent with sign-in / sign-up. It carries only the number and cannot be used as an admin token.
* E-mails: one per event (a repeated webhook or double click cannot send twice), failures are retried (2, 10, 30 min, 2 h, 6 h) then given up, the send log keeps only a masked address and a status (never the text, a code, a link or payment details). A failing provider never fails a booking or payment.
* Admin reset link: 256-bit random token, only its hash is stored, 30 minutes, one use, sits after `#` in the link (so it never reaches a server log), signs every other session out, answer is identical for unknown addresses.

## 1. Google sign-in (you must get these from Google)

1. Open <https://console.cloud.google.com/>, create or pick a project, **APIs & Services → OAuth consent screen** → fill in the app name and support e-mail → publish to "In production" when ready (while "Testing" only listed test users can sign in).
2. **Credentials → Create credentials → OAuth client ID**:
   * **Web application** — add your player site address (for example `https://your-player-site.vercel.app` and `http://localhost:5173`) under *Authorized JavaScript origins*. Copy the **Client ID**.
   * **Android** — package name `com.findyourturf.app` and the SHA-1 of the signing key (EAS: `eas credentials`; development builds: the debug keystore SHA-1). Copy the **Client ID**.
   * **iOS** (only if you publish on iOS) — bundle id `com.findyourturf.app`. Copy the **Client ID**.
3. Put the ids in:
   * `backend/.env.local` (and Render environment): `GOOGLE_CLIENT_ID=<web id>`, `GOOGLE_ANDROID_CLIENT_ID=<android id>`, optionally `GOOGLE_IOS_CLIENT_ID=<ios id>`.
   * Player site build settings (Vercel): `VITE_GOOGLE_CLIENT_ID=<the same web id>`.
   * `mobile/.env.local` / `eas.json` env: `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`.
4. Restart the backend and rebuild the player site / app. The "Continue with Google" button appears when the server and the app both have an id. **It does not work inside Expo Go**: use a development build or a store build.

## 2. Text-message codes (you must get these from an SMS provider)

Pick **one**. For Indian numbers you need the provider's DLT registration (sender id + an approved message template) — the provider walks you through it; without it Indian carriers drop the messages.

* **MSG91** — create an OTP template containing `##OTP##`; set `SMS_PROVIDER=msg91`, `MSG91_AUTH_KEY=…`, `MSG91_TEMPLATE_ID=…`.
* **Twilio** — set `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID=…`, `TWILIO_AUTH_TOKEN=…` and either `TWILIO_FROM=+1…` (a number that can text India) or `TWILIO_MESSAGING_SERVICE_SID=…`.

Then restart the backend. The sign-in screens start asking for the code. Test with your own number first. When it works, set `PLAYER_OTP_REQUIRED=true` to make codes compulsory (before that, a failing SMS service never blocks anyone).
Existing players keep their accounts: signing in simply needs a code from now on.

## 3. E-mail (you must get these from an e-mail provider)

Pick **one** (both have free tiers):
* **Resend** — create an API key, verify your sending domain; set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY=…`.
* **Brevo** — create an API key (SMTP & API → API keys), verify your sender; set `EMAIL_PROVIDER=brevo`, `BREVO_API_KEY=…`.

Also set `EMAIL_FROM_ADDRESS=no-reply@your-domain` (must be verified at the provider), `EMAIL_FROM_NAME=FindYourTurf`, optionally `EMAIL_REPLY_TO`. For the admin reset link set `ADMIN_SITE_URL=https://your-admin-site` (no trailing slash). Restart the backend.
Players receive e-mails only if they typed an e-mail address when booking (or signed in with Google).

## 4. Quick check after setting things up

1. `GET <backend>/api/visitors/config` shows `{"googleEnabled":…,"otpEnabled":…,"otpRequired":…}` — it only reports what is switched on; no keys.
2. Player site → sign out → "Continue with Google" / enter a number → the code text arrives.
3. Make a test booking with your own e-mail → "Booking received" e-mail.
4. Admin site → "Forgot your password?" → the e-mail arrives; the link opens the "Choose a new password" page.

## Not covered (deliberately)
* E-mail verification codes: no flow asks players for an e-mail they must prove (Google already proves it). Phone numbers are the identity.
* Players have no passwords, so there is no player password reset.
* Admin sign-in with Google, or codes for admins: not enabled (admin stays password-only).
