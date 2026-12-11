import * as SecureStore from 'expo-secure-store';
import type { AppearanceMode } from './appearance.ts';

const preferenceKey = 'keynivo-appearance-v1';
const options: SecureStore.SecureStoreOptions = {
  keychainService: 'keynivo-appearance',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let lastWrite = Promise.resolve();

export async function readAppearancePreference(): Promise<AppearanceMode | null> {
  await lastWrite;
  const saved = await SecureStore.getItemAsync(preferenceKey, options);
  return saved === 'light' || saved === 'dark' ? saved : null;
}

export function saveAppearancePreference(mode: AppearanceMode): Promise<void> {
  const write = lastWrite.then(() => SecureStore.setItemAsync(preferenceKey, mode, options));
  lastWrite = write.catch(() => undefined);
  return write;
}
