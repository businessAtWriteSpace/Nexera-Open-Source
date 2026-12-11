import { requireOptionalNativeModule, type NativeModule } from 'expo';
import type { VaultEntry } from '../../src/vault/format';

export type WearStatus = { supported: boolean; paired: number; awaitingWatch: number };
type WearEvents = { onWearPairingChanged: () => void };

declare class KeynivoWearModule extends NativeModule<WearEvents> {
  getStatus(owner: string): Promise<WearStatus>;
  claim(owner: string, code: string): Promise<string | null>;
  approve(owner: string, enrollmentId: string, origin: string, accessToken: string): Promise<boolean>;
  discard(enrollmentId: string, origin: string, accessToken: string): Promise<void>;
  retry(owner: string): Promise<void>;
  syncVault?(owner: string, entriesJson: string, baseRevision: number | null): Promise<void>;
  revoke(owner: string | null): Promise<void>;
  revokeOtherOwners(owner: string): Promise<void>;
}

const native = requireOptionalNativeModule<KeynivoWearModule>('KeynivoWear');
export const supportsWearVaultSync = typeof native?.syncVault === 'function';

export async function getStatus(owner: string): Promise<WearStatus> {
  return native ? native.getStatus(owner) : { supported: false, paired: 0, awaitingWatch: 0 };
}

export async function claim(owner: string, code: string) {
  return native ? native.claim(owner, code) : null;
}

export async function approve(owner: string, enrollmentId: string, origin: string, accessToken: string) {
  return native ? native.approve(owner, enrollmentId, origin, accessToken) : false;
}

export async function discard(enrollmentId: string, origin: string, accessToken: string) {
  await native?.discard(enrollmentId, origin, accessToken);
}

export async function retry(owner: string) {
  await native?.retry(owner);
}

export async function syncVault(owner: string, entries: readonly VaultEntry[], baseRevision: number | null) {
  await native?.syncVault?.(owner, JSON.stringify(entries), baseRevision);
}

export async function revoke(owner?: string) {
  await native?.revoke(owner ?? null);
}

export async function revokeOtherOwners(owner: string) {
  await native?.revokeOtherOwners(owner);
}

export function addStatusListener(listener: () => void) {
  return native?.addListener('onWearPairingChanged', listener) ?? { remove() {} };
}
