const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const apiKeyAuth = require("../middleware/apiKeyAuth");
const { hasApiKeyScope, requireApiKeyScope } = require("../middleware/apiKeyAuth");

const API_SECRET = "test-api-secret";

function createApiKeyRow({
  apiKeyId = "nexera_live_test",
  environment = "production",
  secretHash,
} = {}) {
  return {
    api_key_record_id: environment === "production" ? 10 : 11,
    api_key_id: apiKeyId,
    tenant_id: 3,
    app_id: 42,
    name: "Validation key",
    api_key_secret_hash: secretHash,
    status: "active",
    environment,
    permission_scope_json: JSON.stringify(["sessions:validate"]),
    primary_base_url: "https://abc.com",
    allowed_origins_json: JSON.stringify(["https://abc.com"]),
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    app_service_stop_reason: "none",
  };
}

function createReq({ apiKeyId, apiKeySecret = API_SECRET, origin = null, referer = null } = {}) {
  const headers = new Map(
    Object.entries({
      "x-api-key-id": apiKeyId,
      "x-api-key-secret": apiKeySecret,
      ...(origin ? { origin } : {}),
      ...(referer ? { referer } : {}),
    }).map(([key, value]) => [key.toLowerCase(), value])
  );

  return {
    body: {},
    get(name) {
      return headers.get(String(name).toLowerCase()) || "";
    },
  };
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createExecuteHandler({ apiKeyRow, domains = ["abc.com"], origins = ["https://abc.com"], sandboxApp = true } = {}) {
  return async (sql, params = []) => {
    if (sql.includes("FROM ApplicationApiKeys ak")) {
      return params[0] === apiKeyRow.api_key_id ? [[apiKeyRow]] : [[]];
    }

    if (sql.includes("FROM SandboxApplicationApiKeys sak")) {
      return params[0] === apiKeyRow.api_key_id ? [[apiKeyRow]] : [[]];
    }

    if (sql.includes("FROM Applications a") && sql.includes("WHERE a.client_id = ?")) {
      return [[]];
    }

    if (sql.includes("FROM ApplicationAllowedOrigins")) {
      return [origins.map((allowed_origin) => ({ allowed_origin }))];
    }

    if (sql.includes("FROM ApplicationDomains")) {
      return [domains.map((domain) => ({ domain }))];
    }

    if (sql.includes("FROM Applications") && sql.includes("WHERE tenant_id = ?")) {
      return sandboxApp
        ? [[{
            status: "active",
            setup_status: "active",
            service_status: "active",
            service_stop_reason: "none",
          }]]
        : [[]];
    }

    if (sql.includes("UPDATE ApplicationApiKeys")) {
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("UPDATE SandboxApplicationApiKeys")) {
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected SQL in apiKeyAuth test: ${sql}`);
  };
}

async function runMiddleware(req) {
  const res = createRes();
  let nextCalled = false;
  let nextError = null;

  await apiKeyAuth(req, res, (error) => {
    nextCalled = true;
    nextError = error || null;
  });

  return { req, res, nextCalled, nextError };
}

async function withApiKeyAuthStubs({ activeExecute }, fn) {
  const originalExecute = pool.execute;
  const originalCreateDatabasePool = pool.createDatabasePool;
  const originalDbEnv = process.env.DB_ENV;
  const originalDbName = process.env.DB_NAME;

  await apiKeyAuth.closeCredentialPools();

  pool.execute = activeExecute;
  pool.createDatabasePool = () => ({
    execute: activeExecute,
    end: async () => {},
  });
  process.env.DB_NAME = "nexera";
  process.env.DB_ENV = "production";

  try {
    return await fn();
  } finally {
    await apiKeyAuth.closeCredentialPools();
    pool.execute = originalExecute;
    pool.createDatabasePool = originalCreateDatabasePool;
    if (originalDbEnv === undefined) delete process.env.DB_ENV;
    else process.env.DB_ENV = originalDbEnv;
    if (originalDbName === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = originalDbName;
  }
}

test("live API key accepts requests from the registered application origin", async () => {
  const secretHash = await bcrypt.hash(API_SECRET, 4);
  const apiKeyRow = createApiKeyRow({ apiKeyId: "nexera_live_origin", secretHash });
  const activeExecute = createExecuteHandler({ apiKeyRow });

  await withApiKeyAuthStubs({ activeExecute }, async () => {
    const req = createReq({ apiKeyId: apiKeyRow.api_key_id, origin: "https://abc.com" });
    const result = await runMiddleware(req);

    assert.equal(result.nextError, null);
    assert.equal(result.nextCalled, true);
    assert.equal(result.req.apiKey.apiKeyId, apiKeyRow.api_key_id);
  });
});

test("live API key rejects requests from an unregistered browser origin", async () => {
  const secretHash = await bcrypt.hash(API_SECRET, 4);
  const apiKeyRow = createApiKeyRow({ apiKeyId: "nexera_live_origin_block", secretHash });
  const activeExecute = createExecuteHandler({ apiKeyRow });

  await withApiKeyAuthStubs({ activeExecute }, async () => {
    const req = createReq({ apiKeyId: apiKeyRow.api_key_id, origin: "https://xyz.com" });
    const result = await runMiddleware(req);

    assert.equal(result.nextCalled, false);
    assert.equal(result.res.statusCode, 403);
    assert.equal(result.res.body.reason_code, "api_key_origin_denied");
  });
});

test("test API key accepts browser origins from any domain in the single database", async () => {
  const secretHash = await bcrypt.hash(API_SECRET, 4);
  const apiKeyRow = createApiKeyRow({
    apiKeyId: "nexera_test_origin_block",
    environment: "development",
    secretHash,
  });
  const activeExecute = createExecuteHandler({ apiKeyRow });

  await withApiKeyAuthStubs({ activeExecute }, async () => {
    const req = createReq({ apiKeyId: apiKeyRow.api_key_id, origin: "https://unregistered.example.com" });
    const result = await runMiddleware(req);

    assert.equal(result.nextError, null);
    assert.equal(result.nextCalled, true);
    assert.equal(result.req.apiKey.apiKeyId, apiKeyRow.api_key_id);
    assert.equal(result.req.apiKey.apiKeyRecordId, null);
    assert.equal(result.req.apiKey.testCredential, true);
  });
});

test("test API key writes only test-key usage and does not expose an audit FK id", async () => {
  const secretHash = await bcrypt.hash(API_SECRET, 4);
  const apiKeyRow = createApiKeyRow({
    apiKeyId: "nexera_test_local",
    environment: "development",
    secretHash,
  });
  const activeExecute = createExecuteHandler({ apiKeyRow });

  await withApiKeyAuthStubs({ activeExecute }, async () => {
    const req = createReq({ apiKeyId: apiKeyRow.api_key_id, origin: "http://localhost:5173" });
    const result = await runMiddleware(req);

    assert.equal(result.nextError, null);
    assert.equal(result.nextCalled, true);
    assert.equal(result.req.apiKey.apiKeyId, apiKeyRow.api_key_id);
    assert.equal(result.req.apiKey.apiKeyRecordId, null);
  });
});

test("API key scope middleware enforces validation, introspection, and revocation scopes", () => {
  assert.equal(
    hasApiKeyScope({ credentialSource: "application_api_key", permissionScopes: ["sessions:validate"] }, "sessions:validate"),
    true
  );
  assert.equal(
    hasApiKeyScope({ credentialSource: "application_api_key", permissionScopes: ["sessions:validate"] }, "tokens:introspect"),
    false
  );
  assert.equal(
    hasApiKeyScope({ credentialSource: "application_api_key", permissionScopes: ["integration:*"] }, "revocations:read"),
    true
  );
  assert.equal(
    hasApiKeyScope({ credentialSource: "application_primary_credentials", permissionScopes: [] }, "tokens:introspect"),
    true
  );

  const req = {
    apiKey: {
      credentialSource: "application_api_key",
      permissionScopes: ["tokens:validate"],
    },
  };
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  let nextCalled = false;

  requireApiKeyScope("revocations:read")(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.reason_code, "api_key_scope_denied");
  assert.equal(res.body.required_scope, "revocations:read");
});
