const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const {
  ensureApplicationApiCredentials,
  getApplicationTestingApiCredentialSummary,
  verifyApplicationApiCredentialSecret,
} = require("../services/applicationProvisioningService");

const EXISTING_APPLICATION = {
  app_id: 34,
  tenant_id: 12,
  client_id: "nexera_client_11111111111111111111111111111111",
  client_secret_hash: "existing-live-hash",
  client_secret_encrypted: "existing-live-encrypted",
  api_credentials_generated_at: new Date("2026-01-01T00:00:00.000Z"),
  status: "active",
  setup_status: "active",
};

const EXISTING_TEST_KEY = {
  sandbox_api_key_id: 9,
  api_key_id: "nexera_test_existing",
  api_key_secret_hash: "existing-test-hash",
  status: "active",
};

test("production credential regeneration preserves the testing secret", async () => {
  const calls = [];
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });

      if (sql.includes("FROM Applications")) {
        return [[EXISTING_APPLICATION]];
      }

      if (sql.includes("UPDATE Applications")) {
        return [{ affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const testConnection = {
    async execute(sql, params) {
      calls.push({ sql, params });

      if (sql.includes("CREATE TABLE IF NOT EXISTS SandboxApplicationApiKeys")) {
        return [{ warningStatus: 0 }];
      }

      if (sql.includes("FROM SandboxApplicationApiKeys")) {
        return [[EXISTING_TEST_KEY]];
      }

      throw new Error(`Unexpected test query: ${sql}`);
    },
  };

  const result = await ensureApplicationApiCredentials({
    appId: 34,
    tenantId: 12,
    connection,
    testConnection,
    forceRefreshProduction: true,
  });

  const applicationUpdate = calls.find((call) => call.sql.includes("UPDATE Applications"));
  assert.equal(applicationUpdate.params[0], EXISTING_APPLICATION.client_id);
  assert.notEqual(applicationUpdate.params[1], EXISTING_APPLICATION.client_secret_hash);
  assert.match(applicationUpdate.params[2], /^v1:/);
  assert.match(result.apiKeySecret, /^sk_live_/);
  assert.equal(result.testApiKeyId, EXISTING_TEST_KEY.api_key_id);
  assert.equal(result.testApiKeySecret, null);
  assert.equal(calls.some((call) => call.sql.includes("UPDATE SandboxApplicationApiKeys")), false);
});

test("testing credential regeneration preserves the production secret", async () => {
  const calls = [];
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });

      if (sql.includes("FROM Applications")) {
        return [[EXISTING_APPLICATION]];
      }

      if (sql.includes("UPDATE Applications")) {
        return [{ affectedRows: 1 }];
      }

      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const testConnection = {
    async execute(sql, params) {
      calls.push({ sql, params });

      if (sql.includes("CREATE TABLE IF NOT EXISTS SandboxApplicationApiKeys")) {
        return [{ warningStatus: 0 }];
      }

      if (sql.includes("FROM SandboxApplicationApiKeys")) {
        return [[EXISTING_TEST_KEY]];
      }

      if (sql.includes("UPDATE SandboxApplicationApiKeys")) {
        return [{ affectedRows: 1 }];
      }

      throw new Error(`Unexpected test query: ${sql}`);
    },
  };

  const result = await ensureApplicationApiCredentials({
    appId: 34,
    tenantId: 12,
    connection,
    testConnection,
    forceRefreshTest: true,
  });

  const applicationUpdate = calls.find((call) => call.sql.includes("UPDATE Applications"));
  assert.equal(applicationUpdate.params[0], EXISTING_APPLICATION.client_id);
  assert.equal(applicationUpdate.params[1], EXISTING_APPLICATION.client_secret_hash);
  assert.equal(applicationUpdate.params[2], EXISTING_APPLICATION.client_secret_encrypted);
  assert.equal(applicationUpdate.params[3], null);

  const testKeyUpdate = calls.find((call) => call.sql.includes("UPDATE SandboxApplicationApiKeys"));
  assert.equal(testKeyUpdate.params[0], EXISTING_TEST_KEY.api_key_id);
  assert.notEqual(testKeyUpdate.params[1], EXISTING_TEST_KEY.api_key_secret_hash);
  assert.equal(testKeyUpdate.params[3], 1);
  assert.equal(testKeyUpdate.params[4], EXISTING_TEST_KEY.sandbox_api_key_id);
  assert.equal(result.apiKeySecret, null);
  assert.match(result.testApiKeySecret, /^sk_test_/);
});

test("production credential verification compares only the stored production secret hash", async () => {
  const secretHash = await bcrypt.hash("sk_live_known_secret", 4);
  const connection = {
    async execute(sql, params) {
      assert.ok(sql.includes("FROM Applications"));
      assert.deepEqual(params, [34, 12]);
      return [[{
        client_id: EXISTING_APPLICATION.client_id,
        client_secret_hash: secretHash,
      }]];
    },
  };

  const valid = await verifyApplicationApiCredentialSecret({
    appId: 34,
    tenantId: 12,
    environment: "production",
    apiKeySecret: "sk_live_known_secret",
    connection,
  });
  const invalid = await verifyApplicationApiCredentialSecret({
    appId: 34,
    tenantId: 12,
    environment: "production",
    apiKeySecret: "sk_live_wrong_secret",
    connection,
  });

  assert.equal(valid.valid, true);
  assert.equal(valid.apiKeyId, EXISTING_APPLICATION.client_id);
  assert.equal(invalid.valid, false);
});

test("testing credential verification compares only the stored testing secret hash", async () => {
  const secretHash = await bcrypt.hash("sk_test_known_secret", 4);
  const testConnection = {
    async execute(sql, params) {
      if (sql.includes("CREATE TABLE IF NOT EXISTS SandboxApplicationApiKeys")) {
        return [{ warningStatus: 0 }];
      }

      assert.ok(sql.includes("FROM SandboxApplicationApiKeys"));
      assert.deepEqual(params, [12, 34]);
      return [[{
        api_key_id: EXISTING_TEST_KEY.api_key_id,
        api_key_secret_hash: secretHash,
        status: "active",
      }]];
    },
  };

  const valid = await verifyApplicationApiCredentialSecret({
    appId: 34,
    tenantId: 12,
    environment: "testing",
    apiKeySecret: "sk_test_known_secret",
    testConnection,
  });
  const invalid = await verifyApplicationApiCredentialSecret({
    appId: 34,
    tenantId: 12,
    environment: "testing",
    apiKeySecret: "sk_test_wrong_secret",
    testConnection,
  });

  assert.equal(valid.valid, true);
  assert.equal(valid.environment, "test");
  assert.equal(valid.apiKeyId, EXISTING_TEST_KEY.api_key_id);
  assert.equal(invalid.valid, false);
});

test("testing credential summary returns the active sandbox API key id without a secret", async () => {
  const testConnection = {
    async execute(sql, params) {
      assert.ok(sql.includes("FROM SandboxApplicationApiKeys"));
      assert.ok(sql.includes("status = 'active'"));
      assert.deepEqual(params, [12, 34]);
      return [[{
        api_key_id: EXISTING_TEST_KEY.api_key_id,
        status: "active",
      }]];
    },
  };

  const summary = await getApplicationTestingApiCredentialSummary({
    appId: 34,
    tenantId: 12,
    testConnection,
  });

  assert.deepEqual(summary, {
    apiKeyId: EXISTING_TEST_KEY.api_key_id,
    status: "active",
    environment: "staging",
  });
  assert.equal(Object.hasOwn(summary, "apiKeySecret"), false);
});
