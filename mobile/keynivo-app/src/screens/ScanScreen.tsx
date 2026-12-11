import { useIsFocused } from '@react-navigation/native';
import { CameraView, useCameraPermissions, type BarcodeSettings } from 'expo-camera';
import { Camera } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, View } from 'react-native';
import { ScreenFrame } from '../components/ScreenFrame';
import { ScreenLoading } from '../components/ScreenLoading';
import { AppText, Button, Card, ErrorText, Screen } from '../components/ui';
import { parseEnrollmentTotpUri, type TotpParameters } from '../features/authenticators/totp';
import { createTransferReceiver, isTransferFrame, type TransferProgress, type TransferReceiver } from '../features/authenticators/transfer';
import { useTheme } from '../theme/tokens';

const qrScannerSettings = { barcodeTypes: ['qr'] } satisfies BarcodeSettings;
const expiredMessage = 'This transfer expired. Generate new QR codes on your old phone.';
const cameraStartTimeout = 10_000;

function QrScanner({ onRead }: { onRead?: (value: string) => void }) {
  const theme = useTheme();
  const [mode, setMode] = useState<'starting' | 'ready' | 'error'>('starting');
  const cameraReady = useRef(false);

  useEffect(() => {
    if (mode !== 'starting') return;
    const timeout = setTimeout(() => setMode((current) => current === 'starting' ? 'error' : current), cameraStartTimeout);
    return () => clearTimeout(timeout);
  }, [mode]);

  if (mode === 'error') {
    return (
      <Card>
        <ErrorText message="Keynivo could not start the camera." />
        <Button title="Retry camera" intent="secondary" onPress={() => {
          cameraReady.current = false;
          setMode('starting');
        }} />
      </Card>
    );
  }

  return (
    <View style={[styles.frame, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={qrScannerSettings}
        onBarcodeScanned={onRead ? ({ data }) => {
          if (cameraReady.current) onRead(data);
        } : undefined}
        onCameraReady={() => {
          cameraReady.current = true;
          setMode('ready');
        }}
        onMountError={() => {
          cameraReady.current = false;
          setMode('error');
        }}
      />
      {mode === 'starting' ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.surface }]}>
          <ScreenLoading title="Starting camera…" />
        </View>
      ) : <View pointerEvents="none" style={styles.guide} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />}
    </View>
  );
}

