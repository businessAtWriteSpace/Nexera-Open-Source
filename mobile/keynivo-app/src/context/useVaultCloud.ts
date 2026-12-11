import { useEffect, useRef, useState } from 'react';
import { AccountApiError, readAccountCredential } from '../services/keynivoAccount';
import { syncCloudVault } from '../services/syncCloudVault';
import { cloudAccountMismatch } from '../services/vaultCloud';
import type { VaultPayload, VaultEntry, VaultOrder } from '../vault/format';
import { configuredAccountClient } from './accountClient';
import { lanTestAccountConfig } from './mobileRuntime';

export function useVaultCloud(
  vault: VaultPayload | null,
  active: boolean,
  foregroundSyncCheck: number,
  canUseEntries: (entries: VaultEntry[]) => boolean,
  applyEntries: (entries: VaultEntry[], expected: VaultEntry[], cloudOrder: VaultOrder) => Promise<void>,
) {
  const [issue, setIssue] = useState<string | null>(null);
  const latest = useRef({ vault, active, canUseEntries, applyEntries });
  latest.current = { vault, active, canUseEntries, applyEntries };
  const schedule = useRef<() => void>(undefined);
  const vaultId = vault?.vaultId;

  useEffect(() => {
    if (!active || !vaultId || lanTestAccountConfig) return;
    const client = configuredAccountClient();
    if (!client) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let rerun = false;

    function enqueue(delay = 0) {
      clearTimeout(timeout);
      timeout = setTimeout(() => void run(), delay);
    }

    async function run() {
      if (signal.aborted || !client || !vaultId) return;
      if (running) {
        rerun = true;
        return;
      }
      const currentVault = latest.current.vault;
      if (!currentVault || currentVault.vaultId !== vaultId) return;

      running = true;
      try {
        const credential = await readAccountCredential(client.origin);
        if (signal.aborted) return;
        if (!credential) {
          setIssue(null);
          return;
        }
        const user = await client.profile(credential, signal);
        const result = await syncCloudVault({
          client, credential, owner: { origin: client.origin, userId: user.id, vaultId },
          entries: currentVault.entries, cloudOrder: currentVault.cloudOrder, signal,
          isCurrent: (entries) => latest.current.active && latest.current.canUseEntries(entries),
          applyEntries: latest.current.applyEntries,
        });
        if (signal.aborted) return;
        if (!result && !rerun) {
          enqueue(1000);
          return;
        }
        setIssue(result?.conflict ? 'Both vaults changed. Open Manage account to review the changes.' : null);
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof AccountApiError && cause.code === 'invalid_session') {
          setIssue('Sign in again to resume cloud sync.');
        } else if (cause instanceof AccountApiError && cause.code === 'cloud_backup_unavailable') {
          setIssue(null);
        } else if (cause instanceof Error && cause.message === cloudAccountMismatch) {
          setIssue(cloudAccountMismatch);
        } else {
          setIssue('Cloud sync paused. Keynivo will try again when it can connect.');
          if (!rerun) enqueue(30_000);
        }
      } finally {
        running = false;
        if (rerun && !signal.aborted) {
          rerun = false;
          enqueue();
        }
      }
    }

    schedule.current = enqueue;
    enqueue();
    return () => {
      clearTimeout(timeout);
      controller.abort();
      schedule.current = undefined;
    };
  }, [active, vaultId]);

  useEffect(() => { schedule.current?.(); }, [vault, foregroundSyncCheck]);
  return issue;
}
