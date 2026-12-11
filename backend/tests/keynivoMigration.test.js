const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { migrateKeynivoTest, parseMigrationOptions } = require("../scripts/migrateKeynivoTest");
const { parseProductionMigrationOptions } = require("../scripts/migrateKeynivoProduction");
const { migrateKeynivoSchema } = require("../modules/keynivo/schemaMigration");
const {
  assertSelectedKeynivoProductionDatabase,
  loadKeynivoProductionDatabaseConfig,
  resolveKeynivoProductionDatabaseConfig,
} = require("../modules/keynivo/productionDatabase");
const { parseKeynivoBaseEnv, resolveKeynivoTestDatabaseConfig } = require("../modules/keynivo/testDatabase");
const { getDatabaseTransportFromEnv } = require("../utils/databaseTransport");

const testDatabase = "nexera_test_fixture";
const productionDatabase = "nexera_production_fixture";
const baseEnv = {
  DB_ENV: "production",
  DB_NAME: productionDatabase,
  DB_HOST: "database.invalid",
  DB_PORT: "3307",
  DB_USER: "fixture-admin",
  DB_PASSWORD: "fixture-password",
  DB_TEST_NAME: testDatabase,
};
const productionEnv = { ...baseEnv, DB_PROD_NAME: productionDatabase };

test("resolves only DB_TEST_NAME without using the active or production database", () => {
  const config = resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_NAME: ` ${testDatabase} ` });
  assert.equal(config.database, testDatabase);
  assert.equal(config.host, "database.invalid");
  assert.equal(config.port, 3307);
  assert.equal(config.multipleStatements, false);

  assert.throws(() => resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_NAME: "" }), /Set DB_TEST_NAME/);
  assert.throws(() => resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_NAME: productionDatabase }), /must differ/);
  assert.throws(() => resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_PROD_NAME: testDatabase.toUpperCase() }), /must differ/);
  assert.throws(() => resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_PORT: "65536" }), /valid host, user and port/);
  assert.throws(
    () => resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_ENV: "test", DB_NAME: testDatabase }, [testDatabase]),
    /must differ/
  );
});

test("uses specific test connection settings without passing a shared password to another host or socket", () => {
  const remote = resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_HOST: "test.invalid", DB_TEST_PORT: "3308", DB_TEST_USER: "test-only" });
  assert.equal(remote.host, "test.invalid");
  assert.equal(remote.user, "test-only");
  assert.equal(remote.port, 3308);
  assert.equal(remote.password, "");

  const socket = resolveKeynivoTestDatabaseConfig({ ...baseEnv, DB_TEST_SOCKET_PATH: "/tmp/nexera-fixture.sock", DB_TEST_USER: "root", DB_TEST_PASSWORD: "" });
  assert.equal(socket.socketPath, "/tmp/nexera-fixture.sock");
  assert.equal(socket.host, undefined);
  assert.equal(socket.password, "");
});

test("guarded Keynivo migrations can use the operator's Unix socket or a verified TCP connection", (t) => {
  const socketPath = "/tmp/nexera-fixture.sock";
  const env = { ...productionEnv, DB_SOCKET_PATH: socketPath };
  assert.equal(resolveKeynivoProductionDatabaseConfig(env).socketPath, socketPath);
  const testSocket = resolveKeynivoTestDatabaseConfig(env);
  assert.equal(testSocket.socketPath, socketPath);
  assert.equal(testSocket.password, env.DB_PASSWORD);
  assert.equal(resolveKeynivoTestDatabaseConfig({ ...env, DB_TEST_PORT: "3310" }).password, "");
  assert.deepEqual(getDatabaseTransportFromEnv({ DB_HOST: "mysql.example.invalid", DB_PORT: 3310 }), {
    host: "mysql.example.invalid", port: 3310,
  });

  const directory = mkdtempSync(join(tmpdir(), "nexera-mysql-ca-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const caFile = join(directory, "ca.pem");
  writeFileSync(caFile, "test CA file");
  const tcp = resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_TLS_CA_FILE: caFile });
  assert.deepEqual(tcp.ssl, { ca: Buffer.from("test CA file"), rejectUnauthorized: true, verifyIdentity: true });
  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_HOST: "127.0.0.1", DB_TLS_CA_FILE: caFile }), /DNS hostname/);
});

