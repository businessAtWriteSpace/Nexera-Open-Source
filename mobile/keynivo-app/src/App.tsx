import {
  PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold, PlusJakartaSans_700Bold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { createNavigationContainerRef, DarkTheme, DefaultTheme, NavigationContainer, StackActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useFonts } from 'expo-font';
import { enableAppSwitcherProtectionAsync, preventScreenCaptureAsync } from 'expo-screen-capture';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Linking, Platform, StyleSheet, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { supportsWearVaultSync } from '../modules/keynivo-wear';
import { ConfirmationProvider, useConfirmation } from './components/ConfirmationDialog';
import { AppText, Button, Card, ErrorText, Screen } from './components/ui';
import { useVaultCloud } from './context/useVaultCloud';
import { useWatchVault } from './context/useWatchVault';
import { useWearVault } from './context/useWearVault';
import { configuredAccountClient } from './context/accountClient';
import { sameAuthenticator, type TotpParameters } from './features/authenticators/totp';
import type { VaultStack } from './navigation/types';
import { AuthenticatorEditorScreen } from './screens/AuthenticatorEditorScreen';
import { AuthenticatorsScreen, AuthenticatorsStartupScreen } from './screens/AuthenticatorsScreen';
import { KeynivoAccountScreen } from './screens/KeynivoAccountScreen';
import { ScanScreen } from './screens/ScanScreen';
import { TransferScreen } from './screens/TransferScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { VaultAccessScreen } from './screens/VaultAccessScreen';
import { readAppLock, saveAppLock, verifyAppLock } from './services/appLock';
import type { CloudSnapshot, PendingEmailVerification } from './services/keynivoAccount';
import { checkAccountDeletion } from './services/accountDeletionReceipt';
import { finishLocalDeletion, markLocalDeletion, resumeLocalDeletion } from './services/localDataDeletion';
import { draftVaultOrder, saveCloudConnection, stageCloudVaultSwitch, type CloudOwner } from './services/vaultCloud';
import {
  createLocalVault, initializeVault, random, readVault, replaceLocalVault, requiresLegacyVaultUnlock, saveVault, unlockVault,
  type StoredVault, type VaultSession,
} from './services/vaultStorage';
import { watchOwner } from './services/watchSync';
import { revokeOtherWatchOwners } from './services/watchEnrollments';
import { useTheme } from './theme/tokens';
import { AppearanceProvider } from './theme/AppearanceProvider';
import { randomVaultId, type VaultEntry } from './vault/crypto';
import { MAX_VAULT_ENTRIES, type VaultOrder } from './vault/format';

const Stack = createNativeStackNavigator<VaultStack>();
const wearSetupUrl = 'org.example.keynivo://wear-setup';

type Editor = { id?: string; initial: TotpParameters | null; revision: number };

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular, PlusJakartaSans_500Medium, PlusJakartaSans_600SemiBold, PlusJakartaSans_700Bold,
    BebasNeue_400Regular: require('../assets/fonts/BebasNeue_400Regular.ttf'),
  });

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <AppearanceProvider>
        <AppFrame>
          <ConfirmationProvider>
            <Keynivo fontsPending={!fontsLoaded && !fontError} />
          </ConfirmationProvider>
        </AppFrame>
      </AppearanceProvider>
    </SafeAreaProvider>
  );
}

function AppFrame({ children }: PropsWithChildren) {
  const theme = useTheme();

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      {children}
    </SafeAreaView>
  );
}

