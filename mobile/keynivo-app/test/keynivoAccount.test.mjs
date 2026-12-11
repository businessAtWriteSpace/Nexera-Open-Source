import assert from 'node:assert/strict';
import { createHash, randomFillSync } from 'node:crypto';
import { beforeEach, mock, test } from 'node:test';

const store = new Map();
const accountStoreKey = 'keynivo-account-credential-v1';
const testStoreKey = `${accountStoreKey}-usb-test`;
const pendingDeletionKey = 'keynivo-pending-account-deletion-v1';
const expoConstants = { executionEnvironment: 'bare' };
const origin = 'https://keynivo.example.invalid';
const platform = 'android';
const signal = new AbortController().signal;
const methods = { emailPassword: true, google: false, apple: false };
const user = {
  id: `keynivo_user_${'a'.repeat(32)}`,
  email: 'user@example.invalid',
  displayName: 'Test user',
  emailVerified: true,
  signInMethods: methods,
};
const credential = { accessToken: `${'s'.repeat(42)}A`, expiresAt: '2099-01-01T00:00:00.000Z' };
const verificationChallenge = `${'v'.repeat(42)}A`;

function assertAccountNamespace(key, options) {
  if (key === pendingDeletionKey) {
    assert.equal(options.keychainService, 'keynivo-local-deletion');
    assert.equal(options.keychainAccessible, 6);
    return;
  }
  assert.ok(key === accountStoreKey || key === testStoreKey);
  assert.equal(options.keychainService, key === testStoreKey ? 'keynivo-account-usb-test' : 'keynivo-account');
  assert.equal(options.keychainAccessible, 5);
}

mock.module('expo/fetch', { namedExports: { fetch: () => assert.fail('unexpected network request') } });
mock.module('expo', { namedExports: { isRunningInExpoGo: () => false, getExpoGoProjectConfig: () => null } });
mock.module('expo-constants', { defaultExport: expoConstants, namedExports: { ExecutionEnvironment: { StoreClient: 'storeClient' } } });
mock.module('expo-crypto', { namedExports: { getRandomValues: randomFillSync } });
mock.module('react-native', { namedExports: { Platform: { OS: 'android' } } });
mock.module('expo-secure-store', { namedExports: {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 5,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 6,
  getItemAsync: async (key, options) => {
    assertAccountNamespace(key, options);
    return store.get(key) ?? null;
  },
  setItemAsync: async (key, value, options) => {
    assertAccountNamespace(key, options);
    store.set(key, value);
  },
  deleteItemAsync: async (key, options) => {
    assertAccountNamespace(key, options);
    store.delete(key);
  },
} });

const {
  createKeynivoAccountClient, pendingEmailVerification, readAccountCredential, rememberAccountIdentity,
  saveAccountCredential, removeAccountCredential, signupAttemptFor, socialProof,
} = await import('../src/services/keynivoAccount.ts');
const { prepareAccountDeletion, checkAccountDeletion } = await import('../src/services/accountDeletionReceipt.ts');

beforeEach(() => store.clear());

