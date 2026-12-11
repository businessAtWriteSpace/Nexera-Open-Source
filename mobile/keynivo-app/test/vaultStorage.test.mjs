import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, mock, test } from 'node:test';

const fixture = JSON.parse(await readFile(new URL('fixtures/vault-v1.json', import.meta.url), 'utf8'));
const db = new DatabaseSync(':memory:');
const usbTestDb = new DatabaseSync(':memory:');
const keys = new Map();
const usbTestKeys = new Map();
const exportCacheVisits = [];
const constants = { executionEnvironment: 'bare' };
let expoGoConfig = null;
let keyWriteFailure = false;
let keyDeleteFailure = false;
let archiveDeleteFailure = false;
let orderSaveFailure = false;
let biometricAvailable = true;
let biometricReads = 0;
let statementPreparationError;
let synchronousOpens = 0;
let asynchronousCloses = 0;

function run(sql, ...params) {
  if (archiveDeleteFailure && sql.includes('DELETE FROM vault_archive')) {
    throw new Error('Simulated archive deletion failure');
  }
  if (orderSaveFailure && sql.includes('INSERT OR REPLACE INTO vault_cloud_order')) {
    throw new Error('Simulated order save failure');
  }
  return db.prepare(sql).run(...params);
}

function exec(sql) {
  if (archiveDeleteFailure && sql.includes('DELETE FROM vault_archive')) {
    throw new Error('Simulated archive deletion failure');
  }
  db.exec(sql);
}

const runAsync = async (...args) => run(...args);
const execAsync = async (sql) => exec(sql);
const getAll = (sql, ...params) => db.prepare(sql).all(...params);
const getFirst = (sql, ...params) => db.prepare(sql).get(...params) ?? null;
const synchronousMethods = { execSync: exec, runSync: run, getAllSync: getAll, getFirstSync: getFirst, closeSync() {} };

function assertKeyOptions(name, options) {
  if (name.startsWith('device.')) {
    assert.equal(options.requireAuthentication, undefined);
    assert.ok(['keynivo-vault-keys-v2', 'keynivo-vault-keys-v2-usb-test'].includes(options.keychainService));
    assert.equal(options.keychainAccessible, 5);
  } else {
    assert.equal(options.requireAuthentication, true);
    assert.equal(options.keychainService, 'keynivo-vault-keys-v1');
    assert.equal(options.keychainAccessible, 6);
  }
}

function keyStore(options) {
  return options.keychainService === 'keynivo-vault-keys-v2-usb-test' ? usbTestKeys : keys;
}

mock.module('expo-constants', {
  defaultExport: constants,
  namedExports: { ExecutionEnvironment: { StoreClient: 'storeClient' } },
});
mock.module('expo', { namedExports: {
  isRunningInExpoGo: () => expoGoConfig !== null,
  getExpoGoProjectConfig: () => expoGoConfig,
} });
mock.module('react-native', { namedExports: { Platform: { OS: 'android' } } });
mock.module('expo-crypto', { namedExports: { getRandomValues: randomFillSync } });
mock.module('expo-file-system', { namedExports: {
  Directory: class {
    exists = false;
    constructor(_parent, name) { exportCacheVisits.push(name); }
  },
  Paths: { cache: '' },
} });
mock.module('expo-secure-store', {
  namedExports: {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 5,
    WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 6,
    canUseBiometricAuthentication: () => biometricAvailable,
    getItemAsync: async (name, options) => {
      assertKeyOptions(name, options);
      if (options.requireAuthentication) biometricReads++;
      return keyStore(options).get(name) ?? null;
    },
    setItemAsync: async (name, value, options) => {
      assertKeyOptions(name, options);
      if (keyWriteFailure) throw new Error('Simulated key write failure');
      keyStore(options).set(name, value);
    },
    deleteItemAsync: async (name, options) => {
      assertKeyOptions(name, options);
      if (keyDeleteFailure) throw new Error('Simulated key deletion failure');
      keyStore(options).delete(name);
    },
  },
});
mock.module('expo-sqlite', {
  namedExports: {
    openDatabaseAsync: async (name) => {
      assert.equal(name, 'keynivo.db');
      if (constants.executionEnvironment === 'storeClient') {
        throw new Error('prepareAsync is a suspended export, but this runtime has no async context');
      }
      return {
        ...synchronousMethods,
        execAsync,
        getAllAsync: async (...args) => getAll(...args),
        getFirstAsync: async (...args) => {
          if (statementPreparationError) throw statementPreparationError;
          return getFirst(...args);
        },
        runAsync,
        withExclusiveTransactionAsync: async (action) => {
          db.exec('BEGIN IMMEDIATE');
          try {
            await action({ runAsync, execAsync });
            db.exec('COMMIT');
          } catch (cause) {
            db.exec('ROLLBACK');
            throw cause;
          }
        },
        closeAsync: async () => { asynchronousCloses++; },
      };
    },
    openDatabaseSync: (name) => {
      assert.equal(constants.executionEnvironment, 'storeClient');
      synchronousOpens++;
      if (name === 'keynivo-usb-test.db') return {
        execSync: (sql) => usbTestDb.exec(sql),
        runSync: (sql, ...params) => usbTestDb.prepare(sql).run(...params),
        getAllSync: (sql, ...params) => usbTestDb.prepare(sql).all(...params),
        getFirstSync: (sql, ...params) => usbTestDb.prepare(sql).get(...params) ?? null,
        closeSync() {},
      };
      assert.equal(name, 'keynivo.db');
      return synchronousMethods;
    },
  },
});

