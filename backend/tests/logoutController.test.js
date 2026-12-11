const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const { logout, logoutAll, refresh } = require("../controllers/authController");

function createReq({ refreshToken = null } = {}) {
  return {
    auth: {
      role: "tenant_user",
      userId: 7,
      tenantId: 3,
      appId: 42,
      sessionId: 55,
    },
    cookies: refreshToken ? { "nexera-refresh-token": refreshToken } : {},
    ip: "127.0.0.1",
    get(header) {
      return header === "user-agent" ? "node-test" : "";
    },
  };
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    clearedCookies: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    clearCookie(name, options) {
      this.clearedCookies.push({ name, options });
      return this;
    },
  };
}

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

test("logout revokes the current session, refresh tokens, and records an audit log", async () => {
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

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM Sessions") && sql.includes("WHERE session_id = ?")) {
      return [[sessionRow]];
    }

    if (sql.includes("FROM RefreshTokens rt")) {
      return [[{
        token_family: "session:55",
        token_status: "active",
        ...sessionRow,
      }]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const req = createReq({ refreshToken: "refresh-token" });
    const res = createRes();

    await logout(req, res, (error) => {
      throw error;
    });

    assert.equal(res.body.message, "Logged out successfully.");
    assert.equal(res.clearedCookies.length, 3);
    assert.ok(calls.some((call) => call.sql.includes("UPDATE Sessions") && call.sql.includes("revoked_reason = ?")));
    assert.ok(calls.some((call) => call.sql.includes("UPDATE RefreshTokens") && call.sql.includes("session_id = ?")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO RevocationEvents")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO AuditLogs") && call.params.includes("auth.logout")));
  });
});

test("logout all revokes every active session family for the authenticated user", async () => {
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

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM Sessions")) {
      return [[sessionRow]];
    }

    if (sql.includes("FROM RefreshTokens rt")) {
      return [[{
        token_family: "session:55",
        token_status: "active",
        ...sessionRow,
      }]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const req = createReq();
    const res = createRes();

    await logoutAll(req, res, (error) => {
      throw error;
    });

    assert.equal(res.body.message, "Logged out from all devices.");
    assert.equal(res.clearedCookies.length, 3);
    assert.ok(calls.some((call) => call.sql.includes("UPDATE Sessions") && call.sql.includes("user_role = ? AND user_id = ?")));
    assert.ok(calls.some((call) => call.sql.includes("UPDATE RefreshTokens rt") && call.sql.includes("s.user_role = ?")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO AuditLogs") && call.params.includes("auth.logout_all")));
  });
});

test("refresh fails closed when tenant service or billing state is stopped", async () => {
  const storedRefreshToken = {
    session_id: 55,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    user_role: "tenant_user",
    user_id: 7,
    role_code: "1234",
    platform: "web",
    status: "active",
    expires_at: new Date(Date.now() + 3_600_000),
    session_status: "active",
    session_expires_at: new Date(Date.now() + 3_600_000),
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    tenant_status: "active",
    tenant_account_status: "active",
    tenant_service_status: "stopped",
    tenant_service_stop_reason: "billing",
    billing_status: "active",
    billing_service_stop_reason: "none",
    role_status: "active",
    user_status: "active",
    user_name: "Tenant User",
    user_email: "tenant@example.test",
  };

  await withMockPool(async (sql) => {
    if (sql.includes("FROM RefreshTokens rt")) {
      return [[storedRefreshToken]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const req = createReq({ refreshToken: "refresh-token" });
    const res = createRes();

    await refresh(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 402);
    assert.match(res.body.error, /tenant service/i);
    assert.equal(res.clearedCookies.length, 3);
  });
});
