import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';
import { getRandomValues } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import { isLanTestOrigin } from './lanTestOrigin.ts';

const virtualPrefix = 'http://127.0.0.1:5005/__keynivo_test/account/';
const relayPath = '/__keynivo_test/lan-account';
const operationMethods = new Map([
  ['capabilities', 'GET'],
  ['me', 'GET'],
  ['signup', 'POST'],
  ['verify-email', 'POST'],
  ['login', 'POST'],
  ['logout', 'POST'],
  ['email-change/start', 'POST'],
  ['email-change/confirm', 'POST'],
  ['password/change', 'POST'],
  ['password-reset/start', 'POST'],
  ['password-reset/confirm', 'POST'],
  ['delete-account/start', 'POST'],
  ['delete-account/confirm', 'POST'],
  ['delete-account/direct', 'POST'],
  ['delete-account/status', 'POST'],
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const info = encoder.encode('Keynivo LAN account test v1');

type RequestInit = NonNullable<Parameters<typeof fetch>[1]>;
type RelayFetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'status' | 'text'>>;

function parseRecord(text: string): Record<string, unknown> {
  const value = JSON.parse(text);
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new Error('Invalid Keynivo Test relay message.');
  }
  return value;
}

export function createLanTestAccountFetch(origin: string, serverPublicKey: string, requestFetch: RelayFetch = fetch) {
  if (!isLanTestOrigin(origin) || !new URL(origin).port ||
      !/^[A-Za-z0-9_-]{43}$/.test(serverPublicKey)) {
    throw new Error('Invalid Keynivo Test relay configuration.');
  }
  const serverKey = base64urlnopad.decode(serverPublicKey);
  if (serverKey.length !== 32 || base64urlnopad.encode(serverKey) !== serverPublicKey) {
    throw new Error('Invalid Keynivo Test relay key.');
  }

  return async (url: string, init: RequestInit) => {
    const operation = url.startsWith(virtualPrefix) ? url.slice(virtualPrefix.length) : '';
    const method = operationMethods.get(operation);
    if (!method || init.method !== method || (init.body != null && typeof init.body !== 'string')) {
      throw new Error('Unsupported Keynivo Test account request.');
    }
    if (init.signal?.aborted) throw new Error('The Keynivo Test account request was canceled.');
    const headers = new Headers(init.headers);
    const authorization = headers.get('Authorization');
    const body = typeof init.body === 'string' ? parseRecord(init.body) : undefined;
    const ephemeralKey = getRandomValues(new Uint8Array(32));
    let shared: Uint8Array | undefined;
    let keys: Uint8Array | undefined;
    let requestBytes: Uint8Array | undefined;
    let responseBytes: Uint8Array | undefined;
    try {
      const nonce = getRandomValues(new Uint8Array(12));
      const clientKey = x25519.getPublicKey(ephemeralKey);
      shared = x25519.getSharedSecret(ephemeralKey, serverKey);
      keys = hkdf(sha256, shared, nonce, info, 64);
      ephemeralKey.fill(0);
      shared.fill(0);
      requestBytes = encoder.encode(JSON.stringify({
        sentAt: Date.now(), method, operation,
        ...(authorization && { authorization }),
        ...(body && { body }),
      }));
      const ciphertext = gcm(keys.subarray(0, 32), nonce).encrypt(requestBytes);
      requestBytes.fill(0);
      const response = await requestFetch(`${origin}${relayPath}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          clientKey: base64urlnopad.encode(clientKey),
          nonce: base64urlnopad.encode(nonce),
          ciphertext: base64urlnopad.encode(ciphertext),
        }),
        credentials: 'omit',
        redirect: 'error',
        signal: init.signal,
      });
      if (response.status !== 200) throw new Error('The Keynivo Test relay did not accept the request.');
      const wrapped = await response.text();
      if (wrapped.length > 65_536 || init.signal?.aborted) throw new Error('Invalid Keynivo Test relay response.');
      const envelope = parseRecord(wrapped);
      if (typeof envelope.ciphertext !== 'string') throw new Error('Invalid Keynivo Test relay response.');
      responseBytes = gcm(keys.subarray(32), nonce).decrypt(base64urlnopad.decode(envelope.ciphertext));
      const result = parseRecord(decoder.decode(responseBytes));
      if (typeof result.status !== 'number' || !Number.isInteger(result.status) || result.status < 200 ||
          result.status > 599 || !Object.hasOwn(result, 'body')) {
        throw new Error('Invalid Keynivo Test account response.');
      }
      const responseHeaders = new Headers();
      if (operation === 'capabilities') responseHeaders.set('X-Keynivo-Local-Test', '1');
      return { status: result.status, headers: responseHeaders, json: async () => result.body };
    } finally {
      requestBytes?.fill(0);
      responseBytes?.fill(0);
      keys?.fill(0);
      shared?.fill(0);
      ephemeralKey.fill(0);
    }
  };
}
