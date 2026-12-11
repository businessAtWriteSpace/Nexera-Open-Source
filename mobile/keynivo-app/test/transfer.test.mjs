import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createTransferExport, createTransferReceiver, isTransferFrame } from '../src/features/authenticators/transfer.ts';

const now = 1_800_000_000_000;
const random = (length) => new Uint8Array(randomBytes(length));
const entry = {
  issuer: 'Synthetic service',
  account: 'test@example.invalid',
  secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
  algorithm: 'SHA512',
  digits: 8,
  period: 45,
};

function updateFrame(frame, index, change) {
  const parts = frame.split('.');
  parts[index] = change(parts[index]);
  return parts.join('.');
}

test('shows a QR without a receiver and scans the selected entries in one pass', () => {
  const selected = [entry, { ...entry, account: 'second@example.invalid', issuer: '测试服务' }];
  const outgoing = createTransferExport(selected, random, now);
  assert.equal(outgoing.frames.length, 1);
  assert.ok(isTransferFrame(outgoing.frames[0]));
  assert.equal(isTransferFrame('otpauth://totp/Demo'), false);

  const receiver = createTransferReceiver();
  assert.deepEqual(receiver.accept(outgoing.frames[0], now), {
    received: 1, total: 1, expiresAt: outgoing.expiresAt, entries: selected,
  });
  assert.throws(() => receiver.accept(outgoing.frames[0], now), /Restart scanning/);
});

test('assembles a larger transfer from repeated and out-of-order camera frames', () => {
  const receiver = createTransferReceiver();
  const entries = Array.from({ length: 68 }, (_, index) => ({ ...entry, account: `${index}@example.invalid`, issuer: '测试服务' }));
  const outgoing = createTransferExport(entries, random, now);
  const frames = outgoing.frames.toReversed();
  assert.ok(frames.length > 1);
  const received = { received: 1, total: frames.length, expiresAt: outgoing.expiresAt };
  assert.deepEqual(receiver.accept(frames[0], now), received);
  assert.deepEqual(receiver.accept(frames[0], now), received);
  const other = createTransferExport(entries, random, now);
  assert.throws(() => receiver.accept(other.frames[0], now), /same transfer/);

  let progress;
  for (const frame of frames.slice(1)) progress = receiver.accept(frame, now);
  assert.deepEqual(progress.entries, entries);
});

test('allows a large transfer enough time for multiple passes over its QR frames', () => {
  const receiver = createTransferReceiver();
  const entries = Array.from({ length: 400 }, (_, index) => ({ ...entry, account: `transfer-${index}`, secret: 'A'.repeat(512) }));
  const outgoing = createTransferExport(entries, random, now);
  const afterFiveMinutes = now + 5 * 60_000 + 1;
  assert.ok(outgoing.expiresAt > afterFiveMinutes);
  receiver.accept(outgoing.frames[0], now);
  let progress;
  for (const frame of outgoing.frames.slice(1)) progress = receiver.accept(frame, afterFiveMinutes);
  assert.deepEqual(progress.entries, entries);
});

test('rejects damaged, inconsistent, expired, and malformed transfers', () => {
  const outgoing = createTransferExport([entry], random, now);
  const [frame] = outgoing.frames;
  const damage = (chunk) => `${chunk[0] === 'A' ? 'B' : 'A'}${chunk.slice(1)}`;
  const receiver = createTransferReceiver();
  assert.throws(() => receiver.accept(updateFrame(frame, 6, damage), now), /could not be read/);
  assert.throws(() => receiver.accept(frame, now), /Restart scanning/);
  assert.throws(() => createTransferReceiver().accept(updateFrame(frame, 2, (expiry) => String(Number(expiry) + 1)), now), /could not be read/);
  assert.throws(() => createTransferReceiver().accept(frame, outgoing.expiresAt), /expired/);
  assert.throws(() => createTransferReceiver().accept(updateFrame(frame, 3, () => '9999'), now), /invalid data/);
  assert.throws(() => createTransferReceiver().accept(updateFrame(frame, 5, () => '1'), now), /invalid data/);

  const multi = createTransferExport([{ ...entry, secret: 'A'.repeat(1024) }], random, now);
  const incomplete = createTransferReceiver();
  incomplete.accept(multi.frames[0], now);
  assert.throws(() => incomplete.accept(updateFrame(multi.frames[0], 6, damage), now), /disagree/);
  assert.throws(() => incomplete.accept(multi.frames[1], now), /Restart scanning/);
});

test('identifies old Keynivo transfer formats and supports cancellation', () => {
  assert.ok(isTransferFrame('keynivo-transfer:1:pair.stub'));
  const receiver = createTransferReceiver();
  assert.throws(() => receiver.accept('keynivo-transfer:1:data.stub', now), /Update Keynivo on both phones/);
  assert.throws(() => receiver.accept('otpauth://totp/Demo', now), /Scan the transfer QR code/);
  receiver.dispose();
  assert.throws(() => receiver.accept(createTransferExport([entry], random, now).frames[0], now), /Restart scanning/);
});
