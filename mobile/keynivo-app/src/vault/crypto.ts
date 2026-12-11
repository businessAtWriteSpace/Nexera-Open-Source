import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  ALGORITHM,
  FORMAT_VERSION,
  ID_BYTES,
  INITIAL_KEY_GENERATION,
  MAX_VAULT_BYTES,
  MAX_VAULT_ENTRIES,
  NONCE_BYTES,
  ROOT_KEY_BYTES,
  SCHEMA_VERSION,
  TAG_BYTES,
  decodeBytes,
  encodeBytes,
  parseEncryptedVault,
  parseVaultOrder,
  parseVaultPayload,
  requireVaultIdentity,
  type EncryptedVault,
  type VaultEntry,
  type VaultIdentity,
  type VaultOrder,
  type VaultPayload,
} from './format.ts';

export { MAX_VAULT_BYTES, MAX_VAULT_ENTRIES, parseVaultEntries } from './format.ts';
export type { EncryptedVault, VaultEntry, VaultPayload } from './format.ts';

export type RandomBytes = (length: number) => Uint8Array;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function sample(random: RandomBytes, length: number): Uint8Array {
  const bytes = random(length);
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new Error('The vault random source returned an invalid value.');
  }
  return bytes;
}

export function randomVaultId(random: RandomBytes): string {
  return bytesToHex(sample(random, ID_BYTES));
}

function requireRootKey(rootKey: Uint8Array): void {
  if (!(rootKey instanceof Uint8Array) || rootKey.length !== ROOT_KEY_BYTES) {
    throw new Error('The vault root key has an invalid size.');
  }
}

export function encodeRootKey(rootKey: Uint8Array): string {
  requireRootKey(rootKey);
  return encodeBytes(rootKey);
}

export function decodeRootKey(encoded: string): Uint8Array {
  return decodeBytes(encoded, ROOT_KEY_BYTES);
}

function jsonBytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

function deriveSnapshotKey(rootKey: Uint8Array, header: EncryptedVault): Uint8Array {
  requireRootKey(rootKey);
  return hkdf(
    sha256,
    rootKey,
    hexToBytes(header.vaultId),
    jsonBytes(['Keynivo snapshot key', FORMAT_VERSION, header.purpose, header.keyGeneration]),
    ROOT_KEY_BYTES,
  );
}

function snapshotAad(header: EncryptedVault): Uint8Array {
  // Keep the original local snapshot format so installed vaults can be opened.
  return jsonBytes([
    'Keynivo snapshot', header.formatVersion, header.algorithm, header.purpose,
    header.vaultId, header.keyGeneration, header.nonce, null,
  ]);
}

export function sealLocalVault(vault: VaultPayload, rootKey: Uint8Array, random: RandomBytes): EncryptedVault {
  requireVaultIdentity(vault);
  const { cloudOrder: _cloudOrder, ...payload } = vault;
  const plaintext = jsonBytes(parseVaultPayload(payload, vault));
  let key: Uint8Array | undefined;
  try {
    if (plaintext.length > MAX_VAULT_BYTES) {
      throw new Error('The vault exceeds the maximum encrypted size.');
    }
    const nonce = sample(random, NONCE_BYTES);
    const header: EncryptedVault = {
      formatVersion: FORMAT_VERSION,
      algorithm: ALGORITHM,
      purpose: 'local',
      vaultId: vault.vaultId,
      keyGeneration: vault.keyGeneration,
      nonce: encodeBytes(nonce),
      ciphertext: '',
    };
    key = deriveSnapshotKey(rootKey, header);
    const ciphertext = gcm(key, nonce, snapshotAad(header)).encrypt(plaintext);
    return { ...header, ciphertext: encodeBytes(ciphertext) };
  } finally {
    plaintext.fill(0);
    key?.fill(0);
  }
}

export function openLocalVault(value: unknown, rootKey: Uint8Array): VaultPayload {
  const encrypted = parseEncryptedVault(value);
  const key = deriveSnapshotKey(rootKey, encrypted);
  let plaintext: Uint8Array;
  try {
    const nonce = decodeBytes(encrypted.nonce, NONCE_BYTES);
    const ciphertext = decodeBytes(encrypted.ciphertext, TAG_BYTES + 1, MAX_VAULT_BYTES + TAG_BYTES);
    plaintext = gcm(key, nonce, snapshotAad(encrypted)).decrypt(ciphertext);
  } catch {
    throw new Error('The encrypted vault could not be authenticated.');
  } finally {
    key.fill(0);
  }
  try {
    return parseVaultPayload(JSON.parse(decoder.decode(plaintext)), encrypted);
  } finally {
    plaintext.fill(0);
  }
}

const maxVaultOrderBytes = 3 * MAX_VAULT_ENTRIES * (ID_BYTES * 2 + 3) + 256;

function vaultOrderEncryption(identity: VaultIdentity, rootKey: Uint8Array) {
  requireVaultIdentity(identity);
  requireRootKey(rootKey);
  const aad = jsonBytes(['Keynivo local cloud order', 1, identity.vaultId, identity.keyGeneration]);
  const key = hkdf(sha256, rootKey, hexToBytes(identity.vaultId), aad, ROOT_KEY_BYTES);
  return { key, aad };
}

export function sealVaultOrder(order: VaultOrder, identity: VaultIdentity, rootKey: Uint8Array, random: RandomBytes) {
  const plaintext = jsonBytes(parseVaultOrder(order));
  const nonce = sample(random, NONCE_BYTES);
  const { key, aad } = vaultOrderEncryption(identity, rootKey);
  try {
    const ciphertext = gcm(key, nonce, aad).encrypt(plaintext);
    const sealed = new Uint8Array(nonce.length + ciphertext.length);
    sealed.set(nonce);
    sealed.set(ciphertext, nonce.length);
    return encodeBytes(sealed);
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

export function openVaultOrder(sealed: string, identity: VaultIdentity, rootKey: Uint8Array) {
  const bytes = decodeBytes(sealed, NONCE_BYTES + TAG_BYTES + 1, NONCE_BYTES + TAG_BYTES + maxVaultOrderBytes);
  const { key, aad } = vaultOrderEncryption(identity, rootKey);
  let plaintext: Uint8Array | undefined;
  try {
    plaintext = gcm(key, bytes.subarray(0, NONCE_BYTES), aad).decrypt(bytes.subarray(NONCE_BYTES));
    return parseVaultOrder(JSON.parse(decoder.decode(plaintext)));
  } finally {
    key.fill(0);
    plaintext?.fill(0);
  }
}

export function createVault(random: RandomBytes, entries: VaultEntry[] = []) {
  const vault: VaultPayload = {
    schemaVersion: SCHEMA_VERSION,
    vaultId: randomVaultId(random),
    keyGeneration: INITIAL_KEY_GENERATION,
    entries,
  };
  return { vault, rootKey: sample(random, ROOT_KEY_BYTES) };
}
