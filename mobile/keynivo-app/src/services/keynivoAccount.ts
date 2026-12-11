import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { base64urlnopad } from '@scure/base';
import { fetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { usbTestStorageName } from './usbTestMode.ts';
import { parseVaultEntries, type VaultEntry } from '../vault/format.ts';

export type SignInMethods = { emailPassword: boolean; google: boolean; apple: boolean };
export type SocialProvider = 'google' | 'apple';
export type AccountEntry = 'login' | 'signup' | 'manage';

export type KeynivoAccount = {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  signInMethods: SignInMethods;
};

export type AccountCredential = { accessToken: string; expiresAt: string; userId?: string };
type AccountSession = AccountCredential & { user: KeynivoAccount };
type SignupInput = { email: string; password: string; displayName: string; verificationChallenge?: string };
type AccountFetch = (url: string, init: NonNullable<Parameters<typeof fetch>[1]>) => Promise<
  Pick<Response, 'status' | 'json'> & { headers?: Pick<Headers, 'get'> }
>;
type SocialOperation = `social/${SocialProvider}/${'start' | 'complete'}`;
type DeletionOperation = `delete-account/${'direct' | 'status'}`;
type ProviderOperation = `providers/${SocialProvider}/${'start' | 'preview' | 'link' | 'unlink'}`;
type CredentialOperation = `email-change/${'start' | 'confirm'}` | 'password/change' | `password-reset/${'start' | 'confirm'}`;
type WatchEnrollmentOperation = `watch/enrollments/${string}`;

export type CloudSnapshot = { revision: number; entries: VaultEntry[] };
export type ProviderLink = { flowId: string; verifier: string; linkProof: string };

function snapshotFrom(value: unknown): CloudSnapshot {
  const input = record(value);
  const revision = input?.revision;
  try {
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error();
    const entries = parseVaultEntries(input?.entries);
    if (revision === 0 && entries.length) throw new Error();
    return { revision, entries };
  } catch {
    throw new AccountApiError('invalid_response', 0);
  }
}

export type PendingEmailVerification = {
  email: string;
  displayName: string;
  challenge: string;
  expiresAt: number;
  resendAfter: number;
};

export type SignupAttempt = { verificationChallenge: string; fingerprint: string; startedAt: number };
const emailVerificationLifetime = 10 * 60_000;
const accountPath = '/public/api/v1/keynivo/account';
const usbTestOrigin = 'http://127.0.0.1:5005';
const usbTestPath = '/__keynivo_test/account';
const credentialName = usbTestStorageName('keynivo-account-credential-v1');
const credentialOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-account'),
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export function pendingEmailVerification(
  { email, displayName }: Pick<SignupInput, 'email' | 'displayName'>,
  challenge: string,
  startedAt: number,
  receivedAt = Date.now(),
): PendingEmailVerification {
  return { email, displayName, challenge, expiresAt: startedAt + emailVerificationLifetime, resendAfter: receivedAt + 60_000 };
}

export function signupAttemptFor(
  { email, password, displayName }: SignupInput,
  previous: SignupAttempt | null,
  random: () => Uint8Array,
  now = Date.now(),
): SignupAttempt {
  const fingerprint = (nonce: string) =>
    bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([nonce, email, password, displayName]))));
  if (previous && now < previous.startedAt + emailVerificationLifetime &&
      previous.fingerprint === fingerprint(previous.verificationChallenge)) return previous;
  const verificationChallenge = base64urlnopad.encode(random());
  if (!isOpaqueToken(verificationChallenge)) throw new AccountApiError('invalid_signup_request', 0);
  return { verificationChallenge, fingerprint: fingerprint(verificationChallenge), startedAt: now };
}

export class AccountApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super('The Keynivo account request could not be completed.');
    this.code = code;
    this.status = status;
  }
}

const providerAuthorizationEndpoints: Record<SocialProvider, string> = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  apple: 'https://appleid.apple.com/auth/authorize',
};

export function socialProof(randomBytes: Uint8Array) {
  if (randomBytes.length !== 32) throw new AccountApiError('invalid_social_request', 0);
  const verifier = base64urlnopad.encode(randomBytes);
  return { verifier, codeChallenge: bytesToHex(sha256(new TextEncoder().encode(verifier))) };
}

