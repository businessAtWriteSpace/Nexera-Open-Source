const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const defaultTransporter = require("../nodemailer");
const { COOKIE_NAMES } = require("../config/constants");
const {
  me,
  developerLogin,
  signup,
  tenantLogin,
  tenantSignup,
  refresh,
  setPassword,
  requestChangeEmailForRole,
  deleteTenantAccountForUser,
} = require("../controllers/authController");
const {
  createLoginOtpToken,
  consumeLoginOtpToken,
  hashLoginOtpCode,
} = require("../services/loginOtpService");
const {
  upsertPendingTenantUserSignup,
} = require("../services/authService");
const {
  sendVerificationEmail,
} = require("../services/emailService");
const { resolveAudience } = require("../services/tokenService");
const { AUTH_USAGE_EVENT_TYPES } = require("../services/usageAggregationService");
const {
  createPasswordResetToken,
  consumePasswordResetToken,
  hashPasswordResetToken,
} = require("../services/passwordResetService");

const PUBLIC_CLIENT_ID_EXAMPLE = "nexera_client_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const PUBLIC_ROLE_ID_EXAMPLE = "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";

function createSigningKey() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  return {
    signing_key_id: 1,
    kid: "kid_public_auth",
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

function createApplicationRow(overrides = {}) {
  return {
    app_id: 42,
    tenant_id: 3,
    name: "Example App",
    client_id: PUBLIC_CLIENT_ID_EXAMPLE,
    client_type: "public",
    client_secret_hash: null,
    primary_base_url: "https://app.example.test",
    status: "active",
    setup_status: "active",
    service_status: "active",
    service_stop_reason: "none",
    auth_mode: "hybrid",
    issue_jwt_access_tokens: 1,
    issue_id_tokens: 0,
    access_token_ttl_seconds: 900,
    refresh_token_ttl_seconds: 2_592_000,
    ...overrides,
  };
}

function createRoleRow(overrides = {}) {
  return {
    tenant_role_id: 9,
    public_role_id: PUBLIC_ROLE_ID_EXAMPLE,
    tenant_id: 3,
    app_id: 42,
    role_code: "1234",
    role_name: "Customer",
    status: "active",
    permissions_json: null,
    require_signup_otp: 0,
    ...overrides,
  };
}

function createReq(body, cookies = {}) {
  return {
    body,
    cookies,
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
    cookies: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    cookie(name, value, options) {
      this.cookies.push({ name, value, options });
      return this;
    },
    clearCookie(name, options) {
      this.cookies.push({ name, value: null, options, cleared: true });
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

function createAuthFlowHandler({ application, role, tenantUser = null, signingKey, calls }) {
  return async (sql, params = []) => {
    calls.push({ sql, params });

    if (
      sql.includes("FROM Applications") &&
      (sql.includes("WHERE app_id = ?") || sql.includes("WHERE client_id = ?"))
    ) {
      return [[application]];
    }

    if (sql.includes("FROM TenantRoles") && (sql.includes("role_code") || sql.includes("public_role_id"))) {
      return [[role]];
    }

    if (sql.includes("FROM TenantUsers u") && sql.includes("u.email = ?")) {
      return tenantUser ? [[tenantUser]] : [[]];
    }

    if (sql.includes("INSERT INTO TenantUsers")) {
      return [{ affectedRows: 1, insertId: 7 }];
    }

    if (sql.includes("INSERT INTO Sessions")) {
      return [{ affectedRows: 1, insertId: 55 }];
    }

    if (sql.includes("SELECT refresh_token_family")) {
      return [[{ refresh_token_family: "session:55" }]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[signingKey]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  };
}

test("public tenant signup without OTP creates a tenant user session and returns tokens", async () => {
  const signingKey = createSigningKey();
  const application = createApplicationRow();
  const role = createRoleRow({ require_signup_otp: 0 });
  const calls = [];

  await withMockPool(createAuthFlowHandler({ application, role, signingKey, calls }), async () => {
    const req = createReq({
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "New.User@Example.test",
      password: "Password123",
      confirmPassword: "Password123",
      name: "New User",
      platform: "mobile",
    });
    const res = createRes();

    await tenantSignup(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.message, "Authentication successful.");
    assert.equal(res.body.user.email, "new.user@example.test");
    assert.match(res.body.user.public_user_id, /^nexera_user_[0-9a-f]{32}$/);
    assert.equal(res.body.user.publicUserId, res.body.user.public_user_id);
    assert.equal(res.body.user.id, undefined);
    assert.equal(res.body.user.role, "tenant_user");
    assert.equal(res.body.user.public_role_id, PUBLIC_ROLE_ID_EXAMPLE);
    assert.equal(res.body.user.publicRoleId, PUBLIC_ROLE_ID_EXAMPLE);
    assert.equal(res.body.user.tenantId, undefined);
    assert.equal(res.body.user.appId, undefined);
    assert.equal(res.body.user.tenantRoleId, undefined);
    assert.ok(res.body.accessToken);
    assert.match(res.body.refreshToken, /^rt_/);
    assert.equal(res.cookies.length, 3);
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO TenantUsers")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO Sessions")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO RefreshTokens")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO IssuedTokens")));
  });
});

test("developer console login issues a Nexera-scoped auth cookie, not an application-scoped cookie", async () => {
  const signingKey = createSigningKey();
  const passwordHash = await bcrypt.hash("Password123", 4);
  const application = createApplicationRow({
    client_id: "nexera_client_application_audience",
    require_email_verification: 0,
  });
  const calls = [];

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM Tenants u") && sql.includes("u.email = ?")) {
      return [[{
        tenant_id: 3,
        public_developer_id: "nexera_dev_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        name: "Dev User",
        email: "developer@example.test",
        password_hash: passwordHash,
        account_status: "active",
        locked_until: null,
      }]];
    }

    if (sql.includes("FROM Applications") && sql.includes("WHERE tenant_id = ?")) {
      return [[application]];
    }

    if (sql.includes("FROM UserIdentities") && sql.includes("provider = 'password'")) {
      return [[{ is_verified: 1 }]];
    }

    if (sql.includes("INSERT INTO Sessions")) {
      return [{ affectedRows: 1, insertId: 55 }];
    }

    if (sql.includes("SELECT refresh_token_family")) {
      return [[{ refresh_token_family: "session:55" }]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[signingKey]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const req = createReq({
      email: "developer@example.test",
      password: "Password123",
    });
    const res = createRes();

    await developerLogin(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.user.role, "developer");

    const accessCookie = res.cookies.find((cookie) => cookie.name === COOKIE_NAMES.access);
    assert.ok(accessCookie);

    const decoded = jwt.decode(accessCookie.value);
    assert.equal(decoded.aud, resolveAudience());
    assert.notEqual(decoded.aud, application.client_id);
    assert.equal(res.body.integration.audience, resolveAudience());
    assert.ok(calls.some((call) => call.sql.includes("WHERE tenant_id = ?")));
  });
});

test("public tenant signup rejects mismatched confirmation password before creating an account", async () => {
  const req = createReq({
    clientId: PUBLIC_CLIENT_ID_EXAMPLE,
    publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
    email: "New.User@Example.test",
    password: "Password123",
    confirmPassword: "Password124",
    name: "New User",
    platform: "mobile",
  });
  const res = createRes();

  await tenantSignup(req, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Passwords do not match.");
});

test("developer signup rejects mismatched confirmation password before creating an account", async () => {
  const req = createReq({
    name: "New Developer",
    email: "developer@example.test",
    password: "Password123",
    confirmPassword: "Password124",
    role: "developer",
    acceptedLegalTerms: true,
  });
  const res = createRes();

  await signup(req, res, (error) => {
    throw error;
  });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Passwords do not match.");
});

test("signup verification email can be sent as OTP-only without hosted Nexera links", async () => {
  const originalSendMail = defaultTransporter.sendMail;
  let sentMessage = null;

  defaultTransporter.sendMail = async (message) => {
    sentMessage = message;
    return { accepted: [message.to], rejected: [] };
  };

  try {
    const delivery = await sendVerificationEmail({
      appName: "Example App",
      developerName: "New User",
      toEmail: "new.user@example.test",
      verificationCode: "482910",
      includeVerificationLink: false,
    });

    assert.equal(delivery.verificationUrl, null);
    assert.match(sentMessage.text, /Your verification code is: 482910/);
    assert.doesNotMatch(sentMessage.text, /Open this link/);
    assert.doesNotMatch(sentMessage.html, /href=/i);
    assert.doesNotMatch(sentMessage.html, /tenant\/signup\/verify/i);
  } finally {
    defaultTransporter.sendMail = originalSendMail;
  }
});

test("pending tenant signup normalizes email and stores OTP challenge", async () => {
  const calls = [];

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM PendingTenantUserSignups")) {
      assert.equal(params[3], "new.user@example.test");
      return [[]];
    }

    if (sql.includes("INSERT INTO PendingTenantUserSignups")) {
      assert.equal(params[4], "new.user@example.test");
      return [{ affectedRows: 1, insertId: 20 }];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await upsertPendingTenantUserSignup({
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      name: "New User",
      email: " New.User@Example.test ",
      password: "Password123",
    });

    assert.equal(result.pendingTenantUserSignupId, 20);
    assert.equal(result.email, "new.user@example.test");
    assert.equal(result.name, "New User");
    assert.match(result.code, /^\d{6}$/);
    assert.ok(result.tokenHash);
    assert.ok(result.passwordHash);
    assert.notEqual(result.passwordHash, "Password123");
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO PendingTenantUserSignups")));
  });
});

