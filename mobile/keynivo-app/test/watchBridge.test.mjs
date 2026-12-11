import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const paired = { supported: true, paired: true, installed: true, ready: true, watchId: 'example-watch' };
const owner = 'a'.repeat(64);
let status = { ...paired, approved: false, synced: false };
let available = true;
const sends = [];
const cloudSends = [];
const resets = [];

mock.module('expo', { namedExports: {
  requireOptionalNativeModule: () => available ? {
    getStatus: async () => status,
    approve: async () => status = { ...status, approved: true, lastSentAt: 1000 },
    sync: async (...args) => { sends.push(args); return true; },
    syncWithCloud: async (...args) => { cloudSends.push(args); return true; },
    resetCloudEnrollment: async (...args) => { resets.push(args); },
  } : null,
} });

test('enrollment and a queued file remain pending until the Watch acknowledges the vault', async () => {
  const bridge = await import('../modules/keynivo-watch/index.ts');
  assert.equal((await bridge.approve(owner, paired.watchId)).synced, false);
  assert.equal(await bridge.sync(owner, []), true);
  assert.equal((await bridge.getStatus(owner)).synced, false);
  await bridge.sync(owner, [], true);
  assert.deepEqual(sends.splice(0), [[owner, []], [owner, [], true]]);

  status = { ...status, synced: true };
  assert.equal((await bridge.getStatus(owner)).synced, true);
  status = { ...status, approved: false };
  assert.equal((await bridge.getStatus(owner)).synced, false);
});

test('an older native module can retry without treating a send timestamp as confirmation', async () => {
  status = { ...paired, approved: true, lastSentAt: 1000 };
  const bridge = await import('../modules/keynivo-watch/index.ts?legacy');
  assert.equal((await bridge.getStatus(owner)).synced, false);
  await bridge.sync(owner, [], true);
  assert.deepEqual(sends.splice(0), [[owner, []]]);
});

test('the bridge reports unavailable without a native Watch module', async () => {
  available = false;
  const bridge = await import('../modules/keynivo-watch/index.ts?unsupported');
  const status = await bridge.getStatus();
  assert.equal(status.supported, false);
  assert.equal(status.synced, false);
  assert.equal(await bridge.sync(owner, []), false);
});

test('the bridge sends a scoped cloud grant and base revision with the encrypted vault', async () => {
  available = true;
  const bridge = await import('../modules/keynivo-watch/index.ts?cloud');
  const cloud = {
    enrollmentId: '12345678-1234-4234-8234-123456789012', origin: 'https://keynivo.example.invalid',
    sessionFingerprint: 'f'.repeat(64), accessToken: `kw1.${'w'.repeat(42)}A`, baseRevision: 42,
  };
  assert.equal(await bridge.sync(owner, [], false, cloud), true);
  assert.deepEqual(cloudSends.splice(0), [[owner, [], false, cloud]]);
  await bridge.resetCloudEnrollment(owner, cloud.enrollmentId);
  assert.deepEqual(resets.splice(0), [[owner, cloud.enrollmentId]]);
  assert.deepEqual(sends, []);
});
