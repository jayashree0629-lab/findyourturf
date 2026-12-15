import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Contact } from './bookings';

// The player's details, kept on this phone only. They identify the player to the venue; access to bookings is decided
// by the booking key (services/bookingKey.ts), not by the phone number.
const KEY = 'fyt.profile';
export const EMPTY_PROFILE: Contact = { name: '', phone: '', email: '' };

export async function loadProfile(): Promise<Contact> {
  try {
    const stored = await AsyncStorage.getItem(KEY);
    return stored ? { ...EMPTY_PROFILE, ...(JSON.parse(stored) as Partial<Contact>) } : EMPTY_PROFILE;
  } catch {
    return EMPTY_PROFILE;
  }
}

export const storeProfile = (profile: Contact) => AsyncStorage.setItem(KEY, JSON.stringify(profile));
export const removeProfile = () => AsyncStorage.removeItem(KEY);
