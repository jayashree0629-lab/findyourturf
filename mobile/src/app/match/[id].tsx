import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { BackHeader } from '@/components/BackHeader';
import { LoadState } from '@/components/LoadState';
import { AppText, Badge, Card, Screen, SectionHeader } from '@/components/ui';
import { MATCH_EVENTS, useLiveEvents } from '@/hooks/useLiveEvents';
import { fetchMatch } from '@/services/matches';
import { colors, spacing } from '@/theme';
import { formatDay } from '@/utils/booking';

export default function MatchScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useQuery({
    queryKey: ['match', id],
    queryFn: () => fetchMatch(id),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.status === 'LIVE' ? 30_000 : false),
    refetchOnWindowFocus: true,
  });
  useLiveEvents(MATCH_EVENTS, () => void query.refetch());
  const match = query.data;

  return (
    <Screen bottomInset refreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      <BackHeader
        title={match?.title ?? 'Scorecard'}
        subtitle={match ? [match.venue, match.format].filter(Boolean).join(' · ') : undefined}
      />
      {!match ? (
        <LoadState loading={!query.isError} error={query.error} what="Match" onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card style={styles.gap}>
            <Badge label={match.status.replace('_', ' ')} tone={match.status === 'LIVE' ? 'warning' : 'neutral'} />
            <AppText variant="subheading">
              {match.teams[0]} v {match.teams[1]}
            </AppText>
            {match.status === 'UPCOMING' ? (
              <AppText variant="body" color={colors.textMuted}>
                {formatDay(match.scheduledAt)}
              </AppText>
            ) : null}
            {match.target ? <AppText variant="body">Target: {match.target}</AppText> : null}
            {match.result ? <AppText variant="bodyStrong">{match.result}</AppText> : null}
            {match.status === 'LIVE' && match.thisOver.length > 0 ? (
              <AppText variant="body">This over: {match.thisOver.join('  ')}</AppText>
            ) : null}
            {match.status === 'LIVE' && match.lastBall ? (
              <AppText variant="caption" color={colors.textMuted}>
                {match.lastBall}
              </AppText>
            ) : null}
          </Card>

          {match.innings.map((innings) => (
            <View key={innings.team} style={styles.gap}>
              <SectionHeader title={innings.team} subtitle={`${innings.runs}/${innings.wickets} in ${innings.overs} overs`} />
              {innings.batting.length > 0 ? (
                <Card style={styles.gap}>
                  <Row cells={['Batter', 'R', 'B', '4s', '6s']} head />
                  {innings.batting.map((b, i) => (
                    <View key={`${b.name}-${i}`}>
                      <Row cells={[b.name, b.runs, b.balls, b.fours, b.sixes]} />
                      <AppText variant="caption" color={colors.textMuted}>
                        {b.how}
                      </AppText>
                    </View>
                  ))}
                </Card>
              ) : null}
              {innings.bowling.length > 0 ? (
                <Card style={styles.gap}>
                  <Row cells={['Bowler', 'O', 'R', 'W']} head />
                  {innings.bowling.map((b, i) => (
                    <Row key={`${b.name}-${i}`} cells={[b.name, b.overs, b.runs, b.wickets]} />
                  ))}
                </Card>
              ) : null}
            </View>
          ))}
        </>
      )}
    </Screen>
  );
}

// First cell is a name and takes the spare width; the rest are narrow number columns.
function Row({ cells, head = false }: { cells: (string | number)[]; head?: boolean }) {
  return (
    <View style={styles.row}>
      {cells.map((cell, i) => (
        <AppText
          key={i}
          variant={head ? 'label' : 'body'}
          color={head ? colors.textMuted : colors.text}
          style={i === 0 ? styles.name : styles.number}
          numberOfLines={1}
        >
          {cell}
        </AppText>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  name: { flex: 1 },
  number: { width: 36, textAlign: 'right' },
});
