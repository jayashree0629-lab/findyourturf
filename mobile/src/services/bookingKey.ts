import AsyncStorage from '@react-native-async-storage/async-storage';
import { getRandomBytesAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// This install's secret. The server lets only the holder of the key that made a booking see, confirm or cancel it,
// so a phone number alone opens nothing. It is kept in the Android Keystore / iOS Keychain and is deliberately NOT
// removed with the profile details: without it the player's own bookings could never be reached again.
const NAME = 'fyt.bookingKey';
const VALID = /^[a-f0-9]{64}$/;

// SecureStore does not exist in the web preview.
const store =
  Platform.OS === 'web'
    ? { get: () => AsyncStorage.getItem(NAME), set: (value: string) => AsyncStorage.setItem(NAME, value) }
    : { get: () => SecureStore.getItemAsync(NAME), set: (value: string) => SecureStore.setItemAsync(NAME, value) };

async function loadOrCreate() {
  const stored = await store.get();
  if (stored && VALID.test(stored)) return stored;
  const bytes = await getRandomBytesAsync(32);
  const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await store.set(key);
  return key;
}

// Shared, so two requests at start-up cannot each make their own key.
let pending: Promise<string> | undefined;

export function getBookingKey(): Promise<string> {
  pending ??= loadOrCreate().catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export const bookingHeaders = async () => ({ 'X-Booking-Key': await getBookingKey() });