test('watch enrollment sends either phone session to its enrollment route and accepts only a scoped grant', async () => {
  const enrollmentId = '12345678-1234-4234-8234-123456789012';
  const scopedToken = `kw1.${'w'.repeat(42)}A`;
  let accessToken = scopedToken;
  let requests = 0;
  const fetcher = async (url, options) => {
    requests += 1;
    assert.equal(url, `${origin}/public/api/v1/keynivo/account/watch/enrollments/${enrollmentId}`);
    assert.equal(options.method, 'PUT');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${credential.accessToken}`);
    return Response.json({ accessToken });
  };
  const client = createKeynivoAccountClient(origin, 'ios', fetcher);
  const android = createKeynivoAccountClient(origin, 'android', fetcher);

  assert.equal(await client.enrollWatch(credential, enrollmentId, signal), scopedToken);
  assert.equal(await android.enrollWatch(credential, enrollmentId, signal), scopedToken);
  await assert.rejects(client.enrollWatch(credential, '../vault', signal), { code: 'invalid_request' });
  const usb = createKeynivoAccountClient('http://127.0.0.1:5005', 'android', fetcher, { usbTest: true });
  await assert.rejects(usb.enrollWatch(credential, enrollmentId, signal), { code: 'invalid_request' });
  accessToken = credential.accessToken;
  await assert.rejects(client.enrollWatch(credential, enrollmentId, signal), { code: 'invalid_response' });
  assert.equal(requests, 3);
});

test('clearing an Expo Go Test account preserves the ordinary account credential', async () => {
  const originalDev = Object.getOwnPropertyDescriptor(globalThis, '__DEV__');
  globalThis.__DEV__ = true;
  expoConstants.executionEnvironment = 'storeClient';
  expoConstants.expoConfig = { extra: { expoGoTestAccounts: true } };
  try {
    const testAccount = await import('../src/services/keynivoAccount.ts?expo-go-test');
    const testOrigin = 'http://127.0.0.1:5005';
    await saveAccountCredential(origin, credential);
    await testAccount.saveAccountCredential(testOrigin, credential);
    assert.deepEqual(await testAccount.readAccountCredential(testOrigin), credential);
    await testAccount.removeAccountCredential();
    assert.equal(store.has(testStoreKey), false);
    assert.deepEqual(await readAccountCredential(origin), credential);
  } finally {
    expoConstants.executionEnvironment = 'bare';
    delete expoConstants.expoConfig;
    if (originalDev) Object.defineProperty(globalThis, '__DEV__', originalDev);
    else delete globalThis.__DEV__;
  }
});

test('Keynivo account requests stay on the configured origin and only attach the account bearer on authenticated routes', async () => {
  const requests = [];
  const replies = [
    [200, { available: true, methods }],
    [202, { verificationRequired: true, verificationChallenge }],
    [200, { user, ...credential, ignored: 'never persisted' }],
    [200, { user, ...credential }],
    [200, { user }],
    [204, null],
  ];
  const client = createKeynivoAccountClient(origin, platform, async (url, options) => {
    requests.push({ url, ...options });
    const [status, body] = replies.shift();
    return new Response(body && JSON.stringify(body), { status });
  });

  const signup = { email: user.email, password: 'a sample password', displayName: user.displayName };
  assert.deepEqual(await client.capabilities(signal), { available: true, methods });
  assert.equal(await client.signup(signup, signal), verificationChallenge);
  assert.deepEqual(await client.verifyEmail(user.email, '012345', verificationChallenge, signal), { user, ...credential });
  assert.deepEqual(await client.login(user.email, signup.password, signal), { user, ...credential });
  assert.deepEqual(await client.profile(credential, signal), user);
  await client.logout(credential, signal);

  assert.deepEqual(requests.map(({ url, method }) => [new URL(url).pathname, method]), [
    ['/public/api/v1/keynivo/account/capabilities', 'GET'],
    ['/public/api/v1/keynivo/account/signup', 'POST'],
    ['/public/api/v1/keynivo/account/verify-email', 'POST'],
    ['/public/api/v1/keynivo/account/login', 'POST'],
    ['/public/api/v1/keynivo/account/me', 'GET'],
    ['/public/api/v1/keynivo/account/logout', 'POST'],
  ]);
  for (const [index, request] of requests.entries()) {
    assert.equal(new URL(request.url).origin, origin);
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.headers['Cache-Control'], 'no-store');
    assert.equal(request.headers['X-Keynivo-App-Version'], platform.appVersion);
    assert.equal(request.headers['X-Keynivo-App-Platform'], platform.platform);
    assert.equal(request.headers.Authorization, index < 4 ? undefined : `Bearer ${credential.accessToken}`);
  }
  assert.deepEqual(JSON.parse(requests[1].body), signup);
  assert.deepEqual(JSON.parse(requests[2].body), { email: user.email, code: '012345', verificationChallenge });
  assert.deepEqual(JSON.parse(requests[3].body), { email: user.email, password: signup.password });
  assert.equal(requests[4].body, undefined);
  assert.equal(requests[5].body, undefined);
});

test('rejects untrusted origins, incomplete capabilities, and non-Keynivo identities', async () => {
  for (const url of ['http://keynivo.example.invalid', `${origin}/public`, `${origin}?q=1`, `${origin}#link`, 'https://other:key@keynivo.example.invalid']) {
    assert.throws(() => createKeynivoAccountClient(url, platform), { code: 'invalid_origin' });
  }
  const malformed = createKeynivoAccountClient(origin, platform, async () => new Response(JSON.stringify({ available: true })));
  await assert.rejects(malformed.capabilities(signal), { code: 'invalid_response' });

  const wrongUser = createKeynivoAccountClient(origin, platform, async () => new Response(JSON.stringify({
    ...credential, user: { ...user, id: 'tenant_user_1' },
  })));
  await assert.rejects(wrongUser.login(user.email, 'a sample password', signal), { code: 'invalid_response' });

  const throttled = createKeynivoAccountClient(origin, platform, async () => new Response(JSON.stringify({
    error: 'rate_limited', message: 'Sensitive response details',
  }), { status: 429 }));
  await assert.rejects(throttled.login(user.email, 'a sample password', signal), {
    code: 'rate_limited', status: 429, message: 'The Keynivo account request could not be completed.',
  });
});