test("public tenant password login creates a fresh session and resets failed attempts", async () => {
  const signingKey = createSigningKey();
  const application = createApplicationRow();
  const role = createRoleRow();
  const passwordHash = await bcrypt.hash("Password123", 4);
  const tenantUser = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Tenant User",
    email: "tenant@example.test",
    password_hash: passwordHash,
    account_status: "active",
    failed_login_attempts: 1,
    locked_until: null,
    email_verified: 1,
    role_code: "1234",
    role_name: "Customer",
    role_status: "active",
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    app_service_stop_reason: "none",
  };
  const calls = [];

  await withMockPool(createAuthFlowHandler({ application, role, tenantUser, signingKey, calls }), async () => {
    const req = createReq({
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "tenant@example.test",
      password: "Password123",
      platform: "mobile",
    });
    const res = createRes();

    await tenantLogin(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.message, "Authentication successful.");
    assert.equal(res.body.user.id, undefined);
    assert.equal(res.body.user.public_user_id, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(res.body.user.publicUserId, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(res.body.user.public_role_id, PUBLIC_ROLE_ID_EXAMPLE);
    assert.equal(res.body.user.publicRoleId, PUBLIC_ROLE_ID_EXAMPLE);
    assert.equal(res.body.user.tenantId, undefined);
    assert.equal(res.body.user.appId, undefined);
    assert.equal(res.body.user.tenantRoleId, undefined);
    assert.equal(res.body.session.sessionId, undefined);
    assert.equal(res.body.session.session_id, undefined);
    assert.match(res.body.session.publicSessionId, /^nexera_session_[0-9a-f]{32}$/);
    assert.ok(res.body.accessToken);
    assert.ok(calls.some((call) => call.sql.includes("failed_login_attempts = 0")));
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO AuditLogs") && call.params.includes("auth.login_succeeded")));
    const usageEvent = calls.find((call) => call.sql.includes("INSERT IGNORE INTO UsageEvents"));
    assert.ok(usageEvent);
    assert.ok(AUTH_USAGE_EVENT_TYPES.has(usageEvent.params[4]), `Unrecognized MAU event: ${usageEvent.params[4]}`);
  });
});

test("refreshing a test session keeps its usage outside billable MAUs", async () => {
  const application = createApplicationRow();
  const role = createRoleRow();
  const signingKey = createSigningKey();
  const calls = [];
  const conn = createAuthFlowHandler({ application, role, signingKey, calls });
  const testExpiry = new Date(Date.now() + 3_600_000);

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM RefreshTokens rt") && sql.includes("WHERE rt.token_hash = ?")) {
      assert.match(sql, /s\.created_via_test_credentials/);
      assert.match(sql, /s\.test_data_expires_at/);
      return [[{
        session_id: 55,
        public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        user_role: "tenant_user",
        user_id: 7,
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        session_status: "active",
        session_expires_at: testExpiry,
        status: "active",
        created_via_test_credentials: 1,
        test_data_expires_at: testExpiry,
      }]];
    }
    return conn(sql, params);
  }, async () => {
    const req = createReq({}, { [COOKIE_NAMES.refresh]: "rt_test_session" });
    const res = createRes();
    await refresh(req, res, (error) => { throw error; });

    assert.equal(res.statusCode, 200, res.body?.error);
    const usageEvent = calls.find((call) => call.sql.includes("INSERT IGNORE INTO UsageEvents"));
    assert.ok(usageEvent);
    assert.equal(usageEvent.params[4], "auth.refresh_continued");
    assert.match(usageEvent.params[6], /:test$/);
    assert.deepEqual(usageEvent.params.slice(-2), [1, testExpiry]);
  });
});

