import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { useEffect } from 'react';

import { Button } from '@/components/ui';
import { GOOGLE_ANDROID_CLIENT_ID, GOOGLE_IOS_CLIENT_ID, GOOGLE_WEB_CLIENT_ID } from '@/config';

WebBrowser.maybeCompleteAuthSession();

// Opens Google's own sign-in and hands back a Google ID token. The token proves nothing by itself: the server checks it
// (signature, audience, issuer, expiry) before anything is trusted. Rendered ONLY when a client id exists for this platform
// (the hook refuses to start without one), see googleAvailable() in utils/authFlow.ts.
export function GoogleSignInButton({
  onToken,
  onProblem,
  disabled,
}: {
  onToken: (idToken: string) => void;
  onProblem: (message: string) => void;
  disabled?: boolean;
}) {
  const [request, response, prompt] = Google.useIdTokenAuthRequest({
    androidClientId: GOOGLE_ANDROID_CLIENT_ID || undefined,
    iosClientId: GOOGLE_IOS_CLIENT_ID || undefined,
    webClientId: GOOGLE_WEB_CLIENT_ID || undefined,
  });

  useEffect(() => {
    if (!response) return;
    if (response.type === 'success') {
      const token = response.params?.id_token;
      if (token) onToken(token);
      else onProblem('Google did not return a sign-in. Please try again.');
    } else if (response.type === 'error') {
      onProblem('Google sign-in did not work. Please try again, or use your mobile number.');
    }
    // 'cancel' / 'dismiss': the person closed the Google window. Nothing to say.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [response]);

  return (
    <Button
      title="Continue with Google"
      variant="secondary"
      fullWidth
      disabled={!request || disabled}
      onPress={() => {
        prompt().catch(() => onProblem('Could not open Google sign-in. Please try again.'));
      }}
    />
  );
}
