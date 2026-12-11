import { getExpoGoProjectConfig, isRunningInExpoGo } from 'expo';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';
import { isLanTestOrigin } from './lanTestOrigin.ts';

export function isAndroidExpoGoDevelopment() {
  return typeof __DEV__ !== 'undefined' && __DEV__ &&
    Platform.OS === 'android' &&
    (isRunningInExpoGo() || Constants.executionEnvironment === ExecutionEnvironment.StoreClient);
}

export function isUsbTestAccountsEnabled() {
  return isAndroidExpoGoDevelopment() && Constants.expoConfig?.extra?.expoGoTestAccounts === true;
}

export function getExpoGoMetroOrigin() {
  if (!isAndroidExpoGoDevelopment()) return null;
  const hosts = [Constants.expoConfig?.hostUri, getExpoGoProjectConfig()?.debuggerHost];
  for (const host of hosts) {
    if (typeof host !== 'string') continue;
    const origin = `http://${host}`;
    if (isLanTestOrigin(origin)) return origin;
  }
  return null;
}

export function getLanTestAccountConfig(): { origin: string; publicKey: string } | null {
  if (!isAndroidExpoGoDevelopment() || isUsbTestAccountsEnabled()) return null;
  const metroOrigin = getExpoGoMetroOrigin();
  if (!metroOrigin) return null;
  const metroPin = process.env.EXPO_PUBLIC_KEYNIVO_METRO_TEST_PIN;
  if (isRelayPin(metroPin)) return { origin: metroOrigin, publicKey: metroPin };
  const manifestPin: unknown = Constants.expoConfig?.extra?.expoGoLanTestPublicKey;
  return isRelayPin(manifestPin)
    ? { origin: `http://${new URL(metroOrigin).hostname}:5005`, publicKey: manifestPin }
    : null;
}

function isRelayPin(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}

export function isLocalTestAccountsEnabled() {
  return isUsbTestAccountsEnabled() || getLanTestAccountConfig() !== null;
}

export function usbTestStorageName(name: string) {
  return isLocalTestAccountsEnabled() ? `${name}-usb-test` : name;
}
