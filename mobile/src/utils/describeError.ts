import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

import { ApiError } from '@/services/http';

type IconName = ComponentProps<typeof Ionicons>['name'];

// Turns a failed LOAD into a short, friendly message. For a failed action use actionMessage instead.
export function describeError(error: unknown, what = 'Turf'): { icon: IconName; title: string; message: string } {
  const kind = error instanceof ApiError ? error.kind : 'server';

  // 404: no such turf. 400: the id itself is malformed (the server now says so instead of crashing).
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
    return {
      icon: 'search-outline',
      title: `${what} not found`,
      message: `This ${what.toLowerCase()} may have been removed. Go back and pick another one.`,
    };
  }

  switch (kind) {
    case 'network':
      return {
        icon: 'cloud-offline-outline',
        title: "Can't reach the server",
        message: 'Check your internet connection and try again.',
      };
    case 'timeout':
      return {
        icon: 'time-outline',
        title: 'The server is taking too long',
        message: 'It may still be waking up. Wait a moment, then try again.',
      };
    default:
      return {
        icon: 'alert-circle-outline',
        title: 'Something went wrong',
        message: 'The server had a problem. Please try again in a moment.',
      };
  }
}

// Why a booking or cancellation failed. The server's own wording is shown when it refused the request.
export function actionMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Please try again.';
  if (error.kind === 'client') return error.message;
  if (error.kind === 'timeout') return 'The server took too long to answer. Check My bookings before trying again.';
  if (error.kind === 'network') return "Can't reach the server. Check your internet connection and try again.";
  return 'The server had a problem. Please try again in a moment.';
}
