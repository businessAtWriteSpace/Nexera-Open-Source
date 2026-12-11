import { useEffect, useState } from 'react';
import { addStatusListener, approve, claim, discard, getStatus, retry, revoke, type WearStatus } from '../../modules/keynivo-wear';
import { AccountApiError, rememberAccountIdentity, type AccountCredential, type createKeynivoAccountClient } from '../services/keynivoAccount';
import { readCloudConnection } from '../services/vaultCloud';
import { watchOwner } from '../services/watchSync';
import { syncWearVault } from '../services/wearSync';
import type { VaultEntry } from '../vault/format';
import { AppText, Button, Card, Field } from './ui';

export function KeynivoWearCard({
  client, userId, credential, vaultId, entries, active, busy, cloudAvailable, canUseEntries, runMutation,
}: {
  client: Pick<ReturnType<typeof createKeynivoAccountClient>, 'origin' | 'enrollWatch'>;
  userId: string;
  credential: AccountCredential;
  vaultId: string;
  entries: VaultEntry[];
  active: boolean;
  busy: boolean;
  cloudAvailable: boolean;
  canUseEntries: (entries: VaultEntry[]) => boolean;
  runMutation: (action: (signal: AbortSignal) => Promise<void>) => void;
}) {
  const { origin } = client;
  const owner = watchOwner(origin, userId, vaultId);
  const [status, setStatus] = useState<WearStatus>();
  const [code, setCode] = useState('');

  useEffect(() => {
    if (!active) return;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void getStatus(owner).then((next) => {
        if (request === generation) setStatus(next);
      }).catch(() => undefined);
    };
    const subscription = addStatusListener(refresh);
    refresh();
    return () => {
      generation += 1;
      subscription.remove();
    };
  }, [active, owner]);

  if (status?.supported !== true) return null;

  function connect() {
    runMutation(async (signal) => {
      const canPair = () => !signal.aborted && canUseEntries(entries);
      if (!canPair()) return;
      const cloud = await readCloudConnection({ origin, userId, vaultId });
      if (!cloud?.revision) throw new AccountApiError('wear_cloud_required', 0);
      if (!await rememberAccountIdentity(origin, credential, userId)) throw new AccountApiError('invalid_session', 401);
      if (!canPair()) return;
      const enrollmentId = await claim(owner, code);
      if (!enrollmentId) throw new AccountApiError('wear_pairing_request_missing', 0);
      if (!canPair()) return;
      const accessToken = await client.enrollWatch(credential, enrollmentId, signal);
      let approved = false;
      try {
        if (canPair()) approved = await approve(owner, enrollmentId, origin, accessToken);
      } finally {
        if (!approved) await discard(enrollmentId, origin, accessToken);
      }
      if (!canPair()) return;
      if (!approved) throw new AccountApiError('wear_pairing_request_missing', 0);
      setCode('');
      await syncWearVault({ origin, userId, vaultId }, entries, canPair).catch(() => undefined);
      if (signal.aborted) return;
      setStatus(await getStatus(owner));
    });
  }

  function disconnect() {
    runMutation(async (signal) => {
      await revoke(owner);
      if (!signal.aborted) setStatus(await getStatus(owner));
    });
  }

  const awaiting = status.awaitingWatch > 0;
  const paired = status.paired > 0;
  const disabled = !active || busy;

  return (
    <Card>
      <AppText variant="heading" accessibilityRole="header">Wear OS</AppText>
      {paired && <>
        <AppText tone="muted">Your watch can sync from this phone or Keynivo Cloud and show codes offline.</AppText>
        <AppText tone="muted">Changes to your authenticator order appear on your watch after cloud sync.</AppText>
      </>}
      {awaiting && <>
        <AppText tone="muted">Waiting for your watch. Open Keynivo on the watch to finish connecting.</AppText>
        <Button title="Retry Wear OS connection" intent="secondary" disabled={disabled}
          onPress={() => runMutation(async () => { await retry(owner); })} />
      </>}
      {cloudAvailable ? <>
        <AppText tone="muted">Enter the code shown in Keynivo on your watch to send it an encrypted copy of your vault and allow read-only cloud sync.</AppText>
        <Field label="Wear OS pairing code" value={code} onChangeText={setCode} keyboardType="number-pad"
          maxLength={6} autoComplete="off" editable={!disabled} />
        <Button title="Connect Wear OS watch" disabled={disabled || !/^[0-9]{6}$/.test(code)} onPress={connect} />
      </> : <AppText tone="muted">Keynivo Cloud is required to connect a Wear OS watch.</AppText>}
      {(paired || awaiting) && <Button title="Disconnect Wear OS watches" intent="secondary"
        disabled={disabled} onPress={disconnect} />}
    </Card>
  );
}
