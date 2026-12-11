import assert from 'node:assert/strict';
import test from 'node:test';
import { hasReplacementBackup, readProviderLinkPreview } from '../src/services/providerLink.ts';

const credential = { accessToken: 'test-bearer' };
const attempt = {
  provider: 'apple', choice: 'replace', proof: { flowId: 'flow', verifier: 'verifier', linkProof: 'link-proof' },
  userId: 'current-account', vaultId: 'local-vault',
};

test('linking waits for the verified provider before loading the active vault', async () => {
  const controller = new AbortController();
  const client = {
    async previewProviderLink(saved, provider, proof, signal) {
      assert.equal(saved, credential);
      assert.equal(provider, attempt.provider);
      assert.equal(proof, attempt.proof);
      assert.equal(signal, controller.signal);
      return null;
    },
    getVault: () => assert.fail('the provider is still pending'),
  };
  assert.equal(await readProviderLinkPreview(client, credential, attempt, () => [], controller.signal), null);
});

test('a verified link keeps the earlier choice and records the exact source and current revisions', async () => {
  const entries = [{ id: 'local-entry' }];
  const client = {
    previewProviderLink: async () => ({ revision: 7, targetId: 'incoming-account', entries: [{ id: 'incoming' }] }),
    getVault: async () => ({ revision: 3, entries }),
  };
  const preview = await readProviderLinkPreview(client, credential, attempt, () => entries, new AbortController().signal);
  assert.deepEqual(preview, { attempt, source: { revision: 7, targetId: 'incoming-account', entryCount: 1 },
    expectedRevision: 3, local: entries });
  assert.equal(preview.local, entries);
  assert.equal(hasReplacementBackup(preview), true);
  for (const source of [
    { revision: 0, targetId: 'incoming-account', entryCount: 0 },
    { revision: 1, targetId: 'incoming-account', entryCount: 0 },
    { revision: 1, targetId: null, entryCount: 1 },
  ]) assert.equal(hasReplacementBackup({ ...preview, source }), false);
});

test('canceling a link preview discards the result before it can be applied', async () => {
  const controller = new AbortController();
  const client = {
    previewProviderLink: async () => ({ revision: 0, targetId: null, entries: [] }),
    async getVault() {
      controller.abort();
      return { revision: 3, entries: [] };
    },
  };
  const preview = await readProviderLinkPreview(client, credential, attempt,
    () => assert.fail('a canceled preview cannot select local entries'), controller.signal);
  assert.equal(preview, null);
});
