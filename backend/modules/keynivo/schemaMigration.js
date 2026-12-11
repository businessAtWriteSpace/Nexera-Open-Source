const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { join } = require("node:path");
const mysql = require("mysql2/promise");

class KeynivoSchemaError extends Error {}

const migrations = join(__dirname, "migrations");
const vaultTable = "KeynivoVaults";
const watchGrantsTable = "KeynivoWatchGrants";
const unsignedBigint = /^bigint(?:\(\d+\))? unsigned$/;
const dateTime = /^datetime\(3\)$/;
const binaryHash = /^binary\(32\)$/;
const primaryId = { id: unsignedBigint };
const timestamps = { created_at: dateTime, updated_at: dateTime };

const accountTables = {
  KeynivoUsers: {
    columns: {
      ...primaryId,
      public_user_id: /^char\(45\)$/,
      email: /^varchar\(254\)$/,
      display_name: /^varchar\(120\)$/,
      password_hash: /^varchar\(255\)$/,
      email_verified_at: dateTime,
      ...timestamps,
    },
    nullable: ["password_hash", "email_verified_at"],
    primary: ["id"],
    unique: [["public_user_id"], ["email"]],
  },
  KeynivoSocialIdentities: {
    columns: {
      user_id: unsignedBigint,
      provider: /^enum\('google','apple'\)$/,
      provider_subject: /^varchar\(255\)$/,
      provider_email: /^varchar\(254\)$/,
      ...timestamps,
    },
    nullable: ["provider_email"],
    primary: ["provider", "provider_subject"],
    unique: [["user_id", "provider"]],
    owner: "user_id",
  },
  KeynivoVerificationTokens: {
    columns: {
      ...primaryId,
      user_id: unsignedBigint,
      purpose: /^enum\('verify_email','password_reset'\)$/,
      token_hash: binaryHash,
      expires_at: dateTime,
      consumed_at: dateTime,
      failed_attempts: /^int(?:\(\d+\))? unsigned$/,
      created_at: dateTime,
    },
    nullable: ["consumed_at"],
    primary: ["id"],
    unique: [["token_hash"]],
    owner: "user_id",
  },
  KeynivoSessions: {
    columns: {
      ...primaryId,
      user_id: unsignedBigint,
      token_hash: binaryHash,
      expires_at: dateTime,
      revoked_at: dateTime,
      created_at: dateTime,
    },
    nullable: ["revoked_at"],
    primary: ["id"],
    unique: [["token_hash"]],
    owner: "user_id",
  },
};
const deletionTables = {
  KeynivoDeletionRequests: {
    columns: {
      challenge_hash: binaryHash,
      user_id: unsignedBigint,
      session_hash: binaryHash,
      failed_attempts: /^int(?:\(\d+\))? unsigned$/,
      created_at: dateTime,
      expires_at: dateTime,
    },
    nullable: ["session_hash"],
    primary: ["challenge_hash"],
    unique: [],
    owner: "user_id",
  },
  KeynivoDeletionFences: {
    columns: { identity_hash: binaryHash, deleted_at: dateTime },
    primary: ["identity_hash"],
    unique: [],
  },
};
const credentialChallengeTable = "KeynivoCredentialChallenges";
const accountDefinitions = {
  ...accountTables,
  ...deletionTables,
  [credentialChallengeTable]: {
    columns: {
      challenge_hash: binaryHash,
      user_id: unsignedBigint,
      purpose: /^enum\('email_change','password_reset'\)$/,
      session_hash: binaryHash,
      requested_email: /^varchar\(254\)$/,
      code_salt: /^binary\(16\)$/,
      failed_attempts: /^int(?:\(\d+\))? unsigned$/,
      created_at: dateTime,
      expires_at: dateTime,
    },
    nullable: ["session_hash", "requested_email"],
    primary: ["challenge_hash"],
    unique: [],
    owner: "user_id",
  },
};
const socialFlowDefinition = {
  columns: {
    flow_hash: binaryHash,
    code_challenge: binaryHash,
    provider: /^enum\('google','apple'\)$/,
    intent: /^enum\('login','signup'\)$/,
    status: /^enum\('pending','processing','ready','failed','consumed'\)$/,
    provider_subject: /^varchar\(255\)$/,
    provider_email: /^varchar\(254\)$/,
    display_name: /^varchar\(120\)$/,
    expires_at: dateTime,
  },
  nullable: ["provider_subject", "provider_email", "display_name"],
  primary: ["flow_hash"],
  unique: [],
};
const socialFlowTable = "KeynivoSocialFlows";

