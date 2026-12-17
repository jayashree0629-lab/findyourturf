import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, Linking, StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { LoadState } from '@/components/LoadState';
import { Notice } from '@/components/Notice';
import { AppText, Button, Card, Screen, SectionHeader } from '@/components/ui';
import { EVENT_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { fetchEvent } from '@/services/events';
import { colors, spacing } from '@/theme';
import { canDial, formatDay, rupees } from '@/utils/booking';
import { phoneLink } from '@/utils/format';

const open = (url: string) =>
  Linking.openURL(url).catch(() => Alert.alert("Couldn't open that", 'No app on this phone can open it.'));

export default function TournamentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const query = useQuery({ queryKey: ['event', id], queryFn: () => fetchEvent(id), staleTime: 0 });
  useLiveEvents(EVENT_EVENTS, () => void query.refetch());
  const event = query.data;

  const facts: [string, string][] = event
    ? (
        [
          ['Sport', event.sport],
          ['Date', formatDay(event.date)],
          ['Venue', event.location],
          ['Team size', event.teamSize],
          ['Entry fee', event.entryFee === null ? '' : rupees(event.entryFee)],
          ['Register by', formatDay(event.deadline)],
          ['Prizes', event.prizes.map(rupees).join(' · ')],
        ] as [string, string][]
      ).filter(([, value]) => value !== '')
    : [];

  return (
    <Screen bottomInset refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <BackHeader title={event?.name ?? 'Tournament'} />
      {!event ? (
        <LoadState loading={!query.isError} error={query.error} what="Tournament" onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card style={styles.gap}>
            {facts.map(([label, value]) => (
              <View key={label} style={styles.line}>
                <AppText variant="body" color={colors.textMuted}>
                  {label}
                </AppText>
                <AppText variant="bodyStrong" style={styles.value}>
                  {value}
                </AppText>
              </View>
            ))}
          </Card>
          {event.description ? (
            <View style={styles.gap}>
              <SectionHeader title="About" />
              <AppText color={colors.textSecondary}>{event.description}</AppText>
            </View>
          ) : null}
          {event.rules ? (
            <View style={styles.gap}>
              <SectionHeader title="Rules" />
              <AppText color={colors.textSecondary}>{event.rules}</AppText>
            </View>
          ) : null}
          {canDial(event.contactPhone) ? (
            <Button
              title="Call organiser"
              variant="secondary"
              icon="call-outline"
              onPress={() => void open(phoneLink(event.contactPhone))}
            />
          ) : null}
          {event.registrationOpen ? (
            <Button
              title="Register your team"
              fullWidth
              onPress={() => router.push({ pathname: '/tournament/register', params: { id, name: event.name } })}
            />
          ) : (
            <Notice message="Registration is closed." />
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: spacing.sm },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  value: { flexShrink: 1, textAlign: 'right' },
});