test("honors the explicit inline test and prod labels with either active DB_NAME", () => {
  const cases = [
    `# DB_NAME=${productionDatabase} # DB for Prod\r\nDB_NAME="${testDatabase}" # DB for Test`,
    `DB_NAME=${productionDatabase} # DB for Prod\n# DB_NAME=${testDatabase} # DB for Test`,
  ];
  for (const declarations of cases) {
    const parsed = parseKeynivoBaseEnv(`DB_HOST=database.invalid\nDB_USER=fixture\nDB_ENV=production\n${declarations}`);
    assert.equal(resolveKeynivoTestDatabaseConfig(parsed).database, testDatabase);
    assert.equal(parsed.DB_PROD_NAME, productionDatabase);
    assert.throws(() => resolveKeynivoTestDatabaseConfig({ ...parsed, DB_TEST_NAME: productionDatabase }), /must differ/);
  }
});

test("rejects missing, duplicated, colliding and contradictory database labels", () => {
  const testLine = `DB_NAME=${testDatabase} # DB for Test`;
  const prodLine = `# DB_NAME=${productionDatabase} # DB for Prod`;
  assert.throws(() => parseKeynivoBaseEnv(testLine), /each label one distinct/);
  assert.throws(() => parseKeynivoBaseEnv(`${testLine}\n${prodLine}\n${testLine}`), /each label one distinct/);
  assert.throws(() => parseKeynivoBaseEnv(`${testLine}\n# DB_NAME=${testDatabase.toUpperCase()} # DB for Prod`), /each label one distinct/);
  assert.throws(() => parseKeynivoBaseEnv(`${testLine}\n${prodLine}\nDB_PROD_NAME=another_schema`), /disagree/);
});

test("requires an explicit apply option and scopes the migration to Keynivo", () => {
  assert.deepEqual(parseMigrationOptions([]), { apply: false, envFile: undefined });
  assert.deepEqual(parseMigrationOptions(["--apply", "--env-file", "fixture.env"]), {
    apply: true, envFile: "fixture.env",
  });
  assert.throws(() => parseMigrationOptions(["--target", "prod"]), /Unknown option/);
  assert.throws(() => parseMigrationOptions(["--tenant-id", "17"]), /Unknown option/);
  assert.throws(() => parseMigrationOptions(["--env-file", ""]), /private environment file/);
});

test("requires the production command to name the database and defaults to a read-only check", () => {
  assert.deepEqual(parseProductionMigrationOptions(["--database", productionDatabase]), {
    apply: false, database: productionDatabase, envFile: undefined,
  });
  assert.deepEqual(parseProductionMigrationOptions(["--apply", "--database", productionDatabase, "--env-file", "fixture.env"]), {
    apply: true, database: productionDatabase, envFile: "fixture.env",
  });
  assert.throws(() => parseProductionMigrationOptions(["--apply"]), /Confirm the physical production schema/);
  assert.throws(() => parseProductionMigrationOptions(["--database", " "]), /Confirm the physical production schema/);
  assert.throws(() => parseProductionMigrationOptions(["--database", productionDatabase, "--env-file", ""]), /private environment file/);
});

test("adds the production vault schema only when explicitly requested", () => {
  const target = ["--database", productionDatabase, "--include-vault"];
  assert.deepEqual(parseProductionMigrationOptions(target), {
    apply: false, database: productionDatabase, envFile: undefined, includeVault: true,
  });
  assert.deepEqual(parseProductionMigrationOptions([...target, "--apply"]), {
    apply: true, database: productionDatabase, envFile: undefined, includeVault: true,
  });
});

