const { parseArgs } = require("node:util");
const {
  KeynivoProductionDatabaseError,
  loadKeynivoProductionDatabaseConfig,
  assertSelectedKeynivoProductionDatabase,
} = require("../modules/keynivo/productionDatabase");
const { KeynivoSchemaError, runKeynivoMigration } = require("../modules/keynivo/schemaMigration");

function parseProductionMigrationOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      apply: { type: "boolean" },
      database: { type: "string" },
      "env-file": { type: "string" },
      "include-vault": { type: "boolean" },
    },
  });
  if (!values.database?.trim()) {
    throw new KeynivoProductionDatabaseError("Confirm the physical production schema with --database before running this migration.");
  }
  const envFile = values["env-file"];
  if (envFile !== undefined && !envFile.trim()) {
    throw new KeynivoProductionDatabaseError("Use a private environment file path for --env-file.");
  }
  const apply = values.apply === true;
  return {
    apply, database: values.database, envFile,
    ...(values["include-vault"] && { includeVault: true }),
  };
}

async function main(args) {
  const { apply, database, envFile, includeVault = false } = parseProductionMigrationOptions(args);
  const config = loadKeynivoProductionDatabaseConfig({ envFile });
  if (database !== config.database) {
    throw new KeynivoProductionDatabaseError("The confirmed --database must match DB_PROD_NAME exactly.");
  }
  const schema = await runKeynivoMigration({
    config, apply, assertDatabase: assertSelectedKeynivoProductionDatabase, includeVault,
  });
  console.log(`Keynivo account schema in the verified Nexera production database: ${schema}.`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    const code = /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code ?? "") ? ` (${error.code})` : "";
    console.error(error instanceof KeynivoProductionDatabaseError || error instanceof KeynivoSchemaError
      ? error.message
      : `Could not complete the Keynivo production migration${code}.`);
    process.exitCode = 1;
  });
}

module.exports = { parseProductionMigrationOptions };
