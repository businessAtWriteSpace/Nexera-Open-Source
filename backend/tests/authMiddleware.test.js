const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const authMiddleware = require("../middleware/authMiddleware");
const { COOKIE_NAMES } = require("../config/constants");
const {
  resolveAudience,
  resolveIssuer,
} = require("../services/tokenService");

function createSigningKey() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  return {
    signing_key_id: 1,
    kid: "kid_auth_middleware",
    algorithm: "RS256",
    purpose: "access_token_and_id_token",
    status: "active",
    public_key_pem: keyPair.publicKey,
    private_key_encrypted: keyPair.privateKey,
    active_at: new Date(),
    retired_at: null,
    grace_expires_at: null,
  };
}

function createAccessToken(signingKey, { application = null, payload = {}, jti = "auth-middleware-jti" } = {}) {
  return jwt.sign(
    {
      sub: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      user_id: 7,
      role: "tenant_user",
      tenant_id: 3,
      app_id: 42,
      tenant_role_id: 9,
      role_code: "1234",
      session_id: 55,
      token_type: "access_token",
      ...payload,
      jti,
    },
    signingKey.private_key_encrypted,
    {
      algorithm: "RS256",
      keyid: signingKey.kid,
      issuer: resolveIssuer(application),
      audience: resolveAudience(application),
      expiresIn: "15m",
    }
  );
}

function createSessionRow(overrides = {}) {
  return {
    session_id: 55,
    status: "active",
    expires_at: new Date(Date.now() + 3_600_000),
    tenant_role_id: 9,
    user_role: "tenant_user",
    user_id: 7,
    tenant_id: 3,
    app_id: 42,
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    tenant_status: "active",
    tenant_account_status: "active",
    tenant_service_status: "active",
    tenant_service_stop_reason: "none",
    billing_status: "active",
    billing_service_stop_reason: "none",
    role_status: "active",
    role_code: "1234",
    user_status: "active",
    ...overrides,
  };
}

