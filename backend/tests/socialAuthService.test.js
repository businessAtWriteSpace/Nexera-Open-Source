const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const {
  DEFAULT_SCOPES,
  buildSocialAuthorizationUrl,
  buildSocialResultRedirect,
  createSocialStateToken,
  exchangeSocialAuthorizationCode,
  findSocialIdentityForTenantUser,
  isRedirectUriAllowed,
  linkSocialIdentityForTenantUser,
  normalizeRedirectUriCandidate,
  resolveSocialProviderConfig,
  resolveTenantUserForSocialIdentity,
  unlinkSocialIdentityForTenantUser,
  verifySocialStateToken,
} = require("../services/socialAuthService");
const { v1DeveloperAuthRouter, v1PlatformAdminAuthRouter, v1PublicAuthRouter } = require("../routes/authRoutes");

async function withEnv(overrides, fn) {
  const previous = {};

  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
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

async function withMockDatabase({ execute, getConnection }, fn) {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  pool.execute = execute;
  pool.getConnection = getConnection;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
}

test("social OAuth state tokens are signed, provider-scoped, and tamper-resistant", async () => {
  await withEnv({ SOCIAL_OAUTH_STATE_SECRET: "test-social-state-secret-with-enough-length" }, async () => {
    const state = createSocialStateToken({
      provider: "google",
      clientId: "nexera_client_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      roleIdentifier: "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      redirectUri: "https://app.example.test/auth/callback",
      clientState: "customer-state",
      platform: "web",
      appId: 42,
      tenantId: 3,
    });

    const verified = verifySocialStateToken(state.token, { provider: "google" });
    assert.equal(verified.provider, "google");
    assert.equal(verified.redirectUri, "https://app.example.test/auth/callback");
    assert.equal(verified.clientState, "customer-state");
    assert.ok(verified.nonce);

    assert.equal(verifySocialStateToken(state.token, { provider: "facebook" }), null);
    assert.equal(verifySocialStateToken(state.token, { provider: "apple" }), null);
    assert.equal(verifySocialStateToken(`${state.token.slice(0, -1)}x`, { provider: "google" }), null);
  });
});

test("social authorization URLs include provider client, callback, state, and fixed scopes", async () => {
  const state = "signed-state-token";
  const googleUrl = new URL(
    buildSocialAuthorizationUrl({
      provider: "google",
      config: {
        clientId: "google-client-id",
        scopes: ["drive"],
      },
      state,
      nonce: "nonce-value",
      callbackUrl: "https://example.com/public/api/v1/sessions/social/google/callback",
    })
  );

  assert.equal(googleUrl.origin, "https://accounts.google.com");
  assert.equal(googleUrl.searchParams.get("client_id"), "google-client-id");
  assert.equal(googleUrl.searchParams.get("state"), state);
  assert.equal(googleUrl.searchParams.get("nonce"), "nonce-value");
  assert.equal(googleUrl.searchParams.get("scope"), "openid email profile");

  const facebookUrl = new URL(
    buildSocialAuthorizationUrl({
      provider: "facebook",
      config: {
        clientId: "facebook-app-id",
        scopes: ["pages_read_engagement"],
      },
      state,
      callbackUrl: "https://example.com/public/api/v1/sessions/social/facebook/callback",
    })
  );

  assert.equal(facebookUrl.hostname, "www.facebook.com");
  assert.equal(facebookUrl.searchParams.get("client_id"), "facebook-app-id");
  assert.equal(facebookUrl.searchParams.get("scope"), "email,public_profile");
  assert.equal(facebookUrl.searchParams.get("state"), state);

  const appleUrl = new URL(
    buildSocialAuthorizationUrl({
      provider: "apple",
      config: {
        clientId: "com.example.app.web",
        scopes: ["email"],
      },
      state,
      nonce: "nonce-value",
      callbackUrl: "https://example.com/public/api/v1/sessions/social/apple/callback",
    })
  );

  assert.equal(appleUrl.origin, "https://appleid.apple.com");
  assert.equal(appleUrl.searchParams.get("client_id"), "com.example.app.web");
  assert.equal(appleUrl.searchParams.get("response_mode"), "query");
  assert.equal(appleUrl.searchParams.get("scope"), "name email");
  assert.equal(appleUrl.searchParams.get("state"), state);
});

test("social token exchange requires the client-domain provider callback URI", async () => {
  await assert.rejects(
    exchangeSocialAuthorizationCode({
      provider: "google",
      code: "provider-code",
      config: {
        clientId: "google-client-id",
        clientSecret: "google-client-secret",
      },
    }),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.body.reason_code, "redirect_uri_required");
      return true;
    }
  );
});