test('closed account screens cancel requests before reading a returned credential', async () => {
  const lifetime = new AbortController();
  const client = createKeynivoAccountClient(origin, platform, async (_url, options) => {
    lifetime.abort();
    assert.equal(options.signal.aborted, true);
    return new Response(JSON.stringify({ ...credential, user }));
  });
  await assert.rejects(client.login(user.email, 'a sample password', lifetime.signal), { code: 'request_canceled' });
});

test('social signup and login send a one-use proof through the Keynivo account API', async () => {
  const shared = [];
  const proof = socialProof(new Uint8Array(32).fill(7));
  assert.equal(proof.verifier, Buffer.alloc(32, 7).toString('base64url'));
  assert.equal(proof.codeChallenge, createHash('sha256').update(proof.verifier).digest('hex'));
  const flowId = Buffer.alloc(32, 5).toString('base64url');
  const authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=' + flowId;
  const replies = [[200, { authorizationUrl, flowId }], [202, { pending: true }], [200, { user, ...credential }]];
  const client = createKeynivoAccountClient(origin, platform, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    shared.push([url, JSON.parse(options.body)]);
    const [status, data] = replies.shift();
    return new Response(JSON.stringify(data), { status });
  });
  assert.deepEqual(await client.startSocial('google', 'signup', proof.codeChallenge, signal), { authorizationUrl, flowId });
  assert.equal(await client.completeSocial('google', flowId, proof.verifier, signal), null);
  assert.deepEqual(await client.completeSocial('google', flowId, proof.verifier, signal), { user, ...credential });
  assert.deepEqual(shared, [
    [origin + '/public/api/v1/keynivo/account/social/google/start', { mode: 'signup', codeChallenge: proof.codeChallenge }],
    [origin + '/public/api/v1/keynivo/account/social/google/complete', { flowId, verifier: proof.verifier }],
    [origin + '/public/api/v1/keynivo/account/social/google/complete', { flowId, verifier: proof.verifier }],
  ]);
});

