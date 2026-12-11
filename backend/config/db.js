const mysql = require("mysql2/promise");
const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");
const { loadKeynivoTestDatabaseConfig } = require("../modules/keynivo/testDatabase");
const { getDatabaseTransportFromEnv } = require("../utils/databaseTransport");

const envPaths = [
  process.env.NODE_ENV === "production" ? path.join(__dirname, "..", ".env.prod") : null,
  path.join(__dirname, "..", ".env"),
].filter(Boolean);

for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

function normalizeEnvValue(value) {
  return String(value || "").trim();
}

function resolveActiveDatabaseName(env = process.env) {
  const configuredDatabase = normalizeEnvValue(env.DB_NAME);
  if (configuredDatabase) {
    return configuredDatabase;
  }

  const dbEnv = normalizeEnvValue(env.DB_ENV || env.APP_ENV || env.NODE_ENV).toLowerCase();
  if (["prod", "production", "live"].includes(dbEnv)) {
    return normalizeEnvValue(env.DB_PROD_NAME);
  }

  if (["dev", "development", "local", "sandbox", "test", "testing", "staging"].includes(dbEnv)) {
    return normalizeEnvValue(env.DB_TEST_NAME);
  }

  return normalizeEnvValue(env.DB_TEST_NAME);
}

function resolveTargetEnvValue(target, key, fallback = "") {
  if (target === "prod") {
    return normalizeEnvValue(process.env[`DB_PROD_${key}`]) || fallback;
  }

  if (target === "test") {
    return normalizeEnvValue(process.env[`DB_TEST_${key}`]) || fallback;
  }

  return fallback;
}

function getDatabaseConfig(target = "active") {
  if (process.env.NEXERA_LOCAL_DEV === "true" && process.env.NODE_ENV === "development" && process.env.DB_ENV === "test") {
    const { host, port, socketPath, ssl, user, password, database } = loadKeynivoTestDatabaseConfig({ requireProductionDatabase: true });
    return { ...(socketPath ? { socketPath } : { host, port }), ...(ssl && { ssl }), user, password, database };
  }

  const normalizedTarget = String(target || "active").trim().toLowerCase();
  const prefix = normalizedTarget === "prod" ? "DB_PROD" : normalizedTarget === "test" ? "DB_TEST" : "DB";
  const database = normalizedTarget === "prod"
    ? normalizeEnvValue(process.env.DB_NAME) || normalizeEnvValue(process.env.DB_PROD_NAME)
    : normalizedTarget === "test"
      ? normalizeEnvValue(process.env.DB_NAME) || normalizeEnvValue(process.env.DB_TEST_NAME)
      : resolveActiveDatabaseName();

  return {
    ...getDatabaseTransportFromEnv(process.env, prefix),
    user: resolveTargetEnvValue(normalizedTarget, "USER", normalizeEnvValue(process.env.DB_USER)),
    password: resolveTargetEnvValue(normalizedTarget, "PASSWORD", normalizeEnvValue(process.env.DB_PASSWORD)),
    database,
  };
}

function createDatabasePool(target = "active") {
  return mysql.createPool({
    ...getDatabaseConfig(target),
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    namedPlaceholders: true,
  });
}

const pool = mysql.createPool({
  ...getDatabaseConfig("active"),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  namedPlaceholders: true,
});

module.exports = pool;
module.exports.createDatabasePool = createDatabasePool;
module.exports.getDatabaseConfig = getDatabaseConfig;
module.exports.resolveActiveDatabaseName = resolveActiveDatabaseName;