test("refresh permits an overdue developer owner session and continues blocking suspended application sessions", async () => {
  const handler = createAuthFlowHandler({ signingKey: createSigningKey(), calls: [] });
  const owner = {
    session_id: 55,
    public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    public_user_id: "nexera_dev_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    status: "active",
    session_status: "active",
    session_expires_at: new Date(Date.now() + 3_600_000),
    user_role: "developer",
    user_id: 3,
    tenant_id: 3,
    tenant_status: "active",
    tenant_account_status: "active",
    tenant_service_status: "stopped",
    tenant_service_stop_reason: "billing",
    billing_status: "suspended",
    billing_service_stop_reason: "overdue_invoice",
    app_id: null,
    tenant_role_id: null,
  };
  let stored = owner;

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM RefreshTokens rt") && sql.includes("WHERE rt.token_hash = ?")) {
      return [[stored]];
    }
    return handler(sql, params);
  }, async () => {
    for (const [overrides, expectedStatus] of [
      [{}, 200],
      [{ tenant_account_status: "suspended" }, 403],
      [{ session_status: "revoked" }, 401],
      [{ user_role: "tenant_user", user_id: 7, app_id: 42, tenant_role_id: 9 }, 402],
    ]) {
      const req = createReq({}, { [COOKIE_NAMES.refresh]: "rt_test_recovery" });
      const res = createRes();
      stored = { ...owner, ...overrides };
      await refresh(req, res, (error) => { throw error; });
      assert.equal(res.statusCode, expectedStatus, res.body?.error);
      if (expectedStatus === 200) {
        const accessCookie = res.cookies.find((cookie) => cookie.name === COOKIE_NAMES.access);
        assert.ok(accessCookie);
        assert.equal(jwt.decode(accessCookie.value).aud, resolveAudience());
      }
    }
  });
});

