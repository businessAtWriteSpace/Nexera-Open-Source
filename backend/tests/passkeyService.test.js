const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const { createPasskeyAuthenticationOptions } = require("../services/passkeyService");

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

test("passkey options reject Nexera-hosted origins unless the tenant app configured them", async () => {
  await withMockPool(async (sql, params = []) => {
    if (sql.includes("FROM Applications")) {
      assert.deepEqual(params, [42]);
      return [[{
        app_id: 42,
        name: "Tenant App",
        primary_base_url: "https://customer.example.test",
        allowed_origins_json: JSON.stringify(["https://customer.example.test"]),
      }]];
    }

    if (sql.includes("FROM ApplicationAllowedOrigins")) {
      assert.deepEqual(params, [42]);
      return [[]];
    }

    if (sql.includes("FROM ApplicationDomains")) {
      assert.deepEqual(params, [42]);
      return [[]];
    }

    throw new Error(`Unexpected SQL in passkey origin rejection test: ${sql}`);
  }, async () => {
    await assert.rejects(
      createPasskeyAuthenticationOptions({
        req: { get: (name) => (String(name).toLowerCase() === "origin" ? "https://nexera.example.test" : "") },
        application: { name: "Tenant App" },
        tenantId: 7,
        appId: 42,
        tenantRoleId: 9,
        user: { id: 11, email: "customer@example.test", name: "Customer" },
      }),
      (error) => {
        assert.equal(error.code, "PASSKEY_ORIGIN_NOT_ALLOWED");
        assert.equal(error.statusCode, 403);
        return true;
      }
    );
  });
});
