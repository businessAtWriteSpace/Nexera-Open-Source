import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

let savedValue;
let beforeSave;

function assertDeviceStorage(key, options) {
  assert.equal(key, 'keynivo-appearance-v1');
  assert.equal(options.keychainService, 'keynivo-appearance');
  assert.equal(options.keychainAccessible, 5);
}

mock.module('expo-secure-store', { namedExports: {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 5,
  async getItemAsync(key, options) {
    assertDeviceStorage(key, options);
    return savedValue;
  },
  async setItemAsync(key, value, options) {
    assertDeviceStorage(key, options);
    await beforeSave?.(value);
    savedValue = value;
  },
} });
mock.module('react-native', { namedExports: { useColorScheme: () => 'light' } });

const { readAppearancePreference, saveAppearancePreference } = await import('../src/theme/appearancePreferences.ts');
const { resolveAppearance } = await import('../src/theme/appearance.ts');

beforeEach(() => {
  savedValue = null;
  beforeSave = undefined;
});

test('appearance follows the device until a light or dark preference is stored', async () => {
  assert.equal(await readAppearancePreference(), null);
  assert.equal(resolveAppearance(null, 'dark'), 'dark');
  assert.equal(resolveAppearance(null, null), 'light');

  await saveAppearancePreference('light');
  assert.equal(resolveAppearance(await readAppearancePreference(), 'dark'), 'light');
  await saveAppearancePreference('dark');
  assert.equal(resolveAppearance(await readAppearancePreference(), 'light'), 'dark');

  savedValue = 'invalid';
  assert.equal(await readAppearancePreference(), null);
});

test('queued saves retain the last selection and a failed save can be retried', async () => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const order = [];
  beforeSave = async (mode) => {
    order.push(mode);
    if (mode === 'light') await waiting;
  };
  const light = saveAppearancePreference('light');
  const dark = saveAppearancePreference('dark');
  await Promise.resolve();
  assert.deepEqual(order, ['light']);
  const read = readAppearancePreference();
  release();
  await Promise.all([light, dark]);
  assert.deepEqual(order, ['light', 'dark']);
  assert.equal(await read, 'dark');

  beforeSave = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(saveAppearancePreference('light'), /storage unavailable/);
  assert.equal(await readAppearancePreference(), 'dark');
  beforeSave = undefined;
  await saveAppearancePreference('light');
  assert.equal(await readAppearancePreference(), 'light');
});
