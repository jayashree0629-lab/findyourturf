import { ActivityIndicator, View } from 'react-native';

import { useSlowLoading } from '@/hooks/useSlowLoading';
import { colors, spacing } from '@/theme';
import { describeError } from '@/utils/describeError';
import { ServerWakingCard } from './ServerWakingCard';
import { Card, EmptyState } from './ui';

type Props = { loading: boolean; error: unknown; what: string; onRetry: () => void };

// Shown in place of content that has not arrived: a spinner while loading, else what went wrong.
export function LoadState({ loading, error, what, onRetry }: Props) {
  const waking = useSlowLoading(loading);
  if (loading) {
    return (
      <View style={{ gap: spacing.lg, paddingVertical: spacing.xl }}>
        {waking ? <ServerWakingCard /> : null}
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  const failure = describeError(error, what);
  return (
    <Card>
      <EmptyState icon={failure.icon} title={failure.title} message={failure.message} actionLabel="Try again" onAction={onRetry} />
    </Card>
  );
}
