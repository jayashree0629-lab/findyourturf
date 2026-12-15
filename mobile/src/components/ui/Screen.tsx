import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, spacing } from '@/theme';
import { AppStatusBar } from './AppStatusBar';
import { AppText } from './AppText';

type Props = {
  children: ReactNode;
  // Turn off scrolling for screens that manage their own list.
  scroll?: boolean;
  // Optional pull-down-to-refresh (give both to turn it on).
  refreshing?: boolean;
  onRefresh?: () => void;
  // For screens without the tab bar: keep the last button clear of the phone's gesture bar.
  bottomInset?: boolean;
};

// Wraps every screen: light background, keeps content below the phone's status bar,
// scrolls, and stays tidy on tablets by limiting the content width.
export function Screen({ children, scroll = true, refreshing = false, onRefresh, bottomInset = false }: Props) {
  const insets = useSafeAreaInsets();
  const content = <View style={styles.inner}>{children}</View>;

  if (!scroll) {
    return (
      <View style={[styles.root, { paddingTop: insets.top + spacing.md }]}>
        <AppStatusBar />
        {content}
      </View>
    );
  }

  const list = (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{
        paddingTop: spacing.md,
        paddingBottom: spacing.xxxl + (bottomInset ? insets.bottom : 0),
      }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      showsVerticalScrollIndicator={false}
      refreshControl={
        onRefresh ? (
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} tintColor={colors.primary} />
        ) : undefined
      }
    >
      {content}
    </ScrollView>
  );

  // iOS moves the content above the keyboard by itself (above); Android, drawn edge to edge, needs help.
  // The status-bar space is padding on the outside, not inside the scrolling content: content that scrolls up stops at the
  // status bar instead of sliding underneath it (seen on Android 16, which draws edge to edge).
  return (
    <KeyboardAvoidingView style={[styles.root, { paddingTop: insets.top }]} behavior="padding" enabled={Platform.OS === 'android'}>
      <AppStatusBar />
      {list}
    </KeyboardAvoidingView>
  );
}

type HeaderProps = { title: string; subtitle?: string };

// Big title shown at the top of tab screens other than Home.
export function ScreenHeader({ title, subtitle }: HeaderProps) {
  return (
    <View style={styles.header}>
      <AppText variant="title" accessibilityRole="header">
        {title}
      </AppText>
      {subtitle ? (
        <AppText variant="body" color={colors.textMuted}>
          {subtitle}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  inner: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    gap: spacing.xl,
  },
  header: { gap: spacing.xs },
});
