import { usePreventRemove } from '@react-navigation/native';
import { getRandomValues } from 'expo-crypto';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { AppState, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, View, type ScrollView } from 'react-native';
import { CredentialSettings, ForgotPassword } from '../components/AccountCredentials';
import { CloudVaultSwitch } from '../components/CloudVaultSwitch';
import { KeynivoWatchCard } from '../components/KeynivoWatchCard';
import { KeynivoWearCard } from '../components/KeynivoWearCard';
import { ScreenFrame } from '../components/ScreenFrame';
import { ScreenLoading } from '../components/ScreenLoading';
import { ProviderLinkButton, ProviderLinkOptions } from '../components/ProviderLinkOptions';
import { ProviderSignInButton } from '../components/ProviderSignInButton';
import { SignupPolicies } from '../components/SignupPolicies';
import { AppText, Button, Card, ErrorText, Field, Screen } from '../components/ui';
import { useConfirmation } from '../components/ConfirmationDialog';
import { configuredAccountClient } from '../context/accountClient';
import {
  AccountApiError, pendingEmailVerification, readAccountCredential, rememberAccountIdentity, removeAccountCredential,
  saveAccountCredential, signupAttemptFor, socialProof, type AccountCredential, type AccountEntry, type KeynivoAccount,
  type CloudSnapshot, type PendingEmailVerification, type SignInMethods, type SocialProvider,
  type SignupAttempt,
} from '../services/keynivoAccount';
import { hasReplacementBackup, readProviderLinkPreview, type LinkAttempt, type LinkPreview, type LinkSelection } from '../services/providerLink';
import { syncCloudVault } from '../services/syncCloudVault';
import {
  claimCloudConnection, cloudAccountMismatch, cloudOrderConflict, mergeVaultEntries, readCloudConnection,
  saveCloudConnection, savePendingCloudWrite, vaultOrderIds, type CloudOwner,
} from '../services/vaultCloud';
import { checkAccountDeletion, prepareAccountDeletion } from '../services/accountDeletionReceipt';
import { isAndroidExpoGoDevelopment } from '../services/usbTestMode';
import { watchOwner } from '../services/watchSync';
import { revokeOtherWatchOwners, revokeWatchSync } from '../services/watchEnrollments';
import { randomVaultId, type VaultEntry } from '../vault/crypto';
import type { VaultOrder } from '../vault/format';
import { useTheme } from '../theme/tokens';

type Page =
  | { type: 'unavailable' | 'login' | 'signup' | 'verify' }
  | { type: 'profile'; user: KeynivoAccount }
  | { type: 'deleted'; appleLinked: boolean };
type Activity = 'idle' | 'checking' | 'working';
type CloudChoice = 'merge' | 'replace';
type CloudSwitchPreview = { revision: number; count: number; local: VaultEntry[] };
type LinkFlow =
  | { step: 'choose'; provider: SocialProvider }
  | { step: 'browser'; attempt: LinkAttempt; openedAtReturn: number; manual?: boolean; message?: string }
  | { step: 'review'; preview: LinkPreview }
  | { step: 'restart'; selection: LinkSelection; message: string };
type SocialAttempt = { provider: SocialProvider; mode: 'login' | 'signup'; flowId: string; verifier: string };
const providerName: Record<SocialProvider, string> = { google: 'Google', apple: 'Apple' };
const socialProviders = ['google', 'apple'] as const;
const pageTitles = {
  unavailable: 'Account access unavailable',
  login: 'Log in',
  signup: 'Create account',
  verify: 'Verify your email',
  deleted: 'Account deleted',
};

const errors: Record<string, string> = {
  invalid_email: 'Enter a valid email address.',
  invalid_password: 'Use at least 12 characters and up to 72 bytes for your password.',
  invalid_display_name: 'Enter a name with up to 120 characters.',
  invalid_verification_code: 'This code could not be verified. Check it or request a new code.',
  deletion_unavailable: 'Account deletion is temporarily unavailable. Try again later.',
  invalid_credentials: 'The email address or password is incorrect.',
  email_verification_required: 'Verify your email to sign in. Choose Create an account to request a code.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  verification_delivery_failed: 'Keynivo could not send a verification email. Try again shortly.',
  credential_management_unavailable: 'Email and password settings are temporarily unavailable. Try again later.',
  email_in_use: 'A Keynivo account already uses this email address.',
  storage_unavailable: 'Keynivo could not access protected account storage. Try again while your device is unlocked.',
  watch_sync_failed: 'Keynivo could not update watch sync. Open Keynivo on both devices and try again.',
  wear_cloud_required: 'Sync this phone’s vault with Keynivo Cloud before connecting a Wear OS watch.',
  wear_pairing_request_missing: 'The pairing code expired or could not be found. Open Keynivo on the watch and try again.',
  watch_enrollment_revoked: 'Start a new pairing request on your watch and enter its new code.',
  social_provider_unavailable: 'This sign-in provider is unavailable. Choose another method.',
  social_account_not_found: 'No Keynivo account uses this sign-in. Choose Create an account to register.',
  social_account_exists: 'This account already exists. Choose Log in to continue.',
  social_email_in_use: 'An account already uses this email. Log in with its existing sign-in method.',
  social_email_unverified: 'Choose a provider account that shares a verified email address.',
  social_authorization_failed: 'The provider could not complete sign-in. Start again or use email.',
  social_flow_invalid: 'Your sign-in request is invalid or expired. Start again to continue.',
  social_browser_unavailable: 'Keynivo could not open your browser. Try again.',
  keynivo_accounts_unavailable: 'Email sign-in is temporarily unavailable. Try again later.',
  test_server_unavailable: 'Keynivo could not reach the account server. Try again shortly.',
  cloud_vault_conflict: 'A backup changed while you were reviewing it. Review the latest backup and try again.',
  cloud_backup_unavailable: 'Cloud sync is temporarily unavailable. Your local vault is still on this device.',
  cloud_vault_full: 'The combined vault is too large. Remove unused authenticators before merging.',
  cloud_backup_missing: 'This provider has no cloud vault to replace with. You can link and merge instead.',
  cloud_last_sign_in_method: 'Use Delete account to remove your last sign-in method.',
  cloud_unlink_confirmation_required: 'The sign-in methods changed. Reopen Manage account before unlinking.',
  social_account_conflict: 'This sign-in method is already linked to a different account.',
};

