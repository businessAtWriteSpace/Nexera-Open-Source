import Constants, { ExecutionEnvironment } from 'expo-constants';
import { getRandomValues } from 'expo-crypto';
import { Directory, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseAsync, openDatabaseSync, type SQLiteRunResult } from 'expo-sqlite';
import { Platform } from 'react-native';
import {
  createVault,
  decodeRootKey,
  encodeRootKey,
  openLocalVault,
  openVaultOrder,
  randomVaultId,
  sealLocalVault,
  sealVaultOrder,
  type VaultEntry,
  type VaultPayload,
} from '../vault/crypto.ts';
import { isLocalTestAccountsEnabled, usbTestStorageName } from './usbTestMode.ts';

export const random = (length: number) => getRandomValues(new Uint8Array(length));

export type StoredVault = { key_slot: string; ciphertext: string };
export type VaultSession = {
  keySlot: string;
  rootKey: Uint8Array;
  vault: VaultPayload;
  ciphertext: string;
};

type Transaction = {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: string[]): Promise<SQLiteRunResult>;
};
type Database = Transaction & {
  getAllAsync<T>(sql: string, ...params: string[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, ...params: string[]): Promise<T | null>;
  closeAsync(): Promise<void>;
  withExclusiveTransactionAsync(action: (transaction: Transaction) => Promise<void>): Promise<void>;
};

const localTestVault = isLocalTestAccountsEnabled();
const databaseName = localTestVault ? 'keynivo-usb-test.db' : 'keynivo.db';
const deviceSlotPrefix = 'device.';
const changedError = 'The local vault changed. Reopen Keynivo and try again.';
const legacyKeyOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-vault-keys-v1'),
  keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  requireAuthentication: true,
  authenticationPrompt: 'Unlock your existing Keynivo vault',
};
const deviceKeyOptions: SecureStore.SecureStoreOptions = {
  keychainService: usbTestStorageName('keynivo-vault-keys-v2'),
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

let opening: Promise<Database> | undefined;
let operations: Promise<unknown> = Promise.resolve();

function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = operations.then(action);
  operations = result.catch(() => undefined);
  return result;
}

function synchronousDatabase(db: ReturnType<typeof openDatabaseSync>): Database {
  const transaction: Transaction = {
    execAsync: async (sql) => db.execSync(sql),
    runAsync: async (sql, ...params) => db.runSync(sql, ...params),
  };
  return {
    ...transaction,
    getAllAsync: async <T>(sql: string, ...params: string[]) => db.getAllSync<T>(sql, ...params),
    getFirstAsync: async <T>(sql: string, ...params: string[]) => db.getFirstSync<T>(sql, ...params),
    closeAsync: async () => db.closeSync(),
    async withExclusiveTransactionAsync(action) {
      // Vault operations are serialized and share this private connection.
      db.execSync('BEGIN IMMEDIATE');
      try {
        await action(transaction);
        db.execSync('COMMIT');
      } catch (error) {
        try {
          db.execSync('ROLLBACK');
        } catch {
          // SQLite may already have rolled back.
        }
        throw error;
      }
    },
  };
}

async function openVaultDatabase(): Promise<Database> {
  const mobile = Platform.OS === 'android' || Platform.OS === 'ios';
  if (Platform.OS === 'android' && Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
    return synchronousDatabase(openDatabaseSync(databaseName));
  }

  let db: Awaited<ReturnType<typeof openDatabaseAsync>> | undefined;
  try {
    db = await openDatabaseAsync(databaseName);
    // Check suspended statement preparation before initializing or changing the vault.
    if (mobile) await db.getFirstAsync('SELECT 1');
    return db;
  } catch (error) {
    if (mobile && error instanceof Error && /suspended export[^.]*no async context/i.test(error.message)) {
      return synchronousDatabase(db ?? openDatabaseSync(databaseName));
    }
    await db?.closeAsync().catch(() => undefined);
    throw error;
  }
}

