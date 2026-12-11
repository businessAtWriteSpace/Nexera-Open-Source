import { base64urlnopad } from '@scure/base';
import { getRandomValues } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { readAccountCredential, type createKeynivoAccountClient } from './keynivoAccount.ts';
import { usbTestStorageName } from './usbTestMode.ts';

const pendingRemote = usbTestStorageName('keynivo-pending-account-deletion-v1');
const markerOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-local-deletion'),
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

async function pendingChallenge(origin: string, vaultId: string): Promise<string | null> {
  const saved = await SecureStore.getItemAsync(pendingRemote, markerOptions);
  if (!saved) return null;
  try {
    const pending = JSON.parse(saved);
    if (pending?.origin === origin && pending.vaultId === vaultId && typeof pending.challenge === 'string' &&
        Number.isSafeInteger(pending.expiresAt) && pending.expiresAt > Date.now()) return pending.challenge;
  } catch { /* Ignore an unreadable marker. */ }
  return null;
}

export async function prepareAccountDeletion(origin: string, vaultId: string) {
  const challenge = await pendingChallenge(origin, vaultId) ?? base64urlnopad.encode(getRandomValues(new Uint8Array(32)));
  await SecureStore.setItemAsync(pendingRemote, JSON.stringify({
    origin, challenge, vaultId, expiresAt: Date.now() + 10 * 60_000,
  }), markerOptions);
  return challenge;
}

export async function checkAccountDeletion(
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'origin' | 'accountDeletionStatus'>, vaultId: string, signal: AbortSignal,
) {
  const challenge = await pendingChallenge(client.origin, vaultId);
  if (!challenge) return false;
  const credential = await readAccountCredential(client.origin);
  return credential ? client.accountDeletionStatus(credential, challenge, signal) : false;
}

export function clearAccountDeletionReceipt() {
  return SecureStore.deleteItemAsync(pendingRemote, markerOptions);
}
