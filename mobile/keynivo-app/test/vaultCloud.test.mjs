import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let deviceStorage = new Map();
mock.module('expo-secure-store', { namedExports: {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 5,
  getItemAsync: async (key) => deviceStorage.get(key) ?? null,
  setItemAsync: async (key, value) => { deviceStorage.set(key, value); },
} });
mock.module('expo', { namedExports: { isRunningInExpoGo: () => false, getExpoGoProjectConfig: () => null } });
mock.module('expo/fetch', { namedExports: { fetch: () => assert.fail('unexpected network request') } });
mock.module('expo-crypto', { namedExports: { getRandomValues: (bytes) => bytes.fill(42) } });
mock.module('expo-constants', { defaultExport: {}, namedExports: { ExecutionEnvironment: {} } });
mock.module('react-native', { namedExports: { Platform: { OS: 'android' } } });
const {
  claimCloudConnection, cloudAccountMismatch, draftVaultOrder, mergeVaultEntries, planCloudSync,
  readCloudConnection, reconcileCloud, saveCloudConnection, stageCloudVaultSwitch, vaultFingerprint, vaultOrderIds,
} = await import('../src/services/vaultCloud.ts');
const { syncCloudVault } = await import('../src/services/syncCloudVault.ts');
const { AccountApiError } = await import('../src/services/keynivoAccount.ts');

const original = { id: 'a'.repeat(32), issuer: 'Demo', account: 'example', secret: 'JBSWY3DPEHPK3PXP',
  algorithm: 'SHA1', digits: 6, period: 30 };
const changed = { ...original, account: 'updated on phone' };
const remote = { ...original, account: 'updated on server' };
const connection = { revision: 5, fingerprint: vaultFingerprint([original]) };

test('cloud reconciliation uploads or downloads only when one side changed', () => {
  assert.equal(reconcileCloud(connection, [original], { revision: 5, entries: [original] }), 'current');
  assert.equal(reconcileCloud(connection, [original], { revision: 6, entries: [original] }), 'checkpoint');
  assert.equal(reconcileCloud(connection, [changed], { revision: 5, entries: [original] }), 'upload');
  assert.equal(reconcileCloud(connection, [original], { revision: 6, entries: [remote] }), 'download');
  assert.equal(reconcileCloud(connection, [changed], { revision: 6, entries: [remote] }), 'conflict');
  assert.equal(reconcileCloud(connection, [original], { revision: 4, entries: [original] }), 'conflict');
  assert.equal(reconcileCloud(connection, [changed], { revision: 5, entries: [remote] }), 'conflict');
});

test('merging preserves existing labels for duplicate codes and gives ID collisions a new ID', () => {
  const conflictingId = { ...remote, secret: 'MFRGGZDFMZTWQ2LK' };
  const newId = 'b'.repeat(32);
  assert.deepEqual(mergeVaultEntries([original], [changed, conflictingId], () => newId),
    [original, { ...conflictingId, id: newId }]);
  const rekeyed = { ...conflictingId, id: newId };
  assert.equal(vaultFingerprint([original, rekeyed]), vaultFingerprint([rekeyed, original]));
});

test('an interrupted merged upload can resume without reapplying a changed local vault', () => {
  const addedHere = { ...original, id: 'b'.repeat(32), secret: 'MFRGGZDFMZTWQ2LK' };
  const addedThere = { ...original, id: 'c'.repeat(32), secret: 'ONSWG4TFORPWC3TU' };
  const local = [original, addedHere];
  const uploaded = [original, addedThere, addedHere];
  const saved = {
    ...connection,
    pending: { revision: 6, local: vaultFingerprint(local), uploaded: vaultFingerprint(uploaded) },
  };
  const remote = { revision: 7, entries: uploaded };
  const nextId = () => assert.fail('unexpected ID collision');
  assert.deepEqual(planCloudSync(saved, local, remote, nextId), { action: 'download' });
  assert.deepEqual(planCloudSync(saved, [changed, addedHere], remote, nextId), { action: 'conflict' });
});

