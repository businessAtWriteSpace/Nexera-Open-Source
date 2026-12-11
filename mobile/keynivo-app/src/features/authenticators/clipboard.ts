import * as Clipboard from 'expo-clipboard';
import { AppState, Platform } from 'react-native';

const CLIPBOARD_LIFETIME_MS = 30_000;
type PendingClear = {
  code: string;
  deadline: number;
  stop: () => void;
};

let pendingClear: PendingClear | undefined;
let clipboardOperations: Promise<void> = Promise.resolve();

function enqueue<T>(operation: () => Promise<T>) {
  const result = clipboardOperations.then(operation);
  clipboardOperations = result.then(() => undefined, () => undefined);
  return result;
}

function clearAndroidCopyWhenActive(copy: PendingClear) {
  void enqueue(async () => {
    if (pendingClear !== copy || AppState.currentState !== 'active') return;

    copy.stop();
    pendingClear = undefined;
    if (await Clipboard.getStringAsync() === copy.code && AppState.currentState === 'active') {
      await Clipboard.setStringAsync('', { android: { isSensitive: true } });
    }
  }).catch(() => {
    // Android may restrict clipboard reads when the app loses focus.
  });
}

export function copyAuthenticatorCode(code: string, validUntil: number) {
  return enqueue(async () => {
    const deadline = Math.min(validUntil, Date.now() + CLIPBOARD_LIFETIME_MS);
    if (deadline <= Date.now()) return false;

    const copied = await Clipboard.setStringAsync(code, {
      ios: { localOnly: true, expiresAt: new Date(deadline) },
      android: { isSensitive: true },
    });
    if (!copied || Platform.OS !== 'android') return copied;

    pendingClear?.stop();
    const copy: PendingClear = {
      code,
      deadline,
      stop: () => {
        clearTimeout(timer);
        subscription.remove();
      },
    };
    pendingClear = copy;
    const timer = setTimeout(() => clearAndroidCopyWhenActive(copy), Math.max(0, deadline - Date.now()));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && Date.now() >= copy.deadline) clearAndroidCopyWhenActive(copy);
    });
    return true;
  });
}
