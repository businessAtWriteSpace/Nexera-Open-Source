import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MAX_VAULT_ENTRIES,
  createVault,
  decodeRootKey,
  encodeRootKey,
  openLocalVault,
  parseVaultEntries,
  sealLocalVault,
} from '../src/vault/crypto.ts';

const fixture = JSON.parse(await readFile(new URL('fixtures/vault-v1.json', import.meta.url), 'utf8'));

function deterministicBytes(start = 0) {
  let offset = start;
  return (length) => Uint8Array.from({ length }, () => offset++ & 255);
}

function changeBytes(encoded, index) {
  const bytes = Buffer.from(encoded, 'base64url');
  bytes[index < 0 ? bytes.length + index : index] ^= 1;
  return bytes.toString('base64url');
}

test('phrase-free vaults retain compatibility with the independent legacy local AES-GCM fixture', () => {
  const created = createVault(deterministicBytes(), fixture.vault.entries);
  assert.equal(encodeRootKey(created.rootKey), fixture.rootKey);
  assert.deepEqual(created.vault, fixture.vault);
  const nonce = new Uint8Array(Buffer.from(fixture.local.nonce, 'base64url'));
  assert.deepEqual(sealLocalVault(created.vault, created.rootKey, () => nonce), fixture.local);
  assert.deepEqual(openLocalVault(fixture.local, decodeRootKey(fixture.rootKey)), fixture.vault);
});

test('local writes use fresh nonces and hide entry values and ordering in ciphertext', () => {
  const rootKey = decodeRootKey(fixture.rootKey);
  const random = deterministicBytes(132);
  const first = sealLocalVault(fixture.vault, rootKey, random);
  const second = sealLocalVault(fixture.vault, rootKey, random);
  assert.notEqual(first.nonce, second.nonce);
  assert.notEqual(first.ciphertext, second.ciphertext);
  for (const value of Object.values(fixture.vault.entries[0])) {
    if (typeof value === 'string') {
      assert.equal(JSON.stringify(first).includes(value), false);
    }
  }
});

test('local vault rejects modified ciphertext, tags, nonces, and authenticated headers', () => {
  const rootKey = decodeRootKey(fixture.rootKey);
  const local = fixture.local;
  for (const changes of [
    { ciphertext: changeBytes(local.ciphertext, 0) },
    { ciphertext: changeBytes(local.ciphertext, -1) },
    { nonce: changeBytes(local.nonce, 0) },
    { keyGeneration: local.keyGeneration + 1 },
    { vaultId: '200102030405060708090a0b0c0d0e0f' },
  ]) {
    assert.throws(() => openLocalVault({ ...local, ...changes }, rootKey), /authenticated/);
  }
  assert.throws(() => openLocalVault(local, new Uint8Array(32)), /authenticated/);
  assert.throws(() => openLocalVault(fixture.backup.vault, rootKey), /local Keynivo vault/);
  assert.throws(() => openLocalVault({ ...local, formatVersion: 2 }, rootKey), /unsupported/);
  assert.throws(() => openLocalVault({ ...local, nonce: local.nonce + '=' }, rootKey));
});

test('vaults reject unsupported schema, invalid entries, duplicate IDs, and oversized data', () => {
  const rootKey = decodeRootKey(fixture.rootKey);
  const random = deterministicBytes();
  const vault = fixture.vault;
  const entry = vault.entries[0];
  assert.throws(() => sealLocalVault({ ...vault, schemaVersion: 2 }, rootKey, random), /unsupported/);
  assert.deepEqual(parseVaultEntries(vault.entries), vault.entries);
  assert.throws(() => parseVaultEntries([entry, entry]), /duplicate/);
  assert.throws(() => parseVaultEntries(Array(MAX_VAULT_ENTRIES + 1).fill(entry)), /up to 500/);
  assert.throws(() => parseVaultEntries([{ ...entry, secret: 'A1' }]));
});