function socialStartFrom(value: unknown, provider: SocialProvider) {
  const payload = record(value);
  if (typeof payload?.authorizationUrl !== 'string' || !isOpaqueToken(payload.flowId)) {
    throw new AccountApiError('invalid_response', 0);
  }
  let url: URL;
  try {
    url = new URL(payload.authorizationUrl);
  } catch {
    throw new AccountApiError('invalid_response', 0);
  }
  const states = url.searchParams.getAll('state');
  if (url.origin + url.pathname !== providerAuthorizationEndpoints[provider] || url.username || url.password ||
      url.hash || states.length !== 1 || states[0] !== payload.flowId) throw new AccountApiError('invalid_response', 0);
  return { authorizationUrl: url.href, flowId: payload.flowId };
}

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function methodsFrom(value: unknown): SignInMethods | null {
  const input = record(value);
  if (!input) return null;
  const { emailPassword, google, apple } = input;
  return typeof emailPassword === 'boolean' && typeof google === 'boolean' && typeof apple === 'boolean'
    ? { emailPassword, google, apple }
    : null;
}

function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && /^keynivo_user_[a-f0-9]{32}$/.test(value);
}

function accountFrom(value: unknown): KeynivoAccount {
  const input = record(value);
  const signInMethods = methodsFrom(input?.signInMethods);
  if (!input || !isAccountId(input.id) ||
      typeof input.email !== 'string' || !input.email ||
      typeof input.displayName !== 'string' || typeof input.emailVerified !== 'boolean' || !signInMethods) {
    throw new AccountApiError('invalid_response', 0);
  }
  return { id: input.id, email: input.email, displayName: input.displayName, emailVerified: input.emailVerified, signInMethods };
}

function isOpaqueToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}

function challengeFrom(value: unknown): string {
  const challenge = record(value)?.challenge;
  if (!isOpaqueToken(challenge)) throw new AccountApiError('invalid_response', 0);
  return challenge;
}

function credentialFrom(value: unknown): AccountCredential | null {
  const input = record(value);
  if (!input || !isOpaqueToken(input.accessToken) || typeof input.expiresAt !== 'string' ||
      !(Date.parse(input.expiresAt) > Date.now())) return null;
  return { accessToken: input.accessToken, expiresAt: input.expiresAt, ...(isAccountId(input.userId) && { userId: input.userId }) };
}

function sessionFrom(value: unknown): AccountSession {
  const credential = credentialFrom(value);
  if (!credential) throw new AccountApiError('invalid_response', 0);
  return { ...credential, user: accountFrom(record(value)?.user) };
}

