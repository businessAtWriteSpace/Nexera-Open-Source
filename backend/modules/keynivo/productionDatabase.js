const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { parse } = require("dotenv");
const { getDatabaseTransportFromEnv } = require("../../utils/databaseTransport");
const { KeynivoTestDatabaseError, parseKeynivoBaseEnv } = require("./testDatabase");

const backendDirectory = resolve(__dirname, "../..");
const databaseNamePattern = /^[\w$-]{1,64}$/;
const productionEnvironments = new Set(["prod", "production", "live"]);

class KeynivoProductionDatabaseError extends Error {}

function value(raw) {
  return String(raw ?? "").trim();
}

function resolveKeynivoProductionDatabaseConfig(env) {
  const mode = value(env.DB_ENV || env.APP_ENV || env.NODE_ENV).toLowerCase();
  if (!productionEnvironments.has(mode)) {
    throw new KeynivoProductionDatabaseError("Select the production environment before using the Keynivo production database.");
  }

  const database = value(env.DB_PROD_NAME);
  const testDatabase = value(env.DB_TEST_NAME);
  const activeDatabase = value(env.DB_NAME);
  if (!databaseNamePattern.test(database) || !databaseNamePattern.test(testDatabase) ||
      database.toLowerCase() === testDatabase.toLowerCase()) {
    throw new KeynivoProductionDatabaseError("Set distinct physical DB_PROD_NAME and DB_TEST_NAME values for Keynivo.");
  }
  if (activeDatabase && activeDatabase !== database) {
    throw new KeynivoProductionDatabaseError("The active DB_NAME must match DB_PROD_NAME for Keynivo production.");
  }

  const host = value(env.DB_HOST);
  const socketPath = value(env.DB_SOCKET_PATH);
  const user = value(env.DB_USER);
  const port = Number(value(env.DB_PORT) || "3306");
  if (!user || (!socketPath && (!host || !Number.isInteger(port) || port < 1 || port > 65535))) {
    throw new KeynivoProductionDatabaseError("Set a valid host, user and port or a Unix socket path and user for the Nexera production database.");
  }

  return {
    ...getDatabaseTransportFromEnv(env),
    user,
    password: String(env.DB_PASSWORD ?? ""),
    database,
    connectTimeout: 5000,
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
  };
}

function loadKeynivoProductionDatabaseConfig({ envFile, env = process.env } = {}) {
  let contents;
  try {
    contents = readFileSync(resolve(envFile ?? resolve(backendDirectory, ".env")), "utf8");
  } catch (error) {
    if (envFile !== undefined || error.code !== "ENOENT") {
      throw new KeynivoProductionDatabaseError("Could not read the private Keynivo production environment file.");
    }
    return resolveKeynivoProductionDatabaseConfig(env);
  }

  let fileSettings;
  try {
    // Keep the active DB_NAME so a file currently configured for Test cannot be used for production.
    fileSettings = { ...parseKeynivoBaseEnv(contents), ...parse(contents) };
  } catch (error) {
    if (!(error instanceof KeynivoTestDatabaseError)) throw error;
    throw new KeynivoProductionDatabaseError(error.message);
  }
  for (const key of ["DB_NAME", "DB_PROD_NAME", "DB_TEST_NAME"]) {
    if (value(fileSettings[key]) && value(env[key]) && value(fileSettings[key]) !== value(env[key])) {
      throw new KeynivoProductionDatabaseError("The private environment file and process disagree on a Keynivo database name.");
    }
  }

  const fileMode = value(fileSettings.DB_ENV || fileSettings.APP_ENV || fileSettings.NODE_ENV).toLowerCase();
  if (fileMode && !productionEnvironments.has(fileMode)) {
    throw new KeynivoProductionDatabaseError("The private environment file must be configured for production.");
  }
  return resolveKeynivoProductionDatabaseConfig({ ...fileSettings, ...env });
}

async function assertSelectedKeynivoProductionDatabase(connection, expectedDatabase) {
  if (!databaseNamePattern.test(expectedDatabase ?? "")) {
    throw new KeynivoProductionDatabaseError("An explicit production database is required.");
  }
  const [rows] = await connection.execute("SELECT DATABASE() AS databaseName");
  if (rows[0]?.databaseName !== expectedDatabase) {
    throw new KeynivoProductionDatabaseError("The connected database does not match DB_PROD_NAME. No Keynivo write was attempted.");
  }
}

module.exports = {
  KeynivoProductionDatabaseError,
  resolveKeynivoProductionDatabaseConfig,
  loadKeynivoProductionDatabaseConfig,
  assertSelectedKeynivoProductionDatabase,
};
