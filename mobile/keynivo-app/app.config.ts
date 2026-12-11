import type { ExpoConfig } from 'expo/config';
import { config as loadDotEnv } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import packageMetadata from './package.json';
import releaseVersion from './release-version.json';

if (process.env.EXPO_NO_DOTENV !== '1') loadDotEnv({ path: join(__dirname, '.env') });

const appId = 'org.example.keynivo';
const icon = './assets/icon.png';
const androidIcon = './assets/adaptive-icon.png';
const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim();
const owner = process.env.EXPO_PUBLIC_EAS_PROJECT_OWNER?.trim();
const appleTeamId = process.env.KEYNIVO_APPLE_TEAM_ID?.trim();
const configuredVersion = process.env.MOBILE_APP_VERSION?.trim();
const { version, build } = releaseVersion;
const apiOrigin = process.env.MOBILE_EXPO_PUBLIC_API_BASE_URL?.trim();
const apiBaseUrl = apiOrigin ? readApiOrigin(apiOrigin) : undefined;
const expoGoTestAccounts = process.env.KEYNIVO_EXPO_GO_TEST_ACCOUNTS === '1';
const expoGoLanTestPublicKey = process.env.NODE_ENV === 'development' && process.env.EAS_BUILD !== 'true'
  ? readLanTestPublicKey() : undefined;

const androidGoogleServicesFile = firebaseFile('android', 'GOOGLE_SERVICES_JSON', 'google-services.json');
const iosGoogleServicesFile = firebaseFile('ios', 'GOOGLE_SERVICE_INFO_PLIST', 'GoogleService-Info.plist');
const usesFirebase = Boolean(androidGoogleServicesFile || iosGoogleServicesFile);

function firebaseFile(platform: 'android' | 'ios', variable: string, filename: string) {
  const localFile = existsSync(join(__dirname, filename)) ? `./${filename}` : undefined;
  const file = process.env[variable]?.trim() || localFile;
  if (file && process.env.EAS_BUILD === 'true' && process.env.EAS_BUILD_PLATFORM === platform &&
      !existsSync(resolve(__dirname, file))) {
    throw new Error(`Set the ${variable} file variable in the Keynivo EAS build environment.`);
  }
  return file;
}

function readApiOrigin(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url.origin;
  } catch {
    throw new Error('MOBILE_EXPO_PUBLIC_API_BASE_URL must be an HTTPS origin without a path, query, or credentials.');
  }
}

function readLanTestPublicKey(): string | undefined {
  try {
    const { publicKey } = JSON.parse(readFileSync(join(__dirname, '.expo', 'keynivo-lan-test.json'), 'utf8'));
    if (typeof publicKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(publicKey)) return undefined;
    const key = Buffer.from(publicKey, 'base64url');
    return key.length === 32 && key.toString('base64url') === publicKey ? publicKey : undefined;
  } catch {
    return undefined;
  }
}

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    !version.split('.').every((part) => Number.isSafeInteger(Number(part))) ||
    !Number.isInteger(build) || build < 1 || build > 2_100_000_000 ||
    packageMetadata.version !== version || (configuredVersion && configuredVersion !== version)) {
  throw new Error('The Keynivo release versions do not match. Set MOBILE_APP_VERSION and run npm run sync:release-version.');
}

if (projectId && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(projectId)) {
  throw new Error('EXPO_PUBLIC_EAS_PROJECT_ID must be an Expo project UUID.');
}

const config: ExpoConfig = {
  name: 'Keynivo',
  slug: 'keynivo',
  version,
  platforms: ['android', 'ios'],
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  scheme: appId,
  ...(existsSync(join(__dirname, icon)) ? { icon } : {}),
  ...(owner && { owner }),
  extra: {
    ...(apiBaseUrl && { apiBaseUrl }),
    ...(projectId && { eas: { projectId } }),
    ...(expoGoTestAccounts && { expoGoTestAccounts }),
    ...(expoGoLanTestPublicKey && { expoGoLanTestPublicKey }),
  },
  updates: { enabled: false },
  ios: {
    bundleIdentifier: appId,
    buildNumber: String(build),
    ...(appleTeamId && { appleTeamId }),
    supportsTablet: true,
    googleServicesFile: iosGoogleServicesFile,
  },
  android: {
    package: appId,
    versionCode: build,
    icon: androidIcon,
    adaptiveIcon: {
      foregroundImage: androidIcon,
      backgroundColor: '#050507',
    },
    allowBackup: false,
    // Screen capture prevention needs no photo access. Remove the optional
    // screenshot detection permissions contributed by native dependencies.
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
    ],
    googleServicesFile: androidGoogleServicesFile,
  },
  plugins: [
    'expo-dev-client',
    ...(usesFirebase ? ['@react-native-firebase/app'] : []),
    ...(appleTeamId ? ['@bacons/apple-targets'] : []),
    ['expo-build-properties', { ios: { useFrameworks: 'dynamic' } }],
    [
      'expo-camera',
      {
        cameraPermission: 'Allow Keynivo to scan authenticator QR codes.',
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      'expo-secure-store',
      { faceIDPermission: 'Allow Keynivo to use Face ID to unlock your authenticator vault.' },
    ],
  ],
};

export default config;
