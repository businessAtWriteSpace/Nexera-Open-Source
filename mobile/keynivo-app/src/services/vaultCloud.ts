import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as SecureStore from 'expo-secure-store';
import { sameAuthenticator } from '../features/authenticators/totp.ts';
import { MAX_VAULT_ENTRIES, type VaultEntry, type VaultOrder } from '../vault/format.ts';
import type { CloudSnapshot } from './keynivoAccount';
import { usbTestStorageName } from './usbTestMode.ts';

const key = usbTestStorageName('keynivo-cloud-connection-v1');
const storeOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-cloud'),
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export type CloudOwner = { origin: string; userId: string; vaultId: string };
type PendingCloudWrite = { revision: number; local: string; uploaded: string };
export type CloudConnection = CloudOwner & { revision: number; fingerprint: string; pending?: PendingCloudWrite };
type StoredCloudConnection = CloudConnection & { replacement?: CloudConnection };
export const cloudAccountMismatch = 'This vault is connected to another Keynivo account. Sign in to that account to sync it.';
export const cloudOrderConflict = 'The cloud order changed on another device. Drag again to retry your move.';

let storageQueue = Promise.resolve();
const connectionListeners = new Set<() => void>();

export function onCloudConnectionSaved(listener: () => void) {
  connectionListeners.add(listener);
  return () => { connectionListeners.delete(listener); };
}