function database() {
  if (!opening) {
    opening = openVaultDatabase().then(async (db) => {
      try {
        await db.execAsync(`
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = FULL;
          PRAGMA secure_delete = ON;
          CREATE TABLE IF NOT EXISTS vault_state (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            key_slot TEXT NOT NULL,
            ciphertext TEXT NOT NULL,
            recovery TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS key_slots (slot TEXT PRIMARY KEY NOT NULL);
          CREATE TABLE IF NOT EXISTS vault_archive (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            contents TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS vault_cloud_order (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            key_slot TEXT NOT NULL,
            ciphertext TEXT NOT NULL
          );
        `);
        return db;
      } catch (error) {
        await db.closeAsync().catch(() => undefined);
        throw error;
      }
    }).catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}

export function requiresLegacyVaultUnlock(stored: StoredVault): boolean {
  return !stored.key_slot.startsWith(deviceSlotPrefix);
}

function keyOptions(slot: string) {
  return slot.startsWith(deviceSlotPrefix) ? deviceKeyOptions : legacyKeyOptions;
}

function readCurrent(db: Database) {
  return db.getFirstAsync<StoredVault>('SELECT key_slot, ciphertext FROM vault_state WHERE singleton = 1');
}

export function readVault() {
  return serialize(async () => readCurrent(await database()));
}

async function discardUnusedKey(db: Database, slot: string) {
  // A failed or interrupted write may already have selected this key.
  const active = await db.getFirstAsync('SELECT 1 FROM vault_state WHERE key_slot = ?', slot);
  if (active) return;
  await SecureStore.deleteItemAsync(slot, keyOptions(slot));
  await db.runAsync('DELETE FROM key_slots WHERE slot = ?', slot);
}

async function discardUnusedKeys(db: Database): Promise<boolean> {
  const slots = await db.getAllAsync<{ slot: string }>(
    'SELECT slot FROM key_slots WHERE slot NOT IN (SELECT key_slot FROM vault_state)',
  );
  let complete = true;
  for (const { slot } of slots) {
    try {
      await discardUnusedKey(db, slot);
    } catch {
      complete = false;
    }
  }
  return complete;
}

async function discardDeletedPages(db: Database) {
  const checkpoint = await db.getFirstAsync<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => null);
  return checkpoint?.busy === 0;
}

function clearLegacyExportCache() {
  if (localTestVault) return true;
  let complete = true;
  for (const name of ['keynivo-export', 'keynivo-recovery-export']) {
    try {
      const directory = new Directory(Paths.cache, name);
      if (directory.exists) directory.delete();
    } catch {
      complete = false;
    }
  }
  return complete;
}

export function initializeVault() {
  return serialize(async () => {
    const db = await database();
    await discardUnusedKeys(db);
    clearLegacyExportCache();
    const stored = await readCurrent(db);
    if (!stored) await discardDeletedPages(db);
    return stored;
  });
}

async function installDeviceKey(
  db: Database,
  rootKey: Uint8Array,
  ciphertext: string,
  expected: StoredVault | null,
): Promise<string> {
  const keySlot = `${deviceSlotPrefix}${randomVaultId(random)}`;
  await db.runAsync('INSERT INTO key_slots (slot) VALUES (?)', keySlot);
  try {
    await SecureStore.setItemAsync(keySlot, encodeRootKey(rootKey), deviceKeyOptions);
    await db.withExclusiveTransactionAsync(async (transaction) => {
      if (expected) {
        await transaction.execAsync('PRAGMA secure_delete = ON');
        // Keep the old slot registered until its SecureStore value is removed.
        await transaction.runAsync('INSERT OR IGNORE INTO key_slots (slot) VALUES (?)', expected.key_slot);
      }
      const result = expected
        ? await transaction.runAsync(
          `UPDATE vault_state SET key_slot = ?, ciphertext = ?, recovery = ''
           WHERE singleton = 1 AND key_slot = ? AND ciphertext = ?`,
          keySlot, ciphertext, expected.key_slot, expected.ciphertext,
        )
        : await transaction.runAsync(
          "INSERT OR IGNORE INTO vault_state VALUES (1, ?, ?, '')", keySlot, ciphertext,
        );
      if (result.changes !== 1) throw new Error(changedError);
      await transaction.runAsync('DELETE FROM vault_cloud_order');
      if (expected) {
        await transaction.runAsync('DELETE FROM vault_archive');
      }
    });
  } catch (error) {
    await discardUnusedKey(db, keySlot).catch(() => undefined);
    throw error;
  }
  if (expected) {
    await discardUnusedKey(db, expected.key_slot).catch(() => undefined);
    await discardDeletedPages(db);
  }
  return keySlot;
}

