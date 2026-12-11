import { applicationId } from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { getLanTestAccountConfig, isUsbTestAccountsEnabled } from '../services/usbTestMode';

export const usesUsbTestAccounts = isUsbTestAccountsEnabled();
export const lanTestAccountConfig = getLanTestAccountConfig();

const usesLocalTestAccounts = usesUsbTestAccounts || lanTestAccountConfig !== null;
const nativeOrigin: unknown = Constants.expoConfig?.extra?.apiBaseUrl;
const nativePlatform = applicationId === 'org.example.keynivo' &&
  (Platform.OS === 'android' || Platform.OS === 'ios') ? Platform.OS : null;

export const mobileAppPlatform = usesLocalTestAccounts ? 'android' : nativePlatform;
export const mobileApiBaseUrl = usesLocalTestAccounts ? 'http://127.0.0.1:5005'
  : typeof nativeOrigin === 'string' ? nativeOrigin : null;
