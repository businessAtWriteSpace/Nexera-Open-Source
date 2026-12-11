import { requireOptionalNativeModule, type NativeModule } from 'expo';
import type { VaultEntry } from '../../src/vault/format';

export type WatchStatus = {
  supported: boolean;
  paired: boolean;
  installed: boolean;
  ready: boolean;
  approved: boolean;
  synced: boolean;
  reachable?: boolean;
  watchId?: string;
  lastSentAt?: number;
  cloudEnrollmentId?: string;
  cloudSessionFingerprint?: string;
};

type WatchCloudUpdate = {
  enrollmentId: string;
  sessionFingerprint: string;
  origin: string;
  accessToken?: string;
  baseRevision?: number;
};

type WatchEvents = { onWatchStatusChange: () => void };
type NativeWatchStatus = Omit<WatchStatus, 'synced'> & { synced?: boolean };

declare class KeynivoWatchModule extends NativeModule<WatchEvents> {
  getStatus(owner: string | null): Promise<NativeWatchStatus>;
  approve(owner: string, watchId: string): Promise<NativeWatchStatus>;
  sync(owner: string, entries: VaultEntry[], retry?: boolean): Promise<boolean>;
  syncWithCloud?(owner: string, entries: VaultEntry[], retry: boolean, cloud: WatchCloudUpdate): Promise<boolean>;
  resetCloudEnrollment?(owner: string, enrollmentId: string): Promise<void>;
  revoke(owner: string | null): Promise<void>;
  revokeOtherOwners(owner: string): Promise<void>;
}

const native = requireOptionalNativeModule<KeynivoWatchModule>('KeynivoWatch');
const unsupported: WatchStatus = { supported: false, paired: false, installed: false, ready: false, approved: false, synced: false };
let supportsReceipts = false;

function confirmedStatus(status: NativeWatchStatus): WatchStatus {
  if (typeof status.synced === 'boolean') supportsReceipts = true;
  return { ...status, synced: status.approved && status.synced === true };
}

export async function getStatus(owner?: string): Promise<WatchStatus> {
  return native ? confirmedStatus(await native.getStatus(owner ?? null)) : unsupported;
}

export async function approve(owner: string, watchId: string) {
  if (!native) throw new Error('Apple Watch sync is unavailable on this device.');
  return confirmedStatus(await native.approve(owner, watchId));
}

export async function sync(owner: string, entries: VaultEntry[], retry = false, cloud?: WatchCloudUpdate) {
  if (!native) return false;
  if (cloud && native.syncWithCloud) return native.syncWithCloud(owner, entries, retry, cloud);
  if (retry && supportsReceipts) {
    return native.sync(owner, entries, true);
  }
  return native.sync(owner, entries);
}

export async function revoke(owner?: string) {
  await native?.revoke(owner ?? null);
}

export async function resetCloudEnrollment(owner: string, enrollmentId: string) {
  await native?.resetCloudEnrollment?.(owner, enrollmentId);
}

export async function revokeOtherOwners(owner: string) {
  await native?.revokeOtherOwners(owner);
}

export function addStatusListener(listener: () => void) {
  return native?.addListener('onWatchStatusChange', listener) ?? { remove() {} };
}
