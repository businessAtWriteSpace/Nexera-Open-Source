const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const {
  generateApiKeyId,
  generateApiKeySecret,
  isLegacyApiKeyId,
} = require("../utils/apiCredentials");
const {
  generatePublicClientId,
  normalizePublicClientId,
} = require("../utils/publicIds");
const { encryptSecret } = require("../utils/credentialCrypto");
const {
  DEFAULT_TEST_API_KEY_SCOPES,
  TEST_API_KEY_ENVIRONMENT,
  ensureSandboxApplicationApiKeysTable,
} = require("./sandboxApiKeyService");

function normalizeApplicationCredentialEnvironment(value, fallback = "production") {
  const normalized = String(value || fallback).trim().toLowerCase();

  if (["production", "prod", "live"].includes(normalized)) {
    return "production";
  }

  if (["test", "testing", "staging", "sandbox", "development"].includes(normalized)) {
    return "test";
  }

  const error = new Error("Credential environment must be production or testing.");
  error.statusCode = 400;
  throw error;
}

async function ensureApplicationTestingApiCredentials({
  appId,
  tenantId,
  connection = pool,
  testConnection = null,
  forceRefresh = false,
}) {
  const providedTestConnection = testConnection || connection || pool;
  const db = providedTestConnection;

  await ensureSandboxApplicationApiKeysTable(db);

  const [rows] = await db.execute(
    `SELECT sandbox_api_key_id, api_key_id, api_key_secret_hash, status
     FROM SandboxApplicationApiKeys
     WHERE tenant_id = ?
       AND app_id = ?
     ORDER BY sandbox_api_key_id ASC
     LIMIT 1`,
    [tenantId, appId]
  );

  const existing = rows[0] || null;
  if (existing && !forceRefresh && existing.api_key_id && !isLegacyApiKeyId(existing.api_key_id)) {
    if (existing.status !== "active") {
      await db.execute(
        `UPDATE SandboxApplicationApiKeys
         SET status = 'active',
             permission_scope_json = ?
         WHERE sandbox_api_key_id = ?`,
        [
          JSON.stringify(DEFAULT_TEST_API_KEY_SCOPES),
          existing.sandbox_api_key_id,
        ]
      );
    }

    return {
      apiKeyId: existing.api_key_id,
      apiKeySecret: null,
      generatedCredentials: false,
      environment: TEST_API_KEY_ENVIRONMENT,
    };
  }

  const apiKeyId = existing && !isLegacyApiKeyId(existing.api_key_id)
    ? existing.api_key_id
    : generateApiKeyId(TEST_API_KEY_ENVIRONMENT);
  const apiKeySecret = generateApiKeySecret(TEST_API_KEY_ENVIRONMENT);
  const secretHash = await bcrypt.hash(apiKeySecret, 12);
  const permissionScopes = JSON.stringify(DEFAULT_TEST_API_KEY_SCOPES);

  if (existing) {
    await db.execute(
      `UPDATE SandboxApplicationApiKeys
       SET api_key_id = ?,
           api_key_secret_hash = ?,
           status = 'active',
           permission_scope_json = ?,
           rotated_at = CASE WHEN ? THEN NOW() ELSE rotated_at END
       WHERE sandbox_api_key_id = ?`,
      [
        apiKeyId,
        secretHash,
        JSON.stringify(DEFAULT_TEST_API_KEY_SCOPES),
        forceRefresh ? 1 : 0,
        existing.sandbox_api_key_id,
      ]
    );
  } else {
    await db.execute(
      `INSERT INTO SandboxApplicationApiKeys
        (api_key_id, tenant_id, app_id, api_key_secret_hash, status, permission_scope_json)
       VALUES (?, ?, ?, ?, 'active', ?)`,
      [apiKeyId, tenantId, appId, secretHash, permissionScopes]
    );
  }

  return {
    apiKeyId,
    apiKeySecret,
    generatedCredentials: true,
    environment: TEST_API_KEY_ENVIRONMENT,
  };
}