function Keynivo({ fontsPending }: { fontsPending: boolean }) {
  const theme = useTheme();
  const showConfirmation = useConfirmation();
  const [stored, setStored] = useState<StoredVault | null | undefined>(undefined);
  const [initialized, setInitialized] = useState(false);
  const [startupError, setStartupError] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingVerification, setPendingVerification] = useState<PendingEmailVerification | null>(null);
  const [session, setSession] = useState<VaultSession | null>(null);
  const [editor, setEditor] = useState<Editor>({ initial: null, revision: 0 });
  const [appState, setAppState] = useState(AppState.currentState);
  const [accountOpen, setAccountOpen] = useState(false);
  const [appLock, setAppLock] = useState(false);
  const [locked, setLocked] = useState(false);
  const [clearingVault, setClearingVault] = useState(false);
  const [wearSetupRequest, setWearSetupRequest] = useState(0);
  const [navigationMount, setNavigationMount] = useState(0);
  const nav = useRef(createNavigationContainerRef<VaultStack>()).current;
  const handledWearSetup = useRef(0);
  const appLockEnabled = useRef(false);
  const lockedNow = useRef(false);
  const epoch = useRef(0);
  const pending = useRef(false);
  const activeSession = useRef<VaultSession | null>(null);

  const showSession = useCallback((next: VaultSession, current: () => boolean) => {
    if (!current()) {
      next.rootKey.fill(0);
      return;
    }
    activeSession.current = next;
    setSession(next);
  }, []);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      setAppState(state);
      if (state === 'background' && appLockEnabled.current) {
        lockedNow.current = true;
        setLocked(true);
      }
    });
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !supportsWearVaultSync) return;
    let listening = true;
    const receive = (url: string | null | undefined) => {
      if (listening && url === wearSetupUrl) setWearSetupRequest((request) => request + 1);
    };
    const listener = Linking.addEventListener('url', ({ url }) => receive(url));
    void Linking.getInitialURL().then(receive).catch(() => undefined);
    return () => {
      listening = false;
      listener.remove();
    };
  }, []);

  useEffect(() => () => {
    epoch.current += 1;
    activeSession.current?.rootKey.fill(0);
    activeSession.current = null;
  }, []);

  const initialize = useCallback(async () => {
    const startedAt = epoch.current;
    const current = () => epoch.current === startedAt;
    setStartupError('');
    try {
      await preventScreenCaptureAsync('keynivo-vault');
      if (Platform.OS === 'ios') await enableAppSwitcherProtectionAsync(1);
      await resumeLocalDeletion();
      const [found, lockEnabled] = await Promise.all([initializeVault(), readAppLock()]);
      if (!current()) return;
      appLockEnabled.current = lockEnabled;
      lockedNow.current = Boolean(found) && lockEnabled;
      setAppLock(lockEnabled);
      setLocked(lockedNow.current);
      setStored(found);
      if (found && !lockEnabled && !requiresLegacyVaultUnlock(found)) {
        try {
          showSession(await unlockVault(found), current);
        } catch {
          if (current()) setError('Keynivo could not open the local vault. Try again before deleting any data.');
        }
      }
      if (current()) setInitialized(true);
    } catch {
      if (current()) setStartupError('Keynivo could not initialize protected storage. Try again while your device is unlocked.');
    }
  }, [showSession]);

  useEffect(() => { void initialize(); }, [initialize]);

  async function perform(action: (current: () => boolean) => Promise<void>, propagateError = false, allowBackground = false) {
    if (pending.current || (!allowBackground && AppState.currentState === 'background')) {
      if (propagateError) throw new Error('Another vault operation is in progress. Try again.');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError(null);
    const startedAt = epoch.current;
    const current = () => epoch.current === startedAt;
    try {
      await action(current);
    } catch (cause) {
      if (current()) {
        if (propagateError) throw cause;
        setError(cause instanceof Error ? cause.message : 'The operation could not be completed. Try again.');
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function openVault() {
    void perform(async (current) => {
      const found = await readVault();
      if (found && appLockEnabled.current && !await verifyAppLock('Unlock Keynivo')) return;
      if (AppState.currentState === 'background' || !current()) return;

      if (!activeSession.current) {
        const next = found ? await unlockVault(found) : await createLocalVault();
        showSession(next, current);
        if (current()) setStored(await readVault());
      }
      if (current()) {
        lockedNow.current = false;
        setLocked(false);
      }
    });
  }

  function changeAppLock(enabled: boolean) {
    void perform(async (current) => {
      if (enabled === appLockEnabled.current || !await verifyAppLock(enabled ? 'Enable app lock' : 'Turn off app lock')) return;
      if (!current()) return;
      await saveAppLock(enabled);
      appLockEnabled.current = enabled;
      setAppLock(enabled);
      const shouldLock = enabled && AppState.currentState === 'background';
      lockedNow.current = shouldLock;
      setLocked(shouldLock);
    });
  }

  async function deleteLocalData(expectedVaultId?: string) {
    await perform(async (current) => {
      if (expectedVaultId && expectedVaultId !== activeSession.current?.vault.vaultId) return;
      await markLocalDeletion();
      const { cleanupPending } = await finishLocalDeletion().catch(() => ({ cleanupPending: true }));
      if (!current()) return;
      activeSession.current?.rootKey.fill(0);
      activeSession.current = null;
      lockedNow.current = false;
      setLocked(false);
      setSession(null);
      setStored(null);
      setPendingVerification(null);
      setEditor({ initial: null, revision: 0 });
      setAccountOpen(false);
      appLockEnabled.current = false;
      setAppLock(false);
      if (cleanupPending) {
        setInitialized(false);
        setStartupError('Unlock your device and try again to finish deleting local data.');
      }
    }, true, true);
  }

  const pendingDeletion = useRef(deleteLocalData);
  pendingDeletion.current = deleteLocalData;
  const vaultId = session?.vault.vaultId;
  useEffect(() => {
    if (accountOpen || appState === 'background' || !vaultId) return;
    const client = configuredAccountClient();
    if (!client) return;
    const controller = new AbortController();
    let checking = false;
    const check = async () => {
      if (checking || pending.current) return;
      checking = true;
      try {
        if (await checkAccountDeletion(client, vaultId, controller.signal) && !controller.signal.aborted) {
          await pendingDeletion.current(vaultId);
        }
      } catch {
        // Connectivity can return later. Only a confirmed deletion triggers the wipe.
      } finally {
        checking = false;
      }
    };
    void check();
    const retry = setInterval(check, 15_000);
    return () => { clearInterval(retry); controller.abort(); };
  }, [accountOpen, appState, vaultId]);

  function confirmLocalDeletion() {
    showConfirmation({
      title: 'Delete local data?',
      message: 'This permanently removes this phone’s authenticator entries and local vault data.',
      confirmLabel: 'Delete local data',
      destructive: true,
      onConfirm: () => {
        setClearingVault(true);
        void deleteLocalData()
          .catch(() => setError('Keynivo could not delete the local vault. Try again.'))
          .finally(() => setClearingVault(false));
      },
    });
  }

  async function replaceLocalEntries(entries: VaultEntry[], expected?: VaultEntry[], cloudOrder?: VaultOrder) {
    await perform(async (current) => {
      const unlocked = activeSession.current;
      if (!unlocked || lockedNow.current) throw new Error('Unlock Keynivo to update the vault.');
      if (expected && unlocked.vault.entries !== expected) throw new Error('The local vault changed. Try again.');
      showSession(await saveVault(unlocked, { ...unlocked.vault, entries, ...(cloudOrder && { cloudOrder }) }), current);
    }, true);
  }

  function reorderLocalEntries(entries: VaultEntry[], expected: VaultEntry[]) {
    return replaceLocalEntries(entries, expected, draftVaultOrder(activeSession.current?.vault.cloudOrder, expected, entries));
  }

  async function switchCloudVault(owner: CloudOwner, snapshot: CloudSnapshot, expected: VaultEntry[], signal: AbortSignal) {
    await perform(async (current) => {
      const unlocked = activeSession.current;
      if (!unlocked || unlocked.vault.vaultId !== owner.vaultId || unlocked.vault.entries !== expected) {
        throw new Error('The local vault changed. Check cloud sync again.');
      }
      const checkAccess = () => {
        if (!current() || signal.aborted || activeSession.current !== unlocked || lockedNow.current ||
            (AppState.currentState !== 'active' && AppState.currentState !== null)) {
          throw new Error('Open and unlock Keynivo to switch the vault.');
        }
      };
      checkAccess();
      const replacement = await replaceLocalVault(unlocked, snapshot.entries, async (newVaultId) => {
        checkAccess();
        await stageCloudVaultSwitch(owner, newVaultId, snapshot);
        checkAccess();
        await revokeOtherWatchOwners(watchOwner(owner.origin, owner.userId, newVaultId));
        checkAccess();
      });
      unlocked.rootKey.fill(0);
      // The staged binding already protects the replacement if this cleanup is interrupted.
      await saveCloudConnection({ ...owner, vaultId: replacement.vault.vaultId }, snapshot).catch(() => undefined);
      showSession(replacement, current);
      if (current()) {
        setStored({ key_slot: replacement.keySlot, ciphertext: replacement.ciphertext });
        setEditor((previous) => ({ initial: null, revision: previous.revision + 1 }));
      }
    }, true);
  }

  async function importTransfer(received: TotpParameters[]) {
    const unlocked = activeSession.current;
    if (!unlocked || lockedNow.current) throw new Error('Unlock Keynivo to import authenticators.');
    const entries = [...unlocked.vault.entries];
    for (const candidate of received) {
      if (!entries.some((entry) => sameAuthenticator(entry, candidate))) {
        entries.push({ ...candidate, id: randomVaultId(random) });
      }
    }
    if (entries.length > MAX_VAULT_ENTRIES) throw new Error(`Keynivo supports up to ${MAX_VAULT_ENTRIES} authenticators per vault.`);
    if (entries.length !== unlocked.vault.entries.length) await replaceLocalEntries(entries);
    if (nav.isReady()) nav.dispatch(StackActions.popToTop());
  }

  function startEditor(entry?: VaultEntry) {
    if (pending.current || lockedNow.current || !activeSession.current) return;
    setError(null);
    setEditor((previous) => ({ id: entry?.id, initial: entry ?? null, revision: previous.revision + 1 }));
    nav.navigate('AuthenticatorEditor');
  }

  function finishEditing() {
    setEditor((previous) => ({ initial: null, revision: previous.revision + 1 }));
    if (nav.isReady() && nav.canGoBack()) nav.goBack();
  }

  function saveEntry(input: TotpParameters) {
    const unlocked = activeSession.current;
    if (!unlocked || pending.current || lockedNow.current) return;
    const duplicate = unlocked.vault.entries.find((entry) => entry.id !== editor.id && sameAuthenticator(entry, input));

    const commit = (replaceId?: string) => {
      void perform(async (current) => {
        if (activeSession.current !== unlocked || lockedNow.current) return;
        const id = editor.id ?? replaceId ?? randomVaultId(random);
        const replacement = { ...input, id };
        const entries = unlocked.vault.entries.filter((entry) => entry.id !== replaceId || replaceId === id);
        const nextEntries = entries.some((entry) => entry.id === id)
          ? entries.map((entry) => entry.id === id ? replacement : entry)
          : [...entries, replacement];
        const next = await saveVault(unlocked, { ...unlocked.vault, entries: nextEntries });
        showSession(next, current);
        if (current()) finishEditing();
      });
    };

    if (duplicate) {
      showConfirmation({
        title: 'This authenticator is already saved',
        message: 'An existing entry uses this secret and code settings. Replace that entry?',
        confirmLabel: 'Replace entry',
        destructive: true,
        onConfirm: () => commit(duplicate.id),
      });
    } else {
      commit();
    }
  }

  async function deleteEntry(id: string, expectedSession: VaultSession, onSaved?: () => void) {
    const unlocked = activeSession.current;
    if (!unlocked || unlocked.rootKey !== expectedSession.rootKey || lockedNow.current || AppState.currentState === 'background') return;
    if (pending.current) throw new Error('Another vault operation is in progress. Try again.');

    const entries = unlocked.vault.entries.filter((entry) => entry.id !== id);
    if (entries.length === unlocked.vault.entries.length) return;

    await perform(async (current) => {
      const next = await saveVault(unlocked, { ...unlocked.vault, entries });
      showSession(next, current);
      if (current()) onSaved?.();
    }, true);
  }

  function confirmEditorDeletion(id: string, expectedSession: VaultSession) {
    showConfirmation({
      title: 'Delete this authenticator?',
      message: 'Make sure you can still sign in to the service before removing its code.',
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        void deleteEntry(id, expectedSession, () => {
          if (nav.getCurrentRoute()?.name === 'AuthenticatorEditor') finishEditing();
        }).catch((cause) => {
          if (nav.getCurrentRoute()?.name === 'AuthenticatorEditor') {
            setError(cause instanceof Error ? cause.message : 'The authenticator could not be deleted. Try again.');
          }
        });
      },
    });
  }

  const cloudSyncActive = !locked && (appState === 'active' || appState === null);
  const [foregroundSyncCheck, setForegroundSyncCheck] = useState(0);
  useEffect(() => {
    if (!cloudSyncActive || !vaultId) return;
    const timer = setTimeout(() => setForegroundSyncCheck((previous) => previous + 1), 5_000);
    return () => clearTimeout(timer);
  }, [cloudSyncActive, vaultId]);

  const canUseCloudEntries = useCallback((entries: VaultEntry[]) =>
    !pending.current && !lockedNow.current && (AppState.currentState === 'active' || AppState.currentState === null) &&
    activeSession.current?.vault.entries === entries, []);
  const cloudIssue = useVaultCloud(
    session?.vault ?? null, cloudSyncActive && !accountOpen, foregroundSyncCheck, canUseCloudEntries, replaceLocalEntries,
  );
  useWatchVault(session?.vault ?? null, cloudSyncActive, canUseCloudEntries);
  useWearVault(session?.vault ?? null, cloudSyncActive, canUseCloudEntries);

  useEffect(() => {
    if (wearSetupRequest === handledWearSetup.current || !initialized || fontsPending || !session ||
        !cloudSyncActive || lockedNow.current || busy || !nav.isReady()) return;
    handledWearSetup.current = wearSetupRequest;
    nav.navigate('Account', { wearSetupRequest });
  }, [wearSetupRequest, initialized, fontsPending, session, cloudSyncActive, busy, nav, navigationMount]);

  const navBase = theme.dark ? DarkTheme : DefaultTheme;
  const navTheme = { ...navBase, colors: {
    ...navBase.colors, background: theme.background, card: theme.surface, border: theme.border,
    text: theme.text, primary: theme.accentText,
  } };

  let content;
  if (!initialized || fontsPending) {
    content = startupError && !fontsPending ? (
      <Screen contentContainerStyle={styles.center}>
        <View style={styles.recovery}>
          <Card>
            <AppText variant="heading" accessibilityRole="header">Could not open Keynivo</AppText>
            <ErrorText message={startupError} />
            <Button title="Try again" onPress={() => void initialize()} />
          </Card>
        </View>
      </Screen>
    ) : <AuthenticatorsStartupScreen useSystemWordmark={fontsPending} />;
  } else if (session) {
    const editingId = editor.id;
    content = (
      <NavigationContainer ref={nav} theme={navTheme} onReady={() => setNavigationMount((mount) => mount + 1)}
        onStateChange={() => setAccountOpen(nav.getCurrentRoute()?.name === 'Account')}>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Authenticators">
            {() => <AuthenticatorsScreen entries={session.vault.entries} onAdd={() => startEditor()} onEdit={startEditor}
              onDelete={({ id }) => deleteEntry(id, session)} onReorder={reorderLocalEntries}
              orderConflict={session.vault.cloudOrder?.conflict}
              onSettings={() => { setError(null); nav.navigate('Settings'); }} />}
          </Stack.Screen>
          <Stack.Screen name="AuthenticatorEditor">
            {({ navigation }) => <AuthenticatorEditorScreen key={editor.revision} initial={editor.initial} editing={Boolean(editingId)} busy={busy} error={error}
              onBack={navigation.goBack} onSave={saveEntry} onScan={() => navigation.navigate('Scan')}
              onDelete={editingId ? () => confirmEditorDeletion(editingId, session) : undefined} />}
          </Stack.Screen>
          <Stack.Screen name="Scan">
            {({ navigation }) => <ScanScreen onBack={navigation.goBack} onScan={(entry) => {
              setEditor((previous) => ({ ...previous, initial: entry, revision: previous.revision + 1 }));
              navigation.goBack();
            }} onTransfer={importTransfer} />}
          </Stack.Screen>
          <Stack.Screen name="Transfer">
            {({ navigation }) => <TransferScreen entries={session.vault.entries} onBack={navigation.goBack} />}
          </Stack.Screen>
          <Stack.Screen name="Settings">
            {({ navigation }) => (
              <SettingsScreen
                busy={busy}
                error={error ?? cloudIssue}
                hasEntries={session.vault.entries.length > 0}
                appLock={appLock}
                onAppLock={changeAppLock}
                onTransfer={() => nav.navigate('Transfer')}
                openAccount={() => nav.navigate('Account')}
                onBack={navigation.goBack}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="Account">
            {({ navigation, route }) => <KeynivoAccountScreen
              entry="manage"
              wearSetupRequest={route.params?.wearSetupRequest}
              onBack={navigation.goBack}
              pendingVerification={pendingVerification}
              onPendingVerificationChange={setPendingVerification}
              entries={session.vault.entries}
              cloudOrder={session.vault.cloudOrder}
              cloudSyncActive={cloudSyncActive}
              foregroundSyncCheck={foregroundSyncCheck}
              canUseEntries={canUseCloudEntries}
              onApplyEntries={replaceLocalEntries}
              onSwitchCloudVault={switchCloudVault}
              onTransferLocal={() => navigation.navigate('Transfer')}
              onDeleteLocalData={deleteLocalData}
              vaultId={session.vault.vaultId}
              cloudIssue={cloudIssue}
            />}
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>
    );
  }

  const needsAccess = initialized && !fontsPending && (!session || locked);
  return (
    <View style={styles.root}>
      <View style={[styles.root, (appState === 'background' || needsAccess) && styles.hidden]}>{content}</View>
      {appState !== 'background' && needsAccess && <VaultAccessScreen
        hasVault={Boolean(stored || session)}
        busy={busy}
        busyTitle={clearingVault ? 'Clearing your vault…' : undefined}
        error={error}
        onContinue={openVault}
        onReset={!session && stored && error ? confirmLocalDeletion : undefined}
      />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { justifyContent: 'center' },
  hidden: { display: 'none' },
  recovery: { width: '100%', maxWidth: 360, alignSelf: 'center' },
});
