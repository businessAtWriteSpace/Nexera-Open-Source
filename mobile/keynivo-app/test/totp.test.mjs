import assert from 'node:assert/strict';
import test from 'node:test';
import { Secret } from 'otpauth';
import { nextTotpTickDelay, normalizeSecret, parseEnrollmentTotpUri, parseTotpUri, sameAuthenticator, totpAt, totpWindowAt, validateTotp } from '../src/features/authenticators/totp.ts';

const seeds = {
  SHA1: '12345678901234567890',
  SHA256: '12345678901234567890123456789012',
  SHA512: '1234567890123456789012345678901234567890123456789012345678901234',
};

test('matches every RFC 6238 fixture, including leading zeroes and timestamps past 2038', () => {
  const vectors = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  for (const [seconds, ...expected] of vectors) {
    Object.entries(seeds).forEach(([algorithm, seed], index) => {
      const entry = validateTotp({ account: 'RFC 6238', algorithm, digits: 8, secret: Secret.fromLatin1(seed).base32 });
      assert.equal(totpAt(entry, seconds * 1000).code, expected[index]);
    });
  }
});

test('time steps and clocks use absolute time', () => {
  const at30 = validateTotp({ account: 'Synthetic', secret: 'JBSWY3DPEHPK3PXP' });
  const at45 = { ...at30, period: 45 };
  const before = totpAt(at30, 29_999);
  assert.equal(before.secondsRemaining, 1);
  assert.equal(before.code.length, 6);
  assert.equal(totpAt(at30, 30_000).secondsRemaining, 30);
  assert.notEqual(totpAt(at30, 30_000).code, before.code);
  assert.equal(totpAt(at45, 30_000).secondsRemaining, 15);
  assert.equal(totpAt(at45, 45_000).secondsRemaining, 45);
  assert.deepEqual(totpAt(at30, 29_999), before);
});

test('UTC midnight starts a new code at 30 seconds, including in a time zone with a different local time', () => {
  const utcMidnight = Date.UTC(2026, 11, 3);
  const sameInstant = Date.parse('2026-12-03T05:30:00+05:30');
  const window = { start: utcMidnight, end: utcMidnight + 30_000, secondsRemaining: 30, fractionRemaining: 1 };
  assert.deepEqual(totpWindowAt(30, sameInstant), window);
  assert.deepEqual(totpWindowAt(30, utcMidnight - 1), {
    start: utcMidnight - 30_000, end: utcMidnight, secondsRemaining: 1, fractionRemaining: 1 / 30_000,
  });
  assert.deepEqual(totpWindowAt(30, utcMidnight + 1_000), {
    ...window, secondsRemaining: 29, fractionRemaining: 29 / 30,
  });
  for (const [algorithm, seed] of Object.entries(seeds)) {
    const entry = validateTotp({ account: 'RFC 6238', algorithm, digits: 8, secret: Secret.fromLatin1(seed).base32 });
    const midnight = totpAt(entry, utcMidnight);
    assert.equal(midnight.secondsRemaining, 30);
    assert.equal(totpAt(entry, utcMidnight - 1).secondsRemaining, 1);
    assert.notEqual(totpAt(entry, utcMidnight - 1).code, midnight.code);
    assert.deepEqual(totpAt(entry, sameInstant + 1_000), { ...midnight, secondsRemaining: 29, fractionRemaining: 29 / 30 });
  }
});

test('a delayed countdown update waits for the next absolute quarter-second boundary', () => {
  const boundary = Date.UTC(2026, 11, 3);
  assert.equal(nextTotpTickDelay(boundary - 1), 1);
  assert.equal(nextTotpTickDelay(boundary), 250);
  assert.equal(nextTotpTickDelay(boundary + 323), 177);
  assert.equal(nextTotpTickDelay(-1), 1);
});

test('preserves QR settings and only matches duplicates with matching code material', () => {
  const entry = parseTotpUri('otpauth://totp/Keynivo Example%3AAlex%2Btest%40example.invalid?secret=my%3D%3D%3D%3D%3D%3D&issuer=Keynivo Example&algorithm=sha256&digits=8&period=45');
  assert.deepEqual(entry, { issuer: 'Keynivo Example', account: 'Alex+test@example.invalid', secret: 'MY', algorithm: 'SHA256', digits: 8, period: 45 });
  assert.deepEqual(parseTotpUri('otpauth://totp/Alex?secret=MY'), {
    issuer: '', account: 'Alex', secret: 'MY', algorithm: 'SHA1', digits: 6, period: 30,
  });
  const renamed = validateTotp({ ...entry, issuer: 'Other', account: 'Work login' });
  assert.equal(sameAuthenticator(entry, renamed), true);
  assert.equal(totpAt(entry, 60_000).code, totpAt(renamed, 60_000).code);
  assert.equal(sameAuthenticator(entry, { ...entry, secret: 'ME' }), false);
  assert.equal(normalizeSecret(' grytq=== '), 'GRYTQ');
});

test('new entries use six digits and a 30-second step and honor the QR algorithm', () => {
  const base = 'otpauth://totp/Example:Test?secret=JBSWY3DPEHPK3PXP';
  const manual = validateTotp({ issuer: 'Example', account: 'Test', secret: 'JBSWY3DPEHPK3PXP' });
  assert.deepEqual(manual, { issuer: 'Example', account: 'Test', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 });
  assert.deepEqual(parseEnrollmentTotpUri(base), manual);
  for (const algorithm of ['SHA1', 'SHA256', 'SHA512']) {
    assert.deepEqual(parseEnrollmentTotpUri(`${base}&algorithm=${algorithm}&digits=6&period=30`), { ...manual, algorithm });
  }
  for (const incompatible of ['digits=8', 'period=45']) {
    assert.throws(() => parseEnrollmentTotpUri(`${base}&${incompatible}`), /requires 6 digits and a 30-second period/);
  }
});

test('rejects invalid Base32 and unsafe or ambiguous enrollment inputs', () => {
  for (const secret of ['', 'M', 'M0', 'MZ', 'MY=', 'MY======A', 'A'.repeat(1025)]) {
    assert.throws(() => normalizeSecret(secret));
  }
  const escaping = 'otpauth://totp/Example%FF?secret=MY';
  const base = 'otpauth://totp/Example:Test?secret=MY';
  for (const input of [
    escaping, 'https://example.invalid/', 'otpauth://totp/Test?secret=', `${base}&issuer=Other`, `${base}&%73ecret=MY`,
    `${base}&digits=6&DIGITS=8`, `${base}&algorithm=MD5`, `${base}&digits=5`, `${base}&period=0`, `${base}&period=86401`,
    `${base}&counter=1`, `${base}#fragment`, base.replace('totp', 'hotp'), `${base}&extra=${'x'.repeat(4096)}`,
  ]) {
    assert.throws(() => parseTotpUri(input));
  }
});