async function verifyApplicationApiCredentialSecret({
  appId,
  tenantId,
  environment = "production",
  apiKeySecret,
  connection = pool,
  testConnection = null,
}) {
  const db = connection || pool;
  const normalizedEnvironment = normalizeApplicationCredentialEnvironment(environment);
  const candidateSecret = String(apiKeySecret || "").trim();

  if (!candidateSecret) {
    return {
      valid: false,
      environment: normalizedEnvironment,
      apiKeyId: null,
    };
  }

  if (normalizedEnvironment === "production") {
    const [rows] = await db.execute(
      `SELECT client_id, client_secret_hash
       FROM Applications
       WHERE app_id = ? AND tenant_id = ?
       LIMIT 1`,
      [appId, tenantId]
    );
    const application = rows[0] || null;
    const valid = application?.client_secret_hash
      ? await bcrypt.compare(candidateSecret, application.client_secret_hash)
      : false;

    return {
      valid,
      environment: normalizedEnvironment,
      apiKeyId: application?.client_id || null,
    };
  }

  const providedTestConnection = testConnection || db;
  const testDb = providedTestConnection;

  const [rows] = await testDb.execute(
    `SELECT api_key_id, api_key_secret_hash, status
     FROM SandboxApplicationApiKeys
     WHERE tenant_id = ?
       AND app_id = ?
     ORDER BY sandbox_api_key_id ASC
     LIMIT 1`,
    [tenantId, appId]
  );
  const testKey = rows[0] || null;
  const valid = testKey?.status === "active" && testKey.api_key_secret_hash
    ? await bcrypt.compare(candidateSecret, testKey.api_key_secret_hash)
    : false;

  return {
    valid,
    environment: normalizedEnvironment,
    apiKeyId: testKey?.api_key_id || null,
  };
}

async function getApplicationTestingApiCredentialSummary({
  appId,
  tenantId,
  connection = pool,
  testConnection = null,
}) {
  const providedTestConnection = testConnection || connection || pool;
  const testDb = providedTestConnection;

  const [rows] = await testDb.execute(
    `SELECT api_key_id, status
     FROM SandboxApplicationApiKeys
     WHERE tenant_id = ?
       AND app_id = ?
       AND status = 'active'
     ORDER BY sandbox_api_key_id ASC
     LIMIT 1`,
    [tenantId, appId]
  );
  const testKey = rows[0] || null;

  return {
    apiKeyId: testKey?.api_key_id || null,
    status: testKey?.status || null,
    environment: TEST_API_KEY_ENVIRONMENT,
  };
}

async function ensureApplicationApiCredentials({
  appId,
  tenantId,
  connection = pool,
  forceRefresh = false,
  forceRefreshProduction = forceRefresh,
  forceRefreshTest = forceRefresh,
  testConnection = null,
}) {
  const db = connection || pool;
  const shouldRefreshProduction = Boolean(forceRefresh || forceRefreshProduction);
  const shouldRefreshTest = Boolean(forceRefresh || forceRefreshTest);
  const [rows] = await db.execute(
    `SELECT app_id, tenant_id, client_id, client_secret_hash, client_secret_encrypted,
            api_credentials_generated_at, status, setup_status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  const application = rows[0] || null;
  if (!application) {
    return null;
  }

  let apiKeyId = normalizePublicClientId(application.client_id);
  let apiKeySecret = null;
  let clientSecretHash = application.client_secret_hash || null;
  let clientSecretEncrypted = application.client_secret_encrypted || null;
  let apiCredentialsGeneratedAt = null;

  if (shouldRefreshProduction || !apiKeyId || !clientSecretHash) {
    apiKeyId = !apiKeyId ? generatePublicClientId() : apiKeyId;
    apiKeySecret = generateApiKeySecret("production");
    clientSecretHash = await bcrypt.hash(apiKeySecret, 12);
    clientSecretEncrypted = encryptSecret(apiKeySecret);
    apiCredentialsGeneratedAt = new Date();
  }

  await db.execute(
    `UPDATE Applications
     SET status = 'active',
         setup_status = 'active',
         activated_at = COALESCE(activated_at, NOW()),
         client_id = ?,
         client_secret_hash = ?,
         client_secret_encrypted = ?,
         api_credentials_generated_at = COALESCE(api_credentials_generated_at, ?)
     WHERE app_id = ? AND tenant_id = ?`,
    [apiKeyId, clientSecretHash, clientSecretEncrypted, apiCredentialsGeneratedAt, appId, tenantId]
  );

  const testCredentials = await ensureApplicationTestingApiCredentials({
    appId,
    tenantId,
    testConnection,
    forceRefresh: shouldRefreshTest,
  });

  return {
    apiKeyId,
    apiKeySecret,
    testApiKeyId: testCredentials.apiKeyId,
    testApiKeySecret: testCredentials.apiKeySecret,
    generatedCredentials: Boolean(apiKeySecret),
    generatedTestCredentials: Boolean(testCredentials.apiKeySecret),
    apiCredentials: {
      live: {
        apiKeyId,
        apiKeySecret,
      },
      test: {
        apiKeyId: testCredentials.apiKeyId,
        apiKeySecret: testCredentials.apiKeySecret,
      },
    },
  };
}

module.exports = {
  ensureApplicationApiCredentials,
  ensureApplicationTestingApiCredentials,
  getApplicationTestingApiCredentialSummary,
  generateApiKeyId,
  generateApiKeySecret,
  normalizeApplicationCredentialEnvironment,
  verifyApplicationApiCredentialSecret,
};
