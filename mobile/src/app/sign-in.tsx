import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { Field } from '@/components/Field';
import { Notice } from '@/components/Notice';
import { AppText, Button, Card, Screen } from '@/components/ui';
import { useSession } from '@/hooks/useSession';
import { colors, spacing } from '@/theme';
import { normalisePhone } from '@/utils/booking';
import { actionMessage } from '@/utils/describeError';

// Sign in (existing players) or sign up (new players) with a mobile number. Opened from Book, Bookings and Profile.
export default function SignInScreen() {
  const router = useRouter();
  const { signIn, register } = useSession();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [name, setName] = useState('');
  const [phoneText, setPhoneText] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const phone = normalisePhone(phoneText);
  const nameError = mode === 'up' && name.trim().length < 2 ? 'Enter your name.' : undefined;
  const phoneError = phone ? undefined : 'Enter a 10-digit mobile number.';

  async function submit() {
    setShowErrors(true);
    setFailure(null);
    if (!phone || nameError || busy) return;
    setBusy(true);
    try {
      if (mode === 'in') await signIn(phone);
      else await register(name.trim(), phone);
      if (router.canGoBack()) router.back();
      else router.replace('/');
    } catch (error) {
      setFailure(actionMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen bottomInset>
      <BackHeader title={mode === 'in' ? 'Sign in' : 'Create your account'} subtitle="With your mobile number" />
      <View style={styles.form}>
        {mode === 'up' ? (
          <Field label="Name" value={name} onChangeText={setName} autoComplete="name" error={showErrors ? nameError : undefined} />
        ) : null}
        <Field
          label="Mobile number"
          value={phoneText}
          onChangeText={setPhoneText}
          keyboardType="phone-pad"
          autoComplete="tel"
          error={showErrors ? phoneError : undefined}
        />
      </View>
      {failure ? <Notice tone="danger" message={failure} /> : null}
      <Button title={mode === 'in' ? 'Sign in' : 'Sign up'} fullWidth loading={busy} onPress={() => void submit()} />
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
      <Card style={styles.note}>
        <AppText variant="caption" color={colors.textMuted}>
          There is no one-time code yet, so anyone who knows a number could sign in with it. Bookings stay private anyway: they can be
          seen and cancelled only from the phone that made them. Sign-in with Google is not available in the app yet.
        </AppText>
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { gap: spacing.md }, note: { gap: spacing.xs } });
