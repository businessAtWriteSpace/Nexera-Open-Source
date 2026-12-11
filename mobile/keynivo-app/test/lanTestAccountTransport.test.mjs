import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { mock, test } from 'node:test';

mock.module('expo/fetch', { namedExports: { fetch: () => assert.fail('unexpected network request') } });
mock.module('expo-crypto', { namedExports: { getRandomValues: (value) => {
  value.set(randomBytes(value.length));
  return value;
} } });

const { createLanTestAccountFetch } = await import('../src/services/lanTestAccountTransport.ts');
const relay = 'http://192.168.42.10:8085';
const account = 'http://127.0.0.1:5005/__keynivo_test/account/';
const relayKeys = generateKeyPairSync('x25519');
const publicKey = relayKeys.publicKey.export({ format: 'jwk' }).x;

function decryptRequest(message) {
  const client = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'X25519', x: message.clientKey } });
  const shared = diffieHellman({ privateKey: relayKeys.privateKey, publicKey: client });
  const nonce = Buffer.from(message.nonce, 'base64url');
  const keys = Buffer.from(hkdfSync('sha256', shared, nonce, 'Keynivo LAN account test v1', 64));
  const ciphertext = Buffer.from(message.ciphertext, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', keys.subarray(0, 32), nonce);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const request = JSON.parse(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]));
  function reply(value, responseKey = keys.subarray(32)) {
    const cipher = createCipheriv('aes-256-gcm', responseKey, nonce);
    const sealed = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
    return Response.json({ ciphertext: sealed.toString('base64url') });
  }
  return { request, reply, reflectedKey: keys.subarray(0, 32) };
}

test('LAN client encrypts Test signup and deletion requests and authenticates the server response', async () => {
  const signal = new AbortController().signal;
  const signup = { email: 'lan@example.invalid', password: 'synthetic-test-password', displayName: 'Test' };
  const bearer = 'Bearer synthetic-test-session';
  const deletion = { challenge: 'synthetic-challenge', code: '012345' };
  const requests = [];
  const client = createLanTestAccountFetch(relay, publicKey, async (url, init) => {
    assert.equal(url, `${relay}/__keynivo_test/lan-account`);
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.signal, signal);
    assert.equal(new Headers(init.headers).has('Authorization'), false);
    assert.equal(init.body.includes(signup.password), false);
    assert.equal(init.body.includes(bearer), false);
    const envelope = JSON.parse(init.body);
    const { request, reply } = decryptRequest(envelope);
    assert.ok(Math.abs(Date.now() - request.sentAt) < 5_000);
    requests.push(request);
    if (request.operation === 'capabilities') return reply({ status: 200, body: { available: true } });
    return request.operation === 'signup'
      ? reply({ status: 202, body: { verificationRequired: true } })
      : reply({ status: 204, body: null });
  });

  const capabilities = await client(`${account}capabilities`, { method: 'GET', signal });
  assert.equal(capabilities.headers.get('X-Keynivo-Local-Test'), '1');
  assert.deepEqual(await capabilities.json(), { available: true });
  const registered = await client(`${account}signup`, { method: 'POST', body: JSON.stringify(signup), signal });
  assert.equal(registered.status, 202);
  const deleted = await client(`${account}delete-account/confirm`, {
    method: 'POST', body: JSON.stringify(deletion), headers: { Authorization: bearer }, signal,
  });
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.json(), null);
  assert.deepEqual(requests.map(({ sentAt, ...request }) => request), [
    { operation: 'capabilities', method: 'GET' },
    { operation: 'signup', method: 'POST', body: signup },
    { operation: 'delete-account/confirm', method: 'POST', authorization: bearer, body: deletion },
  ]);
});

test('LAN client rejects untrusted origins, unsupported routes, and responses using the request key', async () => {
  for (const origin of ['https://192.168.42.10:5005', 'http://127.0.0.1:5005', 'http://192.168.42.10', `${relay}/extra`]) {
    assert.throws(() => createLanTestAccountFetch(origin, publicKey), /configuration/);
  }
  const client = createLanTestAccountFetch(relay, publicKey, async (_url, init) => {
    const { reply, reflectedKey } = decryptRequest(JSON.parse(init.body));
    return reply({ status: 200, body: { available: true } }, reflectedKey);
  });
  await assert.rejects(client(`${account}vault`, { method: 'GET' }), /Unsupported/);
  await assert.rejects(client(`${account}providers/google/start`, { method: 'POST' }), /Unsupported/);
  await assert.rejects(client(`${account}capabilities`, { method: 'GET' }), /tag|authentic/i);
});
