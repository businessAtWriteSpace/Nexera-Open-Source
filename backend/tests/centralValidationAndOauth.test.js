const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const pool = require("../config/db");
const { buildAccessToken } = require("../services/tokenService");
const {
  authorizeRequest,
  getUserStatus,
  introspectToken,
  validateSessionForIntegration,
  validateTokenForIntegration,
} = require("../services/centralValidationService");
const { exchangeToken } = require("../services/oauthService");

const PUBLIC_CLIENT_ID_EXAMPLE = "nexera_client_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";

function createSigningKey() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  return {
    signing_key_id: 1,
    kid: "kid_integration",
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

function createSessionRow(overrides = {}) {
  return {
    session_id: 55,
    public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    public_role_id: "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    user_role: "tenant_user",
    user_id: 7,
    session_status: "active",
    session_expires_at: new Date(Date.now() + 3_600_000),
    session_last_used_at: null,
    session_last_validated_at: null,
    session_revoked_at: null,
    session_revoked_reason: "none",
    client_id: PUBLIC_CLIENT_ID_EXAMPLE,
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    app_service_stop_reason: "none",
    tenant_status: "active",
    tenant_account_status: "active",
    tenant_service_status: "active",
    tenant_service_stop_reason: "none",
    billing_status: "active",
    billing_service_stop_reason: "none",
    role_status: "active",
    role_code: "1234",
    role_name: "Customer",
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    user_name: "Tenant User",
    user_email: "tenant@example.test",
    user_status: "active",
    email_verified: 1,
    user_status_changed_at: null,
    user_status_reason: null,
    ...overrides,
  };
}

function createApplicationRow() {
  return {
    app_id: 42,
    tenant_id: 3,
    name: "Example App",
    client_id: PUBLIC_CLIENT_ID_EXAMPLE,
    client_type: "public",
    client_secret_hash: null,
    primary_base_url: "https://app.example.test",
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    app_service_stop_reason: "none",
    auth_mode: "hybrid",
    allow_central_validation: 1,
    issue_jwt_access_tokens: 1,
    issue_id_tokens: 1,
    allow_revocation_feed: 1,
    access_token_ttl_seconds: 900,
    id_token_ttl_seconds: 900,
    refresh_token_ttl_seconds: 2_592_000,
    tenant_status: "active",
    tenant_account_status: "active",
    tenant_service_status: "active",
    tenant_service_stop_reason: "none",
    billing_status: "active",
    billing_service_stop_reason: "none",
  };
}

function createReq(body, path = "/sessions/validate") {
  return {
    body,
    method: "POST",
    baseUrl: "/public/api/v1/integration",
    path,
    ip: "127.0.0.1",
    get(header) {
      if (header === "user-agent") return "node-test";
      if (header === "x-request-id") return "test-request";
      return "";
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

test("central session validation returns active and inactive session responses", async () => {
  const apiKey = { tenantId: 3, appId: 42, apiKeyRecordId: 10 };
  let sessionRow = createSessionRow();
  const auditReasons = [];

  await withMockPool(async (sql) => {
    if (sql.includes("FROM Sessions s")) {
      return [[sessionRow]];
    }

    if (sql.includes("INSERT INTO ValidationAuditLogs")) {
      return [{ affectedRows: 1, insertId: 100 }];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const activeResult = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(activeResult.active, true);
    assert.equal(activeResult.reason, "active");
    assert.equal(activeResult.session.session_id, undefined);
    assert.equal(activeResult.session.sessionId, undefined);
    assert.equal(activeResult.session.public_session_id, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.user.status, "active");
    assert.equal(activeResult.user.sub, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.user.public_user_id, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.claims.role_code, undefined);
    assert.equal(activeResult.claims.session_id, undefined);
    assert.equal(activeResult.claims.public_role_id, "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.claims.public_session_id, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.claims.public_user_id, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(activeResult.claims.aud, PUBLIC_CLIENT_ID_EXAMPLE);
    assert.equal(activeResult.claims.tenant_id, undefined);
    assert.equal(activeResult.claims.app_id, undefined);

    sessionRow = createSessionRow({ user_status: "banned" });
    const inactiveResult = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(inactiveResult.active, false);
    assert.equal(inactiveResult.reason, "user_banned");

    sessionRow = createSessionRow({ role_status: "disabled" });
    const roleDisabled = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(roleDisabled.reason, "role_disabled");

    sessionRow = createSessionRow({ app_status: "disabled" });
    const appDisabled = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(appDisabled.reason, "app_disabled");

    sessionRow = createSessionRow({
      billing_status: "stopped",
      billing_service_stop_reason: "overdue_invoice",
    });
    const overdue = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(overdue.reason, "invoice_overdue");

    const cases = [
      [{ session_status: "revoked" }, "session_revoked"],
      [{ session_expires_at: new Date(Date.now() - 1_000) }, "session_expired"],
      [{ user_status: "suspended" }, "user_suspended"],
      [{ user_status: "disabled" }, "user_disabled"],
      [{ app_service_status: "stopped" }, "app_service_stopped"],
      [{ tenant_status: "disabled" }, "tenant_disabled"],
      [{ tenant_account_status: "suspended" }, "tenant_suspended"],
      [{ tenant_service_status: "stopped" }, "tenant_service_stopped"],
      [{ role_code: "1234" }, "role_not_allowed", { required_public_role_ids: ["nexera_role_deadbeefdeadbeefdeadbeefdeadbeef"] }],
    ];

    for (const [overrides, expectedReason, bodyOverrides = {}] of cases) {
      sessionRow = createSessionRow(overrides);
      const result = await validateSessionForIntegration({
        req: createReq({
          public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
          ...bodyOverrides,
        }),
        apiKey,
      });
      auditReasons.push(result.reason);
      assert.equal(result.active, false);
      assert.equal(result.reason, expectedReason);
    }

    sessionRow = createSessionRow({ tenant_id: 99 });
    const scopeMismatch = await validateSessionForIntegration({
      req: createReq({ public_session_id: sessionRow.public_session_id }),
      apiKey,
    });
    assert.equal(scopeMismatch.active, false);
    assert.equal(scopeMismatch.reason, "tenant_scope_mismatch");
    assert.ok(auditReasons.includes("session_revoked"));
  });
});

test("central user status honors public role id filter", async () => {
  const apiKey = { tenantId: 3, appId: 42, apiKeyRecordId: 10 };
  const sessionRow = createSessionRow();
  let selectedRolePublicId = false;

  await withMockPool(async (sql) => {
    if (sql.includes("FROM TenantUsers") && sql.includes("WHERE public_user_id = ?")) {
      return [[{ tenant_user_id: sessionRow.tenant_user_id }]];
    }

    if (sql.includes("FROM TenantUsers u")) {
      selectedRolePublicId = sql.includes("tr.public_role_id");
      return [[sessionRow]];
    }

    if (sql.includes("INSERT INTO ValidationAuditLogs")) {
      return [{ affectedRows: 1, insertId: 100 }];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await getUserStatus({
      req: createReq({}, "/users/:sub/status"),
      apiKey,
      sub: sessionRow.public_user_id,
      publicRoleId: sessionRow.public_role_id,
    });

    assert.equal(selectedRolePublicId, true);
    assert.equal(result.active, true);
    assert.equal(result.reason, "active");
    assert.equal(result.publicRoleId, sessionRow.public_role_id);
  });
});

test("central token validation and OAuth introspection validate recorded RS256 access tokens", async () => {
  const signingKey = createSigningKey();
  const apiKey = { tenantId: 3, appId: 42, apiKeyRecordId: 10 };
  const sessionRow = createSessionRow();
  let issuedTokenRow = null;

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[signingKey]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === signingKey.kid ? [[signingKey]] : [[]];
    }

    if (sql.includes("FROM IssuedTokens")) {
      return [[issuedTokenRow]];
    }

    if (sql.includes("FROM Sessions s")) {
      return [[sessionRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const accessToken = await buildAccessToken({
      userId: 7,
      role: "tenant_user",
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      tenantRoleCode: "1234",
      sessionId: 55,
      publicSessionId: sessionRow.public_session_id,
      publicRoleId: sessionRow.public_role_id,
      publicUserId: sessionRow.public_user_id,
    });

    issuedTokenRow = {
      issued_token_id: 1,
      jti: accessToken.jti,
      token_type: "access_token",
      tenant_id: 3,
      app_id: 42,
      tenant_role_id: 9,
      tenant_user_id: 7,
      public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      session_id: 55,
      kid: accessToken.kid,
      issuer: accessToken.issuer,
      audience: accessToken.audience,
      subject: accessToken.subject,
      status: "active",
      issued_at: accessToken.issuedAt,
      expires_at: accessToken.expiresAt,
      revoked_at: null,
      revoked_reason: "none",
    };

    const validation = await validateTokenForIntegration({
      req: createReq({ token: accessToken.token }, "/tokens/validate"),
      apiKey,
    });
    assert.equal(validation.active, true);
    assert.equal(validation.jti, accessToken.jti);
    assert.equal(validation.token_type, "access_token");
    assert.equal(validation.claims.tenant_id, undefined);
    assert.equal(validation.claims.app_id, undefined);
    assert.equal(validation.claims.session_id, undefined);
    assert.equal(validation.claims.role_code, undefined);

    const validationRoleMismatch = await validateTokenForIntegration({
      req: createReq({
        token: accessToken.token,
        required_public_role_ids: ["nexera_role_deadbeefdeadbeefdeadbeefdeadbeef"],
      }, "/tokens/validate"),
      apiKey,
    });
    assert.equal(validationRoleMismatch.active, false);
    assert.equal(validationRoleMismatch.reason, "role_not_allowed");

    const introspection = await introspectToken({
      req: createReq({ token: accessToken.token }, "/oauth2/introspect"),
      apiKey,
    });
    assert.equal(introspection.active, true);
    assert.equal(introspection.jti, accessToken.jti);
    assert.equal(introspection.tenant_id, undefined);
    assert.equal(introspection.app_id, undefined);
    assert.equal(introspection.public_role_id, "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(introspection.public_session_id, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");

    const wrongTenant = await validateTokenForIntegration({
      req: createReq({ token: accessToken.token }, "/tokens/validate"),
      apiKey: { ...apiKey, tenantId: 99 },
    });
    assert.equal(wrongTenant.active, false);
    assert.equal(wrongTenant.reason, "tenant_scope_mismatch");

    const deniedRole = await authorizeRequest({
      req: createReq({
        token: accessToken.token,
        required_public_role_ids: ["nexera_role_deadbeefdeadbeefdeadbeefdeadbeef"],
      }, "/authorize"),
      apiKey,
    });
    assert.equal(deniedRole.allowed, false);
    assert.equal(deniedRole.reason, "role_not_allowed");
  });
});

test("authorization-code exchange enforces PKCE and returns RS256 tokens plus rotated refresh token", async () => {
  const signingKey = createSigningKey();
  const verifier = "verifier-value-for-pkce";
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const application = createApplicationRow();
  const authorizationCode = {
    authorization_code_id: 100,
    client_id: application.client_id,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    tenant_user_id: 7,
    session_id: 55,
    public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    public_role_id: "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    status: "active",
    expires_at: new Date(Date.now() + 300_000),
    redirect_uri: "https://app.example.test/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    nonce: "nonce-value",
    scopes_json: JSON.stringify(["openid", "profile", "email"]),
    role_code: "1234",
    role_status: "active",
    user_status: "active",
    user_name: "Tenant User",
    user_email: "tenant@example.test",
    email_verified: 1,
    session_status: "active",
    session_expires_at: new Date(Date.now() + 3_600_000),
    client_type: "public",
  };

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM Applications a")) {
      return [[application]];
    }

    if (sql.includes("FROM AuthorizationCodes")) {
      return [[authorizationCode]];
    }

    if (sql.includes("UPDATE AuthorizationCodes")) {
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[signingKey]];
    }

    if (sql.includes("SELECT refresh_token_family")) {
      return [[{ refresh_token_family: "session:55" }]];
    }

    if (sql.includes("INSERT INTO RefreshTokens")) {
      return [{ affectedRows: 1, insertId: 20 }];
    }

    if (sql.includes("INSERT INTO IssuedTokens")) {
      return [{ affectedRows: 1, insertId: 21 }];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const success = await exchangeToken({
      body: {
        grant_type: "authorization_code",
        client_id: application.client_id,
        code: "raw-auth-code",
        redirect_uri: authorizationCode.redirect_uri,
        code_verifier: verifier,
      },
      ip: "127.0.0.1",
      get: () => "node-test",
    });

    assert.equal(success.status, 200);
    assert.equal(success.body.token_type, "Bearer");
    assert.ok(success.body.access_token);
    assert.ok(success.body.id_token);
    assert.match(success.body.refresh_token, /^rt_/);
    assert.equal(success.body.session_id, undefined);
    assert.equal(success.body.publicSessionId, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(success.body.public_session_id, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");

    const failure = await exchangeToken({
      body: {
        grant_type: "authorization_code",
        client_id: application.client_id,
        code: "raw-auth-code",
        redirect_uri: authorizationCode.redirect_uri,
        code_verifier: "wrong-verifier",
      },
      ip: "127.0.0.1",
      get: () => "node-test",
    });

    assert.equal(failure.status, 400);
    assert.equal(failure.body.error, "invalid_grant");
  });
});