test("allows the production database only when independently designated and active", () => {
  const config = resolveKeynivoProductionDatabaseConfig(productionEnv);
  assert.equal(config.database, productionDatabase);
  assert.equal(config.host, "database.invalid");
  assert.equal(config.port, 3307);
  assert.equal(config.multipleStatements, false);

  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_ENV: "test" }), /Select the production environment/);
  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_PROD_NAME: "" }), /Set distinct physical/);
  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_TEST_NAME: productionDatabase.toUpperCase() }), /Set distinct physical/);
  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_NAME: testDatabase }), /active DB_NAME must match/);
  assert.throws(() => resolveKeynivoProductionDatabaseConfig({ ...productionEnv, DB_PORT: "65536" }), /valid host, user and port/);
});

test("a private environment file cannot silently override the signed-off production target", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "keynivo-production-fixture-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const envFile = join(directory, "fixture.env");
  const shared = "DB_HOST=database.invalid\nDB_USER=fixture\nDB_ENV=production\n";
  writeFileSync(envFile, `${shared}DB_NAME=${productionDatabase} # DB for Prod\n# DB_NAME=${testDatabase} # DB for Test`, { mode: 0o600 });
  assert.equal(loadKeynivoProductionDatabaseConfig({ envFile, env: {} }).database, productionDatabase);
  assert.throws(() => loadKeynivoProductionDatabaseConfig({ envFile, env: { DB_PROD_NAME: testDatabase } }), /disagree/);

  writeFileSync(envFile, `${shared}# DB_NAME=${productionDatabase} # DB for Prod\nDB_NAME=${testDatabase} # DB for Test`);
  assert.throws(() => loadKeynivoProductionDatabaseConfig({ envFile, env: {} }), /active DB_NAME must match/);
  assert.throws(() => loadKeynivoProductionDatabaseConfig({ envFile, env: { DB_NAME: productionDatabase } }), /disagree/);
});