const { createLocalVault, initializeVault, readVault, replaceLocalVault, requiresLegacyVaultUnlock, saveVault, unlockVault, wipeLocalVault } =
  await import('../src/services/vaultStorage.ts');

await initializeVault();

beforeEach(() => {
  db.exec('DELETE FROM vault_state; DELETE FROM key_slots; DELETE FROM vault_archive; DELETE FROM vault_cloud_order');
  keys.clear();
  usbTestKeys.clear();
  exportCacheVisits.length = 0;
  keyWriteFailure = false;
  keyDeleteFailure = false;
  archiveDeleteFailure = false;
  biometricAvailable = true;
  biometricReads = 0;
  statementPreparationError = undefined;
  synchronousOpens = 0;
  asynchronousCloses = 0;
});

function seedLegacyVault({ registered = true } = {}) {
  const keySlot = 'vault.01010101010101010101010101010101';
  db.prepare('INSERT INTO vault_state VALUES (1, ?, ?, ?)')
    .run(keySlot, JSON.stringify(fixture.local), JSON.stringify(fixture.backup.recovery));
  db.prepare('INSERT INTO vault_archive VALUES (1, ?)').run(JSON.stringify(fixture.backup));
  if (registered) db.prepare('INSERT INTO key_slots VALUES (?)').run(keySlot);
  keys.set(keySlot, fixture.rootKey);
  return keySlot;
}

function archives() {
  return db.prepare('SELECT contents FROM vault_archive').all().map(({ contents }) => contents);
}

function registeredSlots() {
  return db.prepare('SELECT slot FROM key_slots').all().map(({ slot }) => slot);
}

test('new vaults are encrypted on disk and open even when biometrics are unavailable', async () => {
  biometricAvailable = false;
  const entry = fixture.vault.entries[0];
  const session = await createLocalVault([entry]);
  const persisted = await readVault();
  assert.equal(requiresLegacyVaultUnlock(persisted), false);
  assert.ok(!persisted.ciphertext.includes(entry.account));
  assert.ok(!persisted.ciphertext.includes(entry.secret));
  assert.ok(!JSON.stringify(persisted).includes(keys.get(session.keySlot)));
  assert.deepEqual((await unlockVault(persisted)).vault, session.vault);
  assert.equal(biometricReads, 0);
  assert.deepEqual(archives(), []);
});

