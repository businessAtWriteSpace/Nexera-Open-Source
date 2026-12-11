const { parseArgs } = require("node:util");
const {
  KeynivoTestDatabaseError,
  loadKeynivoTestDatabaseConfig,
  assertSelectedKeynivoTestDatabase,
} = require("../modules/keynivo/testDatabase");
const { KeynivoSchemaError, migrateKeynivoSchema, runKeynivoMigration } = require("../modules/keynivo/schemaMigration");

async function migrateKeynivoTest(connection, { database, apply = false }) {
  await assertSelectedKeynivoTestDatabase(connection, database);
  return migrateKeynivoSchema(connection, { database, apply, includeVault: true });
}

function parseMigrationOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      apply: { type: "boolean" },
      "env-file": { type: "string" },
    },
  });
  const envFile = values["env-file"];
  if (envFile !== undefined && !envFile.trim()) {
    throw new KeynivoTestDatabaseError("Use a private environment file path for --env-file.");
  }
  return { apply: values.apply === true, envFile };
}

async function main(args) {
  const { apply, envFile } = parseMigrationOptions(args);
  const config = loadKeynivoTestDatabaseConfig({ envFile });
  const schema = await runKeynivoMigration({
    config, apply, assertDatabase: assertSelectedKeynivoTestDatabase, includeVault: true,
  });
  console.log(`Keynivo schema in the verified Nexera test database: ${schema}.`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    const code = /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code ?? "") ? ` (${error.code})` : "";
    console.error(error instanceof KeynivoTestDatabaseError || error instanceof KeynivoSchemaError
      ? error.message
      : `Could not complete the Keynivo test migration${code}.`);
    process.exitCode = 1;
  });
}

module.exports = { migrateKeynivoTest, parseMigrationOptions };
