import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { LoadState } from '@/components/LoadState';
import { AppText, Badge, Card, Chip, EmptyState, Screen, ScreenHeader } from '@/components/ui';
import { EVENT_EVENTS, MATCH_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { fetchEvents, type TournamentEvent } from '@/services/events';
import { fetchMatches, type MatchList } from '@/services/matches';
import { colors, spacing } from '@/theme';
import { formatDay } from '@/utils/booking';
import type { Match } from '@/utils/matchView';

type Tab = MatchList | 'tournaments';
const TABS: { id: Tab; label: string; empty: string }[] = [
  { id: 'live', label: 'Live', empty: 'No match is being played right now.' },
  { id: 'upcoming', label: 'Upcoming', empty: 'No matches are scheduled yet.' },
  { id: 'results', label: 'Results', empty: 'No finished matches yet.' },
  { id: 'tournaments', label: 'Tournaments', empty: 'No tournaments are published yet.' },
];

export default function MatchesScreen() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('live');
  const matches = useQuery({
    queryKey: ['matches', tab],
    queryFn: () => fetchMatches(tab as MatchList),
    enabled: tab !== 'tournaments',
    staleTime: 0,
    refetchInterval: tab === 'live' ? 30_000 : false,
    refetchOnWindowFocus: true,
  });
  const events = useQuery({ queryKey: ['events'], queryFn: fetchEvents, enabled: tab === 'tournaments', staleTime: 0 });
  const current = tab === 'tournaments' ? events : matches;

  useLiveEvents(MATCH_EVENTS, () => {
    if (tab !== 'tournaments') void matches.refetch();
  });
  useLiveEvents(EVENT_EVENTS, () => {
    if (tab === 'tournaments') void events.refetch();
  });

  return (
    <Screen refreshing={current.isRefetching} onRefresh={() => void current.refetch()}>
      <ScreenHeader title="Matches" subtitle="Live scores and tournaments." />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
        {TABS.map((t) => (
          <Chip key={t.id} label={t.label} selected={tab === t.id} onPress={() => setTab(t.id)} />
        ))}
      </ScrollView>

      {!current.data ? (
        <LoadState loading={!current.isError} error={current.error} what="Match list" onRetry={() => void current.refetch()} />
      ) : current.data.length === 0 ? (
        <Card>
          <EmptyState icon="trophy-outline" title="Nothing here yet" message={TABS.find((t) => t.id === tab)?.empty ?? ''} />
        </Card>
      ) : (
        <View style={styles.list}>
          {tab === 'tournaments'
            ? (events.data ?? []).map((event) => (
                <EventRow
                  key={event.id}
                  event={event}
                  onPress={() => router.push({ pathname: '/tournament/[id]', params: { id: event.id } })}
                />
              ))
            : (matches.data ?? []).map((match) => (
                <MatchRow
                  key={match.id}
                  match={match}
                  onPress={() => router.push({ pathname: '/match/[id]', params: { id: match.id } })}
                />
              ))}
        </View>
      )}
    </Screen>
  );
}

function MatchRow({ match, onPress }: { match: Match; onPress: () => void }) {
  const live = match.status === 'LIVE' || match.status === 'INNINGS_BREAK';
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={match.title}>
      <Card style={styles.card}>
        {live ? <Badge label={match.status === 'LIVE' ? 'Live' : 'Innings break'} tone="warning" /> : null}
        <AppText variant="subheading">{match.title}</AppText>
        {match.innings.map((innings) => (
          <AppText key={innings.team} variant="body">
            {innings.team}: {innings.runs}/{innings.wickets} ({innings.overs})
          </AppText>
        ))}
        {match.result ? <AppText variant="bodyStrong">{match.result}</AppText> : null}
        <AppText variant="caption" color={colors.textMuted}>
          {[formatDay(match.scheduledAt), match.venue, match.format].filter(Boolean).join(' · ')}
        </AppText>
      </Card>
    </Pressable>
  );
}

function EventRow({ event, onPress }: { event: TournamentEvent; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={event.name}>
      <Card style={styles.card}>
        <Badge
          label={event.registrationOpen ? 'Registration open' : event.status}
          tone={event.registrationOpen ? 'success' : 'neutral'}
        />
        <AppText variant="subheading">{event.name}</AppText>
        <AppText variant="caption" color={colors.textMuted}>
          {[event.sport, formatDay(event.date), event.location].filter(Boolean).join(' · ')}
        </AppText>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tabs: { gap: spacing.sm },
  list: { gap: spacing.md },
  card: { gap: spacing.sm },
});