test('the original biometric unlock migrates an existing vault without changing entries or ciphertext', async () => {
  const oldSlot = seedLegacyVault();
  const before = await readVault();
  assert.equal(requiresLegacyVaultUnlock(before), true);
  const current = await unlockVault(before);
  assert.equal(biometricReads, 1);
  assert.deepEqual(current.vault, fixture.vault);
  assert.notEqual(current.keySlot, oldSlot);
  assert.deepEqual(registeredSlots(), [current.keySlot]);
  assert.deepEqual([...keys.keys()], [current.keySlot]);
  assert.deepEqual(archives(), []);
  assert.equal(db.prepare('SELECT recovery FROM vault_state').get().recovery, '');
  const after = await readVault();
  assert.equal(after.ciphertext, before.ciphertext);
  assert.equal(requiresLegacyVaultUnlock(after), false);

  biometricAvailable = false;
  assert.deepEqual((await unlockVault(after)).vault, fixture.vault);
  assert.equal(biometricReads, 1);
});

test('failed biometric migration keeps the original record and archive intact', async () => {
  const oldSlot = seedLegacyVault();
  const previous = await readVault();
  const previousArchive = archives();

  keyWriteFailure = true;
  await assert.rejects(unlockVault(previous), /key write failure/);
  keyWriteFailure = false;
  archiveDeleteFailure = true;
  await assert.rejects(unlockVault(previous), /archive deletion failure/);
  archiveDeleteFailure = false;
  assert.deepEqual(await readVault(), previous);
  assert.deepEqual(archives(), previousArchive);
  assert.deepEqual([...keys.keys()], [oldSlot]);
  assert.deepEqual(registeredSlots(), [oldSlot]);
});

test('startup cleans abandoned keys without recreating an unreadable vault', async () => {
  const oldSlot = seedLegacyVault();
  const previous = await readVault();
  const oldArchive = archives();
  db.prepare('INSERT INTO key_slots VALUES (?)').run('device.abandoned');
  keys.set('device.abandoned', 'staged');
  await initializeVault();
  assert.deepEqual([...keys.keys()], [oldSlot]);

  biometricAvailable = false;
  await assert.rejects(unlockVault(previous), /one-time upgrade/);
  biometricAvailable = true;
  keys.delete(oldSlot);
  await assert.rejects(unlockVault(previous), /key is unavailable/);
  await assert.rejects(createLocalVault(), /vault changed/);
  assert.deepEqual(await readVault(), previous);
  assert.deepEqual(archives(), oldArchive);
});

test('stale and overlapping writes cannot overwrite edits in the same vault', async () => {
  const session = await createLocalVault();
  const entry = fixture.vault.entries[0];
  const current = await saveVault(session, { ...session.vault, entries: [entry] });
  await assert.rejects(saveVault(session, session.vault), /vault changed/);
  await assert.rejects(unlockVault({ key_slot: session.keySlot, ciphertext: session.ciphertext }), /vault changed/);
  assert.deepEqual((await unlockVault(await readVault())).vault, current.vault);
});

test('replacement waits for preparation and installs only the supplied entries with a new identity and key', async () => {
  const previous = await createLocalVault(fixture.vault.entries);
  const original = await readVault();
  const entries = [{ ...fixture.vault.entries[0], id: 'e'.repeat(32), account: 'Replacement account' }];
  const expected = entries.map((entry) => ({ ...entry }));
  const preparing = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const swap = replaceLocalVault(previous, entries, async (vaultId) => {
    preparing.resolve(vaultId);
    await resume.promise;
  });

  const newVaultId = await preparing.promise;
  try {
    assert.match(newVaultId, /^[a-f0-9]{32}$/);
    assert.notEqual(newVaultId, previous.vault.vaultId);
    assert.deepEqual(getFirst('SELECT key_slot, ciphertext FROM vault_state'), original);
    assert.deepEqual([...keys.keys()], [previous.keySlot]);
    entries[0].account = 'Modified after preparation started';
  } finally {
    resume.resolve();
  }

  const replacement = await swap;
  assert.equal(replacement.vault.vaultId, newVaultId);
  assert.notEqual(replacement.keySlot, previous.keySlot);
  assert.notDeepEqual(replacement.rootKey, previous.rootKey);
  assert.deepEqual(replacement.vault.entries, expected);
  assert.deepEqual(registeredSlots(), [replacement.keySlot]);
  assert.deepEqual([...keys.keys()], [replacement.keySlot]);
  const stored = await readVault();
  assert.doesNotMatch(stored.ciphertext, /Replacement account/);
  assert.deepEqual((await unlockVault(stored)).vault, replacement.vault);
});

