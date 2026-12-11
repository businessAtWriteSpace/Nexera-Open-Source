import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { getStatus, resetCloudEnrollment, sync } from '../../modules/keynivo-watch';
import type { VaultEntry } from '../vault/format';
import { AccountApiError, type AccountCredential, type createKeynivoAccountClient } from './keynivoAccount';
import { readCloudConnection, type CloudOwner } from './vaultCloud';

export function watchOwner(origin: string, userId: string, vaultId: string) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([origin, userId, vaultId]))));
}

export async function syncWatchVault({ client, owner, credential, entries, signal, canUseEntries, retry = false }: {
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'enrollWatch'>;
  owner: CloudOwner;
  credential: AccountCredential;
  entries: VaultEntry[];
  signal: AbortSignal;
  canUseEntries: (entries: VaultEntry[]) => boolean;
  retry?: boolean;
}) {
  const canSync = () => !signal.aborted && canUseEntries(entries);
  if (!canSync()) return;
  const { origin, userId, vaultId } = owner;
  const binding = watchOwner(origin, userId, vaultId);
  const status = await getStatus(binding);
  if (!canSync() || !status.approved || !status.ready) return;
  const enrollmentId = status.cloudEnrollmentId;
  if (!enrollmentId) return sync(binding, entries, retry);

  const connection = await readCloudConnection(owner).catch(() => null);
  if (!canSync()) return;
  const baseRevision = connection?.revision || undefined;
  const sessionFingerprint = bytesToHex(sha256(new TextEncoder().encode(credential.accessToken)));
  const cloud = { enrollmentId, sessionFingerprint, origin, baseRevision };
  // Deliver the local vault over WatchConnectivity even when cloud enrollment is slow or unavailable.
  const delivered = await sync(binding, entries, retry, cloud);
  if (!canSync() || !baseRevision || status.cloudSessionFingerprint === sessionFingerprint) return delivered;
  const accessToken = await client.enrollWatch(credential, enrollmentId, signal).catch(async (error: unknown) => {
    if (canSync() && error instanceof AccountApiError && error.code === 'watch_enrollment_revoked') {
      await resetCloudEnrollment(binding, enrollmentId);
    }
    return undefined;
  });
  if (canSync() && accessToken) return sync(binding, entries, false, { ...cloud, accessToken });
  return delivered;
}