test('two phones automatically share the first vault and preserve concurrent additions', async () => {
  let snapshot = { revision: 0, entries: [] };
  let conflicts = 0;
  let downloads = 0;
  const first = { id: '1'.repeat(32), secure: new Map(), entries: [original] };
  const second = { id: '2'.repeat(32), secure: new Map(), entries: [] };
  const client = {
    async getVault() { downloads += 1; return snapshot; },
    async putVault(_credential, revision, entries) {
      assert.equal(revision, snapshot.revision);
      if (conflicts > 0) {
        conflicts -= 1;
        throw new AccountApiError('cloud_vault_conflict', 409);
      }
      snapshot = { revision: revision + 1, entries };
      return snapshot;
    },
  };
  const sync = (phone, userId = `keynivo_user_${'1'.repeat(32)}`) => {
    deviceStorage = phone.secure;
    return syncCloudVault({
      client, credential: { accessToken: 'synthetic-session', expiresAt: '2099-01-01' },
      owner: { origin: 'https://example.invalid', userId, vaultId: phone.id },
      entries: phone.entries, isCurrent: () => true, signal: new AbortController().signal,
      applyEntries: async (next, expected) => {
        assert.equal(phone.entries, expected);
        phone.entries = next;
      },
    });
  };
  assert.ok((await sync(first)).synced);
  assert.equal(snapshot.revision, 1);
  assert.ok((await sync(second)).synced);
  assert.deepEqual(second.entries.map(({ id }) => id), [original.id]);

  const androidAddition = { ...original, id: 'b'.repeat(32), secret: 'MFRGGZDFMZTWQ2LK' };
  const iosAddition = { ...original, id: 'c'.repeat(32), secret: 'ONSWG4TFORPWC3TU' };
  first.entries = [...first.entries, androidAddition];
  second.entries = [...second.entries, iosAddition];
  assert.ok((await sync(second)).synced);
  conflicts = 1;
  assert.ok((await sync(first)).synced);
  assert.ok((await sync(second)).synced);
  const expectedIds = [original.id, androidAddition.id, iosAddition.id].sort();
  assert.deepEqual(first.entries.map(({ id }) => id).sort(), expectedIds);
  assert.deepEqual(second.entries.map(({ id }) => id).sort(), expectedIds);

  const previousDownloads = downloads;
  await assert.rejects(sync(first, `keynivo_user_${'2'.repeat(32)}`), /connected to another Keynivo account/);
  assert.equal(downloads, previousDownloads);
});

test('a staged switch protects both vault IDs before the device commits the replacement', async () => {
  deviceStorage = new Map();
  const old = { origin: 'https://example.invalid', userId: `keynivo_user_${'1'.repeat(32)}`, vaultId: 'a'.repeat(32) };
  const signedIn = { ...old, userId: `keynivo_user_${'2'.repeat(32)}` };
  const replacement = { ...signedIn, vaultId: 'b'.repeat(32) };
  const newer = { ...original, id: 'b'.repeat(32), secret: 'MFRGGZDFMZTWQ2LK' };
  const downloaded = { revision: 8, entries: [remote, newer] };
  await claimCloudConnection(old);
  await saveCloudConnection(old, { revision: 1, entries: [original] });
  await assert.rejects(
    stageCloudVaultSwitch(signedIn, replacement.vaultId, { revision: 1, entries: [] }),
    /no cloud authenticators/,
  );
  await assert.rejects(stageCloudVaultSwitch(old, replacement.vaultId, downloaded), /vault connection changed/);
  await stageCloudVaultSwitch(signedIn, replacement.vaultId, downloaded);

  // A retry of an older account's checkpoint cannot remove the staged binding.
  await saveCloudConnection(old, { revision: 2, entries: [original] });
  assert.equal((await readCloudConnection(old)).revision, 2);
  await assert.rejects(readCloudConnection(signedIn), { message: cloudAccountMismatch });
  await assert.rejects(readCloudConnection({ ...replacement, userId: old.userId }), { message: cloudAccountMismatch });
  assert.equal((await readCloudConnection(replacement)).revision, 8);

  // If the phone restarts after installing the new vault, its next sync respects removals
  // made on other devices after the cloud preview. It does not push the older copy back.
  const later = { revision: 9, entries: [newer] };
  let installed;
  const outcome = await syncCloudVault({
    client: { getVault: async () => later, putVault: async () => assert.fail('a restored vault must not upload older entries') },
    credential: { accessToken: 'synthetic-session', expiresAt: '2099-01-01' },
    owner: replacement, entries: downloaded.entries,
    applyEntries: async (entries) => { installed = entries; },
    isCurrent: () => true, signal: new AbortController().signal,
  });
  assert.deepEqual(outcome, { synced: true });
  assert.deepEqual(installed, later.entries);
  assert.equal((await readCloudConnection(replacement)).revision, 9);
  assert.equal(await readCloudConnection(old), null);
});

const second = { ...original, id: 'b'.repeat(32), account: 'Account B', secret: 'MFRGGZDFMZTWQ2LK' };
const third = { ...original, id: 'c'.repeat(32), account: 'Account C', secret: 'ONSWG4TFORPWC3TU' };
const added = { ...original, id: 'd'.repeat(32), account: 'Account D', secret: 'GEZDGNBVGY3TQOJQ' };

