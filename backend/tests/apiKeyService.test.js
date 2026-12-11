const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const {
  createApplicationApiKey,
  listApplicationApiKeys,
  pruneStaleScopedApplicationApiKeys,
  verifyApplicationApiKeySecret,
} = require("../services/apiKeyService");

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

test("creating a scoped API key revokes other active scoped keys for the app", async () => {
  const calls = [];

  await withMockPool(async (sql, params) => {
    calls.push({ sql, params });

    if (sql.includes("INSERT INTO ApplicationApiKeys")) {
      return [{ insertId: 44, affectedRows: 1 }];
    }

    if (sql.includes("UPDATE ApplicationApiKeys") && sql.includes("api_key_record_id <> ?")) {
      return [{ affectedRows: 2 }];
    }

    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const created = await createApplicationApiKey({
      tenantId: 12,
      appId: 34,
      name: "Validation service key",
      environment: "production",
      permissionScopeJson: ["sessions:validate"],
    });

    assert.equal(created.apiKeyRecordId, 44);
  });

  const revokeCall = calls.find((call) => call.sql.includes("api_key_record_id <> ?"));
  assert.ok(revokeCall);
  assert.ok(revokeCall.sql.includes("status = 'active'"));
  assert.ok(revokeCall.sql.includes("name <> ?"));
  assert.ok(revokeCall.sql.includes("api_key_id NOT LIKE 'nexera_test\\_%'"));
  assert.deepEqual(revokeCall.params.slice(0, 4), [12, 34, 44, "Testing API key"]);
});

test("scoped API key history cleanup deletes only older non-active scoped keys", async () => {
  await withMockPool(async (sql, params) => {
    assert.ok(sql.includes("DELETE old_keys"));
    assert.ok(sql.includes("scoped_old.status <> 'active'"));
    assert.ok(sql.includes("scoped_newer.api_key_id NOT LIKE 'nexera_test\\_%'"));
    assert.ok(sql.includes("scoped_old.api_key_id NOT LIKE 'nexera_test\\_%'"));
    assert.ok(sql.includes("HAVING COUNT(scoped_newer.api_key_record_id) >= ?"));
    assert.deepEqual(params, ["Testing API key", "Testing API key", 3]);
    return [{ affectedRows: 5 }];
  }, async () => {
    const result = await pruneStaleScopedApplicationApiKeys();
    assert.deepEqual(result, { deletedRows: 5, historyLimit: 3 });
  });
});

test("listing scoped API keys returns active non-test keys only", async () => {
  await withMockPool(async (sql, params) => {
    assert.ok(sql.includes("status = 'active'"));
    assert.ok(sql.includes("name <> ?"));
    assert.ok(sql.includes("api_key_id NOT LIKE 'nexera_test\\_%'"));
    assert.deepEqual(params, [12, 34, "Testing API key"]);
    return [[{
      api_key_record_id: 55,
      api_key_id: "nexera_live_scoped",
      tenant_id: 12,
      app_id: 34,
      name: "Validation service key",
      status: "active",
      permission_scope_json: JSON.stringify(["sessions:validate"]),
      environment: "production",
      last_used_at: null,
      rotated_at: null,
      created_at: new Date(),
    }]];
  }, async () => {
    const rows = await listApplicationApiKeys({ tenantId: 12, appId: 34 });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].permission_scope_json, ["sessions:validate"]);
  });
});

test("scoped API key secret verification compares against the stored hash", async () => {
  const secretHash = await bcrypt.hash("sk_live_known_secret", 4);

  await withMockPool(async (sql, params) => {
    assert.ok(sql.includes("FROM ApplicationApiKeys"));
    assert.deepEqual(params, [12, 34, "nexera_live_scoped"]);
    return [[{
      api_key_record_id: 55,
      api_key_id: "nexera_live_scoped",
      tenant_id: 12,
      app_id: 34,
      name: "Validation service key",
      api_key_secret_hash: secretHash,
      status: "active",
      permission_scope_json: JSON.stringify(["sessions:validate"]),
      environment: "production",
      last_used_at: null,
      rotated_at: null,
      created_at: new Date(),
    }]];
  }, async () => {
    const valid = await verifyApplicationApiKeySecret({
      tenantId: 12,
      appId: 34,
      apiKeyId: "nexera_live_scoped",
      apiKeySecret: "sk_live_known_secret",
    });
    const invalid = await verifyApplicationApiKeySecret({
      tenantId: 12,
      appId: 34,
      apiKeyId: "nexera_live_scoped",
      apiKeySecret: "sk_live_wrong_secret",
    });

    assert.equal(valid.valid, true);
    assert.equal(invalid.valid, false);
  });
});
