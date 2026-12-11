const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const {
  markRefreshTokenUsed,
  markSessionCompromised,
  revokeAllForApplication,
  revokeAllForTenant,
  revokeAllForTenantRole,
  revokeAllForUser,
} = require("../services/refreshTokenService");

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

test("refresh-token rotation marks the previous token used and reuse detection compromises the session family", async () => {
  const calls = [];

  await withMockPool(async (sql, params) => {
    calls.push({ sql, params });

    if (sql.includes("FROM Sessions")) {
      return [[{
        session_id: 55,
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        user_role: "tenant_user",
        user_id: 7,
        role_code: "1234",
        session_jti: "session-jti",
        refresh_token_family: "session:55",
        status: "active",
      }]];
    }

    if (sql.includes("FROM RefreshTokens rt")) {
      return [[{
        token_family: "session:55",
        token_status: "used",
        session_id: 55,
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        user_role: "tenant_user",
        user_id: 7,
        role_code: "1234",
        session_jti: "session-jti",
        refresh_token_family: "session:55",
      }]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    await markRefreshTokenUsed("rt_previous");
    await markSessionCompromised(55);

    assert.ok(calls.some((call) => call.sql.includes("SET status = 'used'")));
    assert.ok(calls.some((call) => call.sql.includes("SET status = 'compromised'") && call.sql.includes("UPDATE Sessions")));
    assert.ok(calls.some((call) => call.sql.includes("SET status = 'compromised'") && call.sql.includes("UPDATE RefreshTokens")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO RevocationEvents") && call.params.includes("refresh_family_compromised")));
  });
});

test("bulk revocation helpers revoke sessions and refresh families for user, role, app, and tenant stops", async () => {
  const calls = [];
  const sessionRow = {
    session_id: 55,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    user_role: "tenant_user",
    user_id: 7,
    role_code: "1234",
    session_jti: "session-jti",
    refresh_token_family: "session:55",
    status: "active",
  };
  const refreshRow = {
    token_family: "session:55",
    token_status: "active",
    ...sessionRow,
  };

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM Sessions")) {
      return [[sessionRow]];
    }

    if (sql.includes("FROM RefreshTokens rt")) {
      return [[refreshRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    await revokeAllForUser({ role: "tenant_user", userId: 7, reasonCode: "user_disabled" });
    await revokeAllForTenantRole({ tenantRoleId: 9, tenantId: 3, appId: 42, reasonCode: "role_disabled" });
    await revokeAllForApplication(42, { reasonCode: "app_disabled" });
    await revokeAllForTenant({ tenantId: 3, reasonCode: "tenant_service_stopped" });
    await revokeAllForApplication(42, { reasonCode: "billing_stop" });

    const sessionUpdates = calls.filter((call) => call.sql.includes("UPDATE Sessions"));
    const refreshUpdates = calls.filter((call) => call.sql.includes("UPDATE RefreshTokens rt"));
    const revocationEvents = calls.filter((call) => call.sql.includes("INSERT INTO RevocationEvents"));

    assert.ok(sessionUpdates.some((call) => call.params.includes("user_disabled")));
    assert.ok(sessionUpdates.some((call) => call.params.includes("role_disabled")));
    assert.ok(sessionUpdates.some((call) => call.params.includes("app_disabled")));
    assert.ok(sessionUpdates.some((call) => call.params.includes("tenant_disabled")));
    assert.ok(sessionUpdates.some((call) => call.params.includes("billing_stop")));
    assert.equal(sessionUpdates.length >= 5, true);
    assert.equal(refreshUpdates.length >= 5, true);
    assert.equal(revocationEvents.length >= 10, true);
  });
});
