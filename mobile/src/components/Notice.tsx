import { Ionicons } from '@expo/vector-icons';
import { StyleSheet } from 'react-native';

import { colors, spacing } from '@/theme';
import { AppText, Card } from './ui';

const tones = {
  info: { icon: 'information-circle-outline', color: colors.textSecondary, bg: colors.surface },
  success: { icon: 'checkmark-circle-outline', color: colors.success, bg: colors.successSoft },
  warning: { icon: 'warning-outline', color: colors.warning, bg: colors.warningSoft },
  danger: { icon: 'alert-circle-outline', color: colors.danger, bg: colors.dangerSoft },
} as const;

export function Notice({ tone = 'info', message }: { tone?: keyof typeof tones; message: string }) {
  const t = tones[tone];
  return (
    <Card style={[styles.notice, { backgroundColor: t.bg }]} accessibilityLiveRegion="polite">
      <Ionicons name={t.icon} size={22} color={t.color} />
      <AppText variant="caption" color={t.color} style={styles.text}>
        {message}
      </AppText>
    </Card>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  text: { flex: 1 },
});