export function unlockVault(stored: StoredVault): Promise<VaultSession> {
  return serialize(async () => {
    const db = await database();
    const latest = await readCurrent(db);
    if (latest?.key_slot !== stored.key_slot || latest.ciphertext !== stored.ciphertext) {
      throw new Error(changedError);
    }
    const legacy = requiresLegacyVaultUnlock(stored);
    if (legacy && !SecureStore.canUseBiometricAuthentication()) {
      throw new Error('This vault needs its original fingerprint or face unlock for a one-time upgrade.');
    }
    const protectedKey = await SecureStore.getItemAsync(stored.key_slot, keyOptions(stored.key_slot));
    if (!protectedKey) throw new Error('This device’s vault key is unavailable. Keynivo kept the encrypted data.');

    const rootKey = decodeRootKey(protectedKey);
    try {
      const vault = openLocalVault(JSON.parse(stored.ciphertext), rootKey);
      const keySlot = legacy ? await installDeviceKey(db, rootKey, stored.ciphertext, stored) : stored.key_slot;
      const order = await db.getFirstAsync<{ ciphertext: string }>(
        'SELECT ciphertext FROM vault_cloud_order WHERE singleton = 1 AND key_slot = ?', keySlot,
      );
      if (order) {
        try {
          vault.cloudOrder = openVaultOrder(order.ciphertext, vault, rootKey);
        } catch {
          // Keep codes usable if the separate metadata is damaged. Cloud sync can fetch the order again.
        }
      }
      return { keySlot, rootKey, vault, ciphertext: stored.ciphertext };
    } catch (error) {
      rootKey.fill(0);
      throw error;
    }
  });
}

async function installNewVault(
  db: Database,
  entries: VaultEntry[],
  expected: StoredVault | null,
  prepare?: (newVaultId: string) => Promise<void>,
): Promise<VaultSession> {
  const { rootKey, vault } = createVault(random, entries);
  try {
    const ciphertext = JSON.stringify(sealLocalVault(vault, rootKey, random));
    if (prepare) await prepare(vault.vaultId);
    const keySlot = await installDeviceKey(db, rootKey, ciphertext, expected);
    return { keySlot, rootKey, vault, ciphertext };
  } catch (error) {
    rootKey.fill(0);
    throw error;
  }
}

export function createLocalVault(entries: VaultEntry[] = []): Promise<VaultSession> {
  return serialize(async () => {
    const db = await database();
    if (await readCurrent(db)) throw new Error(changedError);
    return installNewVault(db, entries, null);
  });
}

export function replaceLocalVault(
  session: VaultSession,
  entries: VaultEntry[],
  prepare: (newVaultId: string) => Promise<void>,
): Promise<VaultSession> {
  const expected = { key_slot: session.keySlot, ciphertext: session.ciphertext };
  const replacement = entries.map((entry) => ({ ...entry }));
  return serialize(async () => {
    const db = await database();
    const latest = await readCurrent(db);
    if (latest?.key_slot !== expected.key_slot || latest.ciphertext !== expected.ciphertext) throw new Error(changedError);
    return installNewVault(db, replacement, expected, prepare);
  });
}

export function saveVault(session: VaultSession, vault: VaultPayload): Promise<VaultSession> {
  return serialize(async () => {
    if (session.vault.vaultId !== vault.vaultId || session.vault.keyGeneration !== vault.keyGeneration) {
      throw new Error('The updated data belongs to a different local vault.');
    }
    const ciphertext = JSON.stringify(sealLocalVault(vault, session.rootKey, random));
    const db = await database();
    const updateVault = async (transaction: Transaction) => {
      const result = await transaction.runAsync(
        `UPDATE vault_state SET ciphertext = ?
         WHERE singleton = 1 AND key_slot = ? AND ciphertext = ?`,
        ciphertext, session.keySlot, session.ciphertext,
      );
      if (result.changes !== 1) throw new Error(changedError);
    };
    if (vault.cloudOrder === session.vault.cloudOrder) {
      await updateVault(db);
    } else {
      const order = vault.cloudOrder ? sealVaultOrder(vault.cloudOrder, vault, session.rootKey, random) : null;
      await db.withExclusiveTransactionAsync(async (transaction) => {
        await updateVault(transaction);
        if (order) {
          await transaction.runAsync('INSERT OR REPLACE INTO vault_cloud_order VALUES (1, ?, ?)', session.keySlot, order);
        } else {
          await transaction.runAsync('DELETE FROM vault_cloud_order');
        }
      });
    }
    return { ...session, vault, ciphertext };
  });
}

export function wipeLocalVault(): Promise<{ cleanupPending: boolean }> {
  return serialize(async () => {
    const db = await database();
    await db.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.execAsync(`
        PRAGMA secure_delete = ON;
        INSERT OR IGNORE INTO key_slots (slot) SELECT key_slot FROM vault_state;
        DELETE FROM vault_state;
        DELETE FROM vault_archive;
        DELETE FROM vault_cloud_order;
      `);
    });
    // A crash or platform error leaves old slots registered for startup cleanup.
    const keysRemoved = await discardUnusedKeys(db).catch(() => false);
    const pagesRemoved = await discardDeletedPages(db);
    const legacyCacheRemoved = clearLegacyExportCache();
    return { cleanupPending: !keysRemoved || !pagesRemoved || !legacyCacheRemoved };
  });
}
