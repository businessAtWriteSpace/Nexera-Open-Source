import { sha256 } from '@noble/hashes/sha2.js';
import { decodeBytes, encodeBytes, ID_BYTES, MAX_VAULT_BYTES, MAX_VAULT_ENTRIES } from '../../vault/format.ts';
import { validateTotp, type TotpParameters } from './totp.ts';

const transferPrefix = 'keynivo-transfer:';
const dataPrefix = `${transferPrefix}2:data`;
const transferLifetimeMs = 5 * 60_000;
const clockAllowanceMs = 60_000;
const chunkLength = 720;
export const TRANSFER_FRAME_INTERVAL = 1150;
const maxEncodedLength = Math.ceil(MAX_VAULT_BYTES * 4 / 3);
const maxFrames = Math.ceil(maxEncodedLength / chunkLength);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

type Random = (size: number) => Uint8Array;
type TransferHeader = { id: string; expiresAt: number; total: number };
type ExportFrame = TransferHeader & { checksum: string; index: number; chunk: string };

export type TransferProgress = { received: number; total: number; expiresAt: number; entries?: TotpParameters[] };
export type TransferReceiver = {
  accept: (value: string, now?: number) => TransferProgress;
  dispose: () => void;
};
export type TransferExport = { frames: string[]; expiresAt: number };

export function isTransferFrame(value: string) {
  return value.startsWith(transferPrefix);
}

function frameLifetime(total: number) {
  return Math.max(transferLifetimeMs, total * TRANSFER_FRAME_INTERVAL * 2 + clockAllowanceMs);
}

function checksumOf({ id, expiresAt, total }: TransferHeader, bytes: Uint8Array) {
  // The checksum detects damaged or mixed frames. It does not authenticate the sender.
  const context = encoder.encode(JSON.stringify([dataPrefix, id, expiresAt, total]));
  return encodeBytes(sha256.create().update(context).update(bytes).digest());
}

function readFrame(value: string): ExportFrame {
  if (value.length > chunkLength + 130) throw new Error('This transfer QR code is too large.');
  const [prefix, id, expiryText, totalText, checksum, indexText, chunk, ...extra] = value.split('.');
  if (isTransferFrame(value) && prefix !== dataPrefix) {
    throw new Error('Update Keynivo on both phones, then create a new transfer QR code on the old phone.');
  }
  if (prefix !== dataPrefix || extra.length || !/^\d{1,15}$/.test(expiryText ?? '') ||
      !/^\d{1,4}$/.test(indexText ?? '') || !/^\d{1,4}$/.test(totalText ?? '')) {
    throw new Error('Scan the transfer QR code on the old phone.');
  }
  const expiresAt = Number(expiryText);
  const index = Number(indexText);
  const total = Number(totalText);
  if (total < 1 || total > maxFrames || index >= total || !/^[A-Za-z0-9_-]+$/.test(chunk ?? '') ||
      chunk.length > chunkLength || (index < total - 1 && chunk.length !== chunkLength) ||
      index * chunkLength + chunk.length > maxEncodedLength) {
    throw new Error('This transfer QR code has invalid data.');
  }
  try {
    decodeBytes(id, ID_BYTES);
    decodeBytes(checksum, 32);
  } catch {
    throw new Error('This transfer QR code has invalid data.');
  }
  return { id, expiresAt, total, index, checksum, chunk };
}

function serializeEntries(entries: readonly TotpParameters[]) {
  if (!entries.length || entries.length > MAX_VAULT_ENTRIES) throw new Error('Select authenticators to transfer.');
  return encoder.encode(JSON.stringify(entries.map((entry) => {
    const { issuer, account, secret, algorithm, digits, period } = validateTotp(entry);
    return [issuer, account, secret, algorithm, digits, period];
  })));
}

function deserializeEntries(bytes: Uint8Array): TotpParameters[] {
  const records: unknown = JSON.parse(decoder.decode(bytes));
  if (!Array.isArray(records) || !records.length || records.length > MAX_VAULT_ENTRIES) throw new Error('Invalid transfer entries.');
  return records.map((record) => {
    if (!Array.isArray(record) || record.length !== 6) throw new Error('Invalid authenticator data.');
    const [issuer, account, secret, algorithm, digits, period] = record;
    if (typeof issuer !== 'string' || typeof account !== 'string' || typeof secret !== 'string' || typeof algorithm !== 'string' ||
        typeof digits !== 'number' || typeof period !== 'number') throw new Error('Invalid authenticator data.');
    return validateTotp({ issuer, account, secret, algorithm, digits, period });
  });
}

export function createTransferExport(entries: readonly TotpParameters[], random: Random, now = Date.now()): TransferExport {
  const idBytes = random(ID_BYTES);
  if (!(idBytes instanceof Uint8Array) || idBytes.length !== ID_BYTES) throw new Error('Unable to prepare a transfer.');
  const bytes = serializeEntries(entries);
  try {
    if (bytes.length > MAX_VAULT_BYTES) throw new Error('This selection is too large. Select fewer authenticators.');
    const encoded = encodeBytes(bytes);
    const id = encodeBytes(idBytes);
    const total = Math.ceil(encoded.length / chunkLength);
    const expiresAt = now + frameLifetime(total);
    const checksum = checksumOf({ id, expiresAt, total }, bytes);
    const frames = Array.from({ length: total }, (_, index) => [
      dataPrefix, id, expiresAt, total, checksum, index, encoded.slice(index * chunkLength, (index + 1) * chunkLength),
    ].join('.'));
    return { frames, expiresAt };
  } finally {
    bytes.fill(0);
  }
}

export function createTransferReceiver(): TransferReceiver {
  let consumed = false;
  let transfer: (TransferHeader & { checksum: string }) | undefined;
  const chunks = new Map<number, string>();

  function dispose() {
    consumed = true;
    transfer = undefined;
    chunks.clear();
  }

  function accept(value: string, now = Date.now()): TransferProgress {
    if (consumed) throw new Error('Restart scanning to start a new transfer.');
    const frame = readFrame(value);
    if (frame.expiresAt <= now || frame.expiresAt > now + frameLifetime(frame.total) + clockAllowanceMs) {
      throw new Error('This transfer QR code expired or the device clocks differ. Create a new code on the old phone.');
    }
    if (transfer && (frame.id !== transfer.id || frame.expiresAt !== transfer.expiresAt || frame.total !== transfer.total ||
        frame.checksum !== transfer.checksum)) {
      throw new Error('Continue scanning the QR codes from the same transfer.');
    }
    transfer ??= { id: frame.id, expiresAt: frame.expiresAt, total: frame.total, checksum: frame.checksum };
    const existing = chunks.get(frame.index);
    if (existing && existing !== frame.chunk) {
      dispose();
      throw new Error('Two QR codes for this transfer disagree. Restart scanning.');
    }
    chunks.set(frame.index, frame.chunk);
    const progress: TransferProgress = { received: chunks.size, total: frame.total, expiresAt: frame.expiresAt };
    if (progress.received !== progress.total) return progress;

    let bytes: Uint8Array | undefined;
    try {
      const encoded = Array.from({ length: frame.total }, (_, index) => chunks.get(index)).join('');
      bytes = decodeBytes(encoded, 1, MAX_VAULT_BYTES);
      if (checksumOf(frame, bytes) !== frame.checksum) throw new Error('Transfer checksum mismatch.');
      return { ...progress, entries: deserializeEntries(bytes) };
    } catch {
      throw new Error('The transfer QR data could not be read. Generate a new code on the old phone.');
    } finally {
      dispose();
      bytes?.fill(0);
    }
  }

  return { accept, dispose };
}