test('failed preparation and a rolled-back replacement preserve the original ciphertext and key', async () => {
  const previous = await createLocalVault(fixture.vault.entries);
  const original = await readVault();
  const originalKey = keys.get(previous.keySlot);

  const preparationFailure = new Error('Could not prepare cloud checkpoint');
  await assert.rejects(replaceLocalVault(previous, [], async () => { throw preparationFailure; }), preparationFailure);
  assert.deepEqual(await readVault(), original);
  assert.deepEqual([...keys.entries()], [[previous.keySlot, originalKey]]);

  archiveDeleteFailure = true;
  await assert.rejects(replaceLocalVault(previous, [], async () => {}), /archive deletion failure/);
  assert.deepEqual(await readVault(), original);
  assert.deepEqual(registeredSlots(), [previous.keySlot]);
  assert.deepEqual([...keys.entries()], [[previous.keySlot, originalKey]]);
  assert.deepEqual((await unlockVault(original)).vault, previous.vault);
});

test('replacement rejects stale sessions before preparation and cannot overwrite edits made during preparation', async () => {
  const previous = await createLocalVault();
  const competing = await import('../src/services/vaultStorage.ts?competing-vault-replacement');
  const updatedVault = { ...previous.vault, entries: fixture.vault.entries };
  await assert.rejects(replaceLocalVault(previous, [], async () => {
    await competing.saveVault(previous, updatedVault);
  }), /vault changed/);
  await assert.rejects(replaceLocalVault(previous, [], async () => {
    assert.fail('A stale session must be rejected before preparation');
  }), /vault changed/);
  assert.deepEqual(registeredSlots(), [previous.keySlot]);
  assert.deepEqual([...keys.keys()], [previous.keySlot]);
  assert.deepEqual((await unlockVault(await readVault())).vault, updatedVault);
});

test('reopening a vault retains the saved authenticator order', async () => {
  const first = fixture.vault.entries[0];
  const second = { ...first, id: 'b'.repeat(32), account: 'Second account' };
  const third = { ...first, id: 'c'.repeat(32), account: 'Third account' };
  const session = await createLocalVault([first, second, third]);
  const entries = [third, first, second];
  await saveVault(session, { ...session.vault, entries });
  assert.deepEqual((await unlockVault(await readVault())).vault.entries, entries);
});

test('offline reorders persist atomically without changing the original vault payload format', async () => {
  const { openLocalVault } = await import('../src/vault/crypto.ts');
  const first = fixture.vault.entries[0];
  const second = { ...first, id: 'b'.repeat(32), account: 'Second account' };
  const started = await createLocalVault([first, second]);
  const previous = await readVault();
  const entries = [second, first];
  const cloudOrder = { baseline: [first.id, second.id], pending: { ids: [second.id, first.id] } };

  orderSaveFailure = true;
  try {
    await assert.rejects(saveVault(started, { ...started.vault, entries, cloudOrder }), /order save failure/);
  } finally {
    orderSaveFailure = false;
  }
  assert.deepEqual(await readVault(), previous);
  assert.equal(getFirst('SELECT ciphertext FROM vault_cloud_order'), null);

  await saveVault(started, { ...started.vault, entries, cloudOrder });
  const stored = await readVault();
  const sealedOrder = getFirst('SELECT ciphertext FROM vault_cloud_order').ciphertext;
  assert.ok(!sealedOrder.includes(first.id) && !sealedOrder.includes(second.id));
  assert.deepEqual(openLocalVault(JSON.parse(stored.ciphertext), started.rootKey), { ...started.vault, entries });
  assert.deepEqual((await unlockVault(stored)).vault, { ...started.vault, entries, cloudOrder });

  await wipeLocalVault();
  assert.equal(getFirst('SELECT ciphertext FROM vault_cloud_order'), null);
});

