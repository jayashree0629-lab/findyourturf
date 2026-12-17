import { useRouter } from 'expo-router';

import { Card, EmptyState } from './ui';

// Shown on screens that need a signed-in player.
export function SignInPrompt({ message }: { message: string }) {
  const router = useRouter();
  return (
    <Card>
      <EmptyState
        icon="person-circle-outline"
        title="Sign in to continue"
        message={message}
        actionLabel="Sign in or sign up"
        onAction={() => router.push('/sign-in')}
      />
    </Card>
  );
}