export function ScanScreen({ onBack, onScan, onTransfer }: {
  onBack: () => void;
  onScan: (entry: TotpParameters) => void;
  onTransfer?: (entries: TotpParameters[]) => Promise<void>;
}) {
  const theme = useTheme();
  const focused = useIsFocused();
  const [permission, requestPermission, getPermission] = useCameraPermissions({ get: false });
  const [permissionStatus, setPermissionStatus] = useState<'checking' | 'ready' | 'error'>('checking');
  const [permissionAttempt, setPermissionAttempt] = useState(0);
  const [permissionError, setPermissionError] = useState('');
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [appState, setAppState] = useState(AppState.currentState);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<TransferProgress>();
  const [busy, setBusy] = useState(false);
  const currentReceiver = useRef<TransferReceiver | undefined>(undefined);
  const ready = useRef<TransferProgress | undefined>(undefined);
  const paused = useRef(false);
  const importing = useRef(false);
  const requesting = useRef(false);
  const active = (appState ?? 'active') === 'active';
  const expiresAt = progress?.expiresAt;
  const entries = progress?.entries;

  const reset = useCallback((message = '') => {
    currentReceiver.current?.dispose();
    currentReceiver.current = undefined;
    ready.current = undefined;
    paused.current = Boolean(message);
    setProgress(undefined);
    setError(message);
  }, []);

  useEffect(() => {
    if (!focused) reset();
    const subscription = AppState.addEventListener('change', (state) => {
      setAppState(state);
      if (state === 'background' && currentReceiver.current) reset();
    });
    return () => subscription.remove();
  }, [focused, reset]);

  useEffect(() => () => currentReceiver.current?.dispose(), []);

  useEffect(() => {
    setPermissionStatus('checking');
    if (!focused || !active) return;
    let current = true;
    void getPermission().then(
      () => { if (current) setPermissionStatus('ready'); },
      () => { if (current) setPermissionStatus('error'); },
    );
    return () => { current = false; };
  }, [active, focused, getPermission, permissionAttempt]);

  useEffect(() => {
    if (!expiresAt) return;
    const receiver = currentReceiver.current;
    const timeout = setTimeout(() => {
      if (currentReceiver.current === receiver) reset(expiredMessage);
    }, Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [expiresAt, reset]);

  function accept(data: string) {
    if (!focused || (AppState.currentState ?? 'active') !== 'active' || paused.current || importing.current) return;

    try {
      if (isTransferFrame(data)) {
        if (!onTransfer) throw new Error('Open Add authenticator to import a Keynivo transfer.');

        const receiver = currentReceiver.current ?? createTransferReceiver();
        currentReceiver.current = receiver;
        const next = receiver.accept(data);
        if (next.entries) {
          ready.current = next;
          paused.current = true;
          setProgress(next);
        } else {
          setProgress((previous) => previous?.received === next.received ? previous : next);
        }
      } else if (!currentReceiver.current) {
        paused.current = true;
        onScan(parseEnrollmentTotpUri(data));
      }
    } catch (cause) {
      reset(cause instanceof Error ? cause.message : 'Unable to read this QR code.');
    }
  }

  async function importTransfer() {
    const receiver = currentReceiver.current;
    if (importing.current || !progress || ready.current !== progress || !entries || !onTransfer || !receiver) return;
    if (Date.now() >= progress.expiresAt) {
      reset(expiredMessage);
      return;
    }
    importing.current = true;
    setBusy(true);
    setError('');
    try {
      await onTransfer(entries);
      if (currentReceiver.current === receiver) reset();
    } catch (cause) {
      if (currentReceiver.current === receiver) {
        setError(cause instanceof Error ? cause.message : 'Could not save the transferred authenticators.');
      }
    } finally {
      importing.current = false;
      setBusy(false);
    }
  }

  async function openCameraAccess() {
    if (requesting.current) return;
    requesting.current = true;
    setRequestingAccess(true);
    setPermissionError('');
    try {
      if (permission?.canAskAgain === false) await Linking.openSettings();
      else await requestPermission();
    } catch {
      setPermissionError('Keynivo could not open camera permissions. Try again.');
    } finally {
      requesting.current = false;
      setRequestingAccess(false);
    }
  }

  let content;
  if (busy) {
    content = <ScreenLoading title="Importing authenticators…" />;
  } else if (entries) {
    const label = entries.length === 1 ? 'authenticator' : 'authenticators';
    content = (
      <Screen>
        <Card>
          <AppText tone="muted">Add {entries.length} {label} to this phone.</AppText>
        </Card>
        <ErrorText message={error} />
        <Button title={`Import ${entries.length} ${label}`} onPress={() => void importTransfer()} />
        <Button title="Cancel transfer" intent="secondary" onPress={() => reset()} />
      </Screen>
    );
  } else if (!focused || !active || permissionStatus === 'checking') {
    content = <ScreenLoading title="Checking camera access…" />;
  } else if (permissionStatus === 'error') {
    content = (
      <Screen>
        <Card>
          <ErrorText message="Keynivo could not check camera access." />
          <Button title="Try again" intent="secondary" onPress={() => setPermissionAttempt((value) => value + 1)} />
        </Card>
      </Screen>
    );
  } else if (!permission?.granted) {
    content = (
      <Screen>
        <Card>
          <View style={[styles.permissionIcon, { backgroundColor: theme.accentSoft }]}>
            <Camera color={theme.accentText} size={25} />
          </View>
          <AppText variant="heading">Allow camera access</AppText>
          <AppText tone="muted">Allow Keynivo to use the camera to scan a QR code.</AppText>
          <ErrorText message={permissionError} />
          <Button
            title={permission?.canAskAgain === false ? 'Open device settings' : 'Allow camera access'}
            busy={requestingAccess}
            onPress={() => void openCameraAccess()}
          />
        </Card>
      </Screen>
    );
  } else {
    content = (
      <Screen>
        <AppText tone="muted" style={styles.instruction}>
          {progress ? 'Keep your camera on the old phone while the QR codes change.'
            : onTransfer ? 'Scan a setup QR code or a transfer QR code from your old phone.'
            : 'Point your camera at the QR code shown by the service you want to add.'}
        </AppText>
        <QrScanner onRead={error ? undefined : accept} />
        {progress && <AppText variant="label" accessibilityLiveRegion="polite">{progress.received} of {progress.total} QR codes scanned</AppText>}
        <ErrorText message={error} />
        {error && <Button title="Scan again" intent="secondary" onPress={() => reset()} />}
        {progress && <Button title="Cancel transfer" intent="secondary" onPress={() => reset()} />}
      </Screen>
    );
  }

  return (
    <ScreenFrame title={entries || busy ? 'Import authenticators' : 'Scan QR code'} onBack={onBack} backDisabled={busy}>
      {content}
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  instruction: { alignSelf: 'center', width: '100%', maxWidth: 420 },
  frame: { alignSelf: 'center', width: '100%', maxWidth: 420, aspectRatio: 1, borderWidth: 1, borderRadius: 16, overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
  guide: { width: '68%', aspectRatio: 1, borderWidth: 2, borderColor: '#FFFFFFC9', borderRadius: 16 },
  permissionIcon: { width: 48, height: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
});
