import { base64urlnopad } from '@scure/base';
import { validateTotp, type TotpParameters } from '../features/authenticators/totp.ts';

export const FORMAT_VERSION = 1;
export const SCHEMA_VERSION = 1;
export const INITIAL_KEY_GENERATION = 1;
export const MAX_VAULT_ENTRIES = 500;
export const MAX_VAULT_BYTES = 1_048_576;
export const ALGORITHM = 'AES-256-GCM';
export const ID_BYTES = 16;
export const ROOT_KEY_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;

export type VaultEntry = TotpParameters & { id: string };

export type VaultIdentity = {
  vaultId: string;
  keyGeneration: number;
};

export type VaultOrder = {
  baseline: string[];
  pending?: { ids: string[]; attemptedIds?: string[] };
  conflict?: true;
};

export type VaultPayload = VaultIdentity & {
  schemaVersion: typeof SCHEMA_VERSION;
  entries: VaultEntry[];
  cloudOrder?: VaultOrder;
};

export type EncryptedVault = VaultIdentity & {
  formatVersion: typeof FORMAT_VERSION;
  algorithm: typeof ALGORITHM;
  purpose: 'local';
  nonce: string;
  ciphertext: string;
};

export function encodeBytes(bytes: Uint8Array): string {
  return base64urlnopad.encode(bytes);
}

export function decodeBytes(value: unknown, minBytes: number, maxBytes = minBytes): Uint8Array {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3)) {
    throw new Error('Encrypted data has an invalid size.');
  }
  const bytes = base64urlnopad.decode(value);
  if (bytes.length < minBytes || bytes.length > maxBytes || encodeBytes(bytes) !== value) {
    throw new Error('Encrypted data has an invalid encoding.');
  }
  return bytes;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Keynivo data has an invalid structure.');
  }
  return value as Record<string, unknown>;
}

function requireFields(record: Record<string, unknown>, fields: readonly string[]): void {
  if (Object.keys(record).length !== fields.length ||
      !fields.every((field) => Object.hasOwn(record, field))) {
    throw new Error('Keynivo data has unexpected or missing fields.');
  }
}

function requireFormatVersion(record: Record<string, unknown>): void {
  if (record.formatVersion !== FORMAT_VERSION) {
    throw new Error('This Keynivo encryption format version is unsupported.');
  }
}

function requireAlgorithm(record: Record<string, unknown>): void {
  if (record.algorithm !== ALGORITHM) {
    throw new Error('This Keynivo encryption algorithm is unsupported.');
  }
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

export function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function requireVaultIdentity(identity: VaultIdentity): void {
  if (!isId(identity.vaultId) || !isGeneration(identity.keyGeneration)) {
    throw new Error('Keynivo data has an invalid vault identifier or key generation.');
  }
}

const identityFields = ['vaultId', 'keyGeneration'];
const encryptedFields = ['formatVersion', 'algorithm', ...identityFields, 'nonce', 'ciphertext'];

export function parseEncryptedVault(value: unknown): EncryptedVault {
  const record = asRecord(value);
  requireFormatVersion(record);
  requireFields(record, [...encryptedFields, 'purpose']);
  requireAlgorithm(record);
  const encrypted = record as EncryptedVault;
  requireVaultIdentity(encrypted);
  if (encrypted.purpose !== 'local') {
    throw new Error('This data does not contain a local Keynivo vault.');
  }
  decodeBytes(encrypted.nonce, NONCE_BYTES);
  decodeBytes(encrypted.ciphertext, TAG_BYTES + 1, MAX_VAULT_BYTES + TAG_BYTES);
  return encrypted;
}

function parseVaultEntry(value: unknown): VaultEntry {
  const entry = asRecord(value);
  requireFields(entry, ['id', 'issuer', 'account', 'secret', 'algorithm', 'digits', 'period']);
  if (!isId(entry.id) || typeof entry.issuer !== 'string' || typeof entry.account !== 'string' ||
      typeof entry.secret !== 'string' || typeof entry.algorithm !== 'string' ||
      typeof entry.digits !== 'number' || typeof entry.period !== 'number') {
    throw new Error('The authenticator has an invalid structure.');
  }
  const normalized = validateTotp({
    issuer: entry.issuer,
    account: entry.account,
    secret: entry.secret,
    algorithm: entry.algorithm,
    digits: entry.digits,
    period: entry.period,
  });
  if (normalized.issuer !== entry.issuer || normalized.account !== entry.account ||
      normalized.secret !== entry.secret || normalized.algorithm !== entry.algorithm) {
    throw new Error('The authenticator contains noncanonical data.');
  }
  return { id: entry.id, ...normalized };
}

export function parseVaultEntries(value: unknown): VaultEntry[] {
  if (!Array.isArray(value) || value.length > MAX_VAULT_ENTRIES) {
    throw new Error(`A Keynivo vault can contain up to ${MAX_VAULT_ENTRIES} authenticators.`);
  }
  const entries = Array.from(value, parseVaultEntry);
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) {
    throw new Error('The vault contains duplicate authenticator identifiers.');
  }
  return entries;
}

function parseOrderIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_VAULT_ENTRIES ||
      !Array.from(value).every(isId) || new Set(value).size !== value.length) {
    throw new Error('The vault contains an invalid authenticator order.');
  }
  return value;
}

export function parseVaultOrder(value: unknown): VaultOrder {
  const order = asRecord(value);
  const fields = ['baseline'];
  if (order.pending !== undefined) fields.push('pending');
  if (order.conflict === true && order.pending === undefined) fields.push('conflict');
  requireFields(order, fields);
  const baseline = parseOrderIds(order.baseline);
  if (order.pending !== undefined) {
    const pending = asRecord(order.pending);
    requireFields(pending, pending.attemptedIds === undefined ? ['ids'] : ['ids', 'attemptedIds']);
    const ids = parseOrderIds(pending.ids);
    const attemptedIds = pending.attemptedIds === undefined ? {} : { attemptedIds: parseOrderIds(pending.attemptedIds) };
    return { baseline, pending: { ids, ...attemptedIds } };
  }
  return order.conflict === true ? { baseline, conflict: true } : { baseline };
}

export function parseVaultPayload(value: unknown, identity: VaultIdentity): VaultPayload {
  const record = asRecord(value);
  if (record.schemaVersion !== SCHEMA_VERSION) {
    throw new Error('This vault payload version is unsupported.');
  }
  requireFields(record, ['schemaVersion', ...identityFields, 'entries']);
  if (record.vaultId !== identity.vaultId || record.keyGeneration !== identity.keyGeneration) {
    throw new Error('The decrypted content belongs to a different vault or key generation.');
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    vaultId: identity.vaultId,
    keyGeneration: identity.keyGeneration,
    entries: parseVaultEntries(record.entries),
  };
}