test("public tenant password login blocks social-only accounts without a password", async () => {
  const application = createApplicationRow();
  const role = createRoleRow();
  const tenantUser = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Tenant User",
    email: "tenant@example.test",
    password_hash: null,
    account_status: "active",
    failed_login_attempts: 0,
    locked_until: null,
    email_verified: 1,
    role_code: "1234",
    role_name: "Customer",
    role_status: "active",
    app_status: "active",
    app_setup_status: "active",
    app_service_status: "active",
    app_service_stop_reason: "none",
  };
  const calls = [];

  await withMockPool(createAuthFlowHandler({ application, role, tenantUser, signingKey: createSigningKey(), calls }), async () => {
    const req = createReq({
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "tenant@example.test",
      password: "Password123",
      platform: "web",
    });
    const res = createRes();

    await tenantLogin(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.reason_code, "password_not_set");
    assert.match(res.body.error, /Use the linked provider or set a password first/i);
    assert.ok(calls.some((call) => call.sql.includes("INSERT INTO AuditLogs") && call.params.includes("auth.login_blocked")));
  });
});

test("signed-in social-only users can set their first password", async () => {
  const calls = [];
  const passwordlessUser = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Tenant User",
    email: "tenant@example.test",
    password_hash: null,
    account_status: "active",
    role_code: "1234",
    role_name: "Customer",
    role_status: "active",
  };

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM TenantUsers u") && sql.includes("WHERE u.tenant_user_id = ?")) {
      return [[passwordlessUser]];
    }

    if (sql.includes("UPDATE TenantUsers") && sql.includes("SET password_hash = ?")) {
      assert.equal(typeof params[0], "string");
      assert.ok(params[0].length > 20);
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("FROM Sessions")) {
      return [[]];
    }

    if (sql.includes("FROM RefreshTokens")) {
      return [[]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const req = createReq({
      newPassword: "Password123",
      confirmPassword: "Password123",
    });
    req.auth = {
      role: "tenant_user",
      userId: 7,
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      sessionId: 55,
    };
    const res = createRes();

    await setPassword(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 200);
    assert.match(res.body.message, /Password set successfully/i);
    assert.ok(calls.some((call) => call.sql.includes("UPDATE TenantUsers") && call.sql.includes("SET password_hash = ?")));
  });
});