const vaultColumns = {
  vault_id: /^binary\(16\)$/,
  revision: unsignedBigint,
  bundle_format_version: /^smallint(?:\(\d+\))? unsigned$/,
  encrypted_bundle: /^mediumblob$/,
  ...timestamps,
};
const vaultDefinition = {
  columns: { ...vaultColumns, owner_keynivo_user_id: unsignedBigint },
  primary: ["vault_id"],
  unique: [["owner_keynivo_user_id"]],
  owner: "owner_keynivo_user_id",
};
const watchGrantsDefinition = {
  columns: {
    parent_session_hash: binaryHash,
    enrollment_id: /^binary\(16\)$/,
    token_hash: binaryHash,
    nonce: binaryHash,
    revoked_at: dateTime,
  },
  nullable: ["revoked_at"],
  primary: ["parent_session_hash", "enrollment_id"],
  unique: [["token_hash"]],
  owner: "parent_session_hash",
  ownerTable: "KeynivoSessions",
  ownerColumn: "token_hash",
};
const legacyVaultDefinition = {
  columns: { ...vaultColumns, owner_tenant_user_id: /^bigint(?:\(\d+\))?$/ },
  primary: ["vault_id"],
  unique: [["owner_tenant_user_id"]],
  owner: "owner_tenant_user_id",
  ownerTable: "TenantUsers",
  ownerColumn: "tenant_user_id",
  foreignKeyName: "fk_keynivo_vault_owner",
  uniqueIndexName: "uniq_keynivo_vault_owner",
};

async function readTables(connection, includeVault) {
  const names = [...Object.keys(accountDefinitions), socialFlowTable];
  if (includeVault) names.push(vaultTable, watchGrantsTable);
  const [rows] = await connection.execute(
    `SELECT TABLE_NAME AS name, ENGINE AS engine
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${names.map(() => "?").join(", ")})`,
    names
  );
  return new Map(rows.map(({ name, engine }) => [name, engine]));
}

async function readColumns(connection, table) {
  const [rows] = await connection.execute(
    `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, EXTRA AS extra
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return new Map(rows.map((column) => [column.name, column]));
}

function verifyColumns(columns, definition) {
  const { columns: expected, nullable = [] } = definition;
  return columns.size === Object.keys(expected).length && Object.entries(expected).every(([name, pattern]) => {
    const column = columns.get(name);
    return column?.nullable === (nullable.includes(name) ? "YES" : "NO") && pattern.test(column.type) &&
      (name !== "id" || column.extra.includes("auto_increment"));
  });
}

async function verifyIndexes(connection, table, definition) {
  const [rows] = await connection.execute(
    `SELECT INDEX_NAME AS name, COLUMN_NAME AS columnName, NON_UNIQUE AS nonUnique, SUB_PART AS subPart
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND NON_UNIQUE = 0
     ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    [table]
  );
  const indexes = new Map();
  for (const row of rows) {
    if (!indexes.has(row.name)) indexes.set(row.name, []);
    indexes.get(row.name).push(row.subPart === null ? row.columnName : null);
  }
  const matches = (actual, expected) => actual?.length === expected.length &&
    expected.every((column, index) => actual[index] === column);
  const eligible = definition.uniqueIndexName
    ? [indexes.get(definition.uniqueIndexName)]
    : [...indexes.values()];
  return matches(indexes.get("PRIMARY"), definition.primary) &&
    definition.unique.every((expected) => eligible.some((columns) => matches(columns, expected)));
}

async function verifyForeignKeys(connection, database, table, definition) {
  const [rows] = await connection.execute(
    `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS columnName, k.REFERENCED_TABLE_SCHEMA AS referencedDatabase,
            k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn,
            r.DELETE_RULE AS deleteRule
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       AND r.TABLE_NAME = k.TABLE_NAME
     WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = ?`,
    [table]
  );
  if (!definition.owner) return rows.length === 0;
  const [key] = rows;
  return rows.length === 1 && key.columnName === definition.owner && key.referencedDatabase === database &&
    key.referencedTable === (definition.ownerTable ?? "KeynivoUsers") &&
    key.referencedColumn === (definition.ownerColumn ?? "id") && key.deleteRule === "CASCADE" &&
    (!definition.foreignKeyName || key.name === definition.foreignKeyName);
}

async function verifyTable(connection, database, table, engine, columns, definition) {
  if (engine !== "InnoDB" || !verifyColumns(columns, definition) ||
      !await verifyIndexes(connection, table, definition) ||
      !await verifyForeignKeys(connection, database, table, definition)) {
    throw new KeynivoSchemaError(`The existing ${table} table does not match the Keynivo migration.`);
  }
}

