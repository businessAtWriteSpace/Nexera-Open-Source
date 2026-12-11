const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const {
  generateApiKeyId,
  generateApiKeySecret,
} = require("../utils/apiCredentials");

const DEFAULT_API_KEY_ENVIRONMENT = "production";
const API_KEY_SECRET_ROUNDS = 12;
const TEST_API_KEY_NAME = "Testing API key";
const SCOPED_API_KEY_HISTORY_LIMIT = 3;

function normalizeEnvironment(value, fallback = DEFAULT_API_KEY_ENVIRONMENT) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["development", "staging", "production"].includes(normalized)) {
    return normalized;
  }

  return fallback;
}

async function hashApiKeySecret(secret) {
  return bcrypt.hash(secret, API_KEY_SECRET_ROUNDS);
}

function safeParseJson(value) {
  if (!value) {
    return null;
  }

  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

async function getApplicationApiKey({ tenantId, appId, apiKeyId }) {
  const [rows] = await pool.execute(
    `SELECT api_key_record_id, api_key_id, tenant_id, app_id, name, api_key_secret_hash, status,
            permission_scope_json, environment, last_used_at, rotated_at, created_at
     FROM ApplicationApiKeys
     WHERE tenant_id = ? AND app_id = ? AND api_key_id = ?
     LIMIT 1`,
    [tenantId, appId, apiKeyId]
  );

  return rows[0] || null;
}

async function listApplicationApiKeys({ tenantId, appId }) {
  const [rows] = await pool.execute(
    `SELECT api_key_record_id, api_key_id, tenant_id, app_id, name, status,
            permission_scope_json, environment, last_used_at, rotated_at, created_at
     FROM ApplicationApiKeys
     WHERE tenant_id = ? AND app_id = ?
       AND status = 'active'
       AND name <> ?
       AND api_key_id NOT LIKE 'nexera_test\\_%'
     ORDER BY COALESCE(rotated_at, created_at) DESC, api_key_record_id DESC`,
    [tenantId, appId, TEST_API_KEY_NAME]
  );

  return rows.map((row) => ({
    ...row,
    permission_scope_json: safeParseJson(row.permission_scope_json),
  }));
}

async function verifyApplicationApiKeySecret({ tenantId, appId, apiKeyId, apiKeySecret }) {
  const candidateSecret = String(apiKeySecret || "").trim();
  const existing = await getApplicationApiKey({ tenantId, appId, apiKeyId });

  if (!candidateSecret || !existing?.api_key_secret_hash || existing.status !== "active") {
    return {
      valid: false,
      apiKeyId: existing?.api_key_id || apiKeyId || null,
      status: existing?.status || null,
    };
  }

  const valid = await bcrypt.compare(candidateSecret, existing.api_key_secret_hash);

  return {
    valid,
    apiKeyId: existing.api_key_id,
    status: existing.status,
  };
}

async function revokeOtherActiveScopedApplicationApiKeys({ tenantId, appId, keepApiKeyRecordId }) {
  const params = [tenantId, appId, keepApiKeyRecordId, TEST_API_KEY_NAME];
  const [result] = await pool.execute(
    `UPDATE ApplicationApiKeys
     SET status = 'revoked'
     WHERE tenant_id = ?
       AND app_id = ?
       AND api_key_record_id <> ?
       AND status = 'active'
       AND name <> ?
       AND api_key_id NOT LIKE 'nexera_test\\_%'`,
    params
  );

  return { revokedRows: result.affectedRows || 0 };
}

async function pruneStaleScopedApplicationApiKeys({
  tenantId = null,
  appId = null,
  limit = SCOPED_API_KEY_HISTORY_LIMIT,
} = {}) {
  const normalizedLimit = Number.isInteger(Number(limit)) && Number(limit) > 0
    ? Math.floor(Number(limit))
    : SCOPED_API_KEY_HISTORY_LIMIT;
  const scopeFilters = [];
  const filterParams = [];

  if (tenantId) {
    scopeFilters.push("scoped_old.tenant_id = ?");
    filterParams.push(tenantId);
  }

  if (appId) {
    scopeFilters.push("scoped_old.app_id = ?");
    filterParams.push(appId);
  }

  const scopedFilterSql = scopeFilters.length ? `\n       AND ${scopeFilters.join("\n       AND ")}` : "";
  const [result] = await pool.execute(
    `DELETE old_keys
     FROM ApplicationApiKeys old_keys
     INNER JOIN (
       SELECT scoped_old.api_key_record_id
       FROM ApplicationApiKeys scoped_old
       INNER JOIN ApplicationApiKeys scoped_newer
         ON scoped_newer.tenant_id = scoped_old.tenant_id
        AND scoped_newer.app_id = scoped_old.app_id
        AND scoped_newer.name <> ?
        AND scoped_newer.api_key_id NOT LIKE 'nexera_test\\_%'
        AND (
          COALESCE(scoped_newer.rotated_at, scoped_newer.created_at) > COALESCE(scoped_old.rotated_at, scoped_old.created_at)
          OR (
            COALESCE(scoped_newer.rotated_at, scoped_newer.created_at) = COALESCE(scoped_old.rotated_at, scoped_old.created_at)
            AND scoped_newer.api_key_record_id > scoped_old.api_key_record_id
          )
        )
       WHERE scoped_old.name <> ?
         AND scoped_old.api_key_id NOT LIKE 'nexera_test\\_%'
         AND scoped_old.status <> 'active'${scopedFilterSql}
       GROUP BY scoped_old.api_key_record_id
       HAVING COUNT(scoped_newer.api_key_record_id) >= ?
     ) stale_keys ON stale_keys.api_key_record_id = old_keys.api_key_record_id`,
    [TEST_API_KEY_NAME, TEST_API_KEY_NAME, ...filterParams, normalizedLimit]
  );

  return {
    deletedRows: result.affectedRows || 0,
    historyLimit: normalizedLimit,
  };
}

async function createApplicationApiKey({
  tenantId,
  appId,
  name,
  environment = DEFAULT_API_KEY_ENVIRONMENT,
  permissionScopeJson = null,
}) {
  const normalizedEnvironment = normalizeEnvironment(environment, DEFAULT_API_KEY_ENVIRONMENT);
  const apiKeyId = generateApiKeyId(normalizedEnvironment);
  const rawSecret = generateApiKeySecret(normalizedEnvironment);
  const secretHash = await hashApiKeySecret(rawSecret);
  const permissionScopeValue =
    permissionScopeJson === null || permissionScopeJson === undefined
      ? null
      : typeof permissionScopeJson === "string"
        ? permissionScopeJson
        : JSON.stringify(permissionScopeJson);

  const [result] = await pool.execute(
    `INSERT INTO ApplicationApiKeys
      (api_key_id, tenant_id, app_id, name, api_key_secret_hash, status, permission_scope_json, environment)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    [apiKeyId, tenantId, appId, name, secretHash, permissionScopeValue, normalizedEnvironment]
  );

  await revokeOtherActiveScopedApplicationApiKeys({
    tenantId,
    appId,
    keepApiKeyRecordId: result.insertId,
  });

  return {
    apiKeyRecordId: result.insertId,
    apiKeyId,
    apiKeySecret: rawSecret,
    environment: normalizedEnvironment,
    permissionScopeJson: safeParseJson(permissionScopeValue),
  };
}

async function rotateApplicationApiKeySecret({ tenantId, appId, apiKeyId }) {
  const existing = await getApplicationApiKey({ tenantId, appId, apiKeyId });
  const rawSecret = generateApiKeySecret(existing?.environment || DEFAULT_API_KEY_ENVIRONMENT);
  const secretHash = await hashApiKeySecret(rawSecret);
  const rotatedAt = new Date();

  const [result] = await pool.execute(
    `UPDATE ApplicationApiKeys
     SET api_key_secret_hash = ?,
         rotated_at = ?,
         status = 'active'
     WHERE tenant_id = ? AND app_id = ? AND api_key_id = ?`,
    [secretHash, rotatedAt, tenantId, appId, apiKeyId]
  );

  return {
    affectedRows: result.affectedRows,
    apiKeyId,
    apiKeySecret: rawSecret,
    rotatedAt,
  };
}

async function revokeApplicationApiKey({ tenantId, appId, apiKeyId }) {
  const [result] = await pool.execute(
    `UPDATE ApplicationApiKeys
     SET status = 'revoked'
     WHERE tenant_id = ? AND app_id = ? AND api_key_id = ?`,
    [tenantId, appId, apiKeyId]
  );

  return {
    affectedRows: result.affectedRows,
  };
}

async function touchApplicationApiKeyUsage({ apiKeyId, usedAt = new Date() }) {
  await pool.execute(
    `UPDATE ApplicationApiKeys
     SET last_used_at = ?
     WHERE api_key_id = ? AND status = 'active'`,
    [usedAt, apiKeyId]
  );
}

module.exports = {
  SCOPED_API_KEY_HISTORY_LIMIT,
  createApplicationApiKey,
  getApplicationApiKey,
  hashApiKeySecret,
  listApplicationApiKeys,
  normalizeEnvironment,
  pruneStaleScopedApplicationApiKeys,
  revokeApplicationApiKey,
  revokeOtherActiveScopedApplicationApiKeys,
  rotateApplicationApiKeySecret,
  touchApplicationApiKeyUsage,
  safeParseJson,
  verifyApplicationApiKeySecret,
};