test("signed-in social-only users can request an email change without current password", async () => {
  const calls = [];
  const passwordlessUser = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Tenant User",
    email: "tenant@example.test",
    password_hash: null,
    account_status: "active",
    role_code: "1234",
    role_name: "Customer",
    role_status: "active",
  };
  const originalSendMail = defaultTransporter.sendMail;
  defaultTransporter.sendMail = async (message) => {
    calls.push({ sql: "sendMail", params: [message.to] });
    return { accepted: [message.to] };
  };

  try {
    await withMockPool(async (sql, params = []) => {
      calls.push({ sql, params });

      if (sql.includes("FROM TenantUsers u") && sql.includes("WHERE u.tenant_user_id = ?")) {
        return [[passwordlessUser]];
      }

      if (sql.includes("FROM TenantRoles") && sql.includes("WHERE tenant_role_id = ?")) {
        return [[createRoleRow({ require_signup_otp: 0 })]];
      }

      if (sql.includes("FROM TenantUsers u") && sql.includes("u.email = ?")) {
        return [[]];
      }

      if (sql.includes("FROM Applications") && sql.includes("WHERE app_id = ?")) {
        return [[createApplicationRow({ primary_base_url: "https://app.example.test" })]];
      }

      if (sql.includes("UPDATE PendingEmailChanges")) {
        return [{ affectedRows: 1 }];
      }

      if (sql.includes("INSERT INTO PendingEmailChanges")) {
        return [{ affectedRows: 1, insertId: 1 }];
      }

      if (sql.includes("FROM TenantEmailConfigs")) {
        return [[]];
      }

      if (sql.includes("INSERT INTO AuditLogs")) {
        return [{ affectedRows: 1, insertId: 1 }];
      }

      throw new Error(`Unexpected SQL in social email change test: ${sql}`);
    }, async () => {
      const req = createReq({
        newEmail: "tenant.new@example.test",
      });
      req.auth = {
        role: "tenant_user",
        userId: 7,
        tenantId: 3,
        appId: 42,
        tenantRoleId: 9,
        sessionId: 55,
      };
      const res = createRes();

      await requestChangeEmailForRole(req, res, (error) => {
        throw error;
      }, "tenant_user");

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.emailChangeRequired, true);
      assert.equal(res.body.emailSent, true);
      assert.ok(calls.some((call) => call.sql.includes("INSERT INTO PendingEmailChanges")));
      assert.ok(calls.some((call) => call.sql === "sendMail" && call.params[0] === "tenant.new@example.test"));
    });
  } finally {
    defaultTransporter.sendMail = originalSendMail;
  }
});

test("signed-in social-only tenant users can delete their own account", async () => {
  const connectionCalls = [];
  const profile = {
    tenant_user_id: 7,
    public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    name: "Tenant User",
    email: "tenant@example.test",
    password_hash: null,
    account_status: "active",
    role_code: "1234",
    role_name: "Customer",
    role_status: "active",
  };

  const connection = {
    async beginTransaction() {
      connectionCalls.push({ kind: "begin" });
    },
    async execute(sql, params = []) {
      connectionCalls.push({ kind: "execute", sql, params });

      if (sql.includes("FROM TenantUsers") && sql.includes("FOR UPDATE")) {
        return [[{
          tenant_user_id: 7,
          tenant_id: 3,
          app_id: 42,
          tenant_role_id: 9,
          name: "Tenant User",
          email: "tenant@example.test",
        }]];
      }

      return [{ affectedRows: 1 }];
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
      async execute(sql) {
        if (sql.includes("FROM TenantUsers u") && sql.includes("WHERE u.tenant_user_id = ?")) {
          return [[profile]];
        }

        throw new Error(`Unexpected pool SQL in tenant-user delete test: ${sql}`);
      },
      async getConnection() {
        return connection;
      },
    },
    async () => {
      const req = createReq({});
      req.auth = {
        role: "tenant_user",
        userId: 7,
        tenantId: 3,
        appId: 42,
        tenantRoleId: 9,
        sessionId: 55,
      };
      const res = createRes();

      await deleteTenantAccountForUser(req, res, (error) => {
        throw error;
      });

      assert.equal(res.statusCode, 200);
      assert.match(res.body.message, /Account deleted successfully/i);
      assert.ok(connectionCalls.some((call) => call.sql?.includes("DELETE FROM UserIdentities")));
      assert.ok(connectionCalls.some((call) => call.sql?.includes("DELETE FROM TenantUsers")));
      assert.ok(res.cookies.some((cookie) => cookie.cleared));
    }
  );
});

