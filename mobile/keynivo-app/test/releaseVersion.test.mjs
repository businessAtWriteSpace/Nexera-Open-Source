import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'dotenv';

const project = new URL('../', import.meta.url);
const loadJson = (name) => JSON.parse(readFileSync(new URL(name, project), 'utf8'));

test('the release snapshot, npm metadata, and sample environment agree', () => {
  const release = loadJson('release-version.json');
  const metadata = loadJson('package.json');
  const lock = loadJson('package-lock.json');
  const sampleEnv = parse(readFileSync(new URL('.env.example', project), 'utf8'));

  assert.match(release.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.ok(Number.isInteger(release.build) && release.build > 0 && release.build <= 2_100_000_000);
  assert.equal(metadata.version, release.version);
  assert.equal(lock.version, release.version);
  assert.equal(lock.packages[''].version, release.version);
  assert.equal(sampleEnv.MOBILE_APP_VERSION, release.version);
});

test('an unconfigured checkout is offline and a self-hosted build uses its own services', () => {
  function getConfig(settings) {
    const loaded = spawnSync(process.execPath, [
      '-e', 'console.log(JSON.stringify(require("@expo/config").getConfig(process.cwd(), { skipSDKVersionRequirement: true }).exp))',
    ], {
      cwd: project,
      env: { PATH: process.env.PATH, EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1', ...settings },
      encoding: 'utf8',
    });
    assert.equal(loaded.status, 0, loaded.stderr);
    return JSON.parse(loaded.stdout);
  }

  const offline = getConfig({});
  assert.equal(offline.extra.apiBaseUrl, undefined);
  assert.equal(offline.extra.eas, undefined);
  assert.equal(offline.owner, undefined);
  assert.equal(offline.scheme, 'org.example.keynivo');
  assert.equal(offline.android.package, offline.scheme);
  assert.equal(offline.ios.bundleIdentifier, offline.scheme);
  assert.equal(offline.updates.enabled, false);
  assert.equal(offline.ios.appleTeamId, undefined);

  const hosted = getConfig({
    MOBILE_EXPO_PUBLIC_API_BASE_URL: 'https://nexera.example.invalid',
    EXPO_PUBLIC_EAS_PROJECT_ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    EXPO_PUBLIC_EAS_PROJECT_OWNER: 'example',
    KEYNIVO_APPLE_TEAM_ID: 'EXAMPLETEA',
  });
  assert.equal(hosted.extra.apiBaseUrl, 'https://nexera.example.invalid');
  assert.equal(hosted.extra.eas.projectId, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.equal(hosted.owner, 'example');
  assert.equal(hosted.ios.appleTeamId, 'EXAMPLETEA');
});

test('the included EAS profiles only build development and preview versions', () => {
  const eas = loadJson('eas.json');
  assert.deepEqual(Object.keys(eas.build), ['development', 'preview', 'preview-simulator']);
  assert.equal(eas.submit, undefined);
});

let nativeConfig;
function generatedNativeConfig() {
  if (nativeConfig) return nativeConfig;
  const generated = spawnSync(process.execPath, [
    'node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json',
  ], {
    cwd: project,
    env: { PATH: process.env.PATH, EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1' },
    encoding: 'utf8',
  });
  assert.equal(generated.status, 0, generated.stderr);
  nativeConfig = JSON.parse(generated.stdout)._internal.modResults;
  return nativeConfig;
}

test('the generated Android manifest removes broad media access and keeps the QR camera', () => {
  const manifest = generatedNativeConfig().android.manifest.manifest;
  const permissions = manifest['uses-permission'].map((entry) => entry.$);
  for (const name of ['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'RECORD_AUDIO']) {
    assert.ok(permissions.some((entry) => entry['android:name'] === `android.permission.${name}` &&
      entry['tools:node'] === 'remove'), `${name} must be removed from dependency manifests`);
  }
  assert.ok(permissions.some((entry) => entry['android:name'] === 'android.permission.CAMERA' &&
    entry['tools:node'] !== 'remove'));
});
