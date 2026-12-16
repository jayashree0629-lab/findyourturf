import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet } from 'react-native';

import { Notice } from '@/components/Notice';
import { SignInPrompt } from '@/components/SignInPrompt';
import { AppText, Button, Card, Screen, ScreenHeader } from '@/components/ui';
import { useProfile } from '@/hooks/useProfile';
import { useSession } from '@/hooks/useSession';
import { colors, spacing } from '@/theme';

export default function ProfileScreen() {
  const router = useRouter();
  const { profile, loaded: profileLoaded } = useProfile();
  const { signedIn, loaded, signOut } = useSession();
  const [message, setMessage] = useState<string | null>(null);

  function askSignOut() {
    Alert.alert(
      'Sign out?',
      'Your name and number will be removed from this phone. Your bookings are not cancelled. Sign in with the same number to see them again.',
      [
        { text: 'Stay signed in', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: () => {
            void signOut().then(() => setMessage('You are signed out. Bookings already made are not cancelled.'));
          },
        },
      ],
    );
  }

  return (
    <Screen>
      <ScreenHeader title="Profile" subtitle="Your account on this phone." />
      {loaded && profileLoaded ? (
        signedIn ? (
          <Card style={styles.card}>
            <AppText variant="title">{profile.name || 'Player'}</AppText>
            <AppText variant="body" color={colors.textSecondary}>
              +91 {profile.phone}
            </AppText>
            {profile.email ? (
              <AppText variant="body" color={colors.textSecondary}>
                {profile.email}
              </AppText>
            ) : null}
            <Button title="Sign out" variant="secondary" icon="log-out-outline" fullWidth onPress={askSignOut} />
          </Card>
        ) : (
          <SignInPrompt message="Sign in to book a turf and to see your bookings." />
        )
      ) : null}
      {message ? <Notice tone="success" message={message} /> : null}
      <Button title="Notifications" variant="ghost" icon="notifications-outline" fullWidth onPress={() => router.push('/notifications')} />
      <Button title="Matches and scores" variant="ghost" fullWidth onPress={() => router.navigate('/matches')} />
      <Notice message="Your bookings can be seen and cancelled only from this phone. If you delete the app or change phones, contact the venue about bookings made here." />
      <AppText variant="caption" color={colors.textMuted}>
        FindYourTurf {Constants.expoConfig?.version ?? ''}
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({ card: { gap: spacing.sm } });
