// Small rules for the sign-in screen that need no phone (tested in tests/rules.test.mjs).

// The sign-in options the SERVER offers (GET /api/visitors/config). Anything missing counts as "off".
export type AuthConfig = { googleEnabled: boolean; otpEnabled: boolean; otpRequired: boolean };
export const NO_AUTH_OPTIONS: AuthConfig = { googleEnabled: false, otpEnabled: false, otpRequired: false };

export function readAuthConfig(raw: unknown): AuthConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { googleEnabled: r.googleEnabled === true, otpEnabled: r.otpEnabled === true, otpRequired: r.otpRequired === true };
}

// The Google button needs the server to have Google on AND a client id for THIS platform inside the app.
export function googleAvailable(config: AuthConfig, platform: string, ids: { android?: string; ios?: string; web?: string }): boolean {
  if (!config.googleEnabled) return false;
  if (platform === 'android') return Boolean(ids.android);
  if (platform === 'ios') return Boolean(ids.ios);
  return Boolean(ids.web);
}

// Plain wording for the problems a one-time code can run into. `serverMessage` is the server's own sentence.
export function codeProblem(code: string | undefined, retryAfterSeconds: number | undefined, serverMessage: string): string {
  if (code === 'OTP_WAIT') {
    return retryAfterSeconds && retryAfterSeconds > 0 && retryAfterSeconds < 120
      ? `Please wait ${retryAfterSeconds} seconds before asking for another code.`
      : serverMessage;
  }
  return serverMessage;
}

export const isSixDigits = (text: string) => /^\d{6}$/.test(text);