test('social sign-in accepts only the requested provider’s authorization endpoint', async () => {
  for (const url of [
    'http://appleid.apple.com/auth/authorize?state=present',
    'https://appleid.apple.com.example.invalid/auth/authorize?state=present',
    'https://appleid.apple.com/auth/authorize#state=present',
    'https://accounts.google.com/o/oauth2/v2/auth?state=present',
  ]) {
    const client = createKeynivoAccountClient(origin, platform, async () => new Response(JSON.stringify({
      flowId: verificationChallenge, authorizationUrl: url,
    })));
    await assert.rejects(client.startSocial('apple', 'login', 'a'.repeat(64), signal), { code: 'invalid_response' });
  }
});

test('account deletion sends explicit confirmation with the current account bearer and no email code', async () => {
  const seen = [];
  const replies = [
    [200, { available: true, methods, accountDeletion: true, directAccountDeletion: true, deletionStatus: true }],
    [204, null],
    [200, { deleted: true }],
  ];
  const client = createKeynivoAccountClient(origin, platform, async (url, options) => {
    seen.push({ path: new URL(url).pathname, method: options.method, body: options.body,
      bearer: options.headers.Authorization, credentials: options.credentials });
    const [status, payload] = replies.shift();
    return new Response(payload && JSON.stringify(payload), { status });
  });

  assert.deepEqual(await client.capabilities(signal), {
    available: true, methods, accountDeletion: true, directAccountDeletion: true, deletionStatus: true,
  });
  const active = { ...credential, userId: user.id };
  const challenge = verificationChallenge;
  await assert.rejects(client.deleteAccount(active, user.id, 'short', signal), { code: 'invalid_request' });
  await assert.rejects(client.deleteAccount(active, `keynivo_user_${'b'.repeat(32)}`, challenge, signal), { code: 'invalid_request' });
  await client.deleteAccount(active, user.id, challenge, signal);
  assert.equal(await client.accountDeletionStatus(active, challenge, signal), true);

  assert.deepEqual(seen.slice(1), [
    { path: '/public/api/v1/keynivo/account/delete-account/direct', method: 'POST',
      body: JSON.stringify({ userId: user.id, challenge, confirmed: true }), bearer: `Bearer ${credential.accessToken}`, credentials: 'omit' },
    { path: '/public/api/v1/keynivo/account/delete-account/status', method: 'POST',
      body: JSON.stringify({ challenge }), bearer: `Bearer ${credential.accessToken}`, credentials: 'omit' },
  ]);
  assert.equal(seen.length, 3);
});