test("social OAuth credentials are isolated to application-owned provider rows", async () => {
  await withEnv(
    {
      GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
      GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
      FACEBOOK_OAUTH_CLIENT_ID: "facebook-app-id",
      FACEBOOK_OAUTH_CLIENT_SECRET: "facebook-app-secret",
    },
    async () => {
      const googleConfigWithoutAppRow = await resolveSocialProviderConfig({ provider: "google", appId: null });
      assert.equal(googleConfigWithoutAppRow, null);

      await withMockPool(async (sql, params) => {
        assert.ok(sql.includes("FROM ApplicationSocialProviders"));
        assert.deepEqual(params, [42, "google"]);
        return [[
          {
            application_social_provider_id: 7,
            provider: "google",
            client_id: "app-google-client-id",
            client_secret_encrypted: "app-google-client-secret",
            scopes_json: JSON.stringify(["drive"]),
            status: "active",
          },
        ]];
      }, async () => {
        const googleConfig = await resolveSocialProviderConfig({ provider: "google", appId: 42 });
        assert.equal(googleConfig.clientId, "app-google-client-id");
        assert.equal(googleConfig.clientSecret, "app-google-client-secret");
        assert.deepEqual(googleConfig.scopes, DEFAULT_SCOPES.google);
        assert.equal(googleConfig.source, "application");
      });
    }
  );
});

test("social redirect URIs are exact-match allowlisted application URLs", async () => {
  assert.equal(normalizeRedirectUriCandidate("javascript:alert(1)"), null);
  assert.equal(normalizeRedirectUriCandidate("https://user:pass@app.example.test/callback"), null);
  assert.equal(normalizeRedirectUriCandidate("https://app.example.test/callback#token"), null);

  await withMockPool(async (sql, params) => {
    assert.ok(sql.includes("FROM ApplicationRedirectUris"));
    assert.deepEqual(params, [42, "https://app.example.test/auth/callback"]);
    return [[{ redirect_uri_id: 9 }]];
  }, async () => {
    assert.equal(
      await isRedirectUriAllowed({
        appId: 42,
        redirectUri: "https://app.example.test/auth/callback",
      }),
      true
    );
  });
});

test("social result redirects preserve app state and success/error outcome", () => {
  const successUrl = new URL(
    buildSocialResultRedirect({
      redirectUri: "https://app.example.test/auth/callback?existing=1",
      provider: "google",
      status: "success",
      clientState: "customer-state",
      payload: {
        public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        auth_mode: "hybrid",
      },
    })
  );

  assert.equal(successUrl.searchParams.get("existing"), "1");
  assert.equal(successUrl.searchParams.get("social_login"), "success");
  assert.equal(successUrl.searchParams.get("provider"), "google");
  assert.equal(successUrl.searchParams.get("state"), "customer-state");
  assert.equal(successUrl.searchParams.get("auth_mode"), "hybrid");

  const errorUrl = new URL(
    buildSocialResultRedirect({
      redirectUri: "https://app.example.test/auth/callback",
      provider: "facebook",
      status: "error",
      error: "provider_email_required",
      errorDescription: "Meta/Facebook did not return an email address.",
    })
  );

  assert.equal(errorUrl.searchParams.get("social_login"), "error");
  assert.equal(errorUrl.searchParams.get("provider"), "facebook");
  assert.equal(errorUrl.searchParams.get("error"), "provider_email_required");
});

test("existing verified Google email requires manual linking instead of auto-linking", async () => {
  const poolCalls = [];
  const tenantUser = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Existing User",
    email: "existing@example.test",
    account_status: "active",
    email_verified: 1,
    role_status: "active",
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
  };

  await withMockPool(async (sql, params = []) => {
    poolCalls.push({ sql, params });
    if (sql.includes("FROM UserIdentities ui")) {
      assert.ok(sql.includes("ON u.tenant_user_id = ui.user_id"));
      assert.ok(sql.includes("ui.user_role = 'tenant_user'"));
      return [[]];
    }
    if (sql.includes("FROM TenantUsers u") && sql.includes("u.email = ?")) {
      return [[tenantUser]];
    }
    throw new Error(`Unexpected pool SQL in social identity link test: ${sql}`);
  }, async () => {
    const result = await resolveTenantUserForSocialIdentity({
      tenantId: 3,
      appId: 42,
      role: {
        tenant_role_id: 9,
        public_role_id: "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        role_code: "1234",
        role_name: "Customer",
        status: "active",
      },
      provider: "google",
      identity: {
        provider: "google",
        providerSubject: "google-subject-123",
        email: "existing@example.test",
        providerEmail: "existing@example.test",
        providerEmailVerified: true,
        name: "Existing User",
        metadata: { picture: "https://example.test/avatar.png" },
      },
      configSource: "env",
    });

    assert.ok(result.error);
    assert.equal(result.error.status, 409);
    assert.equal(result.error.body.reason_code, "social_account_link_required");
  });

  assert.ok(poolCalls.some((call) => call.sql.includes("FROM TenantUsers u")));
});