const bigint = "bigint(20) unsigned";
const datetime = "datetime(3)";
const timestamps = { created_at: datetime, updated_at: datetime };
const tokenColumns = {
  id: bigint, user_id: bigint, token_hash: "binary(32)", expires_at: datetime, created_at: datetime,
};
const vaultColumns = {
  vault_id: "binary(16)", revision: bigint, bundle_format_version: "smallint(5) unsigned",
  encrypted_bundle: "mediumblob", ...timestamps,
};
const definitions = {
  KeynivoUsers: {
    columns: {
      id: bigint, public_user_id: "char(45)", email: "varchar(254)", display_name: "varchar(120)",
      password_hash: "varchar(255)", email_verified_at: datetime, ...timestamps,
    },
    nullable: ["password_hash", "email_verified_at"],
    indexes: { PRIMARY: ["id"], opaque_id: ["public_user_id"], email: ["email"] },
  },
  KeynivoSocialIdentities: {
    columns: {
      user_id: bigint, provider: "enum('google','apple')", provider_subject: "varchar(255)",
      provider_email: "varchar(254)", ...timestamps,
    },
    nullable: ["provider_email"],
    indexes: { PRIMARY: ["provider", "provider_subject"], account: ["user_id", "provider"] },
    owner: "user_id",
  },
  KeynivoVerificationTokens: {
    columns: {
      ...tokenColumns, purpose: "enum('verify_email','password_reset')", consumed_at: datetime, failed_attempts: "int(10) unsigned",
    },
    nullable: ["consumed_at"],
    indexes: { PRIMARY: ["id"], token: ["token_hash"] },
    owner: "user_id",
  },
  KeynivoSessions: {
    columns: { ...tokenColumns, revoked_at: datetime },
    nullable: ["revoked_at"],
    indexes: { PRIMARY: ["id"], token: ["token_hash"] },
    owner: "user_id",
  },
  KeynivoDeletionRequests: {
    columns: {
      challenge_hash: "binary(32)", user_id: bigint, session_hash: "binary(32)",
      failed_attempts: "int(10) unsigned", created_at: datetime, expires_at: datetime,
    },
    nullable: ["session_hash"],
    indexes: { PRIMARY: ["challenge_hash"] },
    owner: "user_id",
  },
  KeynivoDeletionFences: {
    columns: { identity_hash: "binary(32)", deleted_at: datetime },
    indexes: { PRIMARY: ["identity_hash"] },
  },
  KeynivoCredentialChallenges: {
    columns: {
      challenge_hash: "binary(32)", user_id: bigint, purpose: "enum('email_change','password_reset')",
      session_hash: "binary(32)", requested_email: "varchar(254)", code_salt: "binary(16)", failed_attempts: "int(10) unsigned",
      created_at: datetime, expires_at: datetime,
    },
    nullable: ["session_hash", "requested_email"],
    indexes: { PRIMARY: ["challenge_hash"] },
    owner: "user_id",
  },
  KeynivoSocialFlows: {
    columns: {
      flow_hash: "binary(32)", code_challenge: "binary(32)", provider: "enum('google','apple')",
      intent: "enum('login','signup')", status: "enum('pending','processing','ready','failed','consumed')",
      provider_subject: "varchar(255)", provider_email: "varchar(254)", display_name: "varchar(120)",
      expires_at: datetime,
    },
    nullable: ["provider_subject", "provider_email", "display_name"],
    indexes: { PRIMARY: ["flow_hash"] },
  },
  KeynivoVaults: {
    columns: { ...vaultColumns, owner_keynivo_user_id: bigint },
    indexes: { PRIMARY: ["vault_id"], uniq_keynivo_vault_account: ["owner_keynivo_user_id"] },
    owner: "owner_keynivo_user_id",
  },
  KeynivoWatchGrants: {
    columns: {
      parent_session_hash: "binary(32)", enrollment_id: "binary(16)", token_hash: "binary(32)",
      nonce: "binary(32)", revoked_at: datetime,
    },
    nullable: ["revoked_at"],
    indexes: { PRIMARY: ["parent_session_hash", "enrollment_id"], opaque_token: ["token_hash"] },
    owner: "parent_session_hash",
    ownerTable: "KeynivoSessions",
    ownerColumn: "token_hash",
  },
};
const legacyDefinition = {
  columns: { ...vaultColumns, owner_tenant_user_id: "bigint(20)" },
  indexes: { PRIMARY: ["vault_id"], uniq_keynivo_vault_owner: ["owner_tenant_user_id"] },
  owner: "owner_tenant_user_id",
  ownerTable: "TenantUsers",
  ownerColumn: "tenant_user_id",
  foreignKey: "fk_keynivo_vault_owner",
};

function fakeDatabase({
  database = testDatabase, existingTables = [], existingVault, fkDatabase = testDatabase, rows = false, lateRows = false,
} = {}) {
  const writes = [];
  const reads = [];
  const tables = new Map(existingTables.map((name) => [name, definitions[name]]));
  if (existingVault === "legacy") tables.set("KeynivoVaults", legacyDefinition);
  let locked = false;

  return {
    reads,
    writes,
    async execute(sql, parameters = []) {
      assert.match(sql, /^SELECT /);
      reads.push(sql);
      if (/^SELECT DATABASE\(\)/.test(sql)) return [[{ databaseName: database }]];
      if (/FROM information_schema.TABLES/.test(sql)) {
        return [[...tables.keys()].filter((name) => parameters.includes(name)).map((name) => ({ name, engine: "InnoDB" }))];
      }
      if (/FROM KeynivoVaults LIMIT 1/.test(sql)) return [rows || (locked && lateRows) ? [{ present: 1 }] : []];
      const [table] = parameters;
      const { columns, nullable = [], indexes, owner, ownerTable, ownerColumn, foreignKey } = tables.get(table);
      if (/FROM information_schema.COLUMNS/.test(sql)) {
        return [Object.entries(columns).map(([name, type]) => ({
          name, type, nullable: nullable.includes(name) ? "YES" : "NO", extra: name === "id" ? "auto_increment" : "",
        }))];
      }
      if (/FROM information_schema.STATISTICS/.test(sql)) {
        return [Object.entries(indexes).flatMap(([name, fields]) =>
          fields.map((columnName) => ({ name, columnName, subPart: null })))];
      }
      if (/FROM information_schema.KEY_COLUMN_USAGE/.test(sql)) {
        return [owner ? [{
          name: foreignKey, columnName: owner, referencedDatabase: fkDatabase, referencedTable: ownerTable ?? "KeynivoUsers",
          referencedColumn: ownerColumn ?? "id", deleteRule: "CASCADE",
        }] : []];
      }
      throw new Error(`Unexpected read: ${sql}`);
    },
    async query(sql) {
      writes.push(sql);
      const created = /^CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql);
      if (created) {
        const [, name] = created;
        assert.ok(Object.hasOwn(definitions, name));
        assert.doesNotMatch(sql, /TenantUsers/);
        tables.set(name, definitions[name]);
      } else if (sql.startsWith("LOCK TABLES")) {
        locked = true;
      } else if (sql === "UNLOCK TABLES") {
        locked = false;
      } else {
        assert.equal(locked, true);
        assert.match(sql, /^ALTER TABLE KeynivoVaults/);
        assert.match(sql, /DROP COLUMN owner_tenant_user_id,/);
        assert.match(sql, /REFERENCES KeynivoUsers\(id\) ON DELETE CASCADE/);
        assert.doesNotMatch(sql, /DROP COLUMN (revision|encrypted_bundle)|\bCHANGE\b/);
        tables.set("KeynivoVaults", definitions.KeynivoVaults);
      }
    },
  };
}