test('wipe clears data and keys and startup finishes an interrupted key deletion', async () => {
  const oldSlot = seedLegacyVault({ registered: false });
  keyDeleteFailure = true;
  assert.deepEqual(await wipeLocalVault(), { cleanupPending: true });
  assert.equal(await readVault(), null);
  assert.deepEqual(archives(), []);
  assert.deepEqual(registeredSlots(), [oldSlot]);
  assert.deepEqual([...keys.keys()], [oldSlot]);
  keyDeleteFailure = false;
  assert.equal(await initializeVault(), null);
  assert.deepEqual(registeredSlots(), []);
  assert.deepEqual([...keys.keys()], []);
  assert.deepEqual(await wipeLocalVault(), { cleanupPending: false });
});

test('a failed wipe preserves the live database, its archive, and its key', async () => {
  const oldSlot = seedLegacyVault();
  const previous = await readVault();
  const oldArchive = archives();
  archiveDeleteFailure = true;
  await assert.rejects(wipeLocalVault(), /archive deletion failure/);
  assert.deepEqual(await readVault(), previous);
  assert.deepEqual(archives(), oldArchive);
  assert.deepEqual([...keys.keys()], [oldSlot]);
});

test('Android Expo Go can open an existing vault and rolls back failed upgrades', async () => {
  constants.executionEnvironment = 'storeClient';
  try {
    const preview = await import('../src/services/vaultStorage.ts?android-expo-go');
    const oldSlot = seedLegacyVault();
    const before = await preview.initializeVault();
    const oldArchive = archives();

    archiveDeleteFailure = true;
    await assert.rejects(preview.unlockVault(before), /archive deletion failure/);
    archiveDeleteFailure = false;
    assert.deepEqual(await preview.readVault(), before);
    assert.deepEqual(archives(), oldArchive);
    assert.deepEqual(registeredSlots(), [oldSlot]);
    assert.deepEqual([...keys.keys()], [oldSlot]);

    const migrated = await preview.unlockVault(before);
    assert.deepEqual(migrated.vault, fixture.vault);
    assert.equal(migrated.ciphertext, before.ciphertext);
    assert.deepEqual([...keys.keys()], [migrated.keySlot]);
    const updated = await preview.saveVault(migrated, { ...migrated.vault, entries: [] });
    assert.deepEqual((await preview.unlockVault(await preview.readVault())).vault, updated.vault);
    assert.deepEqual(await preview.wipeLocalVault(), { cleanupPending: false });
  } finally {
    constants.executionEnvironment = 'bare';
  }
});

test('a native development runtime missing the async context keeps the same vault connection', async () => {
  const existing = await createLocalVault(fixture.vault.entries);
  const before = await readVault();
  statementPreparationError = new Error('prepareAsync is a suspended export, but this runtime has no async context.');
  const runtime = await import('../src/services/vaultStorage.ts?missing-async-context');

  assert.deepEqual(await runtime.initializeVault(), before);
  const opened = await runtime.unlockVault(before);
  assert.deepEqual(opened.vault.entries, existing.vault.entries);
  const changed = await runtime.saveVault(opened, { ...opened.vault, entries: [] });
  assert.deepEqual((await runtime.unlockVault(await runtime.readVault())).vault, changed.vault);
  assert.equal(synchronousOpens, 0);
  assert.equal(asynchronousCloses, 0);
});

test('other database errors close the handle and leave the encrypted vault available for retry', async () => {
  await createLocalVault(fixture.vault.entries);
  const before = await readVault();
  statementPreparationError = new Error('Unable to read database');
  const runtime = await import('../src/services/vaultStorage.ts?unrelated-sqlite-error');

  await assert.rejects(runtime.initializeVault(), /Unable to read database/);
  assert.equal(asynchronousCloses, 1);
  assert.equal(synchronousOpens, 0);
  statementPreparationError = undefined;
  assert.deepEqual(await runtime.initializeVault(), before);
});

const testPublicKey = Buffer.alloc(32, 5).toString('base64url');

