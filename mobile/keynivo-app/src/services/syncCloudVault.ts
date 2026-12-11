import { getRandomValues } from 'expo-crypto';
import type { VaultEntry, VaultOrder } from '../vault/format';
import { randomVaultId } from '../vault/crypto.ts';
import { AccountApiError, type AccountCredential, type createKeynivoAccountClient } from './keynivoAccount.ts';
import {
  claimCloudConnection, planCloudOrder, planCloudSync, readCloudConnection, sameVaultOrder,
  saveCloudConnection, savePendingCloudWrite, vaultFingerprint, vaultOrderIds, type CloudOwner,
} from './vaultCloud.ts';

type SyncRequest = {
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'getVault' | 'putVault' | 'reorderVault'>;
  credential: AccountCredential;
  owner: CloudOwner;
  entries: VaultEntry[];
  cloudOrder?: VaultOrder;
  applyEntries: (entries: VaultEntry[], expected: VaultEntry[], cloudOrder: VaultOrder) => Promise<void>;
  isCurrent: (entries: VaultEntry[]) => boolean;
  signal: AbortSignal;
};

let queuedSync = Promise.resolve();

export function syncCloudVault(request: SyncRequest) {
  const result = queuedSync.then(() => sync(request));
  queuedSync = result.then(() => undefined, () => undefined);
  return result;
}

async function sync({ client, credential, owner, entries: initialEntries, cloudOrder, applyEntries, isCurrent, signal }: SyncRequest) {
  let entries = initialEntries;
  const canContinue = () => !signal.aborted && isCurrent(entries);
  const nextId = () => randomVaultId((size) => getRandomValues(new Uint8Array(size)));
  let order = cloudOrder;

  for (let attempt = 0; attempt < 3 && canContinue(); attempt += 1) {
    const connection = await readCloudConnection(owner);
    let remote = await client.getVault(credential, signal);
    if (!canContinue()) return;
    const plan = planCloudSync(connection, entries, remote, nextId);
    if (plan.action === 'conflict') return { conflict: remote };

    const bound = connection ?? await claimCloudConnection(owner);
    if (!canContinue()) return;
    if (plan.action === 'upload') {
      await savePendingCloudWrite(bound, remote.revision, entries, plan.entries);
      if (!canContinue()) return;
      try {
        remote = await client.putVault(credential, remote.revision, plan.entries, signal);
      } catch (cause) {
        if (cause instanceof AccountApiError && cause.code === 'cloud_vault_conflict' && attempt < 2) continue;
        throw cause;
      }

      if (!canContinue()) return;
      if (vaultFingerprint(entries) !== vaultFingerprint(remote.entries)) {
        const remoteIds = vaultOrderIds(remote.entries);
        const pendingPlan = planCloudOrder(order, remoteIds);
        const byId = new Map(remote.entries.map((entry) => [entry.id, entry]));
        const merged = pendingPlan.action === 'reorder' ? pendingPlan.ids.map((id) => byId.get(id)!) : remote.entries;
        order ??= { baseline: remoteIds };
        await applyEntries(merged, entries, order);
        entries = merged;
      }
      if (signal.aborted) return;
      // The content upload is committed even if the separate reorder request cannot finish.
      await saveCloudConnection(owner, remote);
    }
    if (!canContinue()) return;
    const orderPlan = planCloudOrder(order, vaultOrderIds(remote.entries));
    if (order?.pending && orderPlan.action === 'reorder') {
      const { ids } = orderPlan;
      if (!order.pending.attemptedIds || !sameVaultOrder(order.pending.attemptedIds, ids)) {
        order = { ...order, pending: { ...order.pending, attemptedIds: ids } };
        await applyEntries(entries, entries, order);
      }
      if (!canContinue()) return;
      try {
        remote = await client.reorderVault(credential, remote.revision, ids, signal);
      } catch (cause) {
        if (cause instanceof AccountApiError && cause.code === 'cloud_vault_conflict' && attempt < 2) continue;
        throw cause;
      }
    }

    if (!canContinue()) return;
    const baseline = vaultOrderIds(remote.entries);
    const conflict = orderPlan.action === 'conflict' || order?.conflict === true;
    const changed = !sameVaultOrder(vaultOrderIds(entries), baseline) || vaultFingerprint(entries) !== vaultFingerprint(remote.entries);
    if (changed || !order || order.pending || !sameVaultOrder(order.baseline, baseline) || conflict !== Boolean(order.conflict)) {
      await applyEntries(changed ? remote.entries : entries, entries, { baseline, ...(conflict && { conflict: true }) });
    }

    if (signal.aborted) return;
    if (orderPlan.action === 'reorder' || (plan.action !== 'upload' && plan.action !== 'current')) {
      await saveCloudConnection(owner, remote);
    }
    return { synced: true };
  }
}