test("plans read-only, creates standalone Keynivo tables and verifies a repeated run", async () => {
  const connection = fakeDatabase();
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase }), "pending");
  assert.equal(connection.writes.length, 0);
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "applied");
  assert.equal(connection.writes.length, 10);
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "current");
  assert.equal(connection.writes.length, 10);
});

test("adds only the independent social flow table to an existing account schema", async () => {
  const existingTables = Object.keys(definitions).filter((name) => name !== "KeynivoSocialFlows");
  const connection = fakeDatabase({ existingTables });
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase }), "pending");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "applied");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "current");
  assert.equal(connection.writes.length, 1);
  assert.match(connection.writes[0], /^CREATE TABLE IF NOT EXISTS KeynivoSocialFlows/);
});

test("adds the deletion tables without editing an existing Keynivo schema", async () => {
  const existingTables = Object.keys(definitions).filter((name) => !name.startsWith("KeynivoDeletion"));
  const connection = fakeDatabase({ existingTables });
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase }), "pending");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "applied");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "current");
  assert.equal(connection.writes.length, 2);
  assert.match(connection.writes[0], /^CREATE TABLE IF NOT EXISTS KeynivoDeletionRequests/);
  assert.match(connection.writes[0], /REFERENCES KeynivoUsers\(id\) ON DELETE CASCADE/);
  assert.match(connection.writes[1], /^CREATE TABLE IF NOT EXISTS KeynivoDeletionFences/);
});

test("upgrades an empty legacy vault with a single locked ownership change", async () => {
  const connection = fakeDatabase({ existingVault: "legacy" });
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase }), "pending");
  assert.equal(connection.writes.length, 0);
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "applied");
  assert.equal(connection.writes.filter((sql) => /^ALTER TABLE/.test(sql)).length, 1);
  assert.equal(connection.writes[connection.writes.findIndex((sql) => /^ALTER TABLE/.test(sql)) + 1], "UNLOCK TABLES");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "current");
});

test("blocks migration if legacy vaults are present or arrive before the table lock", async () => {
  const populated = fakeDatabase({ existingVault: "legacy", rows: true });
  await assert.rejects(migrateKeynivoTest(populated, { database: testDatabase, apply: true }), /contains encrypted vaults/);
  assert.equal(populated.writes.length, 0);

  const raced = fakeDatabase({ existingVault: "legacy", lateRows: true });
  await assert.rejects(migrateKeynivoTest(raced, { database: testDatabase, apply: true }), /contains encrypted vaults/);
  assert.equal(raced.writes.filter((sql) => /^ALTER TABLE/.test(sql)).length, 0);
  assert.equal(raced.writes.at(-1), "UNLOCK TABLES");
});