async function inspectSchema(connection, database, includeVault) {
  const tables = await readTables(connection, includeVault);
  for (const [table, definition] of Object.entries(accountDefinitions)) {
    if (!tables.has(table)) continue;
    const columns = await readColumns(connection, table);
    await verifyTable(connection, database, table, tables.get(table), columns, definition);
  }

  if (tables.has(socialFlowTable)) {
    const columns = await readColumns(connection, socialFlowTable);
    await verifyTable(connection, database, socialFlowTable, tables.get(socialFlowTable), columns, socialFlowDefinition);
  }

  if (tables.has(watchGrantsTable)) {
    const columns = await readColumns(connection, watchGrantsTable);
    await verifyTable(connection, database, watchGrantsTable, tables.get(watchGrantsTable), columns, watchGrantsDefinition);
  }

  let legacyVault = false;
  if (tables.has(vaultTable)) {
    const columns = await readColumns(connection, vaultTable);
    legacyVault = columns.has("owner_tenant_user_id");
    await verifyTable(connection, database, vaultTable, tables.get(vaultTable), columns,
      legacyVault ? legacyVaultDefinition : vaultDefinition);
  }
  return { tables, legacyVault };
}

async function assertLegacyVaultEmpty(connection) {
  const [rows] = await connection.execute("SELECT 1 AS present FROM KeynivoVaults LIMIT 1");
  if (rows.length) {
    throw new KeynivoSchemaError("The legacy KeynivoVaults table contains encrypted vaults. Map their owners explicitly before migrating this table.");
  }
}

async function upgradeLegacyVault(connection) {
  await connection.query("LOCK TABLES KeynivoVaults WRITE, KeynivoUsers READ");
  try {
    await assertLegacyVaultEmpty(connection);
    await connection.query(
      `ALTER TABLE KeynivoVaults
       DROP FOREIGN KEY fk_keynivo_vault_owner,
       DROP INDEX uniq_keynivo_vault_owner,
       DROP COLUMN owner_tenant_user_id,
       ADD COLUMN owner_keynivo_user_id BIGINT UNSIGNED NOT NULL AFTER vault_id,
       ADD UNIQUE KEY uniq_keynivo_vault_account (owner_keynivo_user_id),
       ADD CONSTRAINT fk_keynivo_vault_keynivo_user FOREIGN KEY (owner_keynivo_user_id)
         REFERENCES KeynivoUsers(id) ON DELETE CASCADE`
    );
  } finally {
    await connection.query("UNLOCK TABLES");
  }
}

async function applySql(connection, file) {
  const statements = readFileSync(join(migrations, file), "utf8").split(";");
  for (const sql of statements.map((statement) => statement.trim()).filter(Boolean)) {
    await connection.query(sql);
  }
}

function isCurrent({ tables, legacyVault }, includeVault) {
  const expectedTables = Object.keys(accountDefinitions).length + 1 + (includeVault ? 2 : 0);
  return !legacyVault && tables.size === expectedTables;
}

async function migrateKeynivoSchema(connection, { database, apply, includeVault }) {
  const schema = await inspectSchema(connection, database, includeVault);
  if (isCurrent(schema, includeVault)) return "current";
  if (schema.legacyVault) await assertLegacyVaultEmpty(connection);
  if (!apply) return "pending";

  if (Object.keys(accountTables).some((table) => !schema.tables.has(table))) {
    await applySql(connection, "002-keynivo-accounts.sql");
  }
  if (schema.legacyVault) {
    await upgradeLegacyVault(connection);
  } else if (includeVault && !schema.tables.has(vaultTable)) {
    await applySql(connection, "003-keynivo-account-vaults.sql");
  }

  if (!schema.tables.has(socialFlowTable)) {
    await applySql(connection, "004-keynivo-social-flows.sql");
  }
  if (Object.keys(deletionTables).some((table) => !schema.tables.has(table))) {
    await applySql(connection, "005-keynivo-account-deletion.sql");
  }
  if (!schema.tables.has(credentialChallengeTable)) {
    await applySql(connection, "006-keynivo-credential-challenges.sql");
  }
  if (includeVault && !schema.tables.has(watchGrantsTable)) {
    await applySql(connection, "007-keynivo-watch-grants.sql");
  }

  if (!isCurrent(await inspectSchema(connection, database, includeVault), includeVault)) {
    throw new KeynivoSchemaError("The Keynivo schema is incomplete after migration.");
  }
  return "applied";
}

async function runKeynivoMigration({ config, apply, assertDatabase, includeVault }) {
  const connection = await mysql.createConnection(config);
  let mutationLock;
  try {
    await assertDatabase(connection, config.database);
    if (apply) {
      const name = `keynivo:${createHash("sha256").update(config.database).digest("hex").slice(0, 48)}`;
      const [rows] = await connection.execute("SELECT GET_LOCK(?, 10) AS acquired", [name]);
      if (Number(rows[0]?.acquired) !== 1) {
        throw new KeynivoSchemaError("Another Keynivo schema migration is active.");
      }
      mutationLock = name;
    }
    return await migrateKeynivoSchema(connection, { database: config.database, apply, includeVault });
  } finally {
    try {
      if (mutationLock) await connection.execute("SELECT RELEASE_LOCK(?)", [mutationLock]);
    } finally {
      await connection.end();
    }
  }
}

module.exports = { KeynivoSchemaError, migrateKeynivoSchema, runKeynivoMigration };