test('deletion retries keep the receipt challenge for the same vault and require server confirmation', async () => {
  const vaultId = 'current-vault';
  const challenge = await prepareAccountDeletion(origin, vaultId);
  assert.match(challenge, /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
  assert.equal(await prepareAccountDeletion(origin, vaultId), challenge);
  await saveAccountCredential(origin, credential);

  let deleted = false;
  const client = { origin, accountDeletionStatus: async (saved, pending) => {
    assert.deepEqual(saved, credential);
    assert.equal(pending, challenge);
    return deleted;
  } };
  assert.equal(await checkAccountDeletion(client, 'different-vault', signal), false);
  assert.equal(await checkAccountDeletion(client, vaultId, signal), false);
  deleted = true;
  assert.equal(await checkAccountDeletion(client, vaultId, signal), true);
});

test('an email verification can reopen with its original challenge and bounded lifetime', () => {
  const startedAt = Date.now();
  const receivedAt = startedAt + 1500;
  const pending = pendingEmailVerification({
    email: user.email, displayName: user.displayName, password: 'never retained', code: '123456',
  }, verificationChallenge, startedAt, receivedAt);

  assert.deepEqual(pending, {
    email: user.email,
    displayName: user.displayName,
    challenge: verificationChallenge,
    expiresAt: startedAt + 600_000,
    resendAfter: receivedAt + 60_000,
  });
  assert.equal(store.size, 0);
});

test('signup retries reuse the attempt only for identical, unexpired submissions', () => {
  const signup = { email: user.email, displayName: user.displayName, password: 'example password' };
  const now = 1_000;
  const first = signupAttemptFor(signup, null, () => Buffer.alloc(32, 1), now);
  assert.equal(signupAttemptFor(signup, first, () => assert.fail('retry generated a new nonce'), now + 1_000), first);
  assert.equal(first.startedAt, now);
  assert.deepEqual(Object.keys(first).sort(), ['fingerprint', 'startedAt', 'verificationChallenge']);
  for (const [input, time] of [
    [{ ...signup, email: 'other@example.invalid' }, now + 1_000],
    [{ ...signup, displayName: 'Edited display name' }, now + 1_000],
    [{ ...signup, password: 'different password' }, now + 1_000],
    [signup, now + 600_000],
  ]) {
    assert.notEqual(signupAttemptFor(input, first, () => Buffer.alloc(32, 2), time).verificationChallenge, first.verificationChallenge);
  }
});

test('email and password changes use the current session while password recovery is public', async () => {
  const updatedUser = { ...user, email: 'updated@example.invalid' };
  const currentPassword = 'a valid password';
  const newPassword = 'a new valid password';
  const code = '012345';
  const calls = [];
  const replies = [
    [200, { available: true, methods, credentialManagement: true }],
    [202, { challenge: verificationChallenge }],
    [200, { user: updatedUser }],
    [204, null],
    [202, { challenge: verificationChallenge }],
    [204, null],
    [202, { challenge: 'invalid' }],
    [200, { user: { ...updatedUser, id: `keynivo_user_${'b'.repeat(32)}` } }],
  ];
  const client = createKeynivoAccountClient(origin, platform, async (url, options) => {
    calls.push({ operation: new URL(url).pathname.split('/account/')[1], ...options });
    const [status, body] = replies.shift();
    return new Response(body && JSON.stringify(body), { status });
  });
  const session = { ...credential, userId: user.id };
  assert.equal((await client.capabilities(signal)).credentialManagement, true);
  assert.equal(await client.startEmailChange(session, updatedUser.email, currentPassword, signal), verificationChallenge);
  assert.deepEqual(await client.confirmEmailChange(session, verificationChallenge, code, signal), updatedUser);
  await client.changePassword(session, currentPassword, newPassword, signal);
  const requestNonce = Buffer.alloc(32, 3).toString('base64url');
  assert.equal(await client.startPasswordReset(updatedUser.email, signal, requestNonce), verificationChallenge);
  await client.confirmPasswordReset(verificationChallenge, code, newPassword, signal);
  await assert.rejects(client.startPasswordReset(updatedUser.email, signal), { code: 'invalid_response' });
  await assert.rejects(client.confirmEmailChange(session, verificationChallenge, code, signal), { code: 'invalid_response' });

  assert.deepEqual(calls.slice(1, 6).map(({ operation, method, headers, body }) =>
    [operation, method, headers.Authorization, JSON.parse(body)]), [
    ['email-change/start', 'POST', `Bearer ${credential.accessToken}`, { email: updatedUser.email, currentPassword }],
    ['email-change/confirm', 'POST', `Bearer ${credential.accessToken}`, { challenge: verificationChallenge, code }],
    ['password/change', 'POST', `Bearer ${credential.accessToken}`, { currentPassword, newPassword }],
    ['password-reset/start', 'POST', undefined, { email: updatedUser.email, requestNonce }],
    ['password-reset/confirm', 'POST', undefined, { challenge: verificationChallenge, code, newPassword }],
  ]);
});

test('protected storage is origin-scoped and sign-out never changes saved vault keys', async () => {
  store.set('keynivo-vault-key', 'encrypted-vault-root');
  await saveAccountCredential(origin, { ...credential, user, password: 'ignored', verificationChallenge });
  assert.deepEqual(JSON.parse(store.get(accountStoreKey)), { origin, ...credential });
  assert.deepEqual(await readAccountCredential(origin), credential);
  assert.equal(await readAccountCredential('https://other.example.invalid'), null);
  assert.equal(store.has(accountStoreKey), false);
  await saveAccountCredential(origin, { ...credential, expiresAt: '2000-01-01T00:00:00.000Z' });
  assert.equal(await readAccountCredential(origin), null);
  await saveAccountCredential(origin, credential);
  await removeAccountCredential();
  assert.deepEqual([...store], [['keynivo-vault-key', 'encrypted-vault-root']]);
});

test('a completed deletion clears only its own saved credential and keeps vault data', async () => {
  const newerCredential = { ...credential, accessToken: `${'t'.repeat(42)}A` };
  store.set('keynivo-vault-key', 'encrypted-vault-root');
  await saveAccountCredential(origin, newerCredential);
  await removeAccountCredential(credential);
  assert.deepEqual(await readAccountCredential(origin), newerCredential);
  await removeAccountCredential(newerCredential);
  assert.deepEqual([...store], [['keynivo-vault-key', 'encrypted-vault-root']]);
});

test('a verified account can be added to a legacy session without reassigning another session', async () => {
  await saveAccountCredential(origin, credential);
  assert.equal(await rememberAccountIdentity(origin, credential, user.id), true);
  assert.deepEqual(await readAccountCredential(origin), { ...credential, userId: user.id });
  assert.equal(await rememberAccountIdentity(origin, credential, `keynivo_user_${'c'.repeat(32)}`), false);

  const newerCredential = { ...credential, accessToken: `${'t'.repeat(42)}A` };
  await saveAccountCredential(origin, newerCredential);
  assert.equal(await rememberAccountIdentity(origin, credential, user.id), false);
  assert.deepEqual(await readAccountCredential(origin), newerCredential);
});

test('cloud backup and provider linking require the current account credential and validate snapshots', async () => {
  const entry = { id: '1'.repeat(32), issuer: 'Demo', account: 'sample', secret: 'JBSWY3DPEHPK3PXP',
    digits: 6, period: 30, algorithm: 'SHA1' };
  const snapshot = { revision: 1, entries: [entry] };
  const proof = { flowId: verificationChallenge, verifier: Buffer.alloc(32, 4).toString('base64url'), linkProof: credential.accessToken };
  const provider = 'apple';
  const targetId = `keynivo_user_${'b'.repeat(32)}`;
  const authorizationUrl = `https://appleid.apple.com/auth/authorize?state=${proof.flowId}`;
  const replies = [
    [200, { available: true, methods, cloudBackup: true }], [200, { revision: 0, entries: [] }], [200, snapshot],
    [200, { authorizationUrl, flowId: proof.flowId, linkProof: proof.linkProof }], [202, { pending: true }],
    [200, { ...snapshot, targetId }], [200, { ...snapshot, user }], [200, { user: null }],
    [200, { revision: 0, entries: [entry] }], [200, { revision: 4, entries: [entry, entry] }],
  ];
  const requests = [];
  const client = createKeynivoAccountClient(origin, platform, async (url, init) => {
    requests.push([new URL(url).pathname.split('/account/')[1], init.method, init.headers.Authorization, init.body && JSON.parse(init.body)]);
    const [status, body] = replies.shift();
    return new Response(JSON.stringify(body), { status });
  });
  assert.equal((await client.capabilities(signal)).cloudBackup, true);
  assert.deepEqual(await client.getVault(credential, signal), { revision: 0, entries: [] });
  assert.deepEqual(await client.putVault(credential, 0, [entry], signal), snapshot);
  assert.deepEqual(await client.startProviderLink(credential, provider, 'a'.repeat(64), signal), { authorizationUrl, flowId: proof.flowId, linkProof: proof.linkProof });
  assert.equal(await client.previewProviderLink(credential, provider, proof, signal), null);
  assert.deepEqual(await client.previewProviderLink(credential, provider, proof, signal), { ...snapshot, targetId });
  const decision = { ...proof, expectedRevision: 1, targetRevision: 1, targetId, choice: 'merge', entries: [entry] };
  assert.deepEqual(await client.linkProvider(credential, provider, decision, signal), { ...snapshot, user });
  assert.equal(await client.unlinkProvider(credential, provider, true, signal), null);
  await assert.rejects(client.getVault(credential, signal), { code: 'invalid_response' });
  await assert.rejects(client.getVault(credential, signal), { code: 'invalid_response' });
  assert.deepEqual(requests.slice(1, 8).map(([route, method]) => [route, method]), [
    ['vault', 'GET'], ['vault', 'PUT'], ['providers/apple/start', 'POST'], ['providers/apple/preview', 'POST'],
    ['providers/apple/preview', 'POST'], ['providers/apple/link', 'POST'], ['providers/apple/unlink', 'POST'],
  ]);
  assert.ok(requests.slice(1).every(([, , token]) => token === `Bearer ${credential.accessToken}`));
  assert.deepEqual(requests[2][3], { expectedRevision: 0, entries: [entry] });
  assert.deepEqual(requests[6][3], decision);
});

test('cloud reorder sends the revision and ordered IDs as an authenticated POST', async () => {
  const orderedIds = ['b'.repeat(32), 'a'.repeat(32)];
  const entries = orderedIds.map((id) => ({ id, issuer: 'Example', account: 'Test', secret: 'JBSWY3DPEHPK3PXP',
    digits: 6, period: 30, algorithm: 'SHA1' }));
  const snapshot = { revision: 2, entries };
  const client = createKeynivoAccountClient(origin, platform, async (url, init) => {
    assert.match(url, /\/account\/vault\/reorder$/);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, `Bearer ${credential.accessToken}`);
    assert.deepEqual(JSON.parse(init.body), { expectedRevision: 1, orderedIds });
    return new Response(JSON.stringify(snapshot), { status: 200 });
  });
  assert.deepEqual(await client.reorderVault(credential, 1, orderedIds, signal), snapshot);
});

