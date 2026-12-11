const SANDBOX_APPLICATION_API_KEYS_TABLE = "SandboxApplicationApiKeys";
const TEST_API_KEY_NAME = "Testing API key";
const TEST_API_KEY_ENVIRONMENT = "staging";
const DEFAULT_TEST_API_KEY_SCOPES = [
  "sessions:validate",
  "tokens:validate",
  "tokens:introspect",
  "revocations:read",
  "users:status",
  "apps:status",
  "authorize",
];

const CREATE_SANDBOX_APPLICATION_API_KEYS_SQL = `
  CREATE TABLE IF NOT EXISTS SandboxApplicationApiKeys (
    sandbox_api_key_id BIGINT PRIMARY KEY AUTO_INCREMENT,
    api_key_id VARCHAR(128) NOT NULL,
    tenant_id BIGINT NOT NULL,
    app_id BIGINT NOT NULL,
    api_key_secret_hash VARCHAR(255) NOT NULL,
    status ENUM('active','revoked','disabled') NOT NULL DEFAULT 'active',
    permission_scope_json LONGTEXT DEFAULT NULL,
    last_used_at DATETIME DEFAULT NULL,
    rotated_at DATETIME DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_sandbox_api_key_id (api_key_id),
    UNIQUE KEY uniq_sandbox_api_key_app (tenant_id, app_id),
    KEY idx_sandbox_api_key_tenant (tenant_id),
    KEY idx_sandbox_api_key_app (app_id),
    KEY idx_sandbox_api_key_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
`;

async function ensureSandboxApplicationApiKeysTable(connection) {
  if (!connection) {
    throw new Error("A database connection is required to ensure SandboxApplicationApiKeys.");
  }

  await connection.execute(CREATE_SANDBOX_APPLICATION_API_KEYS_SQL);
}

async function touchSandboxApplicationApiKeyUsage({ connection, apiKeyId, usedAt = new Date() }) {
  if (!connection) {
    throw new Error("A database connection is required to touch SandboxApplicationApiKeys.");
  }

  await connection.execute(
    `UPDATE SandboxApplicationApiKeys
     SET last_used_at = ?
     WHERE api_key_id = ? AND status = 'active'`,
    [usedAt, apiKeyId]
  );
}

module.exports = {
  CREATE_SANDBOX_APPLICATION_API_KEYS_SQL,
  DEFAULT_TEST_API_KEY_SCOPES,
  SANDBOX_APPLICATION_API_KEYS_TABLE,
  TEST_API_KEY_ENVIRONMENT,
  TEST_API_KEY_NAME,
  ensureSandboxApplicationApiKeysTable,
  touchSandboxApplicationApiKeyUsage,
};