test("public current user response omits internal scope identifiers", async () => {
  await withMockPool(async (sql) => {
    if (sql.includes("FROM TenantUsers u") && sql.includes("WHERE u.tenant_user_id = ?")) {
      return [[{
        tenant_user_id: 7,
        public_user_id: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        name: "Role User",
        email: "user@example.test",
        account_status: "active",
        role_code: "1234",
        role_name: "Customer",
      }]];
    }

    return [[]];
  }, async () => {
    const req = createReq({});
    req.auth = {
      role: "tenant_user",
      userId: 7,
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      sessionId: 55,
    };
    const res = createRes();

    await me(req, res, (error) => {
      throw error;
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.user.id, undefined);
    assert.equal(res.body.user.public_user_id, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(res.body.user.publicUserId, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(res.body.user.tenantId, undefined);
    assert.equal(res.body.user.appId, undefined);
    assert.equal(res.body.user.tenantRoleId, undefined);
    assert.equal(res.body.user.sessionId, undefined);
    assert.equal(res.body.user.roleCode, undefined);
  });
});

test("login OTP service stores only a hash and consumes the matching code", async () => {
  const calls = [];
  let tokenRow = null;

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("INSERT INTO LoginOtpTokens")) {
      tokenRow = {
        login_otp_token_id: 11,
        tenant_id: params[0],
        app_id: params[1],
        user_role: params[2],
        user_id: params[3],
        email: params[4],
        token_hash: params[5],
        token_family: params[6],
        status: "active",
        expires_at: params[7],
        attempt_count: 0,
        max_attempts: params[8],
      };
      return [{ affectedRows: 1, insertId: 11 }];
    }

    if (sql.includes("FROM LoginOtpTokens")) {
      return [[tokenRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const created = await createLoginOtpToken({
      tenantId: 3,
      appId: 42,
      role: "tenant_user",
      userId: 7,
      email: "tenant@example.test",
    });

    assert.notEqual(tokenRow.token_hash, created.code);
    assert.equal(tokenRow.token_hash, hashLoginOtpCode(created.code));

    const wrongCode = await consumeLoginOtpToken({
      role: "tenant_user",
      userId: 7,
      email: "tenant@example.test",
      code: "000000",
    });
    assert.equal(wrongCode, null);
    assert.ok(calls.some((call) => call.sql.includes("attempt_count = ?")));

    const consumed = await consumeLoginOtpToken({
      role: "tenant_user",
      userId: 7,
      email: "tenant@example.test",
      code: created.code,
    });
    assert.equal(consumed.login_otp_token_id, 11);
    assert.ok(calls.some((call) => call.sql.includes("SET status = 'used'")));
  });
});

test("password reset service stores only a hash and consumes active reset tokens once", async () => {
  let tokenRow = null;

  await withMockPool(async (sql, params = []) => {
    if (sql.includes("INSERT INTO PasswordResetTokens")) {
      tokenRow = {
        reset_token_id: 21,
        tenant_id: params[0],
        app_id: params[1],
        user_role: params[2],
        user_id: params[3],
        token_hash: params[4],
        token_family: params[5],
        status: "active",
        expires_at: params[6],
      };
      return [{ affectedRows: 1, insertId: 21 }];
    }

    if (sql.includes("FROM PasswordResetTokens")) {
      return [[tokenRow]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const created = await createPasswordResetToken({
      tenantId: 3,
      appId: 42,
      role: "tenant_user",
      userId: 7,
    });

    assert.notEqual(tokenRow.token_hash, created.resetToken);
    assert.equal(tokenRow.token_hash, hashPasswordResetToken(created.resetToken));

    const consumed = await consumePasswordResetToken(created.resetToken);
    assert.equal(consumed.reset_token_id, 21);

    tokenRow.status = "used";
    const reused = await consumePasswordResetToken(created.resetToken);
    assert.equal(reused, null);
  });
});