test("manual Google linking does not require provider email to match the profile email", async () => {
  const connectionCalls = [];
  const tenantUser = {
    tenant_user_id: 7,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    email: "profile@example.test",
    email_verified: 1,
  };

  const connection = {
    async beginTransaction() {
      connectionCalls.push({ kind: "begin" });
    },
    async execute(sql, params = []) {
      connectionCalls.push({ kind: "execute", sql, params });
      if (sql.includes("INSERT INTO UserIdentities")) {
        return [{ affectedRows: 1, insertId: 10 }];
      }
      if (sql.includes("UPDATE TenantUsers")) {
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection SQL in manual link test: ${sql}`);
    },
    async commit() {
      connectionCalls.push({ kind: "commit" });
    },
    async rollback() {
      connectionCalls.push({ kind: "rollback" });
    },
    release() {
      connectionCalls.push({ kind: "release" });
    },
  };

  await withMockDatabase(
    {
      async execute(sql, params = []) {
        if (sql.includes("FROM UserIdentities ui")) {
          return [[]];
        }
        if (sql.includes("FROM UserIdentities") && sql.includes("user_role = 'tenant_user'")) {
          return [[]];
        }
        throw new Error(`Unexpected pool SQL in manual link test: ${sql}`);
      },
      async getConnection() {
        return connection;
      },
    },
    async () => {
      const result = await linkSocialIdentityForTenantUser({
        tenantUser,
        provider: "google",
        identity: {
          provider: "google",
          providerSubject: "google-subject-123",
          email: "google-account@example.test",
          providerEmail: "google-account@example.test",
          providerEmailVerified: false,
          metadata: {},
        },
        configSource: "env",
      });

      assert.equal(result.linked, true);
      assert.equal(result.created, false);
    }
  );

  const insert = connectionCalls.find((call) => call.sql?.includes("INSERT INTO UserIdentities"));
  assert.ok(insert, "Expected a UserIdentities insert for the social link.");
  assert.deepEqual(insert.params.slice(0, 7), [
    3,
    7,
    "google",
    "google-subject-123",
    "google-subject-123",
    null,
    0,
  ]);
  assert.equal(typeof insert.params[7], "string");
  assert.equal(insert.params[8], 0);
});

test("manual Facebook linking accepts Meta email without a provider email_verified claim", async () => {
  const connectionCalls = [];
  const tenantUser = {
    tenant_user_id: 7,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    email: "existing@example.test",
    email_verified: 0,
  };

  const connection = {
    async beginTransaction() {
      connectionCalls.push({ kind: "begin" });
    },
    async execute(sql, params = []) {
      connectionCalls.push({ kind: "execute", sql, params });
      if (sql.includes("INSERT INTO UserIdentities")) {
        return [{ affectedRows: 1, insertId: 10 }];
      }
      if (sql.includes("UPDATE TenantUsers")) {
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection SQL in manual Facebook link test: ${sql}`);
    },
    async commit() {
      connectionCalls.push({ kind: "commit" });
    },
    async rollback() {
      connectionCalls.push({ kind: "rollback" });
    },
    release() {
      connectionCalls.push({ kind: "release" });
    },
  };

  await withMockDatabase(
    {
      async execute(sql, params = []) {
        if (sql.includes("FROM UserIdentities ui")) {
          return [[]];
        }
        if (sql.includes("FROM UserIdentities") && sql.includes("user_role = 'tenant_user'")) {
          return [[]];
        }
        throw new Error(`Unexpected pool SQL in manual Facebook link test: ${sql}`);
      },
      async getConnection() {
        return connection;
      },
    },
    async () => {
      const result = await linkSocialIdentityForTenantUser({
        tenantUser,
        provider: "facebook",
        identity: {
          provider: "facebook",
          providerSubject: "facebook-subject-456",
          email: "facebook-account@example.test",
          providerEmail: "facebook-account@example.test",
          providerEmailVerified: false,
          metadata: {},
        },
        configSource: "env",
      });

      assert.equal(result.linked, true);
      assert.equal(result.created, false);
    }
  );

  const insert = connectionCalls.find((call) => call.sql?.includes("INSERT INTO UserIdentities"));
  assert.ok(insert, "Expected a UserIdentities insert for the Facebook social link.");
  assert.deepEqual(insert.params.slice(0, 7), [
    3,
    7,
    "facebook",
    "facebook-subject-456",
    "facebook-subject-456",
    null,
    0,
  ]);
  assert.equal(insert.params[8], 1);
  assert.ok(connectionCalls.some((call) => call.sql?.includes("UPDATE TenantUsers")));
});