export function createKeynivoAccountClient(
  baseUrl: string,
  platform: 'android' | 'ios',
  fetcher: AccountFetch = fetch,
  { usbTest = false }: { usbTest?: boolean } = {},
) {
  const url = new URL(baseUrl);
  const allowedOrigin = usbTest ? platform === 'android' && url.origin === usbTestOrigin : url.protocol === 'https:';
  if (!url.hostname || !allowedOrigin || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (baseUrl !== url.origin && baseUrl !== `${url.origin}/`)) {
    throw new AccountApiError('invalid_origin', 0);
  }

  const origin = url.origin;
  const path = usbTest ? usbTestPath : accountPath;

  async function request(
    operation: 'capabilities' | 'signup' | 'verify-email' | 'login' | 'me' | 'logout' | 'vault' | 'vault/reorder' |
      SocialOperation | DeletionOperation | ProviderOperation | CredentialOperation | WatchEnrollmentOperation,
    status: number | readonly number[],
    signal: AbortSignal,
    { body, credential }: { body?: object; credential?: AccountCredential } = {},
  ): Promise<unknown> {
    if (signal.aborted) throw new AccountApiError('request_canceled', 0);
    if (usbTest && operation !== 'capabilities') {
      // Recheck the local listener before sending passwords, sessions, or vault data.
      await request('capabilities', 200, signal);
      if (signal.aborted) throw new AccountApiError('request_canceled', 0);
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const waitsForEmail = operation === 'signup' || operation === 'email-change/start' || operation === 'password-reset/start';
    const timer = setTimeout(cancel, waitsForEmail ? 25_000 : 10_000);

    try {
      const update = (operation === 'vault' && body) || operation.startsWith('watch/enrollments/');
      const read = operation === 'capabilities' || operation === 'me' || operation === 'vault';
      const response = await fetcher(`${origin}${path}/${operation}`, {
        method: update ? 'PUT' : read ? 'GET' : 'POST',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          ...(body && { 'Content-Type': 'application/json' }),
          ...(credential && { Authorization: `Bearer ${credential.accessToken}` }),
        },
        body: body && JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (usbTest && operation === 'capabilities' && response.headers?.get('X-Keynivo-Local-Test') !== '1') {
        throw new AccountApiError('test_server_unavailable', 503);
      }
      const payload = response.status === 204 ? null : await response.json().catch(() => null);
      if (controller.signal.aborted) throw new AccountApiError('request_canceled', 0);
      const accepted = typeof status === 'number' ? response.status === status : status.includes(response.status);
      if (!accepted) {
        const code = record(payload)?.error;
        throw new AccountApiError(typeof code === 'string' ? code : 'invalid_response', response.status);
      }
      return payload;
    } catch (error) {
      if (usbTest && operation === 'capabilities' && !(error instanceof AccountApiError) && !signal.aborted) {
        throw new AccountApiError('test_server_unavailable', 503);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  return {
    origin,
    async capabilities(signal: AbortSignal) {
      const input = record(await request('capabilities', 200, signal));
      const methods = methodsFrom(input?.methods);
      if (!input || typeof input.available !== 'boolean' || !methods) {
        throw new AccountApiError('invalid_response', 0);
      }
      return { available: input.available, methods, ...(input.accountDeletion === true && { accountDeletion: true }),
        ...(input.credentialManagement === true && { credentialManagement: true }),
        ...(input.directAccountDeletion === true && { directAccountDeletion: true }),
        ...(input.deletionStatus === true && { deletionStatus: true }),
        ...(input.cloudBackup === true && { cloudBackup: true }) };
    },
    async signup(body: SignupInput, signal: AbortSignal) {
      const challenge = record(await request('signup', 202, signal, { body }));
      if (challenge?.verificationRequired !== true || !isOpaqueToken(challenge.verificationChallenge)) {
        throw new AccountApiError('invalid_response', 0);
      }
      return challenge.verificationChallenge;
    },
    async verifyEmail(email: string, code: string, verificationChallenge: string, signal: AbortSignal) {
      return sessionFrom(await request('verify-email', 200, signal, { body: { email, code, verificationChallenge } }));
    },
    async login(email: string, password: string, signal: AbortSignal) {
      return sessionFrom(await request('login', 200, signal, { body: { email, password } }));
    },
    async startSocial(provider: SocialProvider, mode: 'login' | 'signup', codeChallenge: string, signal: AbortSignal) {
      const result = await request(`social/${provider}/start`, 200, signal, { body: { mode, codeChallenge } });
      return socialStartFrom(result, provider);
    },
    async completeSocial(provider: SocialProvider, flowId: string, verifier: string, signal: AbortSignal) {
      const result = await request(`social/${provider}/complete`, [200, 202], signal, { body: { flowId, verifier } });
      return record(result)?.pending === true ? null : sessionFrom(result);
    },
    async profile(credential: AccountCredential, signal: AbortSignal) {
      const result = await request('me', 200, signal, { credential });
      return accountFrom(record(result)?.user);
    },
    async logout(credential: AccountCredential, signal: AbortSignal) {
      await request('logout', 204, signal, { credential });
    },
    async startEmailChange(credential: AccountCredential, email: string, currentPassword: string, signal: AbortSignal) {
      return challengeFrom(await request('email-change/start', 202, signal, { credential, body: { email, currentPassword } }));
    },
    async confirmEmailChange(credential: AccountCredential, challenge: string, code: string, signal: AbortSignal) {
      const result = await request('email-change/confirm', 200, signal, { credential, body: { challenge, code } });
      const user = accountFrom(record(result)?.user);
      if (credential.userId && user.id !== credential.userId) throw new AccountApiError('invalid_response', 0);
      return user;
    },
    async changePassword(credential: AccountCredential, currentPassword: string, newPassword: string, signal: AbortSignal) {
      await request('password/change', 204, signal, { credential, body: { currentPassword, newPassword } });
    },
    async startPasswordReset(email: string, signal: AbortSignal, requestNonce?: string) {
      return challengeFrom(await request('password-reset/start', 202, signal, { body: { email, requestNonce } }));
    },
    async confirmPasswordReset(challenge: string, code: string, newPassword: string, signal: AbortSignal) {
      await request('password-reset/confirm', 204, signal, { body: { challenge, code, newPassword } });
    },
    async getVault(credential: AccountCredential, signal: AbortSignal) {
      return snapshotFrom(await request('vault', 200, signal, { credential }));
    },
    async putVault(credential: AccountCredential, expectedRevision: number, entries: VaultEntry[], signal: AbortSignal) {
      return snapshotFrom(await request('vault', 200, signal, { credential, body: { expectedRevision, entries } }));
    },
    async reorderVault(credential: AccountCredential, expectedRevision: number, orderedIds: string[], signal: AbortSignal) {
      return snapshotFrom(await request('vault/reorder', 200, signal, { credential, body: { expectedRevision, orderedIds } }));
    },
    async enrollWatch(credential: AccountCredential, enrollmentId: string, signal: AbortSignal) {
      if (usbTest || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(enrollmentId)) {
        throw new AccountApiError('invalid_request', 0);
      }
      const result = record(await request(`watch/enrollments/${enrollmentId}`, 200, signal, { credential }));
      const token = result?.accessToken;
      if (typeof token !== 'string' || !token.startsWith('kw1.') || !isOpaqueToken(token.slice(4))) {
        throw new AccountApiError('invalid_response', 0);
      }
      return token;
    },
    async startProviderLink(credential: AccountCredential, provider: SocialProvider, codeChallenge: string, signal: AbortSignal) {
      const result = await request(`providers/${provider}/start`, 200, signal, { credential, body: { codeChallenge } });
      const linkProof = record(result)?.linkProof;
      if (!isOpaqueToken(linkProof)) throw new AccountApiError('invalid_response', 0);
      return { ...socialStartFrom(result, provider), linkProof };
    },
    async previewProviderLink(credential: AccountCredential, provider: SocialProvider, body: ProviderLink, signal: AbortSignal) {
      const result = await request(`providers/${provider}/preview`, [200, 202], signal, { credential, body });
      const input = record(result);
      if (input?.pending === true) return null;
      const targetId = input?.targetId;
      if (targetId !== null && (typeof targetId !== 'string' || !/^keynivo_user_[a-f0-9]{32}$/.test(targetId))) {
        throw new AccountApiError('invalid_response', 0);
      }
      return { ...snapshotFrom(result), targetId };
    },
    async linkProvider(credential: AccountCredential, provider: SocialProvider, body: ProviderLink & {
      expectedRevision: number; targetRevision: number; targetId: string | null; choice: 'merge' | 'replace'; entries: VaultEntry[];
    }, signal: AbortSignal) {
      const result = await request(`providers/${provider}/link`, 200, signal, { credential, body });
      return { ...snapshotFrom(result), user: accountFrom(record(result)?.user) };
    },
    async unlinkProvider(credential: AccountCredential, provider: SocialProvider, forgetCloud: boolean, signal: AbortSignal) {
      const result = record(await request(`providers/${provider}/unlink`, 200, signal, { credential, body: { forgetCloud } }));
      return result?.user === null ? null : accountFrom(result?.user);
    },
    async deleteAccount(credential: AccountCredential, userId: string, challenge: string, signal: AbortSignal) {
      if (!isAccountId(userId) || !isOpaqueToken(challenge) || (credential.userId && credential.userId !== userId)) {
        throw new AccountApiError('invalid_request', 0);
      }
      await request('delete-account/direct', 204, signal, { credential, body: { userId, challenge, confirmed: true } });
    },
    async accountDeletionStatus(credential: AccountCredential, challenge: string, signal: AbortSignal) {
      if (!isOpaqueToken(challenge)) throw new AccountApiError('invalid_deletion_code', 0);
      const result = record(await request('delete-account/status', 200, signal, { credential, body: { challenge } }));
      if (typeof result?.deleted !== 'boolean') throw new AccountApiError('invalid_response', 0);
      return result.deleted;
    },
  };
}

let pendingStorage = Promise.resolve();

function withCredentialStore<T>(operation: () => Promise<T>) {
  const current = pendingStorage.then(operation);
  pendingStorage = current.then(() => undefined, () => undefined);
  return current;
}

function storedCredential(origin: string, saved: string) {
  try {
    const input = record(JSON.parse(saved));
    return input?.origin === origin ? credentialFrom(input) : null;
  } catch {
    return null;
  }
}

function writeAccountCredential(origin: string, { accessToken, expiresAt, userId }: AccountCredential) {
  return SecureStore.setItemAsync(
    credentialName,
    JSON.stringify({ origin, accessToken, expiresAt, ...(isAccountId(userId) && { userId }) }),
    credentialOptions,
  );
}

export function readAccountCredential(origin: string) {
  return withCredentialStore(async () => {
    const saved = await SecureStore.getItemAsync(credentialName, credentialOptions);
    if (!saved) return null;
    const credential = storedCredential(origin, saved);
    if (!credential) await SecureStore.deleteItemAsync(credentialName, credentialOptions);
    return credential;
  });
}

export function saveAccountCredential(origin: string, credential: AccountCredential) {
  return withCredentialStore(() => writeAccountCredential(origin, credential));
}

export function rememberAccountIdentity(origin: string, expected: AccountCredential, userId: string) {
  return withCredentialStore(async () => {
    const saved = await SecureStore.getItemAsync(credentialName, credentialOptions);
    const credential = saved && storedCredential(origin, saved);
    if (!credential || credential.accessToken !== expected.accessToken || !isAccountId(userId) ||
        (credential.userId && credential.userId !== userId)) return false;
    if (!credential.userId) await writeAccountCredential(origin, { ...credential, userId });
    return true;
  });
}

export function removeAccountCredential(expected?: AccountCredential) {
  return withCredentialStore(async () => {
    if (expected) {
      const saved = await SecureStore.getItemAsync(credentialName, credentialOptions);
      let accessToken: unknown;
      try { accessToken = saved && record(JSON.parse(saved))?.accessToken; } catch { /* No active token to match. */ }
      if (accessToken !== expected.accessToken) return;
    }
    await SecureStore.deleteItemAsync(credentialName, credentialOptions);
  });
}
