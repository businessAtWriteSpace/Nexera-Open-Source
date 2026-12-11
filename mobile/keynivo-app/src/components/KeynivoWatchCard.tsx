import { useEffect, useState } from 'react';
import { addStatusListener, approve, getStatus, revoke, type WatchStatus } from '../../modules/keynivo-watch';
import { AccountApiError, rememberAccountIdentity, type AccountCredential, type createKeynivoAccountClient } from '../services/keynivoAccount';
import { syncWatchVault, watchOwner } from '../services/watchSync';
import type { VaultEntry } from '../vault/format';
import { AppText, Button, Card } from './ui';

export function KeynivoWatchCard({
  client, userId, credential, vaultId, entries, active, busy, canUseEntries, runMutation,
}: {
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'origin' | 'enrollWatch'>;
  userId: string;
  credential: AccountCredential;
  vaultId: string;
  entries: VaultEntry[];
  active: boolean;
  busy: boolean;
  canUseEntries: (entries: VaultEntry[]) => boolean;
  runMutation: (action: (signal: AbortSignal) => Promise<void>) => void;
}) {
  const { origin } = client;
  const owner = watchOwner(origin, userId, vaultId);
  const [status, setStatus] = useState<WatchStatus>();
  const [statusError, setStatusError] = useState(false);

  useEffect(() => {
    if (!active) return;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void getStatus(owner).then((next) => {
        if (request !== generation) return;
        setStatus(next);
        setStatusError(false);
      }).catch(() => { if (request === generation) setStatusError(true); });
    };
    const subscription = addStatusListener(refresh);
    refresh();
    return () => {
      generation += 1;
      subscription.remove();
    };
  }, [active, owner]);

  if (status?.supported === false) return null;

  function sendVault(watchId?: string) {
    runMutation(async (signal) => {
      if (!canUseEntries(entries)) return;
      if (!await rememberAccountIdentity(origin, credential, userId)) {
        throw new AccountApiError('invalid_session', 401);
      }
      if (signal.aborted || !canUseEntries(entries)) return;
      try {
        if (watchId) {
          const approved = await approve(owner, watchId);
          if (signal.aborted) return;
          setStatus(approved);
        }
        if (!canUseEntries(entries)) return;
        await syncWatchVault({ client, owner: { origin, userId, vaultId }, credential,
          entries, signal, canUseEntries, retry: watchId === undefined });
        if (signal.aborted) return;
        const next = await getStatus(owner);
        if (!signal.aborted) setStatus(next);
      } catch {
        throw new AccountApiError('watch_sync_failed', 0);
      }
    });
  }

  function disableSync() {
    runMutation(async (signal) => {
      try {
        await revoke(owner);
        const next = await getStatus(owner);
        if (!signal.aborted) setStatus(next);
      } catch {
        throw new AccountApiError('watch_sync_failed', 0);
      }
    });
  }

  const { paired, installed, ready, approved, synced, watchId, reachable, cloudSessionFingerprint } = status ?? {};
  const message = statusError ? 'Keynivo could not check the Watch connection. Open Keynivo on both devices and try again.'
    : !status ? 'Checking the Watch connection…'
    : approved
    ? synced
      ? cloudSessionFingerprint
        ? 'Your Apple Watch can sync with Keynivo Cloud. Codes are available offline.'
        : 'Your Apple Watch saved this vault. Codes are available offline.'
      : reachable ? 'Waiting for your Apple Watch to save the encrypted vault.'
        : 'Sync is enabled. Open Keynivo on your Apple Watch to reconnect.'
    : !paired ? 'Pair an Apple Watch with this iPhone to get started.'
      : !installed ? 'Install Keynivo on your Apple Watch and open it.'
        : !ready ? 'Open Keynivo on your Apple Watch to finish setup.'
          : 'Send an encrypted copy of this vault to your Watch so it can generate codes offline.';

  return (
    <Card>
      <AppText variant="heading" accessibilityRole="header">Apple Watch</AppText>
      {approved && <AppText variant="label" accessibilityLiveRegion="polite">
        {synced ? 'Synced to Apple Watch' : 'Waiting for Apple Watch'}
      </AppText>}
      <AppText tone="muted">{message}</AppText>
      {approved ? <>
        {!synced && <Button title="Retry sync" disabled={busy || !active || !ready} onPress={() => sendVault()} />}
        <Button title="Turn off sync" intent="secondary" disabled={busy || !active} onPress={disableSync} />
      </> : ready && watchId && <Button title="Enable sync" disabled={busy || !active} onPress={() => sendVault(watchId)} />}
    </Card>
  );
}