test("unlinking Google removes the linked identity rows for the tenant user", async () => {
  const connectionCalls = [];
  const connection = {
    async beginTransaction() {
      connectionCalls.push({ kind: "begin" });
    },
    async execute(sql, params = []) {
      connectionCalls.push({ kind: "execute", sql, params });
      if (sql.includes("SELECT identity_id")) {
        return [[{ identity_id: 12 }]];
      }
      if (sql.includes("DELETE FROM UserIdentities")) {
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("DELETE FROM SocialIdentityLinkingTransactions")) {
        return [{ affectedRows: 2 }];
      }
      throw new Error(`Unexpected connection SQL in unlink test: ${sql}`);
    },
    async commit() {
      connectionCalls.push({ kind: "commit" });
    },
    async rollback() {
      connectionCalls.push({ kind: "rollback" });
    },
    release() {
      connectionCalls.push({ kind: "release" });
    },
  };

  await withMockDatabase(
    {
      async execute() {
        throw new Error("Pool execute should not be called directly in unlink test.");
      },
      async getConnection() {
        return connection;
      },
    },
    async () => {
      const result = await unlinkSocialIdentityForTenantUser({
        userId: 7,
        provider: "google",
      });

      assert.equal(result.removed, true);
    }
  );

  assert.ok(connectionCalls.some((call) => call.sql?.includes("DELETE FROM UserIdentities")));
  assert.ok(connectionCalls.some((call) => call.sql?.includes("DELETE FROM SocialIdentityLinkingTransactions")));
});

