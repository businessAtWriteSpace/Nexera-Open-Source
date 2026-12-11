import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { usbTestStorageName } from './usbTestMode';

const preferenceKey = usbTestStorageName('keynivo-app-lock-enabled-v1');
const options: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-app-lock'),
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function readAppLock() {
  return await SecureStore.getItemAsync(preferenceKey, options) === 'true';
}

export function saveAppLock(enabled: boolean) {
  return enabled ? SecureStore.setItemAsync(preferenceKey, 'true', options) : SecureStore.deleteItemAsync(preferenceKey, options);
}

export async function verifyAppLock(promptMessage: string) {
  if (await LocalAuthentication.getEnrolledLevelAsync() === LocalAuthentication.SecurityLevel.NONE) {
    throw new Error('Set up device security before using Keynivo’s app lock.');
  }
  const result = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', disableDeviceFallback: false });
  return result.success;
}