for (const [mode, expoConfig] of [
  ['USB', { extra: { expoGoTestAccounts: true } }],
  ['LAN', { hostUri: '192.168.29.44:8083', extra: { expoGoLanTestPublicKey: testPublicKey } }],
]) {
  test(`${mode} Test vault initialization and deletion preserve the normal Expo Go vault and export cache`, async () => {
    const oldSlot = seedLegacyVault();
    const before = await readVault();
    const oldArchive = archives();
    const originalDev = Object.getOwnPropertyDescriptor(globalThis, '__DEV__');
    globalThis.__DEV__ = true;
    constants.executionEnvironment = 'storeClient';
    constants.expoConfig = expoConfig;
    try {
      const preview = await import(`../src/services/vaultStorage.ts?android-expo-go-${mode.toLowerCase()}-test`);
      assert.equal(await preview.initializeVault(), null);
      const previewVault = await preview.createLocalVault(fixture.vault.entries);
      assert.equal(usbTestKeys.has(previewVault.keySlot), true);
      assert.deepEqual((await preview.unlockVault(await preview.readVault())).vault, previewVault.vault);
      assert.deepEqual(await preview.wipeLocalVault(), { cleanupPending: false });
      assert.equal(await preview.readVault(), null);
      assert.deepEqual([...usbTestKeys.keys()], []);
      assert.deepEqual(await readVault(), before);
      assert.deepEqual(archives(), oldArchive);
      assert.deepEqual([...keys.keys()], [oldSlot]);
      assert.deepEqual(exportCacheVisits, []);
    } finally {
      if (originalDev) Object.defineProperty(globalThis, '__DEV__', originalDev);
      else delete globalThis.__DEV__;
      constants.executionEnvironment = 'bare';
      delete constants.expoConfig;
    }
  });
}

test('LAN account testing requires a private Metro host, canonical pin, and Expo Go development runtime', async () => {
  const { getLanTestAccountConfig } = await import('../src/services/usbTestMode.ts');
  const originalDev = Object.getOwnPropertyDescriptor(globalThis, '__DEV__');
  globalThis.__DEV__ = true;
  constants.executionEnvironment = 'storeClient';
  const extra = { expoGoLanTestPublicKey: testPublicKey };
  try {
    constants.expoConfig = { hostUri: '192.168.29.44:8083', extra };
    assert.deepEqual(getLanTestAccountConfig(), { origin: 'http://192.168.29.44:5005', publicKey: testPublicKey });
    constants.expoConfig.extra = { ...extra, expoGoTestAccounts: true };
    assert.equal(getLanTestAccountConfig(), null);
    constants.expoConfig = { hostUri: '127.0.0.1:8083', extra };
    assert.equal(getLanTestAccountConfig(), null);
    constants.expoConfig = { hostUri: 'example.com:8083', extra };
    assert.equal(getLanTestAccountConfig(), null);
    constants.expoConfig = { hostUri: '192.168.29.44:8083', extra: { expoGoLanTestPublicKey: `${testPublicKey.slice(0, -1)}B` } };
    assert.equal(getLanTestAccountConfig(), null);
    constants.expoConfig = { hostUri: '192.168.29.44:8083', extra };
    globalThis.__DEV__ = false;
    assert.equal(getLanTestAccountConfig(), null);
    globalThis.__DEV__ = true;
    constants.executionEnvironment = 'bare';
    assert.equal(getLanTestAccountConfig(), null);
    constants.expoConfig = undefined;
    expoGoConfig = { debuggerHost: '192.168.29.44:8085' };
    process.env.EXPO_PUBLIC_KEYNIVO_METRO_TEST_PIN = testPublicKey;
    assert.deepEqual(getLanTestAccountConfig(), { origin: 'http://192.168.29.44:8085', publicKey: testPublicKey });
    globalThis.__DEV__ = false;
    assert.equal(getLanTestAccountConfig(), null);
  } finally {
    if (originalDev) Object.defineProperty(globalThis, '__DEV__', originalDev);
    else delete globalThis.__DEV__;
    constants.executionEnvironment = 'bare';
    delete constants.expoConfig;
    delete process.env.EXPO_PUBLIC_KEYNIVO_METRO_TEST_PIN;
    expoGoConfig = null;
  }
});