test("fails closed if the physical database or the existing vault foreign key is wrong", async () => {
  const wrongTarget = fakeDatabase({ database: productionDatabase });
  await assert.rejects(migrateKeynivoTest(wrongTarget, { database: testDatabase, apply: true }), /does not match DB_TEST_NAME/);
  assert.equal(wrongTarget.reads.length, 1);
  assert.equal(wrongTarget.writes.length, 0);

  const wrongVault = fakeDatabase({ existingVault: "legacy", fkDatabase: productionDatabase });
  await assert.rejects(migrateKeynivoTest(wrongVault, { database: testDatabase, apply: true }), /does not match the Keynivo migration/);
  assert.equal(wrongVault.writes.length, 0);
});

test("fails closed when the production connection actually selects Test", async () => {
  const wrongTarget = fakeDatabase({ database: testDatabase });
  await assert.rejects(assertSelectedKeynivoProductionDatabase(wrongTarget, productionDatabase), /does not match DB_PROD_NAME/);
  assert.equal(wrongTarget.reads.length, 1);
  assert.equal(wrongTarget.writes.length, 0);
});

test("the production migration creates only account tables and preserves preexisting vaults", async () => {
  const connection = fakeDatabase({
    database: productionDatabase, fkDatabase: productionDatabase, existingVault: "legacy", rows: true,
  });
  await assertSelectedKeynivoProductionDatabase(connection, productionDatabase);
  const options = { database: productionDatabase, includeVault: false };
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: false }), "pending");
  assert.equal(connection.writes.length, 0);
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: true }), "applied");
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: true }), "current");
  assert.equal(connection.writes.length, 8);
  for (const sql of [...connection.reads, ...connection.writes]) assert.doesNotMatch(sql, /KeynivoVaults|TenantUsers|DROP|ALTER/);
});

test("an installed account schema gains only the account-owned credential challenges table", async () => {
  const existingTables = Object.keys(definitions).filter((name) => name !== "KeynivoCredentialChallenges");
  const connection = fakeDatabase({ existingTables });
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase }), "pending");
  assert.equal(connection.writes.length, 0);
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "applied");
  assert.equal(await migrateKeynivoTest(connection, { database: testDatabase, apply: true }), "current");
  assert.equal(connection.writes.length, 1);
  assert.match(connection.writes[0], /^CREATE TABLE IF NOT EXISTS KeynivoCredentialChallenges/);
  assert.match(connection.writes[0], /REFERENCES KeynivoUsers\(id\) ON DELETE CASCADE/);
});

test("the opted-in production migration adds account-owned vaults and session-owned watch grants", async () => {
  const connection = fakeDatabase({ database: productionDatabase, fkDatabase: productionDatabase });
  await assertSelectedKeynivoProductionDatabase(connection, productionDatabase);
  const options = { database: productionDatabase };
  await migrateKeynivoSchema(connection, { ...options, apply: true, includeVault: false });
  const initialWrites = connection.writes.length;
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: false, includeVault: true }), "pending");
  assert.equal(connection.writes.length, initialWrites);
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: true, includeVault: true }), "applied");
  assert.equal(await migrateKeynivoSchema(connection, { ...options, apply: true, includeVault: true }), "current");
  const vaultWrites = connection.writes.slice(initialWrites);
  assert.equal(vaultWrites.length, 2);
  assert.match(vaultWrites[0], /^CREATE TABLE IF NOT EXISTS KeynivoVaults/);
  assert.match(vaultWrites[0], /REFERENCES KeynivoUsers\(id\) ON DELETE CASCADE/);
  assert.match(vaultWrites[1], /^CREATE TABLE IF NOT EXISTS KeynivoWatchGrants/);
  assert.match(vaultWrites[1], /REFERENCES KeynivoSessions\(token_hash\) ON DELETE CASCADE/);
});
