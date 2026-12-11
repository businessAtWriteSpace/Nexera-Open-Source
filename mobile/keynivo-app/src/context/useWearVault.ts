import { useEffect, useRef } from 'react';
import { addStatusListener, supportsWearVaultSync } from '../../modules/keynivo-wear';
import { readAccountCredential } from '../services/keynivoAccount';
import { cloudAccountMismatch, onCloudConnectionSaved } from '../services/vaultCloud';
import { syncWearVault } from '../services/wearSync';
import type { VaultEntry, VaultPayload } from '../vault/format';
import { configuredAccountClient } from './accountClient';
import { mobileAppPlatform } from './mobileRuntime';

export function useWearVault(
  vault: VaultPayload | null,
  active: boolean,
  canUseEntries: (entries: VaultEntry[]) => boolean,
) {
  const latest = useRef({ vault, active, canUseEntries });
  latest.current = { vault, active, canUseEntries };
  const schedule = useRef<() => void>(undefined);
  const vaultId = vault?.vaultId;

  useEffect(() => {
    if (!active || !vaultId || mobileAppPlatform !== 'android' || !supportsWearVaultSync) return;
    const client = configuredAccountClient();
    if (!client?.origin.startsWith('https://')) return;
    const { origin } = client;
    let stopped = false;
    let running = false;
    let rerun = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function enqueue(delay = 0) {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void share(), delay);
    }

    async function share() {
      if (stopped) return;
      if (running) {
        rerun = true;
        return;
      }
      const current = latest.current.vault;
      if (!current || current.vaultId !== vaultId || !latest.current.active) return;
      const { entries } = current;
      const canPublish = () => !stopped && latest.current.active && latest.current.canUseEntries(entries);
      if (!canPublish()) {
        enqueue(1000);
        return;
      }

      running = true;
      try {
        const credential = await readAccountCredential(origin);
        if (credential?.userId) {
          await syncWearVault({ origin, userId: credential.userId, vaultId: current.vaultId }, entries, canPublish);
        }
      } catch (cause) {
        if (!(cause instanceof Error) || cause.message !== cloudAccountMismatch) enqueue(10_000);
      } finally {
        running = false;
        if (rerun) {
          rerun = false;
          enqueue();
        }
      }
    }

    const refresh = () => enqueue();
    schedule.current = refresh;
    const subscription = addStatusListener(refresh);
    const unsubscribeCloud = onCloudConnectionSaved(refresh);
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
      schedule.current = undefined;
      subscription.remove();
      unsubscribeCloud();
    };
  }, [active, vaultId]);

  useEffect(() => { schedule.current?.(); }, [vault]);
}
