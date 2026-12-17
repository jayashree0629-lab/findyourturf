import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { Field } from '@/components/Field';
import { Notice } from '@/components/Notice';
import { Button, Screen } from '@/components/ui';
import { useProfile } from '@/hooks/useProfile';
import { registerTeam, type RegistrationResult } from '@/services/registrations';
import { spacing } from '@/theme';
import { normalisePhone } from '@/utils/booking';
import { actionMessage } from '@/utils/describeError';

// Registers a team in the app (the server checks seats, the waiting list, the deadline and duplicates).
export default function RegisterTeamScreen() {
  const { id, name } = useLocalSearchParams<{ id: string; name?: string }>();
  const router = useRouter();
  const { profile } = useProfile();
  const [teamName, setTeamName] = useState('');
  const [captainName, setCaptainName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneText, setPhoneText] = useState('');
  const [size, setSize] = useState('5');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<RegistrationResult | null>(null);

  const phone = normalisePhone(phoneText || profile.phone);
  const captain = captainName.trim() || profile.name.trim();
  const mail = (email || profile.email).trim();
  const teamSize = Number(size);
  const errors = {
    team: teamName.trim().length < 2 ? 'Enter the team name.' : undefined,
    captain: captain.length < 2 ? 'Enter the captain\u2019s name.' : undefined,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) ? undefined : 'Enter a valid email address.',
    phone: phone ? undefined : 'Enter a 10-digit mobile number.',
    size: Number.isInteger(teamSize) && teamSize >= 1 && teamSize <= 30 ? undefined : 'Enter the number of players (1 to 30).',
  };
  const invalid = Object.values(errors).some(Boolean);

  async function submit() {
    setShowErrors(true);
    setFailure(null);
    if (invalid || busy || !phone) return;
    setBusy(true);
    try {
      setResult(await registerTeam(id, { teamName: teamName.trim(), captainName: captain, captainEmail: mail, captainPhone: phone, teamSize }));
    } catch (error) {
      setFailure(actionMessage(error));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <Screen bottomInset>
        <BackHeader title="Registration sent" subtitle={name} />
        <Notice tone={result.waitlisted ? 'warning' : 'success'} message={result.message} />
        <Notice
          message={
            result.waitlisted
              ? 'Status: on the waiting list. The organiser will contact you if a place opens up.'
              : 'Status: pending. The organiser will confirm your team.'
          }
        />
        <Button title="Back to the tournament" fullWidth onPress={() => router.back()} />
      </Screen>
    );
  }

  return (
    <Screen bottomInset>
      <BackHeader title="Register your team" subtitle={name} />
      <View style={styles.form}>
        <Field label="Team name" value={teamName} onChangeText={setTeamName} error={showErrors ? errors.team : undefined} />
        <Field label="Captain name" value={captainName || profile.name} onChangeText={setCaptainName} error={showErrors ? errors.captain : undefined} />
        <Field
          label="Captain mobile number"
          value={phoneText || profile.phone}
          onChangeText={setPhoneText}
          keyboardType="phone-pad"
          error={showErrors ? errors.phone : undefined}
        />
        <Field
          label="Captain email"
          value={email || profile.email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          error={showErrors ? errors.email : undefined}
        />
        <Field label="Number of players" value={size} onChangeText={setSize} keyboardType="number-pad" error={showErrors ? errors.size : undefined} />
      </View>
      {failure ? <Notice tone="danger" message={failure} /> : null}
      <Button title="Register team" fullWidth loading={busy} onPress={() => void submit()} />
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { gap: spacing.md } });
