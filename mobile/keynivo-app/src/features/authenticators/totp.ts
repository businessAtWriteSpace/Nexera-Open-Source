import { Secret, TOTP } from 'otpauth';

export const MAX_LABEL_LENGTH = 120;
export const MAX_SECRET_LENGTH = 1024;
export const MAX_PERIOD = 86400;
const MAX_URI_LENGTH = 4096;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const validRemainders = new Set([0, 2, 4, 5, 7]);
const knownParameters = new Set(['secret', 'issuer', 'algorithm', 'digits', 'period', 'counter']);
const DEFAULT_TOTP = { algorithm: 'SHA1', digits: 6, period: 30 } as const;

export type TotpParameters = {
  issuer: string;
  account: string;
  secret: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: 6 | 8;
  period: number;
};

type TotpInput = {
  issuer?: string;
  account: string;
  secret: string;
  algorithm?: string;
  digits?: string | number;
  period?: string | number;
};

export function normalizeSecret(value: string) {
  if (value.length > MAX_SECRET_LENGTH + 6) throw new Error('The secret is too long.');
  const input = value.trim().toUpperCase();
  if (!/^[A-Z2-7]+=*$/.test(input)) throw new Error('Enter a valid Base32 secret using A–Z and 2–7.');

  const secret = input.replace(/=+$/, '');
  const remainder = secret.length % 8;
  const padding = input.length - secret.length;
  const leftoverBits = (secret.length * 5) % 8;
  const lastValue = BASE32.indexOf(secret.charAt(secret.length - 1));
  if (secret.length > MAX_SECRET_LENGTH || !validRemainders.has(remainder) ||
      (padding !== 0 && padding !== (8 - remainder) % 8) || (lastValue & ((1 << leftoverBits) - 1))) {
    throw new Error('The Base32 secret has invalid length or padding.');
  }
  return secret;
}

export function validateTotp(input: TotpInput): TotpParameters {
  const issuer = input.issuer?.trim() ?? '';
  const account = input.account.trim();
  if (!account || issuer.length > MAX_LABEL_LENGTH || account.length > MAX_LABEL_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(issuer + account)) {
    throw new Error(`Enter an account label and use at most ${MAX_LABEL_LENGTH} characters per label.`);
  }

  const algorithm = (input.algorithm ?? DEFAULT_TOTP.algorithm).toUpperCase();
  if (algorithm !== 'SHA1' && algorithm !== 'SHA256' && algorithm !== 'SHA512') {
    throw new Error('This authenticator uses an unsupported algorithm.');
  }
  const digits = String(input.digits ?? DEFAULT_TOTP.digits);
  if (digits !== '6' && digits !== '8') throw new Error('Only 6-digit and 8-digit codes are supported.');

  const periodText = String(input.period ?? DEFAULT_TOTP.period);
  const period = Number(periodText);
  if (!/^\d+$/.test(periodText) || !Number.isSafeInteger(period) || period < 1 || period > MAX_PERIOD) {
    throw new Error(`The time period must be a whole number from 1 to ${MAX_PERIOD} seconds.`);
  }
  return { issuer, account, secret: normalizeSecret(input.secret), algorithm, digits: digits === '6' ? 6 : 8, period };
}

function decodeUriComponent(value: string, query = false) {
  try {
    return decodeURIComponent(query ? value.replace(/\+/g, ' ') : value);
  } catch {
    throw new Error('This authenticator link has invalid URL encoding.');
  }
}

export function parseTotpUri(input: string): TotpParameters {
  if (input.length > MAX_URI_LENGTH) throw new Error('This authenticator link is too long.');
  const value = input.trim();
  if (/^otpauth:\/\/hotp(?:\/|[?#]|$)/i.test(value)) throw new Error('Counter-based HOTP is not supported.');
  const parts = /^otpauth:\/\/totp\/([^/?#]+)\?([^#]+)$/i.exec(value);
  if (!parts) throw new Error('Scan a standard TOTP authenticator QR code.');

  const label = decodeUriComponent(parts[1]);
  const firstColon = label.indexOf(':');
  const labelIssuer = firstColon === -1 ? '' : label.slice(0, firstColon).trim();
  const account = firstColon === -1 ? label : label.slice(firstColon + 1);
  if ((firstColon !== -1 && !labelIssuer) || account.includes(':')) {
    throw new Error('This authenticator link has an invalid account label.');
  }

  const parameters = new Map<string, string>();
  for (const pair of parts[2].split('&')) {
    const separator = pair.indexOf('=');
    const name = decodeUriComponent(separator < 0 ? pair : pair.slice(0, separator), true).toLowerCase();
    if (!knownParameters.has(name)) continue;
    if (parameters.has(name)) throw new Error('This authenticator link repeats a security setting.');
    parameters.set(name, decodeUriComponent(separator < 0 ? '' : pair.slice(separator + 1), true));
  }
  if (parameters.has('counter')) throw new Error('TOTP links cannot specify an HOTP counter.');
  const queryIssuer = parameters.get('issuer')?.trim();
  if (parameters.has('issuer') && (!queryIssuer || queryIssuer.includes(':'))) {
    throw new Error('This authenticator link has an invalid issuer.');
  }
  if (labelIssuer && queryIssuer && labelIssuer !== queryIssuer) {
    throw new Error('The issuer in the label differs from the issuer in the settings.');
  }

  return validateTotp({
    issuer: queryIssuer ?? labelIssuer,
    account,
    secret: parameters.get('secret') ?? '',
    algorithm: parameters.get('algorithm'),
    digits: parameters.get('digits'),
    period: parameters.get('period'),
  });
}

export function parseEnrollmentTotpUri(input: string): TotpParameters {
  const entry = parseTotpUri(input);
  if (entry.digits !== DEFAULT_TOTP.digits || entry.period !== DEFAULT_TOTP.period) {
    throw new Error('Keynivo requires 6 digits and a 30-second period when adding an authenticator. This QR code uses different settings.');
  }
  return entry;
}

export function totpWindowAt(period: number, timestamp: number) {
  const duration = period * 1000;
  const start = Math.floor(timestamp / duration) * duration;
  const end = start + duration;
  const remainingMs = end - timestamp;
  return { start, end, secondsRemaining: Math.ceil(remainingMs / 1000), fractionRemaining: remainingMs / duration };
}

export function nextTotpTickDelay(timestamp: number) {
  const interval = 250;
  return (Math.floor(timestamp / interval) + 1) * interval - timestamp;
}

export function totpAt(entry: TotpParameters, timestamp = Date.now()) {
  const { secondsRemaining, fractionRemaining } = totpWindowAt(entry.period, timestamp);
  const code = TOTP.generate({
    secret: Secret.fromBase32(entry.secret),
    algorithm: entry.algorithm,
    digits: entry.digits,
    period: entry.period,
    timestamp,
  });
  return { code, secondsRemaining, fractionRemaining };
}

export function sameAuthenticator(left: TotpParameters, right: TotpParameters) {
  return left.secret === right.secret && left.algorithm === right.algorithm &&
    left.period === right.period && left.digits === right.digits;
}
