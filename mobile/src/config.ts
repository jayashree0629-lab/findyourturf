// The ONE place that knows where the backend lives and how long we wait for it.
//
// To point the app at a different backend (for example a separate test backend), create
// mobile/.env.local containing:   EXPO_PUBLIC_API_URL=http://192.168.x.x:5000
// No code change is needed. Never put secrets in EXPO_PUBLIC_ variables: the app is public.

// Release builds (the store app) default to the live server. A development run (Metro, `__DEV__`) must NEVER fall back
// to it silently: with no EXPO_PUBLIC_API_URL it talks to the backend on this computer (10.0.2.2 is the computer, as seen
// from the Android emulator; on a real phone set EXPO_PUBLIC_API_URL to the computer's address).
const LIVE_API_URL = 'https://findyourturf-307m.onrender.com';
const DEFAULT_API_URL = __DEV__ ? 'http://10.0.2.2:5000' : LIVE_API_URL;

// Must be written as process.env.EXPO_PUBLIC_API_URL (dot notation) so Expo can inline it.
export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');

// Give up on a request after this long (the free Render server can take ~45s to wake up).
export const REQUEST_TIMEOUT_MS = 60_000;

// If the first load is still waiting after this long, show the "server is waking up" message.
export const SLOW_RESPONSE_MS = 5_000;

// Google sign-in client ids (public by design: they identify the app, they are not secrets). Created in Google Cloud Console;
// see docs/release/AUTH_AND_EMAIL_SETUP.md. With none set, the "Continue with Google" button is simply not shown.
// Written with dot notation so Expo can inline them.
export const GOOGLE_ANDROID_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || '';
export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || '';
export const GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || '';
