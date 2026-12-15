import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { socket } from '@/services/socket';

// Calls onEvent for the named server events while this screen is on top. It also calls it (with no payload) when
// the screen comes back into view and after every (re)connection, because events sent meanwhile were missed.
// `events` must be a constant list.
export function useLiveEvents(events: readonly string[], onEvent: (payload?: unknown) => void) {
  const latest = useRef(onEvent);
  useEffect(() => {
    latest.current = onEvent;
  });

  const shownBefore = useRef(false);

  useFocusEffect(
    useCallback(() => {
      const handle = (payload?: unknown) => latest.current(payload);
      const onConnect = () => latest.current();
      events.forEach((event) => socket.on(event, handle));
      socket.on('connect', onConnect);
      if (!socket.connected) socket.connect();
      // The first visit loads its own data.
      if (shownBefore.current) latest.current();
      shownBefore.current = true;

      return () => {
        events.forEach((event) => socket.off(event, handle));
        socket.off('connect', onConnect);
      };
    }, [events]),
  );
}

export const BOOKING_EVENTS = ['booking:created', 'booking:confirmed', 'booking:cancelled'] as const;
export const MATCH_EVENTS = [
  'live-score-updated',
  'match:scoreUpdated',
  'match:updated',
  'match:completed',
  'match:deleted',
  'new-live-match',
  'tournament-updated',
] as const;
export const EVENT_EVENTS = ['new-event', 'event-updated', 'event-deleted'] as const;