function createReq(token) {
  return {
    cookies: {
      [COOKIE_NAMES.access]: token,
    },
    method: "GET",
    baseUrl: "/api/developer",
    path: "/profile",
    originalUrl: "/api/developer/profile",
    ip: "127.0.0.1",
    get() {
      return "";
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

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

async function runAuthMiddleware({ token, request = {}, middleware = authMiddleware }) {
  const req = Object.assign(createReq(token), request);
  const res = createRes();
  let nextCalled = false;
  let nextError = null;

  await middleware(req, res, (error) => {
    nextCalled = true;
    nextError = error || null;
  });

  return { req, res, nextCalled, nextError };
}

test("protected session middleware fails closed for tenant and billing stop states", async () => {
  const signingKey = createSigningKey();
  const token = createAccessToken(signingKey);
  let sessionRow = createSessionRow();

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === signingKey.kid ? [[signingKey]] : [[]];
    }

    if (sql.includes("FROM Sessions s")) {
      return [[sessionRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const activeResult = await runAuthMiddleware({ token, sessionRow });
    assert.equal(activeResult.nextCalled, true);
    assert.equal(activeResult.nextError, null);
    assert.equal(activeResult.req.auth.sessionId, 55);

    const cases = [
      [createSessionRow({ tenant_status: "disabled" }), 403, "tenant is disabled"],
      [createSessionRow({ tenant_account_status: "suspended" }), 403, "tenant account has been suspended"],
      [createSessionRow({ tenant_service_status: "stopped" }), 402, "tenant service is temporarily suspended"],
      [
        createSessionRow({
          billing_status: "suspended",
          billing_service_stop_reason: "overdue_invoice",
        }),
        402,
        "overdue invoice",
      ],
    ];

    for (const [nextSessionRow, expectedStatus, expectedMessage] of cases) {
      sessionRow = nextSessionRow;
      const result = await runAuthMiddleware({ token, sessionRow });

      assert.equal(result.nextCalled, false);
      assert.equal(result.res.statusCode, expectedStatus);
      assert.match(result.res.body.error, new RegExp(expectedMessage, "i"));
    }
  });
});

test("overdue billing recovery requires the active developer's own console session", async () => {
  const signingKey = createSigningKey();
  const token = createAccessToken(signingKey, {
    payload: {
      role: "developer",
      user_id: 3,
      app_id: null,
      tenant_role_id: null,
      role_code: null,
    },
  });
  const owner = createSessionRow({
    user_role: "developer",
    user_id: 3,
    app_id: null,
    tenant_role_id: null,
    app_status: null,
    app_setup_status: null,
    app_service_status: null,
    tenant_service_status: "stopped",
    tenant_service_stop_reason: "billing",
    billing_status: "suspended",
    billing_service_stop_reason: "overdue_invoice",
  });
  let sessionRow = owner;
  const consoleRequest = (method, path) => runAuthMiddleware({
    token,
    request: { method, path },
    middleware: authMiddleware.authDeveloperConsole,
  });

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === signingKey.kid ? [[signingKey]] : [[]];
    }
    if (sql.includes("FROM Sessions s")) return [[sessionRow]];
    return [{ affectedRows: 1 }];
  }, async () => {
    for (const [method, path] of [
      ["GET", "/billing/invoices"],
      ["GET", "/billing/invoices/7"],
      ["POST", "/billing/invoices/7/payment/order"],
      ["POST", "/billing/invoices/7/payment/verify"],
    ]) {
      const result = await consoleRequest(method, path);
      assert.equal(result.nextCalled, true, path);
      assert.equal(result.req.auth.billingRecoveryOnly, true);
      assert.equal(result.req.auth.tenantId, 3);
    }

    for (const [method, path] of [
      ["GET", "/billing/summary"],
      ["GET", "/billing/autopay"],
      ["POST", "/billing/restore"],
      ["DELETE", "/billing/invoices/7"],
      ["POST", "/applications/2/billing/invoices/7/payment/order"],
      ["GET", "/profile"],
    ]) {
      const result = await consoleRequest(method, path);
      assert.equal(result.nextCalled, false, path);
      assert.equal(result.res.statusCode, 402);
    }

    const sessionStatus = await runAuthMiddleware({ token, middleware: authMiddleware.authWithBillingRecovery });
    assert.equal(sessionStatus.req.auth.billingRecoveryOnly, true);
    const standardAuth = await runAuthMiddleware({ token });
    assert.equal(standardAuth.res.statusCode, 402);

    for (const [changes, status] of [
      [{ tenant_account_status: "suspended" }, 403],
      [{ tenant_service_stop_reason: "admin" }, 402],
      [{ billing_service_stop_reason: "other" }, 402],
      [{ user_id: 8 }, 402],
      [{ user_role: "tenant_user" }, 402],
      [{ app_id: 42 }, 402],
      [{ status: "revoked" }, 401],
      [{ expires_at: new Date(0) }, 401],
    ]) {
      sessionRow = { ...owner, ...changes };
      const result = await consoleRequest("GET", "/billing/invoices");
      assert.equal(result.nextCalled, false, JSON.stringify(changes));
      assert.equal(result.res.statusCode, status);
    }
  });
});

test("protected session middleware accepts app-audience tenant access tokens", async () => {
  const signingKey = createSigningKey();
  const application = {
    issuer: resolveIssuer(),
    audience: "nexera_client_application_audience",
  };
  const token = createAccessToken(signingKey, {
    application,
    jti: "auth-middleware-app-audience-jti",
    payload: {
      session_id: undefined,
      sessionId: undefined,
      public_session_id: "nexera_session_public_123",
      publicSessionId: "nexera_session_public_123",
    },
  });
  const sessionRow = createSessionRow({
    public_session_id: "nexera_session_public_123",
  });

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM IssuedTokens") && sql.includes("WHERE jti = ?") && sql.includes("LIMIT 1")) {
      assert.equal(params[0], "auth-middleware-app-audience-jti");
      return [[{ issuer: application.issuer, audience: application.audience }]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === signingKey.kid ? [[signingKey]] : [[]];
    }

    if (sql.includes("FROM Sessions s")) {
      assert.equal(params[0], "auth-middleware-app-audience-jti");
      assert.equal(params[1], "nexera_session_public_123");
      return [[sessionRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await runAuthMiddleware({ token, sessionRow });

    assert.equal(result.nextCalled, true);
    assert.equal(result.nextError, null);
    assert.equal(result.req.auth.sessionId, 55);
    assert.equal(result.req.auth.publicSessionId, "nexera_session_public_123");
  });
});
