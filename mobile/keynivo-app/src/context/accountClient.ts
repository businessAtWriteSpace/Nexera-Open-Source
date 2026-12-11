import { createKeynivoAccountClient } from '../services/keynivoAccount';
import { createLanTestAccountFetch } from '../services/lanTestAccountTransport';
import { lanTestAccountConfig, mobileApiBaseUrl, mobileAppPlatform, usesUsbTestAccounts } from './mobileRuntime';

export function configuredAccountClient() {
  if (!mobileApiBaseUrl || !mobileAppPlatform) return null;
  try {
    const fetcher = lanTestAccountConfig
      ? createLanTestAccountFetch(lanTestAccountConfig.origin, lanTestAccountConfig.publicKey)
      : undefined;
    return createKeynivoAccountClient(mobileApiBaseUrl, mobileAppPlatform, fetcher, {
      usbTest: usesUsbTestAccounts || Boolean(lanTestAccountConfig),
    });
  } catch {
    return null;
  }
}