test("existing provider subject resolves through UserIdentities back to TenantUsers", async () => {
  const calls = [];

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM UserIdentities ui")) {
      assert.ok(sql.includes("ON u.tenant_user_id = ui.user_id"));
      assert.ok(sql.includes("ui.user_role = 'tenant_user'"));
      return [[{
        identity_id: 11,
        provider: "google",
        provider_subject: "google-subject-123",
        provider_email: "existing@example.test",
        provider_email_verified: 1,
        tenant_user_id: 7,
        public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        name: "Existing User",
        email: "existing@example.test",
        account_status: "active",
        email_verified: 1,
        role_status: "active",
        app_status: "active",
        app_setup_status: "active",
        app_service_status: "active",
      }]];
    }

    if (sql.includes("UPDATE UserIdentities")) {
      assert.deepEqual(params.slice(-1), [11]);
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected SQL in social identity resolve test: ${sql}`);
  }, async () => {
    const result = await resolveTenantUserForSocialIdentity({
      tenantId: 3,
      appId: 42,
      role: { tenant_role_id: 9 },
      provider: "google",
      identity: {
        provider: "google",
        providerSubject: "google-subject-123",
        email: "existing@example.test",
        providerEmail: "existing@example.test",
        providerEmailVerified: true,
        metadata: {},
      },
      configSource: "env",
    });

    assert.equal(result.created, false);
    assert.equal(result.linked, true);
    assert.equal(result.tenantUser.tenant_user_id, 7);
  });

  assert.ok(calls.some((call) => call.sql.includes("UPDATE UserIdentities")));
});

test("public auth router mounts client-callback social completion and link-management routes", () => {
  const mountedPaths = v1PublicAuthRouter.stack
    .map((layer) => layer.route?.path)
    .filter(Boolean);

  assert.ok(mountedPaths.includes("/sessions/social/:provider/complete"));
  assert.ok(mountedPaths.includes("/users/me/social/:provider"));
  assert.ok(mountedPaths.includes("/users/me/social/:provider/complete"));
  assert.ok(mountedPaths.includes("/sessions/passkeys/login/options"));
  assert.ok(mountedPaths.includes("/sessions/passkeys/login/verify"));
  assert.ok(mountedPaths.includes("/users/me/passkeys"));
  assert.ok(mountedPaths.includes("/users/me/passkeys/register/options"));
  assert.ok(mountedPaths.includes("/users/me/passkeys/register/verify"));
  assert.ok(mountedPaths.includes("/users/me/passkeys/:publicPasskeyId"));
  assert.ok(mountedPaths.includes("/sessions/mfa/totp/verify"));
  assert.ok(mountedPaths.includes("/sessions/mfa/totp/enrollment/options"));
  assert.ok(mountedPaths.includes("/sessions/mfa/totp/enrollment/verify"));
  assert.ok(mountedPaths.includes("/users/me/mfa/totp"));
  assert.ok(mountedPaths.includes("/users/me/mfa/totp/enrollment/options"));
  assert.ok(mountedPaths.includes("/users/me/mfa/totp/enrollment/verify"));
  assert.ok(mountedPaths.includes("/users/me/mfa/totp/recovery-codes/rotate"));

  const internalRouters = [v1DeveloperAuthRouter, v1PlatformAdminAuthRouter];
  for (const router of internalRouters) {
    const internalPaths = router.stack
      .map((layer) => layer.route?.path)
      .filter(Boolean);
    assert.equal(internalPaths.some((routePath) => String(routePath).includes("passkey")), false);
    assert.equal(internalPaths.some((routePath) => String(routePath).includes("totp")), false);
    assert.equal(internalPaths.some((routePath) => String(routePath).includes("mfa")), false);
  }
});

test("strict Keynivo provider exchange verifies signed nonce, issuer, audience and expiry", async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "synthetic-key", alg: "RS256", use: "sig" };
  const clientId = "fixture-keynivo-oauth-id";
  const nonce = "fixture-keynivo-expected-nonce";
  const redirectUri = "https://keynivo-test.example.invalid/social/callback";
  const googleConfig = { clientId, clientSecret: "synthetic-provider-client-secret" };
  const appleKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  const appleConfig = { clientId, teamId: "TESTTEAM01", keyId: "TESTKEY001", privateKey: appleKey };
  let idToken;
  t.mock.method(globalThis, "fetch", async (endpoint, options) => {
    const url = new URL(endpoint);
    if (url.pathname.endsWith("/certs") || url.pathname.endsWith("/keys")) {
      return Response.json({ keys: [jwk] });
    }
    assert.ok(["https://oauth2.googleapis.com/token", "https://appleid.apple.com/auth/token"].includes(url.href));
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.get("redirect_uri"), redirectUri);
    if (url.hostname === "oauth2.googleapis.com") assert.equal(options.body.get("code_verifier"), "synthetic-provider-pkce");
    assert.equal(options.body.get("grant_type"), "authorization_code");
    return Response.json({ id_token: idToken, access_token: "unused-provider-access-token" });
  });
  const exchange = (provider, claims, config) => {
    idToken = jwt.sign(claims, privateKey, { algorithm: "RS256", keyid: jwk.kid });
    return exchangeSocialAuthorizationCode({
      provider, code: "synthetic-provider-code", config, nonce, redirectUri,
      codeVerifier: provider === "google" ? "synthetic-provider-pkce" : undefined,
      strictIdToken: true,
    });
  };
  const claims = {
    sub: "fixture-subject", aud: clientId, exp: Math.floor(Date.now() / 1000) + 120,
    nonce, email: "provider@example.invalid", email_verified: true,
  };
  const google = { ...claims, iss: "https://accounts.google.com" };
  const accepted = await exchange("google", google, googleConfig);
  assert.equal(accepted.providerEmail, "provider@example.invalid");
  assert.equal(accepted.providerEmailVerified, true);
  assert.equal(accepted.providerSubject, "fixture-subject");
  await assert.rejects(exchange("google", { ...google, nonce: "other" }, googleConfig), /nonce mismatch/);
  await assert.rejects(exchange("google", { ...google, aud: clientId + "-other" }, googleConfig), /audience invalid/);
  await assert.rejects(exchange("google", { ...google, aud: [clientId, "another"], azp: "another" }, googleConfig), /claims are invalid/);
  await assert.rejects(exchange("google", { ...google, exp: 1 }, googleConfig), /jwt expired/);

  const apple = { ...claims, iss: "https://appleid.apple.com" };
  assert.equal((await exchange("apple", apple, appleConfig)).providerSubject, "fixture-subject");
  const { nonce: _omitted, ...withoutNonce } = apple;
  await assert.rejects(exchange("apple", withoutNonce, appleConfig), /claims are invalid/);
  await assert.rejects(exchange("apple", { ...apple, iss: "https://other.example.invalid" }, appleConfig), /issuer invalid/);
});