async function cloudOrderScenario(local = [original, second, third]) {
  deviceStorage = new Map();
  const owner = { origin: 'https://example.invalid', userId: `keynivo_user_${'1'.repeat(32)}`, vaultId: '2'.repeat(32) };
  const phone = { entries: local, order: undefined };
  const server = { snapshot: { revision: 1, entries: [original, second, third] }, reorders: [] };
  const client = {
    getVault: async () => server.snapshot,
    putVault: async (_, revision, entries) => {
      assert.equal(revision, server.snapshot.revision);
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      const retained = server.snapshot.entries.flatMap(({ id }) => {
        const entry = byId.get(id);
        byId.delete(id);
        return entry ? [entry] : [];
      });
      server.snapshot = { revision: revision + 1, entries: [...retained, ...byId.values()] };
      return server.snapshot;
    },
    reorderVault: async (_, revision, ids) => {
      assert.equal(revision, server.snapshot.revision);
      server.reorders.push(ids);
      const byId = new Map(server.snapshot.entries.map((entry) => [entry.id, entry]));
      server.snapshot = { revision: revision + 1, entries: ids.map((id) => byId.get(id)) };
      return server.snapshot;
    },
  };
  await claimCloudConnection(owner);
  await saveCloudConnection(owner, server.snapshot);
  return {
    phone, server, client, owner,
    drag(entries) {
      phone.order = draftVaultOrder(phone.order, phone.entries, entries);
      phone.entries = entries;
    },
    sync: () => syncCloudVault({
      client, owner, entries: phone.entries, cloudOrder: phone.order, signal: new AbortController().signal,
      credential: { accessToken: 'synthetic-session', expiresAt: '2099-01-01' },
      isCurrent: (entries) => phone.entries === entries,
      applyEntries: async (entries, expected, order) => {
        assert.equal(phone.entries, expected);
        phone.entries = entries;
        phone.order = order;
      },
    }),
  };
}

test('current cloud order replaces an older local display order without uploading it', async () => {
  const { sync, phone, server } = await cloudOrderScenario([third, original, second]);
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(phone.entries, server.snapshot.entries);
  assert.deepEqual(phone.order, { baseline: vaultOrderIds(server.snapshot.entries) });
  assert.deepEqual(server.reorders, []);

  server.snapshot = { revision: 2, entries: [third, original, second] };
  await sync();
  assert.deepEqual(phone.entries, server.snapshot.entries);
  assert.deepEqual(server.reorders, []);
});

test('an offline move rebases around cloud additions and deletions and publishes only the new order', async () => {
  const { sync, drag, phone, server, owner } = await cloudOrderScenario();
  await sync();
  drag([third, original, second]);
  server.snapshot = { revision: 2, entries: [original, third, added] };
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(server.reorders, [vaultOrderIds([third, original, added])]);
  assert.deepEqual(phone.entries, [third, original, added]);
  assert.deepEqual(phone.order, { baseline: vaultOrderIds(phone.entries) });
  assert.equal((await readCloudConnection(owner)).revision, 3);
});

test('a concurrent relative reorder shows the latest cloud order and lets a new drag retry', async () => {
  const { sync, drag, phone, server, client } = await cloudOrderScenario();
  await sync();
  drag([second, original, third]);
  const reorder = client.reorderVault;
  client.reorderVault = async () => {
    server.snapshot = { revision: 2, entries: [original, third, second] };
    throw new AccountApiError('cloud_vault_conflict', 409);
  };
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(phone.entries, server.snapshot.entries);
  assert.equal(phone.order.conflict, true);
  assert.deepEqual(server.reorders, []);

  client.reorderVault = reorder;
  drag([second, original, third]);
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(phone.entries, [second, original, third]);
  assert.equal(phone.order.conflict, undefined);
});

test('an acknowledged content upload stays checkpointed when its subsequent reorder is offline', async () => {
  const { sync, drag, phone, server, client, owner } = await cloudOrderScenario();
  await sync();
  phone.entries = [original, second];
  drag([second, original]);
  const reorder = client.reorderVault;
  client.reorderVault = async () => { throw new Error('Offline after content save'); };
  await assert.rejects(sync(), /Offline after content save/);
  assert.equal((await readCloudConnection(owner)).revision, 2);
  assert.deepEqual(phone.entries, [second, original]);

  client.reorderVault = reorder;
  server.snapshot = { revision: 3, entries: [original, second, added] };
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(phone.entries, [second, original, added]);
  assert.equal((await readCloudConnection(owner)).revision, 4);
});

test('a newer drag can follow its own successful reorder even if the first response was lost', async () => {
  const { sync, drag, phone, server, client } = await cloudOrderScenario();
  await sync();
  drag([third, original, second]);
  const reorder = client.reorderVault;
  client.reorderVault = async (...args) => {
    await reorder(...args);
    throw new Error('Response lost');
  };
  await assert.rejects(sync(), /Response lost/);
  drag([second, third, original]);
  server.snapshot = { revision: 3, entries: [...server.snapshot.entries, added] };
  client.reorderVault = reorder;
  assert.deepEqual(await sync(), { synced: true });
  assert.deepEqual(phone.entries, [second, third, original, added]);
  assert.equal(phone.order.conflict, undefined);
});
