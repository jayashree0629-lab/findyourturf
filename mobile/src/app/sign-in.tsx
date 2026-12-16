import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { Field } from '@/components/Field';
import { GoogleSignInButton } from '@/components/GoogleSignInButton';
import { Notice } from '@/components/Notice';
import { AppText, Button, Card, Screen } from '@/components/ui';
import { GOOGLE_ANDROID_CLIENT_ID, GOOGLE_IOS_CLIENT_ID, GOOGLE_WEB_CLIENT_ID } from '@/config';
import { useSession } from '@/hooks/useSession';
import { fetchAuthConfig, sendPhoneCode, verifyPhoneCode, type GoogleProfile } from '@/services/auth';
import { ApiError } from '@/services/http';
import { colors, spacing } from '@/theme';
import { codeProblem, googleAvailable, isSixDigits, NO_AUTH_OPTIONS } from '@/utils/authFlow';
import { normalisePhone } from '@/utils/booking';
import { actionMessage } from '@/utils/describeError';

// Sign in (existing players) or sign up (new players) with a mobile number, with a one-time code when the server has text
// messages switched on, or with Google. Opened from Book, Bookings and Profile.
export default function SignInScreen() {
  const router = useRouter();
  const { signIn, register, googleSignIn } = useSession();
  const config = useQuery({ queryKey: ['auth-config'], queryFn: fetchAuthConfig, staleTime: 60_000 });
  const options = config.data ?? NO_AUTH_OPTIONS;
  const showGoogle = googleAvailable(options, Platform.OS, { android: GOOGLE_ANDROID_CLIENT_ID, ios: GOOGLE_IOS_CLIENT_ID, web: GOOGLE_WEB_CLIENT_ID });

  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [name, setName] = useState('');
  const [phoneText, setPhoneText] = useState('');
  const [codeStep, setCodeStep] = useState(false);
  const [code, setCode] = useState('');
  const [google, setGoogle] = useState<{ credential: string; profile: GoogleProfile } | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const phone = normalisePhone(phoneText);
  const needsName = mode === 'up' || Boolean(google);
  const nameError = needsName && name.trim().length < 2 ? 'Enter your name.' : undefined;
  const phoneError = phone ? undefined : 'Enter a 10-digit mobile number.';

  function done() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  function explain(error: unknown) {
    if (error instanceof ApiError && error.kind === 'client') return codeProblem(error.code, error.retryAfterSeconds, error.message);
    return actionMessage(error);
  }

  // The real call, once the number is confirmed (or when no code is needed).
  async function finish(phoneProof?: string) {
    if (!phone) return;
    if (google) await register(name.trim(), phone, phoneProof, google.credential);
    else if (mode === 'in') await signIn(phone, phoneProof);
    else await register(name.trim(), phone, phoneProof);
    done();
  }

  async function submit() {
    setShowErrors(true);
    setFailure(null);
    setInfo(null);
    if (!phone || nameError || busy) return;
    setBusy(true);
    try {
      if (options.otpEnabled) {
        // Texting needs an SMS service on the server. If it is not working and codes are optional, carry on without one.
        try {
          await sendPhoneCode(phone);
          setCodeStep(true);
          setCode('');
          setInfo(`We texted a 6-digit code to +91 ${phone}. Enter it below.`);
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status === 429) {
            setCodeStep(true);
            setInfo('A code was sent a moment ago. Enter it below, or wait a few seconds to ask for a new one.');
            return;
          }
          if (options.otpRequired || (error instanceof ApiError && error.kind === 'network')) throw error;
        }
      }
      await finish(undefined);
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    setFailure(null);
    setInfo(null);
    if (!phone || busy) return;
    if (!isSixDigits(code)) {
      setFailure('Enter the 6-digit code from the text message.');
      return;
    }
    setBusy(true);
    try {
      await finish(await verifyPhoneCode(phone, code));
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!phone || busy) return;
    setFailure(null);
    setBusy(true);
    try {
      await sendPhoneCode(phone);
      setInfo('A new code is on its way. Only the newest code works.');
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function onGoogleToken(credential: string) {
    setFailure(null);
    setInfo(null);
    setBusy(true);
    try {
      const profile = await googleSignIn(credential);
      if (profile === null) {
        done();
        return;
      }
      setGoogle({ credential, profile });
      setName(profile.name);
      setMode('up');
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  const title = google ? 'Almost there' : mode === 'in' ? 'Sign in' : 'Create your account';
  const subtitle = google ? 'Add your mobile number to finish' : 'With your mobile number or Google';

  return (
    <Screen bottomInset>
      <BackHeader title={title} subtitle={subtitle} />

      {google ? (
        <Card style={styles.note}>
          <AppText variant="bodyStrong">{google.profile.name || 'Google account'}</AppText>
          <AppText variant="caption" color={colors.textMuted}>
            {google.profile.email}
          </AppText>
        </Card>
      ) : null}

      {codeStep ? (
        <View style={styles.form}>
          <Field label="6-digit code" value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" autoComplete="sms-otp" />
        </View>
      ) : (
        <View style={styles.form}>
          {needsName ? <Field label="Name" value={name} onChangeText={setName} autoComplete="name" error={showErrors ? nameError : undefined} /> : null}
          <Field
            label="Mobile number"
            value={phoneText}
            onChangeText={setPhoneText}
            keyboardType="phone-pad"
            autoComplete="tel"
            error={showErrors ? phoneError : undefined}
          />
        </View>
      )}

      {info ? <Notice tone="info" message={info} /> : null}
      {failure ? <Notice tone="danger" message={failure} /> : null}

      {codeStep ? (
        <>
          <Button title="Verify and continue" fullWidth loading={busy} onPress={() => void confirmCode()} />
          <Button title="Send a new code" variant="ghost" fullWidth disabled={busy} onPress={() => void resend()} />
          <Button
            title="Change number"
            variant="ghost"
            fullWidth
            disabled={busy}
            onPress={() => {
              setCodeStep(false);
              setCode('');
              setFailure(null);
              setInfo(null);
            }}
          />
        </>
      ) : (
        <>
          <Button title={google ? 'Finish sign up' : mode === 'in' ? 'Sign in' : 'Sign up'} fullWidth loading={busy} onPress={() => void submit()} />
          {showGoogle && !google ? <GoogleSignInButton disabled={busy} onToken={(t) => void onGoogleToken(t)} onProblem={setFailure} /> : null}
          {google ? (
            <Button
              title="Use a different account"
              variant="ghost"
              fullWidth
              onPress={() => {
                setGoogle(null);
                setFailure(null);
              }}
            />
          ) : (
            <Button
              title={mode === 'in' ? 'New here? Create an account' : 'Already a player? Sign in'}
              variant="ghost"
              fullWidth
              onPress={() => {
                setMode(mode === 'in' ? 'up' : 'in');
                setFailure(null);
                setShowErrors(false);
              }}
            />
          )}
        </>
      )}

      <Card style={styles.note}>
        <AppText variant="caption" color={colors.textMuted}>
          {options.otpEnabled
            ? 'We text you a one-time code to confirm your number. Bookings stay private: they can be seen and cancelled only from the phone that made them.'
            : 'Text-message codes are not switched on yet, so anyone who knows a number could sign in with it. Bookings stay private anyway: they can be seen and cancelled only from the phone that made them.'}
        </AppText>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { gap: spacing.md }, note: { gap: spacing.xs } });