test('USB account preview accepts only the Android loopback Test API and verifies it before credentials', async () => {
  const loopback = 'http://127.0.0.1:5005';
  assert.throws(() => createKeynivoAccountClient(loopback, platform), { code: 'invalid_origin' });
  for (const url of ['http://127.0.0.1:5006', 'http://localhost:5005', 'http://192.168.1.4:5005', origin]) {
    assert.throws(() => createKeynivoAccountClient(url, platform, undefined, { usbTest: true }), { code: 'invalid_origin' });
  }
  assert.throws(() => createKeynivoAccountClient(loopback, 'ios', undefined, { usbTest: true }),
    { code: 'invalid_origin' });

  let attested = false;
  const calls = [];
  const client = createKeynivoAccountClient(loopback, platform, async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, authorization: init.headers.Authorization });
    if (url.endsWith('/capabilities')) {
      return new Response(JSON.stringify({ available: true, methods }), {
        headers: attested ? { 'X-Keynivo-Local-Test': '1' } : undefined,
      });
    }
    return new Response(JSON.stringify({ user, ...credential }));
  }, { usbTest: true });
  const email = 'local@example.invalid';
  const password = 'a synthetic test password';
  await assert.rejects(client.login(email, password, signal), { code: 'test_server_unavailable' });
  const capabilities = { url: `${loopback}/__keynivo_test/account/capabilities`, method: 'GET', body: undefined, authorization: undefined };
  assert.deepEqual(calls, [capabilities]);

  attested = true;
  assert.deepEqual(await client.login(email, password, signal), { user, ...credential });
  assert.deepEqual(calls.slice(1), [capabilities, {
    url: `${loopback}/__keynivo_test/account/login`, method: 'POST', body: JSON.stringify({ email, password }), authorization: undefined,
  }]);

  attested = false;
  await assert.rejects(client.profile(credential, signal), { code: 'test_server_unavailable' });
  assert.deepEqual(calls.at(-1), capabilities);
});