function credentialError(cause: unknown): string {
  const code = cause instanceof AccountApiError ? cause.code : '';
  if (code === 'invalid_credentials') return 'Your current password is incorrect.';
  if (code === 'invalid_session') return 'Your session expired. Sign in again to continue.';
  return Object.hasOwn(errors, code) ? errors[code] : 'Keynivo could not complete the request. Try again.';
}

function cloudSwitchError(cause: unknown): string {
  if (cause instanceof AccountApiError) return credentialError(cause);
  return 'Keynivo could not switch this phone’s vault. Try again.';
}

const client = configuredAccountClient();
const expoGoTest = isAndroidExpoGoDevelopment();

function AccountTextButton({ title, onPress, disabled, tone = 'accentText' }: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'accentText' | 'danger';
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.textButton, pressed && { backgroundColor: theme.pressed }]}
    >
      <AppText variant="label" tone={disabled ? 'muted' : tone} style={styles.centeredText}>{title}</AppText>
    </Pressable>
  );
}

export function KeynivoAccountScreen({
  entry, wearSetupRequest, onBack, pendingVerification, onPendingVerificationChange,
  entries, cloudOrder, cloudSyncActive = true, foregroundSyncCheck = 0,
  canUseEntries, onApplyEntries, onSwitchCloudVault, onTransferLocal, onDeleteLocalData, vaultId, cloudIssue,
}: {
  entry: AccountEntry;
  wearSetupRequest?: number;
  onBack: () => void;
  pendingVerification: PendingEmailVerification | null;
  onPendingVerificationChange: (next: PendingEmailVerification | null) => void;
  entries: VaultEntry[];
  cloudOrder?: VaultOrder;
  cloudSyncActive?: boolean;
  foregroundSyncCheck?: number;
  canUseEntries: (entries: VaultEntry[]) => boolean;
  onApplyEntries: (entries: VaultEntry[], expected: VaultEntry[], cloudOrder: VaultOrder) => Promise<void>;
  onSwitchCloudVault?: (owner: CloudOwner, snapshot: CloudSnapshot, expected: VaultEntry[], signal: AbortSignal) => Promise<void>;
  onTransferLocal: () => void;
  onDeleteLocalData: (expectedVaultId?: string) => Promise<void>;
  vaultId: string;
  cloudIssue?: string | null;
}) {
  const theme = useTheme();
  const confirm = useConfirmation();
  const screen = useRef<ComponentRef<typeof ScrollView>>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const cloudActions = useRef({ canUseEntries, onApplyEntries, cloudOrder });
  cloudActions.current = { canUseEntries, onApplyEntries, cloudOrder };
  const deleteLocal = useRef(onDeleteLocalData);
  deleteLocal.current = onDeleteLocalData;
  const [cloudAvailable, setCloudAvailable] = useState(false);
  const [backupConnected, setBackupConnected] = useState(false);
  const [cloudPreview, setCloudPreview] = useState<CloudSnapshot | null>(null);
  const [syncIssue, setSyncIssue] = useState('');
  const [vaultSwitch, setVaultSwitch] = useState<{ preview?: CloudSwitchPreview; error?: string } | null>(null);
  const [linkFlow, setLinkFlow] = useState<LinkFlow | null>(null);
  const [browserReturn, setBrowserReturn] = useState(0);
  const handledBrowserReturn = useRef(0);
  const [destructivePending, setDestructivePending] = useState(false);
  usePreventRemove(destructivePending, () => {});
  const [page, setPage] = useState<Page>({ type: expoGoTest ? (entry === 'signup' ? 'signup' : 'login') : 'unavailable' });
  const [credential, setCredential] = useState<AccountCredential | null>(null);
  const [methods, setMethods] = useState<SignInMethods>({ emailPassword: expoGoTest, google: false, apple: false });
  const [credentialManagement, setCredentialManagement] = useState(false);
  const [resetEmail, setResetEmail] = useState<string | null>(null);
  const [testReady, setTestReady] = useState(false);
  const [deletionAvailable, setDeletionAvailable] = useState(false);
  const submittingDeletion = useRef(false);
  const [email, setEmail] = useState(pendingVerification?.email ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const signupAttempt = useRef<SignupAttempt | null>(null);
  const [activity, setActivity] = useState<Activity>('checking');
  const busy = activity !== 'idle';
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null);
  const pendingSocial = useRef<SocialAttempt | null>(null);
  const [socialProvider, setSocialProvider] = useState<SocialProvider | null>(null);
  const initialVerification = useRef(pendingVerification).current;

  const run = useCallback(async (
    action: (signal: AbortSignal) => Promise<void>,
    onFailure?: () => void,
    task: Exclude<Activity, 'idle'> = 'working',
  ) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setActivity(task);
    setError('');
    setNotice('');
    try {
      await action(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      onFailure?.();
      const code = cause instanceof AccountApiError ? cause.code : '';
      if (cause instanceof Error && cause.message === cloudAccountMismatch) {
        setError(cloudAccountMismatch);
      } else if (code === 'keynivo_accounts_unavailable') {
        if (expoGoTest) {
          setTestReady(false);
          setError(errors.keynivo_accounts_unavailable);
        } else {
          setPage({ type: 'unavailable' });
        }
      } else {
        setError(Object.hasOwn(errors, code) ? errors[code] : 'Keynivo could not complete the request. Try again.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setActivity('idle');
      }
    }
  }, []);

  const syncBackup = useCallback(async (user: KeynivoAccount, saved: AccountCredential, signal: AbortSignal) => {
    if (!client) return;
    const local = entriesRef.current;
    try {
      const result = await syncCloudVault({
        client, credential: saved, owner: { origin: client.origin, userId: user.id, vaultId }, entries: local, signal,
        cloudOrder: cloudActions.current.cloudOrder,
        isCurrent: (expected) => cloudActions.current.canUseEntries(expected),
        applyEntries: (next, expected, order) => cloudActions.current.onApplyEntries(next, expected, order),
      });
      if (signal.aborted || !result) return;
      setBackupConnected(Boolean(result.synced));
      setCloudPreview(result.conflict ?? null);
      setSyncIssue('');
    } catch (cause) {
      if (signal.aborted) return;
      const issue = cause instanceof Error && cause.message === cloudAccountMismatch
        ? cloudAccountMismatch
        : cause instanceof AccountApiError && Object.hasOwn(errors, cause.code) ? errors[cause.code]
          : 'Keynivo could not sync this vault. Try again in Cloud sync.';
      setSyncIssue(issue);
    }
  }, [vaultId]);

  const refresh = useCallback((verification: PendingEmailVerification | null) => void run(async (signal) => {
    setLinkFlow(null);
    setVaultSwitch(null);
    setCloudPreview(null);
    setSyncIssue('');
    if (expoGoTest) setTestReady(false);
    if (!client) {
      if (!expoGoTest) setPage({ type: 'unavailable' });
      setError(errors.test_server_unavailable);
      return;
    }

    const saved = await readAccountCredential(client.origin).catch(() => { throw new AccountApiError('storage_unavailable', 0); });
    if (signal.aborted) return;
    setCredential(saved);
    if (saved && await checkAccountDeletion(client, vaultId, signal).catch(() => false)) {
      await deleteLocal.current(vaultId);
      return;
    }
    const capabilities = await client.capabilities(signal);
    if (signal.aborted) return;
    setDeletionAvailable(capabilities.directAccountDeletion === true);
    setCloudAvailable(capabilities.cloudBackup === true);
    setCredentialManagement(capabilities.credentialManagement === true);
    if (!capabilities.available || !Object.values(capabilities.methods).some(Boolean)) {
      if (expoGoTest) setError(errors.keynivo_accounts_unavailable);
      else setPage({ type: 'unavailable' });
      return;
    }
    setMethods(capabilities.methods);
    if (saved) {
      try {
        const user = await client.profile(saved, signal);
        if (!signal.aborted) {
          onPendingVerificationChange(null);
          setPage({ type: 'profile', user });
          setTestReady(true);
          if (capabilities.cloudBackup) await syncBackup(user, saved, signal);
        }
        return;
      } catch (cause) {
        if (signal.aborted) return;
        if (!(cause instanceof AccountApiError) || cause.status !== 401 || cause.code !== 'invalid_session') throw cause;
        if (saved.userId) await revokeWatchSync(watchOwner(client.origin, saved.userId, vaultId));
        await removeAccountCredential().catch(() => { throw new AccountApiError('storage_unavailable', 0); });
        if (signal.aborted) return;
        setCredential(null);
        setNotice('Your session expired. Sign in again to continue.');
      }
    }
    setTestReady(true);
    if (!verification || !capabilities.methods.emailPassword) {
      setPage((current) => expoGoTest && (current.type === 'login' || current.type === 'signup')
        ? current : { type: entry === 'signup' ? 'signup' : 'login' });
    } else if (Date.now() < verification.expiresAt) {
      setPage({ type: 'verify' });
    } else {
      onPendingVerificationChange(null);
      setPage({ type: 'signup' });
      setNotice('Your verification code expired. Request a new code to continue.');
    }
  }, () => {
    if (!expoGoTest) setPage({ type: 'unavailable' });
  }, 'checking'), [entry, onPendingVerificationChange, run, syncBackup, vaultId]);

  useEffect(() => {
    refresh(initialVerification);
    return () => {
      request.current?.abort();
      request.current = null;
      pendingSocial.current = null;
    };
  }, [initialVerification, refresh]);

  const previousCloudSync = useRef({ active: cloudSyncActive, check: foregroundSyncCheck });
  useEffect(() => {
    const previous = previousCloudSync.current;
    previousCloudSync.current = { active: cloudSyncActive, check: foregroundSyncCheck };
    if (!cloudSyncActive || (previous.active && previous.check === foregroundSyncCheck)) return;
    if (resetEmail === null && !vaultSwitch && !linkFlow && cloudAvailable && credential && page.type === 'profile') {
      void run((signal) => syncBackup(page.user, credential, signal));
    }
  }, [cloudAvailable, cloudSyncActive, credential, foregroundSyncCheck, linkFlow, page, resetEmail, run, syncBackup, vaultSwitch]);

  function changePage(type: 'login' | 'signup') {
    onPendingVerificationChange(null);
    signupAttempt.current = null;
    setPassword('');
    setConfirmPassword('');
    setCode('');
    if (!expoGoTest || testReady) setError('');
    setNotice('');
    setPage({ type });
  }

  function submitCredentials() {
    if (!client || (expoGoTest && !testReady) || request.current) return;
    const signingUp = page.type === 'signup';
    const enteredEmail = email.trim();
    if (!enteredEmail || !password || (signingUp && !confirmPassword)) {
      setError('Complete all fields to continue.');
      return;
    }
    if (signingUp && password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    if (new TextEncoder().encode(password).length > 72 || (signingUp && [...password].length < 12)) {
      setError(signingUp ? errors.invalid_password : errors.invalid_credentials);
      return;
    }

    Keyboard.dismiss();
    setPassword('');
    setConfirmPassword('');
    void run(async (signal) => {
      if (signingUp) {
        const displayName = [...enteredEmail.split('@', 1)[0]].slice(0, 120).join('') || 'Keynivo user';
        const input = { email: enteredEmail, password, displayName };
        const attempt = signupAttemptFor(input, signupAttempt.current, () => getRandomValues(new Uint8Array(32)));
        signupAttempt.current = attempt;
        const challenge = await client.signup({ ...input, verificationChallenge: attempt.verificationChallenge }, signal);
        if (!signal.aborted) {
          signupAttempt.current = null;
          onPendingVerificationChange(pendingEmailVerification(input, challenge, attempt.startedAt));
          setPage({ type: 'verify' });
        }
        return;
      }
      await acceptSession(await client.login(enteredEmail, password, signal), signal);
    });
  }

  function submitCode() {
    if (!client || (expoGoTest && !testReady) || page.type !== 'verify' || !pendingVerification || request.current) return;
    if (Date.now() >= pendingVerification.expiresAt) {
      changePage('signup');
      setNotice('Your verification code expired. Request a new code to continue.');
      return;
    }
    if (!/^[0-9]{6}$/.test(code)) {
      setError('Enter the six-digit verification code.');
      return;
    }
    Keyboard.dismiss();
    setCode('');
    void run(async (signal) => acceptSession(await client.verifyEmail(pendingVerification.email, code, pendingVerification.challenge, signal), signal));
  }

  function requestNewCode() {
    if (!pendingVerification) return;
    if (Date.now() < pendingVerification.resendAfter) {
      setError('Wait one minute between verification emails. Check your inbox for the latest code.');
      return;
    }
    signupAttempt.current = null;
    setEmail(pendingVerification.email);
    setCode('');
    setError('');
    setNotice('');
    setPage({ type: 'signup' });
  }

  function openPasswordReset(initialEmail: string) {
    if (!client || !credentialManagement || busy) return;
    Keyboard.dismiss();
    setPassword('');
    setConfirmPassword('');
    setError('');
    setNotice('');
    setResetEmail(initialEmail);
  }

  function finishPasswordReset(resetAddress: string) {
    if (!client) return;
    setEmail(resetAddress);
    setResetEmail(null);
    changePage('login');
    setNotice('Password reset. Log in with your new password.');
    if (!credential || page.type !== 'profile') return;
    const owner = watchOwner(client.origin, page.user.id, vaultId);
    setCredential(null);
    setBackupConnected(false);
    setCloudPreview(null);
    setSyncIssue('');
    setLinkFlow(null);
    void run(async (signal) => {
      const [stored, watch] = await Promise.allSettled([removeAccountCredential(credential), revokeWatchSync(owner)]);
      if (signal.aborted) return;
      setNotice('Password reset. Log in with your new password.');
      if (stored.status === 'rejected') setError(errors.storage_unavailable);
      else if (watch.status === 'rejected') setError(errors.watch_sync_failed);
    });
  }

  const acceptSession = useCallback(async (
    { user, accessToken, expiresAt }: AccountCredential & { user: KeynivoAccount },
    signal: AbortSignal,
  ) => {
    if (!client || signal.aborted) return;
    if (!user.emailVerified) throw new AccountApiError('email_verification_required', 401);
    const saved = { accessToken, expiresAt, userId: user.id };
    try {
      await saveAccountCredential(client.origin, saved);
    } catch {
      await client.logout(saved, signal).catch(() => undefined);
      if (!signal.aborted) setPage({ type: 'login' });
      throw new AccountApiError('storage_unavailable', 0);
    } finally {
      onPendingVerificationChange(null);
    }
    if (signal.aborted) return;
    await revokeOtherWatchOwners(watchOwner(client.origin, user.id, vaultId)).catch(() => undefined);
    if (signal.aborted) return;
    setCredential(saved);
    setEmail('');
    setPage({ type: 'profile', user });
    if (cloudAvailable) await syncBackup(user, saved, signal);
  }, [cloudAvailable, onPendingVerificationChange, syncBackup, vaultId]);

  const clearSocial = useCallback(() => {
    pendingSocial.current = null;
    setSocialProvider(null);
  }, []);

  function startSocial(provider: SocialProvider) {
    if (expoGoTest || !client || !methods[provider] || request.current || pendingSocial.current ||
        (page.type !== 'login' && page.type !== 'signup')) return;
    const mode = page.type;
    Keyboard.dismiss();
    setPassword('');
    setConfirmPassword('');
    void run(async (signal) => {
      const { verifier, codeChallenge } = socialProof(getRandomValues(new Uint8Array(32)));
      const { authorizationUrl, flowId } = await client.startSocial(provider, mode, codeChallenge, signal);
      if (signal.aborted) return;
      pendingSocial.current = { provider, mode, flowId, verifier };
      setSocialProvider(provider);
      try {
        await Linking.openURL(authorizationUrl);
      } catch {
        clearSocial();
        throw new AccountApiError('social_browser_unavailable', 0);
      }
    });
  }

  const completeSocial = useCallback(() => {
    const attempt = pendingSocial.current;
    if (!client || !attempt || request.current || AppState.currentState === 'background') return;
    void run(async (signal) => {
      try {
        const result = await client.completeSocial(attempt.provider, attempt.flowId, attempt.verifier, signal);
        if (signal.aborted) return;
        if (!result) {
          setNotice('Finish signing in in your browser, then return and choose Continue.');
          return;
        }
        clearSocial();
        await acceptSession(result, signal);
      } catch (cause) {
        if (cause instanceof AccountApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 429) clearSocial();
        throw cause;
      }
    });
  }, [acceptSession, clearSocial, run]);

  useEffect(() => {
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        setPassword('');
        setConfirmPassword('');
      } else if (state === 'active') {
        completeSocial();
        setBrowserReturn((count) => count + 1);
      }
    });
    const url = Linking.addEventListener('url', ({ url }) => {
      if (url === 'org.example.keynivo://signin') {
        completeSocial();
        setBrowserReturn((count) => count + 1);
      }
    });
    return () => { app.remove(); url.remove(); };
  }, [completeSocial]);

  function signOut() {
    if (!client || !credential || page.type !== 'profile') return;
    const owner = watchOwner(client.origin, page.user.id, vaultId);
    void run(async (signal) => {
      await revokeWatchSync(owner).catch(() => { throw new AccountApiError('watch_sync_failed', 0); });
      await removeAccountCredential().catch(() => { throw new AccountApiError('storage_unavailable', 0); });
      if (signal.aborted) return;
      setBackupConnected(false);
      setCloudPreview(null);
      setSyncIssue('');
      setLinkFlow(null);
      onPendingVerificationChange(null);
      setCredential(null);
      const revoked = await client.logout(credential, signal).then(() => true, () => false);
      if (signal.aborted) return;
      if (page.type === 'profile') setPage({ type: 'login' });
      if (!revoked) setError('Keynivo could not end the server session.');
    });
  }

  const runMutation = useCallback((action: (signal: AbortSignal) => Promise<void>, onFailure?: () => void) => {
    if (request.current) return;
    setDestructivePending(true);
    void run(action, onFailure).finally(() => setDestructivePending(false));
  }, [run]);

  const installCloudSnapshot = useCallback(async (user: KeynivoAccount, snapshot: CloudSnapshot, expected: VaultEntry[]) => {
    if (!client) return;
    await cloudActions.current.onApplyEntries(snapshot.entries, expected, { baseline: vaultOrderIds(snapshot.entries) });
    await saveCloudConnection({ origin: client.origin, userId: user.id, vaultId }, snapshot);
    setBackupConnected(true);
    setCloudPreview(null);
    setSyncIssue('');
    setNotice('Cloud sync is on.');
  }, [vaultId]);

  function checkCloudBackup() {
    if (!client || !credential || page.type !== 'profile') return;
    const user = page.user;
    runMutation((signal) => syncBackup(user, credential, signal));
  }

  function reviewVaultSwitch() {
    if (!client || !credential || !onSwitchCloudVault || !cloudSyncActive || request.current || page.type !== 'profile') return;
    setVaultSwitch({});
    void run(async (signal) => {
      const local = entriesRef.current;
      try {
        const remote = await client.getVault(credential, signal);
        if (!signal.aborted) setVaultSwitch({ preview: { revision: remote.revision, count: remote.entries.length, local } });
      } catch (cause) {
        if (!signal.aborted) setVaultSwitch({ error: cloudSwitchError(cause) });
      }
    });
  }

  function confirmVaultSwitch() {
    const preview = vaultSwitch?.preview;
    if (!client || !credential || !onSwitchCloudVault || !cloudSyncActive || page.type !== 'profile' ||
        !preview?.count || request.current) return;
    const owner = { origin: client.origin, userId: page.user.id, vaultId };
    runMutation(async (signal) => {
      try {
        if (await checkAccountDeletion(client, vaultId, signal)) {
          if (!signal.aborted) await deleteLocal.current(vaultId);
          return;
        }
        const remote = await client.getVault(credential, signal);
        if (signal.aborted) return;
        if (!cloudActions.current.canUseEntries(preview.local) ||
            remote.revision !== preview.revision || remote.entries.length !== preview.count) {
          setVaultSwitch({
            preview: { revision: remote.revision, count: remote.entries.length, local: entriesRef.current },
            error: 'A vault changed. Review the updated counts before switching.',
          });
          return;
        }
        if (!await rememberAccountIdentity(owner.origin, credential, owner.userId)) {
          throw new AccountApiError('invalid_session', 401);
        }
        if (signal.aborted) return;
        await onSwitchCloudVault(owner, remote, preview.local, signal);
        if (signal.aborted) return;
        setVaultSwitch(null);
        setCloudPreview(null);
        setSyncIssue('');
        setBackupConnected(true);
        setNotice('Cloud vault downloaded.');
      } catch (cause) {
        if (!signal.aborted) setVaultSwitch({ preview, error: cloudSwitchError(cause) });
      }
    });
  }

  function applyCloudBackup(choice: CloudChoice, revision: number) {
    if (!client || !credential || page.type !== 'profile') return;
    const user = page.user;
    runMutation(async (signal) => {
      const local = entriesRef.current;
      const owner = await claimCloudConnection({ origin: client.origin, userId: user.id, vaultId });
      const remote = await client.getVault(credential, signal);
      if (remote.revision !== revision) {
        setCloudPreview(remote.revision ? remote : null);
        throw new AccountApiError('cloud_vault_conflict', 409);
      }
      if (!canUseEntries(local) || signal.aborted) return;
      let snapshot = remote;
      if (choice === 'merge') {
        const merged = mergeVaultEntries(local, remote.entries, () => randomVaultId((size) => getRandomValues(new Uint8Array(size))));
        await savePendingCloudWrite(owner, revision, local, merged);
        if (!canUseEntries(local) || signal.aborted) return;
        snapshot = await client.putVault(credential, revision, merged, signal);
      }
      await installCloudSnapshot(user, snapshot, local);
    });
  }

  function startLink(selection: LinkSelection) {
    if (!client || !credential || !cloudAvailable || !cloudSyncActive || page.type !== 'profile' ||
        page.user.signInMethods[selection.provider] || request.current) return;
    const user = page.user;
    void run(async (signal) => {
      await readCloudConnection({ origin: client.origin, userId: user.id, vaultId });
      if (signal.aborted) return;
      const { verifier, codeChallenge } = socialProof(getRandomValues(new Uint8Array(32)));
      const { authorizationUrl, flowId, linkProof } = await client.startProviderLink(credential, selection.provider, codeChallenge, signal);
      if (signal.aborted) return;
      const attempt = { ...selection, proof: { flowId, verifier, linkProof }, userId: user.id, vaultId };
      setLinkFlow({ step: 'browser', attempt, openedAtReturn: browserReturn });
      try {
        await Linking.openURL(authorizationUrl);
      } catch {
        if (!signal.aborted) setLinkFlow({ step: 'restart', selection, message: errors.social_browser_unavailable });
      }
    });
  }

  const resolveLinkFailure = useCallback(async (cause: unknown, attempt: LinkAttempt, saved: AccountCredential, signal: AbortSignal) => {
    if (!client || signal.aborted) return;
    const code = cause instanceof AccountApiError ? cause.code : '';
    if (!(cause instanceof AccountApiError) || cause.status < 400 || cause.status >= 500 ||
        code === 'social_flow_invalid' || code === 'social_account_conflict') {
      // The link may have committed before its response was lost, consuming the provider proof.
      const current = await client.profile(saved, signal).catch(() => null);
      if (signal.aborted) return;
      if (current?.id === attempt.userId && current.signInMethods[attempt.provider]) {
        setLinkFlow(null);
        setPage({ type: 'profile', user: current });
        await syncBackup(current, saved, signal);
        if (!signal.aborted) setNotice(`${providerName[attempt.provider]} is linked.`);
        return;
      }
    }
    if (code === 'social_flow_invalid' || code === 'social_authorization_failed') {
      const { provider, choice } = attempt;
      setLinkFlow({ step: 'restart', selection: { provider, choice }, message: code === 'social_flow_invalid'
        ? 'This linking request expired or is no longer valid. Try again to continue.'
        : `${providerName[provider]} could not verify this sign-in. Try again to continue.` });
      return;
    }
    if (code === 'cloud_vault_conflict') {
      setLinkFlow({ step: 'browser', attempt, openedAtReturn: 0, manual: true,
        message: 'A vault changed. Continue linking to check the latest backups.' });
      return;
    }
    throw cause;
  }, [syncBackup]);

  const commitLink = useCallback(async (preview: LinkPreview, saved: AccountCredential, signal: AbortSignal) => {
    if (!client || signal.aborted) return;
    const { attempt, source, local, expectedRevision } = preview;
    const { provider, choice, proof, userId } = attempt;
    if (choice === 'replace' && !hasReplacementBackup(preview)) throw new AccountApiError('cloud_backup_missing', 409);
    if (!await rememberAccountIdentity(client.origin, saved, userId)) throw new AccountApiError('invalid_session', 401);
    if (signal.aborted) return;
    await claimCloudConnection({ origin: client.origin, userId, vaultId: attempt.vaultId });
    if (signal.aborted) return;
    if (!cloudActions.current.canUseEntries(local)) throw new AccountApiError('cloud_vault_conflict', 409);
    const snapshot = await client.linkProvider(saved, provider, {
      ...proof, expectedRevision, targetRevision: source.revision, targetId: source.targetId, choice, entries: local,
    }, signal);
    if (signal.aborted) return;
    if (snapshot.user.id !== userId || !snapshot.user.signInMethods[provider]) throw new AccountApiError('invalid_response', 0);
    setLinkFlow(null);
    setPage({ type: 'profile', user: snapshot.user });
    if (cloudActions.current.canUseEntries(local)) {
      await installCloudSnapshot(snapshot.user, snapshot, local);
      setNotice(`${providerName[provider]} linked. Cloud sync is on.`);
    } else {
      setBackupConnected(false);
      setCloudPreview(snapshot);
      setNotice(`${providerName[provider]} linked. Review the latest vaults under Cloud sync.`);
    }
  }, [installCloudSnapshot]);

  const reviewLink = useCallback((flow: Extract<LinkFlow, { step: 'browser' }>) => {
    if (!client || !credential || !cloudSyncActive || request.current || page.type !== 'profile' ||
        page.user.id !== flow.attempt.userId || vaultId !== flow.attempt.vaultId) return;
    const { attempt } = flow;
    runMutation(async (signal) => {
      try {
        const preview = await readProviderLinkPreview(client, credential, attempt, () => entriesRef.current, signal);
        if (signal.aborted) return;
        if (!preview) {
          setLinkFlow({ ...flow, message: `Finish authorizing ${providerName[attempt.provider]} in your browser, then return to Keynivo.` });
        } else if (attempt.choice === 'replace') {
          setLinkFlow({ step: 'review', preview });
        } else {
          await commitLink(preview, credential, signal);
        }
      } catch (cause) {
        await resolveLinkFailure(cause, attempt, credential, signal);
      }
    });
  }, [cloudSyncActive, commitLink, credential, page, resolveLinkFailure, runMutation, vaultId]);

  useEffect(() => {
    if (linkFlow?.step !== 'browser' || linkFlow.manual || busy || !cloudSyncActive || request.current ||
        browserReturn <= linkFlow.openedAtReturn || browserReturn <= handledBrowserReturn.current) return;
    handledBrowserReturn.current = browserReturn;
    reviewLink(linkFlow);
  }, [browserReturn, busy, cloudSyncActive, linkFlow, reviewLink]);

  function applyLink(choice: CloudChoice, preview: LinkPreview) {
    if (!credential || !cloudSyncActive || page.type !== 'profile' ||
        page.user.id !== preview.attempt.userId || vaultId !== preview.attempt.vaultId) return;
    const attempt = { ...preview.attempt, choice };
    runMutation(async (signal) => {
      try {
        await commitLink({ ...preview, attempt }, credential, signal);
      } catch (cause) {
        await resolveLinkFailure(cause, attempt, credential, signal);
      }
    });
  }

  function unlinkProvider(provider: SocialProvider) {
    if (!client || !credential || page.type !== 'profile') return;
    const last = Object.values(page.user.signInMethods).filter(Boolean).length === 1;
    if (last) {
      setNotice(errors.cloud_last_sign_in_method);
      return;
    }
    confirm({
      title: `Unlink ${providerName[provider]}?`,
      message: 'Your vault stays with your remaining sign-in methods.',
      confirmLabel: 'Unlink', destructive: true,
      onConfirm: () => runMutation(async (signal) => {
        const user = await client.unlinkProvider(credential, provider, false, signal);
        if (user) setPage({ type: 'profile', user });
        setNotice(`${providerName[provider]} disconnected.`);
      }),
    });
  }

  function deleteThisPhone() {
    confirm({
      title: 'Delete local data?',
      message: 'This permanently removes this phone’s authenticator entries and local vault data.',
      confirmLabel: 'Delete local data', destructive: true,
      onConfirm: () => runMutation(async () => { await onDeleteLocalData(); }),
    });
  }

  function deleteAccount() {
    if (!client || !credential || !deletionAvailable || page.type !== 'profile' || request.current) return;
    const { user } = page;
    confirm({
      title: 'Delete Keynivo account?',
      message: `This permanently deletes the account for ${user.email}, its cloud backup, and the authenticator data on this phone.`,
      confirmLabel: 'Delete account',
      destructive: true,
      onConfirm: () => {
        if (request.current || submittingDeletion.current) return;
        submittingDeletion.current = true;
        setDestructivePending(true);
        void run(async (signal) => {
          if (!await rememberAccountIdentity(client.origin, credential, user.id)) {
            throw new AccountApiError('invalid_session', 401);
          }
          if (signal.aborted) return;
          const challenge = await prepareAccountDeletion(client.origin, vaultId);
          try {
            await client.deleteAccount(credential, user.id, challenge, signal);
          } catch (cause) {
            const committed = !signal.aborted && await client.accountDeletionStatus(credential, challenge, signal).catch(() => false);
            if (!committed) throw cause;
          }
          if (signal.aborted) return;
          onPendingVerificationChange(null);
          setCredential(null);
          setPage({ type: 'deleted', appleLinked: user.signInMethods.apple });
          await onDeleteLocalData(vaultId);
        }).finally(() => {
          submittingDeletion.current = false;
          setDestructivePending(false);
        });
      },
    });
  }

  function goBack() {
    if (destructivePending || submittingDeletion.current) return;
    if (resetEmail !== null) {
      setResetEmail(null);
      return;
    }
    request.current?.abort();
    onBack();
  }

  const signingUp = page.type === 'signup';
  const resettingPassword = resetEmail !== null;
  const isCredentialsPage = !resettingPassword && (page.type === 'login' || signingUp);
  const linkedMethods = page.type === 'profile' ? [
    page.user.signInMethods.emailPassword && 'Email and password',
    page.user.signInMethods.google && 'Google',
    page.user.signInMethods.apple && 'Apple',
  ].filter(Boolean).join(', ') : '';
  const linkableProviders = page.type === 'profile'
    ? socialProviders.filter((provider) => page.user.signInMethods[provider] || methods[provider])
    : [];
  const title = resettingPassword ? undefined : socialProvider ? `Continue with ${providerName[socialProvider]}`
    : page.type === 'profile' ? undefined : pageTitles[page.type];
  const waitingForTest = expoGoTest && !testReady;
  const ownerMismatch = syncIssue === cloudAccountMismatch || (!backupConnected && cloudIssue === cloudAccountMismatch);
  const wearCard = !resettingPassword && page.type === 'profile' && client && credential && Platform.OS === 'android'
    ? <KeynivoWearCard
        key={`${page.user.id}:${vaultId}`}
        client={client} userId={page.user.id} credential={credential} vaultId={vaultId} entries={entries}
        active={cloudSyncActive} busy={busy} cloudAvailable={cloudAvailable}
        canUseEntries={canUseEntries} runMutation={runMutation} />
    : null;

  useEffect(() => {
    if (wearSetupRequest) screen.current?.scrollTo({ y: 0, animated: false });
  }, [wearSetupRequest]);

  return (
    <ScreenFrame title="Manage account" onBack={goBack} backDisabled={destructivePending}>
      {activity === 'checking' ? <ScreenLoading title="Checking your account…" /> : (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
          <Screen ref={screen} showsVerticalScrollIndicator={false}>
            {title && <AppText variant="title" accessibilityRole="header" style={isCredentialsPage ? styles.centeredText : undefined}>{title}</AppText>}
            <ErrorText message={error} />
            {client && resetEmail !== null && <ForgotPassword
              initialEmail={resetEmail}
              fixedEmail={page.type === 'profile'}
              active={cloudSyncActive}
              disabled={busy}
              onRequestCode={(address, signal, nonce) => client.startPasswordReset(address, signal, nonce)}
              onResetPassword={(challenge, verificationCode, newPassword, signal) =>
                client.confirmPasswordReset(challenge, verificationCode, newPassword, signal)}
              onBack={() => setResetEmail(null)}
              onDone={finishPasswordReset}
              describeError={credentialError}
            />}
            {(waitingForTest || page.type === 'unavailable') && <>
              {(waitingForTest || client) && <Button title="Try again" intent="secondary" busy={busy} onPress={() => refresh(pendingVerification)} />}
              {credential && page.type !== 'profile' && <Button title="Sign out on this device" intent="secondary" disabled={busy} onPress={signOut} />}
            </>}
            {socialProvider && <>
              <AppText tone="muted">Finish in your browser, then return to Keynivo.</AppText>
              <Button title="Continue" busy={busy} onPress={completeSocial} />
              <Button title="Cancel" intent="secondary" disabled={busy} onPress={() => { clearSocial(); setNotice(''); setError(''); }} />
            </>}
            {!socialProvider && isCredentialsPage && <>
              {cloudAvailable && <AppText variant="small" tone="muted">
                Signing in syncs your authenticators and their setup keys to your Keynivo account. You can use Keynivo offline without an account.
              </AppText>}
              {methods.emailPassword && (
                <View style={styles.fields}>
                  <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" autoCapitalize="none" autoCorrect={false} maxLength={254} editable={!busy} />
                  <Field key={page.type} label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={signingUp ? 'new-password' : 'current-password'} autoCapitalize="none" autoCorrect={false} editable={!busy} />
                  {signingUp && <>
                    <Field label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry autoComplete="new-password" autoCapitalize="none" autoCorrect={false} editable={!busy} />
                    <AppText variant="small" tone="muted">Use at least 12 characters.</AppText>
                  </>}
                </View>
              )}
              {signingUp && <SignupPolicies disabled={busy} />}
              {methods.emailPassword && (
                <Button title={signingUp ? 'Send verification code' : 'Log in'} busy={busy && !waitingForTest} disabled={waitingForTest} onPress={submitCredentials} />
              )}
              {methods.emailPassword && credentialManagement && !signingUp &&
                <AccountTextButton title="Forgot password?" disabled={busy} onPress={() => openPasswordReset(email)} />}
              {signingUp && pendingVerification && Date.now() < pendingVerification.expiresAt &&
                <AccountTextButton title="Use the previous verification code" disabled={busy} onPress={() => {
                  signupAttempt.current = null;
                  setEmail(pendingVerification.email);
                  setPassword('');
                  setConfirmPassword('');
                  setError('');
                  setNotice('');
                  setPage({ type: 'verify' });
                }} />}
              {methods.emailPassword && <View style={styles.separator}>
                <View style={[styles.divider, { backgroundColor: theme.border }]} />
                <AppText variant="small" tone="muted">or</AppText>
                <View style={[styles.divider, { backgroundColor: theme.border }]} />
              </View>}
              <View style={styles.providers}>
                {socialProviders.map((provider) => <ProviderSignInButton
                  key={provider}
                  provider={provider}
                  disabled={expoGoTest || busy || !methods[provider]}
                  onPress={() => startSocial(provider)}
                />)}
              </View>
              <AccountTextButton title={signingUp ? 'Back to log in' : 'Create an account'} disabled={busy} onPress={() => changePage(signingUp ? 'login' : 'signup')} />
            </>}
            {page.type === 'verify' && pendingVerification && <>
              <AppText tone="muted">If {pendingVerification.email} can be registered, you’ll receive a six-digit code.</AppText>
              <Field label="Verification code" value={code} onChangeText={setCode} autoComplete="one-time-code" keyboardType="number-pad" maxLength={6} editable={!busy} />
              <Button title="Verify and sign in" busy={busy && !waitingForTest} disabled={waitingForTest} onPress={submitCode} />
              <Button title="Request a new code" intent="secondary" disabled={busy} onPress={requestNewCode} />
              <AccountTextButton title="Back to log in" disabled={busy} onPress={() => changePage('login')} />
            </>}
            {!resettingPassword && page.type === 'profile' && <>
              <View style={styles.accountDetails}>
                <AppText variant="heading" accessibilityRole="header">{page.user.email}</AppText>
                {linkedMethods && <AppText variant="small" tone="muted">Sign-in methods · {linkedMethods}</AppText>}
              </View>
              {wearSetupRequest ? wearCard : null}
              {cloudAvailable && <Card>
                <AppText variant="heading" accessibilityRole="header">Cloud sync</AppText>
                <AppText tone="muted">{backupConnected ? 'This vault syncs with your Keynivo account.' : 'Sync authenticators across devices signed in to this account.'}</AppText>
                <ErrorText message={ownerMismatch && onSwitchCloudVault
                  ? 'This phone’s vault is linked to another Keynivo account. Review this account’s cloud vault to switch.'
                  : syncIssue || (cloudOrder?.conflict ? cloudOrderConflict : !backupConnected ? cloudIssue : null)} />
                {ownerMismatch
                  ? onSwitchCloudVault && <Button title="Review cloud vault" intent="secondary"
                    disabled={busy || !cloudSyncActive} onPress={reviewVaultSwitch} />
                  : cloudPreview ? <>
                  <AppText>This account has {cloudPreview.entries.length} authenticators in the cloud. This phone has {entries.length}.</AppText>
                  <Button title="Merge vaults" disabled={busy} onPress={() => applyCloudBackup('merge', cloudPreview.revision)} />
                  {cloudPreview.revision > 0 && <Button title="Replace this vault" intent="danger" disabled={busy} onPress={() => confirm({
                    title: 'Replace this phone’s vault?',
                    message: `Use the cloud backup of ${cloudPreview.entries.length} authenticators. Your ${entries.length} current entries will be replaced.`,
                    confirmLabel: 'Replace vault', destructive: true,
                    onConfirm: () => applyCloudBackup('replace', cloudPreview.revision),
                  })} />}
                  <Button title="Not now" intent="secondary" disabled={busy} onPress={() => setCloudPreview(null)} />
                </> : <Button title="Sync now" intent="secondary" busy={busy} onPress={checkCloudBackup} />}
                {vaultSwitch && cloudSyncActive && <CloudVaultSwitch
                  localCount={vaultSwitch.preview?.local.length ?? entries.length}
                  cloudCount={vaultSwitch.preview?.count}
                  accountEmail={page.user.email}
                  busy={busy}
                  error={vaultSwitch.error}
                  onReview={reviewVaultSwitch}
                  onSaveLocal={() => { setVaultSwitch(null); onTransferLocal(); }}
                  onConfirm={confirmVaultSwitch}
                  onCancel={() => setVaultSwitch(null)}
                />}
              </Card>}
              {cloudAvailable && (linkableProviders.length > 0 || linkFlow) && <Card>
                <AppText variant="heading" accessibilityRole="header">Linked sign-in methods</AppText>
                {linkFlow?.step === 'choose' ? <ProviderLinkOptions provider={linkFlow.provider}
                  disabled={busy || !cloudSyncActive} onCancel={() => setLinkFlow(null)}
                  onChoose={(choice) => startLink({ provider: linkFlow.provider, choice })} />
                  : linkFlow?.step === 'browser' ? <>
                    <AppText tone="muted">{linkFlow.message ??
                      `Finish authorizing ${providerName[linkFlow.attempt.provider]} in your browser, then return to Keynivo.`}</AppText>
                    <ProviderLinkButton provider={linkFlow.attempt.provider} action="continue" busy={busy}
                      disabled={!cloudSyncActive} onPress={() => reviewLink(linkFlow)} />
                    <Button title="Cancel linking" intent="secondary" disabled={busy} onPress={() => setLinkFlow(null)} />
                  </> : linkFlow?.step === 'restart' ? <>
                    <ErrorText message={linkFlow.message} />
                    <ProviderLinkButton provider={linkFlow.selection.provider} action="restart" busy={busy}
                      disabled={!cloudSyncActive} onPress={() => startLink(linkFlow.selection)} />
                    <Button title="Cancel linking" intent="secondary" disabled={busy} onPress={() => setLinkFlow(null)} />
                  </> : linkFlow?.step === 'review' ? <>
                    {hasReplacementBackup(linkFlow.preview) ? <>
                      <AppText>Use the {linkFlow.preview.source.entryCount} authenticators backed up under {providerName[linkFlow.preview.attempt.provider]} to replace this phone’s vault and the current cloud backup?</AppText>
                      <Button title="Confirm replacement" intent="danger" disabled={busy || !cloudSyncActive}
                        onPress={() => applyLink('replace', linkFlow.preview)} />
                    </> : <>
                      <AppText tone="muted">{providerName[linkFlow.preview.attempt.provider]} has no backed-up authenticators to replace this vault.</AppText>
                      <Button title="Link and merge" disabled={busy || !cloudSyncActive} onPress={() => applyLink('merge', linkFlow.preview)} />
                    </>}
                    <Button title="Cancel linking" intent="secondary" disabled={busy} onPress={() => setLinkFlow(null)} />
                </> : linkableProviders.map((provider) => (
                  <ProviderLinkButton key={provider} provider={provider} action={page.user.signInMethods[provider] ? 'unlink' : 'link'}
                    disabled={busy || !cloudSyncActive}
                    onPress={() => page.user.signInMethods[provider] ? unlinkProvider(provider) : setLinkFlow({ step: 'choose', provider })} />
                ))}
              </Card>}
              {client && credential && credentialManagement && page.user.signInMethods.emailPassword && <CredentialSettings
                key={page.user.id}
                email={page.user.email}
                active={cloudSyncActive}
                disabled={busy || linkFlow !== null}
                onStartEmailChange={(address, currentPassword, signal) =>
                  client.startEmailChange(credential, address, currentPassword, signal)}
                onConfirmEmailChange={async (challenge, verificationCode, signal) => {
                  const user = await client.confirmEmailChange(credential, challenge, verificationCode, signal);
                  if (!signal.aborted) {
                    setEmail(user.email);
                    setPage((current) => current.type === 'profile' && current.user.id === user.id ? { type: 'profile', user } : current);
                  }
                }}
                onChangePassword={(currentPassword, newPassword, signal) =>
                  client.changePassword(credential, currentPassword, newPassword, signal)}
                onForgotPassword={() => openPasswordReset(page.user.email)}
                describeError={credentialError}
              />}
              {client && credential && Platform.OS === 'ios' && <KeynivoWatchCard
                key={`${page.user.id}:${vaultId}`}
                client={client} userId={page.user.id} credential={credential} vaultId={vaultId} entries={entries}
                active={cloudSyncActive} busy={busy} canUseEntries={canUseEntries} runMutation={runMutation} />}
              {wearSetupRequest ? null : wearCard}
              <Button title="Sign out" intent="secondary" busy={busy && !submittingDeletion.current} disabled={busy} onPress={signOut} />
              <View style={[styles.deletion, { borderTopColor: theme.border }]}>
                {!deletionAvailable && <AppText tone="muted">{errors.deletion_unavailable}</AppText>}
                <Button title="Delete account" intent="danger" busy={submittingDeletion.current && busy}
                  disabled={!deletionAvailable || busy} onPress={deleteAccount} />
              </View>
            </>}
            {page.type === 'deleted' && <>
              <AppText>Your Keynivo account was deleted.</AppText>
              <Button title="Finish clearing this phone" intent="danger" busy={busy} onPress={() => void run(async () => { await onDeleteLocalData(vaultId); })} />
              {page.appleLinked && <AppText tone="muted">You can remove Keynivo’s Apple sign-in authorization in your Apple Account settings. Open Sign in with Apple, choose Keynivo, and select Stop Using Sign in with Apple.</AppText>}
            </>}
            {!credential && !socialProvider && (page.type === 'unavailable' || isCredentialsPage) && (
              <View style={[styles.localActions, { borderTopColor: theme.border }]}>
                <AccountTextButton title="Delete local data" tone="danger" disabled={busy} onPress={deleteThisPhone} />
              </View>
            )}
            {notice && <AppText variant="small" accessibilityLiveRegion="polite">{notice}</AppText>}
          </Screen>
        </KeyboardAvoidingView>
      )}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fields: { gap: 14 },
  separator: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  divider: { flex: 1, height: StyleSheet.hairlineWidth },
  providers: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  textButton: { alignSelf: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 12, borderRadius: 12 },
  centeredText: { textAlign: 'center' },
  localActions: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 },
  accountDetails: { gap: 4 },
  deletion: { gap: 12, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16 },
});
