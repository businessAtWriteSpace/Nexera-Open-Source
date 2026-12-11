const pool = require("../config/db");

function normalizeEnvValue(value) {
  return String(value || "").trim();
}

function getActiveDatabaseName(env = process.env) {
  return normalizeEnvValue(pool.resolveActiveDatabaseName?.(env));
}

function isSandboxDatabase(env = process.env) {
  if (normalizeEnvValue(env.DB_NAME)) {
    return false;
  }

  const activeDbName = getActiveDatabaseName(env);
  const testDbName = normalizeEnvValue(env.DB_TEST_NAME);
  const prodDbName = normalizeEnvValue(env.DB_PROD_NAME);

  return Boolean(activeDbName && testDbName && activeDbName === testDbName && activeDbName !== prodDbName);
}

module.exports = {
  getActiveDatabaseName,
  isSandboxDatabase,
};
