import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

const owner = { origin: 'https://keynivo.example.invalid', userId: 'user-one', vaultId: 'vault-one' };
const entry = { id: 'a'.repeat(32), issuer: 'Demo', account: 'example', secret: 'JBSWY3DPEHPK3PXP',
  algorithm: 'SHA1', digits: 6, period: 30 };
const publications = [];
let userId;
let checkpoint;
let send;

mock.module('expo', { namedExports: {
  requireOptionalNativeModule: (name) => name === 'KeynivoWear' ? { syncVault: (...args) => send(...args) } : null,
} });
mock.module('../src/services/keynivoAccount.ts', { namedExports: {
  readAccountCredential: async () => ({ userId }),
} });
mock.module('../src/services/vaultCloud.ts', { namedExports: {
  readCloudConnection: async (requested) => {
    assert.deepEqual(requested, owner);
    return checkpoint;
  },
} });
mock.module('../src/services/watchSync.ts', { namedExports: {
  watchOwner: (origin, user, vault) => JSON.stringify([origin, user, vault]),
} });

const { syncWearVault } = await import('../src/services/wearSync.ts');

beforeEach(() => {
  publications.splice(0);
  userId = owner.userId;
  checkpoint = { ...owner, revision: 12 };
  send = async (...publication) => { publications.push(publication); };
});

test('Wear direct publication carries the checkpoint for the current account and local vault', async () => {
  await syncWearVault(owner, [entry], () => true);
  checkpoint = null;
  await syncWearVault(owner, [], () => true);
  userId = 'another-user';
  await syncWearVault(owner, [entry], () => true);
  const binding = JSON.stringify([owner.origin, owner.userId, owner.vaultId]);
  assert.deepEqual(publications, [[binding, JSON.stringify([entry]), 12], [binding, '[]', null]]);
});

test('Wear publication skips vault entries superseded while queued behind an initial sync', async () => {
  const started = Promise.withResolvers();
  const accepted = Promise.withResolvers();
  const originalSend = send;
  send = async (...args) => {
    started.resolve();
    await accepted.promise;
    await originalSend(...args);
  };
  const first = syncWearVault(owner, [entry], () => true);
  await started.promise;

  let latest = true;
  const superseded = syncWearVault(owner, [{ ...entry, account: 'older edit' }], () => latest);
  const removal = syncWearVault(owner, [], () => true);
  latest = false;
  checkpoint = { ...owner, revision: 13 };
  accepted.resolve();
  await Promise.all([first, superseded, removal]);

  assert.deepEqual(publications.map(([, entries, revision]) => [JSON.parse(entries), revision]), [[[entry], 12], [[], 13]]);
});
