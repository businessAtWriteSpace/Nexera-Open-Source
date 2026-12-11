import * as SecureStore from 'expo-secure-store';
import { saveAppLock } from './appLock';
import { removeAccountCredential } from './keynivoAccount';
import { clearAccountDeletionReceipt } from './accountDeletionReceipt';
import { usbTestStorageName } from './usbTestMode';
import { clearCloudConnection } from './vaultCloud';
import { wipeLocalVault } from './vaultStorage';
import { revokeWatchSync } from './watchEnrollments';

const marker = usbTestStorageName('keynivo-confirmed-local-deletion-v1');
const markerOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-local-deletion'),
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export function markLocalDeletion() {
  return SecureStore.setItemAsync(marker, 'confirmed', markerOptions);
}

export async function finishLocalDeletion() {
  const { cleanupPending } = await wipeLocalVault();
  const results = await Promise.allSettled([
    saveAppLock(false), removeAccountCredential(), clearCloudConnection(), clearAccountDeletionReceipt(), revokeWatchSync(),
  ]);
  const cleared = !cleanupPending && results.every((result) => result.status === 'fulfilled');
  const markerCleared = cleared && await SecureStore.deleteItemAsync(marker, markerOptions).then(() => true, () => false);
  return { cleanupPending: !markerCleared };
}

export async function resumeLocalDeletion() {
  if (await SecureStore.getItemAsync(marker, markerOptions) !== 'confirmed') return false;
  const { cleanupPending } = await finishLocalDeletion();
  if (cleanupPending) throw new Error('Keynivo still needs to complete local deletion. Try again while your device is unlocked.');
  return true;
}