function withCloudStorage<T>(operation: () => Promise<T>) {
  const result = storageQueue.then(operation);
  storageQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function vaultFingerprint(entries: VaultEntry[]) {
  const rows = [...entries].sort((a, b) => a.id.localeCompare(b.id)).map(({ id, issuer, account, secret, algorithm, digits, period }) =>
    [id, issuer, account, secret, algorithm, digits, period]);
  const encoded = new TextEncoder().encode(JSON.stringify(rows));
  try {
    return bytesToHex(sha256(encoded));
  } finally {
    encoded.fill(0);
  }
}

function isCloudConnection(value: unknown): value is CloudConnection {
  if (value === null || typeof value !== 'object') return false;
  const data = value as Partial<CloudConnection>;
  return typeof data.origin === 'string' && typeof data.userId === 'string' && typeof data.vaultId === 'string' &&
    typeof data.fingerprint === 'string' && typeof data.revision === 'number' && Number.isSafeInteger(data.revision) &&
    data.revision >= 0;
}

async function readConnection(): Promise<StoredCloudConnection | null> {
  const saved = await SecureStore.getItemAsync(key, storeOptions);
  if (!saved) return null;
  try {
    const data: unknown = JSON.parse(saved);
    if (!isCloudConnection(data)) return null;
    const replacement = (data as StoredCloudConnection).replacement;
    return { ...data, replacement: isCloudConnection(replacement) ? replacement : undefined };
  } catch {
    return null;
  }
}

function belongsTo(connection: CloudConnection, owner: CloudOwner) {
  return connection.origin === owner.origin && connection.userId === owner.userId && connection.vaultId === owner.vaultId;
}

function connectionForVault(saved: StoredCloudConnection | null, vaultId: string) {
  if (saved?.replacement?.vaultId === vaultId) return saved.replacement;
  return saved?.vaultId === vaultId ? saved : null;
}

function readOwner(saved: StoredCloudConnection | null, owner: CloudOwner) {
  const connection = connectionForVault(saved, owner.vaultId);
  if (connection && !belongsTo(connection, owner)) throw new Error(cloudAccountMismatch);
  return connection;
}

export function readCloudConnection(owner: CloudOwner) {
  return withCloudStorage(async () => readOwner(await readConnection(), owner));
}

export function claimCloudConnection(owner: CloudOwner) {
  return withCloudStorage(async () => {
    const saved = readOwner(await readConnection(), owner);
    if (saved) return saved;
    const connection = { ...owner, revision: 0, fingerprint: vaultFingerprint([]) };
    await SecureStore.setItemAsync(key, JSON.stringify(connection), storeOptions);
    return connection;
  });
}

function storeConnection(saved: StoredCloudConnection | null, connection: CloudConnection) {
  const replacement = saved?.vaultId === connection.vaultId ? saved.replacement : undefined;
  return SecureStore.setItemAsync(key, JSON.stringify({ ...connection, replacement }), storeOptions);
}

export function savePendingCloudWrite(connection: CloudConnection, revision: number, local: VaultEntry[], uploaded: VaultEntry[]) {
  return withCloudStorage(async () => {
    const saved = await readConnection();
    if (!readOwner(saved, connection)) return;
    const pending = { revision, local: vaultFingerprint(local), uploaded: vaultFingerprint(uploaded) };
    await storeConnection(saved, { ...connection, pending });
  });
}

export function saveCloudConnection(owner: CloudOwner, snapshot: CloudSnapshot) {
  return withCloudStorage(async () => {
    const saved = await readConnection();
    if (!readOwner(saved, owner)) return;
    const { origin, userId, vaultId } = owner;
    const connection = { origin, userId, vaultId, revision: snapshot.revision, fingerprint: vaultFingerprint(snapshot.entries) };
    await storeConnection(saved, connection);
    for (const listener of connectionListeners) listener();
  });
}

export function stageCloudVaultSwitch(owner: CloudOwner, newVaultId: string, snapshot: CloudSnapshot) {
  return withCloudStorage(async () => {
    const saved = await readConnection();
    const previous = connectionForVault(saved, owner.vaultId);
    if (!previous || belongsTo(previous, owner) || newVaultId === owner.vaultId) {
      throw new Error('This phone’s vault connection changed. Check cloud sync again.');
    }
    if (snapshot.revision < 1 || snapshot.entries.length === 0) {
      throw new Error('This Keynivo account has no cloud authenticators to download.');
    }
    // Keep both bindings until the SQL swap changes which local vault ID is active.
    const replacement = { ...owner, vaultId: newVaultId, revision: snapshot.revision, fingerprint: vaultFingerprint(snapshot.entries) };
    await SecureStore.setItemAsync(key, JSON.stringify({ ...previous, replacement }), storeOptions);
  });
}

export function clearCloudConnection() {
  return withCloudStorage(() => SecureStore.deleteItemAsync(key, storeOptions));
}

export function reconcileCloud(connection: CloudConnection, local: VaultEntry[], remote: CloudSnapshot) {
  const localFingerprint = vaultFingerprint(local);
  const remoteFingerprint = vaultFingerprint(remote.entries);
  if (remote.revision === 0 || remote.revision < connection.revision) return 'conflict';
  if (localFingerprint === remoteFingerprint) return remote.revision === connection.revision ? 'current' : 'checkpoint';
  if (remoteFingerprint === connection.fingerprint) return 'upload';
  if (remote.revision > connection.revision && localFingerprint === connection.fingerprint) return 'download';
  return 'conflict';
}

type CloudPlan =
  | { action: 'conflict' | 'current' | 'checkpoint' | 'download' }
  | { action: 'upload'; entries: VaultEntry[] };

export function planCloudSync(connection: CloudConnection | null, local: VaultEntry[], remote: CloudSnapshot, nextId: () => string): CloudPlan {
  if (!connection?.revision) {
    if (remote.revision === 0) return { action: 'upload', entries: local };
    const combined = mergeVaultEntries(remote.entries, local, nextId);
    return combined.length === remote.entries.length ? { action: 'download' } : { action: 'upload', entries: combined };
  }
  const action = reconcileCloud(connection, local, remote);
  if (action === 'upload') return { action, entries: local };
  if (action !== 'conflict' || remote.revision <= connection.revision) return { action };

  const { pending } = connection;
  if (pending && remote.revision > pending.revision && vaultFingerprint(remote.entries) === pending.uploaded) {
    if (vaultFingerprint(local) === pending.local) return { action: 'download' };
    if (pending.local === pending.uploaded) return { action: 'upload', entries: local };
  }

  // A matching intersection proves that neither device edited or removed any previously synced entry.
  const remoteIds = new Set(remote.entries.map((entry) => entry.id));
  const localIds = new Set(local.map((entry) => entry.id));
  if (vaultFingerprint(local.filter((entry) => remoteIds.has(entry.id))) !== connection.fingerprint ||
      vaultFingerprint(remote.entries.filter((entry) => localIds.has(entry.id))) !== connection.fingerprint) {
    return { action: 'conflict' };
  }
  const combined = mergeVaultEntries(remote.entries, local, nextId);
  return combined.length === remote.entries.length ? { action: 'download' } : { action: 'upload', entries: combined };
}

export function vaultOrderIds(entries: readonly VaultEntry[]) {
  return entries.map(({ id }) => id);
}

export function sameVaultOrder(first: readonly string[], second: readonly string[]) {
  return first.length === second.length && first.every((id, index) => id === second[index]);
}

export function draftVaultOrder(order: VaultOrder | undefined, previous: VaultEntry[], next: VaultEntry[]): VaultOrder {
  return {
    baseline: order?.baseline ?? vaultOrderIds(previous),
    pending: { ...order?.pending, ids: vaultOrderIds(next) },
  };
}

export function planCloudOrder(order: VaultOrder | undefined, remote: string[]):
  { action: 'current' | 'conflict' } | { action: 'reorder'; ids: string[] } {
  if (!order?.pending) return { action: 'current' };

  const { ids, attemptedIds } = order.pending;
  const remoteSet = new Set(remote);
  const desired = ids.filter((id) => remoteSet.has(id));
  const desiredSet = new Set(desired);
  // Replay the order of surviving services while retaining any cloud-only slots.
  let index = 0;
  const rebased = remote.map((id) => desiredSet.has(id) ? desired[index++] : id);
  if (sameVaultOrder(remote, rebased)) return { action: 'current' };

  const matchesRemoteSurvivors = (comparison: string[]) => {
    const survivors = comparison.filter((id) => desiredSet.has(id));
    const survivorSet = new Set(survivors);
    return sameVaultOrder(survivors, remote.filter((id) => survivorSet.has(id)));
  };
  if (!matchesRemoteSurvivors(order.baseline) && (!attemptedIds || !matchesRemoteSurvivors(attemptedIds))) {
    return { action: 'conflict' };
  }
  return { action: 'reorder', ids: rebased };
}

export function mergeVaultEntries(local: VaultEntry[], remote: VaultEntry[], nextId: () => string) {
  const merged = [...local];
  for (const entry of remote) {
    if (merged.some((existing) => sameAuthenticator(existing, entry))) continue;
    const id = merged.some((existing) => existing.id === entry.id) ? nextId() : entry.id;
    merged.push({ ...entry, id });
  }
  if (merged.length > MAX_VAULT_ENTRIES) throw new Error(`Keynivo supports up to ${MAX_VAULT_ENTRIES} authenticators per vault.`);
  return merged;
}
