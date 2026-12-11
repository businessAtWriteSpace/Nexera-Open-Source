import { useEffect } from 'react';
import { addStatusListener } from '../../modules/keynivo-watch';
import { readAccountCredential } from '../services/keynivoAccount';
import { onCloudConnectionSaved } from '../services/vaultCloud';
import { syncWatchVault } from '../services/watchSync';
import type { VaultEntry, VaultPayload } from '../vault/format';
import { configuredAccountClient } from './accountClient';
import { mobileAppPlatform } from './mobileRuntime';

export function useWatchVault(
  vault: VaultPayload | null,
  active: boolean,
  canUseEntries: (entries: VaultEntry[]) => boolean,
) {
  useEffect(() => {
    if (!active || !vault || mobileAppPlatform !== 'ios') return;
    const account = configuredAccountClient();
    if (!account) return;
    const client = account;
    const { origin } = client;
    const { entries, vaultId } = vault;
    const controller = new AbortController();
    const { signal } = controller;
    let sharing = false;
    let refreshRequested = false;

    async function shareVault() {
      if (signal.aborted) return;
      if (sharing) {
        refreshRequested = true;
        return;
      }
      if (!canUseEntries(entries)) return;
      sharing = true;
      try {
        const credential = await readAccountCredential(origin);
        if (!credential?.userId) return;
        await syncWatchVault({ client, owner: { origin, userId: credential.userId, vaultId },
          credential, entries, signal, canUseEntries });
      } finally {
        sharing = false;
        if (refreshRequested && !signal.aborted) {
          refreshRequested = false;
          refresh();
        }
      }
    }

    const refresh = () => void shareVault().catch(() => {
      // A vault change, foreground event or Watch connection change can retry.
    });
    const subscription = addStatusListener(refresh);
    const unsubscribeCloud = onCloudConnectionSaved(refresh);
    refresh();
    return () => {
      controller.abort();
      subscription.remove();
      unsubscribeCloud();
    };
  }, [active, vault, canUseEntries]);
}
