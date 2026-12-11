const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { IncomingMessage, ServerResponse } = require("node:http");
const { Socket } = require("node:net");
const test = require("node:test");
const express = require("express");
const { createKeynivoAccountRouter } = require("../modules/keynivo/accountRouter");
const { createTestConnectionRunner } = require("../modules/keynivo/accountRuntime");
const { createKeynivoAccountService, KeynivoAccountError } = require("../modules/keynivo/accountService");
const { createKeynivoSocialFlow } = require("../modules/keynivo/socialAccountFlow");

function request(router, path, {
  method = "GET", version, body, authorization, form = false,
  fullApp = false, origin,
} = {}) {
  const app = fullApp ? router : express();
  if (!fullApp) app.use("/account", router);
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
  const req = new IncomingMessage(socket);
  req.url = fullApp ? path : `/account${path}`;
  req.method = method;
  if (version !== undefined) {
    req.headers["x-keynivo-app-platform"] = "android";
    req.headers["x-keynivo-app-version"] = version;
  }
  if (origin) req.headers.origin = origin;
  if (authorization) req.headers.authorization = authorization;
  if (body) {
    const payload = form ? new URLSearchParams(body).toString() : JSON.stringify(body);
    req.headers["content-type"] = form ? "application/x-www-form-urlencoded" : "application/json";
    req.headers["content-length"] = String(Buffer.byteLength(payload));
    req.push(payload);
  }
  req.push(null);

  return new Promise((resolve, reject) => {
    const res = new ServerResponse(req);
    res.end = (chunk) => {
      res.emit("finish");
      const headers = res.getHeaders();
      const body = chunk ? chunk.toString() : null;
      resolve({ status: res.statusCode, body: body && headers["content-type"].includes("json") ? JSON.parse(body) : body, headers });
    };
    app.handle(req, res, (error) => reject(error || new Error(`Unhandled request: ${req.url}`)));
  });
}

function createAccountFixture(providers, exchange) {
  const database = "fixture_nexera_test";
  const state = {
    user: null, tokens: new Map(), nextTokenId: 0, now: Date.now(),
    sessions: new Map(), emails: [], beforeDelivery: null, flows: new Map(), identities: new Map(), deletionFence: false,
  };
  const rows = (record) => [record ? [{ ...record }] : []];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(statement, params = []) {
      const sql = statement.trim().replace(/\s+/g, " ");
      const [first, second, third, fourth, fifth, sixth] = params;
      assert.doesNotMatch(sql, /TenantUsers|NexeraSessions|TenantUserRoles/);
      if (sql === "SELECT DATABASE() AS databaseName") return rows({ databaseName: database });
      if (sql.endsWith("LIMIT 0")) return rows(null);
      if (sql.startsWith("DELETE FROM KeynivoDeletionFences")) return [{ affectedRows: 0 }];
      if (sql.includes("FROM KeynivoDeletionFences fence")) return rows(state.deletionFence ? { blocked: 1 } : null);
      if (sql.startsWith("DELETE FROM KeynivoSocialFlows")) {
        for (const [key, flow] of state.flows) {
          if (flow.expires_at <= Date.now()) state.flows.delete(key);
        }
      } else if (sql.startsWith("INSERT INTO KeynivoSocialFlows")) {
        assert.equal(first.length, 32);
        assert.equal(second.length, 32);
        state.flows.set(first.toString("hex"), {
          code_challenge: second, provider: third, intent: fourth, status: "pending",
          expires_at: Date.now() + fifth * 60 * 1000,
        });
      } else if (sql.startsWith("UPDATE KeynivoSocialFlows SET status = 'processing'")) {
        const flow = state.flows.get(first.toString("hex"));
        if (!flow || flow.provider !== second || flow.status !== "pending" || flow.expires_at <= Date.now()) {
          return [{ affectedRows: 0 }];
        }
        flow.status = "processing";
      } else if (sql.startsWith("UPDATE KeynivoSocialFlows SET status = ?")) {
        const flow = state.flows.get(fifth.toString("hex"));
        assert.equal(flow.provider, sixth);
        assert.equal(flow.status, "processing");
        Object.assign(flow, { status: first, provider_subject: second, provider_email: third, display_name: fourth });
      } else if (sql.startsWith("SELECT code_challenge, intent")) {
        assert.match(sql, /FOR UPDATE$/);
        const flow = state.flows.get(first.toString("hex"));
        return rows(flow?.provider === second && flow.expires_at > Date.now() ? flow : null);
      } else if (sql.startsWith("UPDATE KeynivoSocialFlows") && sql.includes("status = 'consumed'")) {
        Object.assign(state.flows.get(first.toString("hex")), {
          status: "consumed", provider_subject: null, provider_email: null, display_name: null,
        });
      } else if (sql.includes("FROM KeynivoSocialIdentities linked JOIN KeynivoUsers")) {
        return rows(state.identities.has(first + ":" + second) ? state.user : null);
      } else if (sql.startsWith("INSERT INTO KeynivoSocialIdentities")) {
        assert.equal(first, state.user.id);
        state.identities.set(second + ":" + third, first);
        state.user["has_" + second] = "1";
      } else if (sql.startsWith("INSERT INTO KeynivoUsers")) {
        if (sql.includes("email_verified_at")) {
          assert.equal(state.user, null);
          state.user = {
            id: "1", public_user_id: first, email: second, display_name: third, email_verified_at: true,
            has_google: "0", has_apple: "0",
          };
          return [{ insertId: "1" }];
        }
        state.user ||= {
          id: "1", public_user_id: first, email: second, display_name: third, password_hash: fourth,
          has_google: "0", has_apple: "0",
        };
      } else if (sql.startsWith("SELECT id, email_verified_at, password_hash FROM KeynivoUsers") || sql.startsWith("SELECT id FROM KeynivoUsers") ||
          sql.includes("FROM KeynivoUsers u WHERE u.email = ?")) {
        return rows(state.user?.email === first ? state.user : null);
      } else if (sql.includes("FROM KeynivoUsers u WHERE u.id = ? FOR UPDATE")) {
        return rows(state.user?.id === first ? state.user : null);
      } else if (sql.includes("token_hash IN (?, ?)")) {
        return rows([...state.tokens.values()].find((token) => token.user_id === first && token.expires_at > state.now &&
          !token.consumed_at && (token.token_hash.equals(second) || token.token_hash.equals(third))));
      } else if (sql.includes("created_at > TIMESTAMPADD")) {
        return rows([...state.tokens.values()].find((token) => token.user_id === first &&
          !token.consumed_at && token.created_at > state.now + second * 1_000));
      } else if (sql.startsWith("UPDATE KeynivoUsers SET display_name")) {
        state.user.display_name = first;
        state.user.password_hash = second;
      } else if (sql.startsWith("DELETE FROM KeynivoVerificationTokens")) {
        for (const [id, token] of state.tokens) {
          const matches = sql.includes("WHERE id = ?")
            ? id === first && token.token_hash.equals(second) && !token.consumed_at
            : token.user_id === first && (sql.includes("id <> ?") ? id !== second : token.expires_at <= state.now);
          if (matches) state.tokens.delete(id);
        }
      } else if (sql.startsWith("INSERT INTO KeynivoVerificationTokens")) {
        assert.ok(Buffer.isBuffer(second));
        const id = String(++state.nextTokenId);
        state.tokens.set(id, { id, user_id: first, token_hash: second, failed_attempts: 0,
          created_at: state.now, expires_at: state.now + third * 60_000 });
        return [{ insertId: id }];
      } else if (sql.startsWith("SELECT id, token_hash FROM KeynivoVerificationTokens")) {
        return rows([...state.tokens.values()].findLast((token) => token.user_id === first &&
          !token.consumed_at && token.expires_at > state.now));
      } else if (sql.startsWith("UPDATE KeynivoVerificationTokens SET token_hash")) {
        Object.assign(state.tokens.get(third), { token_hash: first, expires_at: state.now + second * 60_000 });
      } else if (sql.startsWith("SELECT id, failed_attempts FROM KeynivoVerificationTokens")) {
        return rows([...state.tokens.values()].find((token) => token.user_id === first &&
          token.token_hash.equals(second) && !token.consumed_at && token.expires_at > state.now));
      } else if (sql.startsWith("UPDATE KeynivoVerificationTokens SET failed_attempts")) {
        state.tokens.get(first).failed_attempts++;
      } else if (sql.startsWith("UPDATE KeynivoVerificationTokens SET consumed_at")) {
        state.tokens.get(first).consumed_at = true;
      } else if (sql.startsWith("UPDATE KeynivoUsers SET email_verified_at")) {
        state.user.email_verified_at = true;
      } else if (sql.startsWith("INSERT INTO KeynivoSessions")) {
        assert.ok(Buffer.isBuffer(second));
        state.sessions.set(second.toString("hex"), { user_id: first, expires_at: third, revoked_at: null });
      } else if (sql.includes("FROM KeynivoSessions s JOIN KeynivoUsers")) {
        const session = state.sessions.get(first.toString("hex"));
        return rows(session?.user_id === state.user.id && !session.revoked_at ? state.user : null);
      } else if (sql.startsWith("UPDATE KeynivoSessions SET revoked_at")) {
        const session = state.sessions.get(first.toString("hex"));
        if (session) session.revoked_at = true;
      } else {
        assert.fail(`Unexpected account SQL: ${sql}`);
      }
      return [{ affectedRows: 1 }];
    },
  };
  const withConnection = createTestConnectionRunner({ getConnection: async () => connection }, database);
  const secret = "unit test only verification secret value";
  const service = createKeynivoAccountService({
    withConnection,
    sendVerification: async (email, code, lifetimeMinutes) => {
      await state.beforeDelivery?.();
      state.emails.push({ email, code, lifetimeMinutes });
    },
    secret,
  });
  if (providers) {
    service.social = createKeynivoSocialFlow({
      withConnection, secret, providers, completeSocialFlow: service.completeSocialFlow, exchange,
    });
  }
  return { state, service };
}

test("account discovery disables email and social sign-in by default", async () => {
  const router = createKeynivoAccountRouter({});
  const capabilities = await request(router, "/capabilities");
  assert.equal(capabilities.status, 200);
  assert.deepEqual(capabilities.body, { available: false, methods: { emailPassword: false, google: false, apple: false } });
  assert.equal(capabilities.headers["cache-control"], "no-store");
  const login = await request(router, "/login", { method: "POST", body: {} });
  assert.equal(login.status, 503);
  assert.equal(login.body.error, "keynivo_accounts_unavailable");
});

test("cloud vault reorder discovery requires both an available cloud database and a reorder handler", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { service } = createAccountFixture();
  let cloudDatabaseAvailable = true;
  service.cloud = {
    async checkAvailability() {
      if (!cloudDatabaseAvailable) throw new Error("Cloud database unavailable.");
    },
  };
  const router = createKeynivoAccountRouter({}, service);

  const legacy = await request(router, "/capabilities");
  assert.equal(legacy.body.cloudBackup, true);
  assert.equal(Object.hasOwn(legacy.body, "cloudVaultReorder"), false);

  const reorder = t.mock.fn();
  service.cloud.reorder = reorder;
  const ready = await request(router, "/capabilities");
  assert.equal(ready.body.cloudBackup, true);
  assert.equal(ready.body.cloudVaultReorder, true);
  assert.equal(ready.headers["cache-control"], "no-store");

  cloudDatabaseAvailable = false;
  const unavailable = await request(router, "/capabilities");
  assert.equal(Object.hasOwn(unavailable.body, "cloudBackup"), false);
  assert.equal(Object.hasOwn(unavailable.body, "cloudVaultReorder"), false);
  assert.equal(reorder.mock.callCount(), 0);
});

test("deletion routes support both web and signed-in requests and do not cache responses", async () => {
  const { service } = createAccountFixture();
  const challenge = Buffer.alloc(32, 1).toString("base64url");
  const authorization = "Bearer example";
  const calls = [];
  service.deletion = {
    async checkAvailability() {},
    async start(input, header) { calls.push([input, header]); return { challenge }; },
    async confirm(input, header) { calls.push([input, header]); },
    async status(input, header) { calls.push([input, header]); return { deleted: true }; },
  };
  const router = createKeynivoAccountRouter({}, service);
  assert.equal((await request(router, "/capabilities")).body.accountDeletion, true);
  assert.equal((await request(router, "/capabilities")).body.deletionStatus, true);
  assert.equal((await request(router, "/capabilities")).body.directAccountDeletion, undefined);
  const web = { email: "fixture@example.com" };
  const start = await request(router, "/delete-account/start", { method: "POST", body: web });
  assert.equal(start.status, 202);
  assert.deepEqual(start.body, { challenge });
  assert.equal(start.headers["cache-control"], "no-store");
  const confirm = { challenge, code: "000123" };
  assert.equal((await request(router, "/delete-account/confirm", {
    method: "POST", authorization, body: confirm,
  })).status, 204);
  const status = await request(router, "/delete-account/status", {
    method: "POST", authorization, body: { challenge },
  });
  assert.equal(status.headers["cache-control"], "no-store");
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { deleted: true });
  assert.deepEqual(calls, [[web, undefined], [confirm, authorization], [{ challenge }, authorization]]);
  const unavailable = await request(createKeynivoAccountRouter({}, null), "/delete-account/start", { method: "POST", body: web });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error, "deletion_unavailable");
});

test("direct deletion and its receipt are advertised independently of web OTP", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { service } = createAccountFixture();
  const challenge = Buffer.alloc(32, 3).toString("base64url");
  const authorization = `Bearer ${Buffer.alloc(32, 2).toString("base64url")}`;
  const body = { userId: `keynivo_user_${"a".repeat(32)}`, challenge, confirmed: true };
  let infrastructureReady = true;
  const directCalls = [];
  service.deletion = {
    async checkDirectAvailability() { if (!infrastructureReady) throw new Error("Missing receipt schema."); },
    async direct(input, header) { directCalls.push([input, header]); },
    async status(input, header) {
      assert.deepEqual(input, { challenge });
      assert.equal(header, authorization);
      return { deleted: true };
    },
  };
  const router = createKeynivoAccountRouter({}, service);
  const options = { method: "POST", authorization };
  let capabilities = (await request(router, "/capabilities")).body;
  assert.equal(capabilities.directAccountDeletion, true);
  assert.equal(capabilities.deletionStatus, true);
  assert.equal(capabilities.accountDeletion, undefined);
  const direct = await request(router, "/delete-account/direct", { ...options, body });
  assert.equal(direct.status, 204);
  assert.equal(direct.headers["cache-control"], "no-store");
  assert.deepEqual(directCalls, [[body, authorization]]);
  assert.deepEqual((await request(router, "/delete-account/status", { ...options, body: { challenge } })).body, { deleted: true });
  assert.equal((await request(router, "/delete-account/start", { ...options, body: {} })).status, 503);
  assert.equal((await request(router, "/delete-account/confirm", { ...options, body: {} })).status, 503);

  infrastructureReady = false;
  capabilities = (await request(router, "/capabilities")).body;
  assert.equal(capabilities.directAccountDeletion, undefined);
  assert.equal(capabilities.deletionStatus, undefined);
});

test("credential management capability and routes are scoped to their account operations", async () => {
  const { service } = createAccountFixture();
  const router = createKeynivoAccountRouter({}, service);
  assert.equal((await request(router, "/capabilities")).body.credentialManagement, undefined);
  assert.equal((await request(router, "/password/change", { method: "POST", body: {} })).status, 503);
  const calls = [];
  const challenge = Buffer.alloc(32, 4).toString("base64url");
  const result = { challenge };
  const currentPassword = "fixture-current-password";
  const newPassword = "fixture-new-password";
  const user = { id: `keynivo_user_${"a".repeat(32)}` };
  const authorization = "Bearer fixture";
  const operations = [
    ["/email-change/start", "startEmailChange", { email: "new@example.invalid", currentPassword }, authorization, 202, result],
    ["/email-change/confirm", "confirmEmailChange", { challenge, code: "123456" }, authorization, 200, { user }],
    ["/password/change", "changePassword", { currentPassword, newPassword }, authorization, 204, null],
    ["/password-reset/start", "startPasswordReset", { email: "existing@example.invalid", requestNonce: challenge }, undefined, 202, result],
    ["/password-reset/confirm", "confirmPasswordReset", { challenge, code: "123456", newPassword }, undefined, 204, null],
  ];
  service.credentials = {
    async checkAvailability() {},
    ...Object.fromEntries(operations.map(([, operation, , , , response]) => [operation, async (input, header) => {
      calls.push([operation, input, header]);
      return response;
    }])),
  };
  assert.equal((await request(router, "/capabilities")).body.credentialManagement, true);
  for (const [path, , body, bearer, status, response] of operations) {
    const reply = await request(router, path, { method: "POST", body, authorization: bearer });
    assert.equal(reply.status, status);
    assert.deepEqual(reply.body, response);
    assert.equal(reply.headers["cache-control"], "no-store");
  }
  assert.deepEqual(calls, operations.map(([, operation, input, bearer]) => [operation, input, bearer]));
});

test("disabling email and password leaves the configured social signup route available", async () => {
  const { service, state } = createAccountFixture({ google: {
    clientId: "fixture-google-client",
    callbackUrl: "https://auth.example.com/public/api/v1/keynivo/account/social/google/callback",
  } });
  service.emailPasswordAvailable = false;
  const router = createKeynivoAccountRouter({}, service);
  assert.deepEqual((await request(router, "/capabilities")).body, {
    available: true, methods: { emailPassword: false, google: true, apple: false },
  });
  for (const path of ["/signup", "/verify-email", "/login"]) {
    const response = await request(router, path, { method: "POST", body: {} });
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "keynivo_accounts_unavailable");
  }
  assert.equal(state.user, null);

  const social = await request(router, "/social/google/start", {
    method: "POST", body: { mode: "signup", codeChallenge: "f".repeat(64) },
  });
  assert.equal(social.status, 200);
  assert.equal(new URL(social.body.authorizationUrl).origin, "https://accounts.google.com");
  assert.equal(state.flows.size, 1);
});

test("a schema mismatch releases the connection without touching account data", async () => {
  const statements = [];
  let released = false;
  const pool = {
    async getConnection() {
      return {
        async execute(statement) {
          statements.push(statement);
          return [[{ databaseName: "fixture_nexera_prod" }]];
        },
        release() { released = true; },
      };
    },
  };
  const run = createTestConnectionRunner(pool, "fixture_nexera_test");
  await assert.rejects(run((connection) => connection.execute("UPDATE KeynivoUsers")), /does not match DB_TEST_NAME/);
  assert.deepEqual(statements, ["SELECT DATABASE() AS databaseName"]);
  assert.equal(released, true);
});

test("a deletion fence rejects provider callbacks and previously ready signups", async () => {
  const origin = "https://keynivo-test.example.invalid";
  const providers = { google: { clientId: "fixture-google-client", callbackUrl: `${origin}/callback` } };
  const { state, service } = createAccountFixture(providers, async () => ({
    provider: "google", providerSubject: "verified-google-subject", providerEmail: "signed@example.invalid",
    providerEmailVerified: true, name: "Fixture Account",
  }));
  const verifier = Buffer.alloc(32, 7).toString("base64url");
  const mode = { mode: "signup", codeChallenge: createHash("sha256").update(verifier).digest("hex") };
  const first = await service.social.start("google", mode);
  const second = await service.social.start("google", mode);
  assert.equal(await service.social.callback("google", { state: first.flowId, code: "provider-code" }), true);
  state.deletionFence = true;
  assert.equal(await service.social.callback("google", { state: second.flowId, code: "provider-code" }), false);
  assert.equal(state.flows.get(createHash("sha256").update(second.flowId).digest("hex")).provider_email, null);
  await assert.rejects(service.social.complete("google", { flowId: first.flowId, verifier }), { code: "social_flow_invalid" });
  assert.equal(state.user, null);
  assert.equal(state.sessions.size, 0);
});

test("Keynivo verifies the exact signup challenge and issues private sessions with or without legacy version headers", async () => {
  const { state, service } = createAccountFixture();
  const router = createKeynivoAccountRouter({}, service);
  const credentials = { email: " Tester@example.com ", password: "a test-only passphrase" };
  const signupBody = { ...credentials, displayName: " Test Person " };

  const capabilities = await request(router, "/capabilities");
  assert.deepEqual(capabilities.body, { available: true, methods: { emailPassword: true, google: false, apple: false } });
  const signup = await request(router, "/signup", { method: "POST", version: "0.0.0", body: signupBody });
  assert.equal(signup.status, 202);
  assert.equal(signup.body.verificationRequired, true);
  assert.equal(signup.body.verificationChallenge.length, 43);
  assert.equal(state.emails[0].email, "tester@example.com");
  assert.match(state.emails[0].code, /^\d{6}$/);
  assert.equal(state.emails[0].lifetimeMinutes, 10);
  assert.match(state.user.password_hash, /^\$2b\$12\$/);

  const unverified = await request(router, "/login", { method: "POST", body: credentials });
  assert.equal(unverified.status, 403);
  assert.equal(unverified.body.error, "email_verification_required");

  const otherSignup = await request(router, "/signup", { method: "POST", body: { ...signupBody, password: "different test passphrase" } });
  assert.equal(otherSignup.status, 202);
  assert.equal(state.emails.length, 1);
  const verification = { email: credentials.email, code: state.emails[0].code, verificationChallenge: signup.body.verificationChallenge };
  const mismatched = await request(router, "/verify-email", {
    method: "POST", body: { ...verification, verificationChallenge: otherSignup.body.verificationChallenge },
  });
  assert.equal(mismatched.body.error, "invalid_verification_code");
  const [token] = state.tokens.values();
  assert.equal(token.failed_attempts, 0);
  const wrongCode = await request(router, "/verify-email", {
    method: "POST", body: { ...verification, code: verification.code === "000000" ? "000001" : "000000" },
  });
  assert.equal(wrongCode.body.error, "invalid_verification_code");
  assert.equal(token.failed_attempts, 1);

  const verified = await request(router, "/verify-email", { method: "POST", body: verification });
  assert.equal(verified.status, 200);
  assert.match(verified.body.user.id, /^keynivo_user_[a-f0-9]{32}$/);
  assert.deepEqual(verified.body.user, {
    id: state.user.public_user_id, email: "tester@example.com", displayName: "Test Person", emailVerified: true,
    signInMethods: { emailPassword: true, google: false, apple: false },
  });
  const sessionHash = createHash("sha256").update(verified.body.accessToken).digest("hex");
  assert.ok(state.sessions.has(sessionHash));
  assert.equal(state.sessions.has(verified.body.accessToken), false);
  assert.equal(state.sessions.get(sessionHash).expires_at.toISOString(), verified.body.expiresAt);
  const replay = await request(router, "/verify-email", { method: "POST", body: verification });
  assert.equal(replay.body.error, "invalid_verification_code");

  const login = await request(router, "/login", { method: "POST", body: credentials });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.user, verified.body.user);
  assert.notEqual(login.body.accessToken, verified.body.accessToken);
  const authorization = `Bearer ${login.body.accessToken}`;
  const account = await request(router, "/me", { authorization });
  assert.deepEqual(account.body, { user: verified.body.user });
  assert.equal((await request(router, "/logout", { method: "POST", authorization, version: "0.0.0" })).status, 204);
  assert.equal((await request(router, "/logout", { method: "POST", authorization })).status, 204);
  assert.equal((await request(router, "/me", { authorization })).body.error, "invalid_session");
  assert.equal((await request(router, "/me", { authorization: "Bearer tenant-session" })).body.error, "invalid_session");
});

const signupWithRetry = {
  email: "tester@example.invalid", password: "a test-only signup password", displayName: "Test Person",
  verificationChallenge: Buffer.alloc(32, 7).toString("base64url"),
};

test("an exact signup retry recovers its delivered challenge without sending another email", async () => {
  const { state, service } = createAccountFixture();
  const router = createKeynivoAccountRouter({}, service);
  const signup = (body) => request(router, "/signup", { method: "POST", body });
  const first = await signup(signupWithRetry);
  assert.equal(first.status, 202);
  assert.notEqual(first.body.verificationChallenge, signupWithRetry.verificationChallenge);
  const repeated = await signup({ ...signupWithRetry, email: " Tester@Example.invalid " });
  assert.deepEqual(repeated.body, first.body);

  const competed = await signup({ ...signupWithRetry, password: "a different signup password" });
  assert.equal(competed.status, 202);
  assert.notEqual(competed.body.verificationChallenge, first.body.verificationChallenge);
  assert.equal(state.emails.length, 1);
  const original = { email: signupWithRetry.email, code: state.emails[0].code, verificationChallenge: first.body.verificationChallenge };
  await assert.rejects(service.verifyEmail({ ...original, verificationChallenge: competed.body.verificationChallenge }),
    { code: "invalid_verification_code" });

  state.now += 10 * 60_000 + 1;
  const fresh = await signup(signupWithRetry);
  assert.equal(fresh.status, 202);
  assert.notEqual(fresh.body.verificationChallenge, original.verificationChallenge);
  assert.equal(state.emails.length, 2);
  await assert.rejects(service.verifyEmail(original), { code: "invalid_verification_code" });
  const verified = await service.verifyEmail({ email: signupWithRetry.email, code: state.emails[1].code,
    verificationChallenge: fresh.body.verificationChallenge });
  assert.equal(verified.user.email, signupWithRetry.email);
});

test("failed delivery of a replacement signup preserves the prior code and its password", async () => {
  const { state, service } = createAccountFixture();
  const first = await service.signup(signupWithRetry);
  const originalPasswordHash = state.user.password_hash;
  state.now += 60_001;
  state.beforeDelivery = async () => { throw new Error("Fixture SMTP temporarily unavailable"); };
  await assert.rejects(service.signup({ ...signupWithRetry, password: "a different signup password" }),
    { code: "verification_delivery_failed", status: 503 });
  assert.equal(state.tokens.size, 1);
  assert.equal(state.user.password_hash, originalPasswordHash);
  assert.equal(state.emails.length, 1);
  const verified = await service.verifyEmail({ email: signupWithRetry.email, code: state.emails[0].code,
    verificationChallenge: first.verificationChallenge });
  assert.equal(verified.user.emailVerified, true);
  await assert.rejects(service.login({ email: signupWithRetry.email, password: "a different signup password" }),
    { code: "invalid_credentials" });
  assert.equal((await service.login(signupWithRetry)).user.id, verified.user.id);
});

test("matching signup retries share one in-flight delivery", async () => {
  const { state, service } = createAccountFixture();
  const started = Promise.withResolvers();
  const delivery = Promise.withResolvers();
  state.beforeDelivery = () => {
    started.resolve();
    return delivery.promise;
  };
  const initial = service.signup(signupWithRetry);
  await started.promise;
  try {
    await assert.rejects(service.signup(signupWithRetry), { code: "rate_limited", status: 429 });
  } finally {
    delivery.resolve();
  }
  const result = await initial;
  assert.deepEqual(await service.signup(signupWithRetry), result);
  assert.equal(state.emails.length, 1);
});

test("Google and Apple browser callbacks complete once with app proof and never link by email alone", async () => {
  const origin = "https://keynivo-test.example.invalid";
  const providers = Object.fromEntries(["google", "apple"].map((provider) => [
    provider, { clientId: `keynivo-fixture-${provider}`, callbackUrl: `${origin}/public/api/v1/keynivo/account/social/${provider}/callback` },
  ]));
  const exchangeCalls = [];
  const { state, service } = createAccountFixture(providers, async (input) => {
    exchangeCalls.push(input);
    return {
      provider: input.provider,
      providerSubject: `verified-${input.provider}-subject`,
      providerEmail: "signed@example.invalid",
      providerEmailVerified: true,
      name: "Fixture Account",
    };
  });
  const router = createKeynivoAccountRouter({}, service);
  const verifier = Buffer.alloc(32, 42).toString("base64url");
  const codeChallenge = createHash("sha256").update(verifier).digest("hex");
  const start = async (provider, mode) => {
    const response = await request(router, `/social/${provider}/start`, { method: "POST", body: { mode, codeChallenge } });
    assert.equal(response.status, 200);
    return response.body;
  };
  const complete = (provider, flowId, proof = verifier) => request(router, `/social/${provider}/complete`, {
    method: "POST", body: { flowId, verifier: proof },
  });
  const googleCallback = (flowId) => request(router, `/social/google/callback?state=${flowId}&code=provider-code`);
  const assertCallbackPage = (response, message) => {
    assert.equal(response.status, 200);
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.match(response.headers["content-type"], /^text\/html/);
    assert.match(response.body, /<h1>KEYNIVO<\/h1>/);
    assert.match(response.body, /theme-color" content="#050709"/);
    assert.match(response.body, /<a href="org\.example\.keynivo:\/\/signin">Open Keynivo<\/a>/);
    assert.ok(response.body.includes(message));
    assert.doesNotMatch(response.body, /signed@example|provider-code|apple-code|verified-\w+-subject|access_denied/);
  };

  assert.deepEqual((await request(router, "/capabilities")).body.methods, { emailPassword: true, google: true, apple: true });
  const signup = await start("google", "signup");
  const authorize = new URL(signup.authorizationUrl);
  assert.equal(authorize.origin, "https://accounts.google.com");
  assert.equal(authorize.searchParams.get("state"), signup.flowId);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!signup.authorizationUrl.includes(verifier));
  assert.equal((await complete("google", signup.flowId)).status, 202);
  assert.equal((await complete("google", signup.flowId, Buffer.alloc(32, 7).toString("base64url"))).body.error, "social_flow_invalid");
  assert.equal((await complete("apple", signup.flowId)).body.error, "social_flow_invalid");

  const callback = await googleCallback(signup.flowId);
  assertCallbackPage(callback, "Return to Keynivo to continue.");
  assert.equal(state.sessions.size, 0);
  assert.equal(exchangeCalls[0].strictIdToken, true);
  assert.equal(authorize.searchParams.get("nonce"), exchangeCalls[0].nonce);
  assert.equal(authorize.searchParams.get("code_challenge"),
    createHash("sha256").update(exchangeCalls[0].codeVerifier).digest("base64url"));
  await googleCallback(signup.flowId);
  assert.equal(exchangeCalls.length, 1);

  const account = await complete("google", signup.flowId);
  assert.equal(account.status, 200);
  assert.equal(account.body.user.email, "signed@example.invalid");
  assert.deepEqual(account.body.user.signInMethods, { emailPassword: false, google: true, apple: false });
  assert.equal((await complete("google", signup.flowId)).body.error, "social_flow_invalid");
  assert.equal(state.sessions.size, 1);

  const login = await start("google", "login");
  assert.notEqual(new URL(login.authorizationUrl).searchParams.get("nonce"), exchangeCalls[0].nonce);
  await googleCallback(login.flowId);
  const loggedIn = await complete("google", login.flowId);
  assert.deepEqual(loggedIn.body.user, account.body.user);
  assert.notEqual(loggedIn.body.accessToken, account.body.accessToken);

  const apple = await start("apple", "signup");
  const appleAuthorize = new URL(apple.authorizationUrl);
  assert.equal(appleAuthorize.origin, "https://appleid.apple.com");
  assert.equal(appleAuthorize.searchParams.get("response_mode"), "form_post");
  const appleCallback = await request(router, "/social/apple/callback", {
    method: "POST", form: true, body: { state: apple.flowId, code: "apple-code" },
  });
  assertCallbackPage(appleCallback, "Return to Keynivo to continue.");
  assert.equal((await complete("apple", apple.flowId)).body.error, "social_email_in_use");
  assert.equal(state.identities.size, 1);

  const cancelled = await start("google", "login");
  const cancelledCallback = await request(router, `/social/google/callback?state=${cancelled.flowId}&error=access_denied`);
  assertCallbackPage(cancelledCallback, "Return to Keynivo to try again.");
  assert.equal((await complete("google", cancelled.flowId)).body.error, "social_authorization_failed");
  assert.equal((await complete("google", cancelled.flowId)).body.error, "social_flow_invalid");
  assert.equal(state.sessions.size, 2);
});

test("the full app only bypasses API CORS for Apple's Keynivo browser form callback", async (t) => {
  t.mock.method(console, "error", () => {});
  const before = process.env.KEYNIVO_TEST_ACCOUNTS_ENABLED;
  process.env.KEYNIVO_TEST_ACCOUNTS_ENABLED = "false";
  let app;
  try {
    app = require("../config/app");
  } finally {
    if (before === undefined) delete process.env.KEYNIVO_TEST_ACCOUNTS_ENABLED;
    else process.env.KEYNIVO_TEST_ACCOUNTS_ENABLED = before;
  }
  const root = "/public/api/v1/keynivo/account";
  const callback = root + "/social/apple/callback";
  const formPost = { fullApp: true, method: "POST", form: true, body: { state: "test-state" } };
  for (const origin of ["https://appleid.apple.com", "null"]) {
    const accepted = await request(app, callback, { ...formPost, origin });
    assert.equal(accepted.status, 503);
    assert.equal(accepted.body.error, "keynivo_accounts_unavailable");
    assert.equal(accepted.headers["access-control-allow-origin"], undefined);
  }
  for (const [path, options] of [
    [callback, { ...formPost, origin: "https://foreign.example.invalid" }],
    [callback, { ...formPost, form: false, origin: "https://appleid.apple.com" }],
    [callback, { fullApp: true, origin: "https://appleid.apple.com" }],
    [root + "/login", { ...formPost, origin: "https://appleid.apple.com" }],
  ]) {
    const rejected = await request(app, path, options);
    assert.equal(rejected.status, 500);
    assert.equal(rejected.headers["access-control-allow-origin"], undefined);
  }
});

test("cloud routes cap request size and keep vault bodies outside Nexera's event recorder", async (t) => {
  const { service } = createAccountFixture();
  const entry = {
    id: "f".repeat(32), issuer: "Fixture", account: "private@example.invalid", secret: "JBSWY3DPEHPK3PXP",
    algorithm: "SHA1", digits: 6, period: 30,
  };
  const snapshot = { revision: 1, entries: [entry] };
  const enrollmentId = "143ab342-2b73-40b9-9d67-f7d74700010f";
  const accessToken = `kw1.${Buffer.alloc(32, 7).toString("base64url")}`;
  let watchRevoked = false;
  let writes = 0;
  let reorders = 0;
  service.cloud = {
    async checkAvailability() {},
    async get(authorization) {
      assert.equal(authorization, "Bearer fixture");
      return snapshot;
    },
    async put(authorization, input) {
      assert.equal(authorization, "Bearer fixture");
      writes += 1;
      if (input.expectedRevision !== 0) throw new KeynivoAccountError(409, "cloud_vault_conflict", "Conflicting vault revision.");
      assert.deepEqual(input.entries, snapshot.entries);
      return snapshot;
    },
    async reorder(authorization, input) {
      assert.equal(authorization, "Bearer fixture");
      reorders += 1;
      assert.deepEqual(input, { expectedRevision: 1, orderedIds: [entry.id] });
      return snapshot;
    },
    async previewLink() { return { pending: true }; },
    async unlink() { return { user: null }; },
    async issueWatchGrant(authorization, id) {
      assert.equal(authorization, "Bearer fixture");
      assert.equal(id, enrollmentId);
      return { accessToken };
    },
    async getWatchVault(authorization) {
      if (authorization !== `Bearer ${accessToken}` || watchRevoked) {
        throw new KeynivoAccountError(401, "invalid_session", "Watch grant unavailable.");
      }
      return snapshot;
    },
    async revokeWatchGrant(authorization) {
      assert.equal(authorization, `Bearer ${accessToken}`);
      watchRevoked = true;
    },
  };
  t.mock.method(require("../modules/keynivo/accountRuntime"), "createKeynivoAccountRuntime", () => service);
  const events = t.mock.method(require("../services/authEventService"), "recordPublicEndpointEvent", async () => {});
  const paths = ["../config/app", "../modules/keynivo", "../modules/keynivo/accountRouter", "../middleware/publicEndpointEvents"]
    .map((path) => require.resolve(path));
  const cached = paths.map((path) => require.cache[path]);
  paths.forEach((path) => { delete require.cache[path]; });
  t.after(() => paths.forEach((path, index) => {
    if (cached[index]) require.cache[path] = cached[index];
    else delete require.cache[path];
  }));
  const app = require("../config/app");
  const base = "/public/api/v1/keynivo/account";
  const options = { fullApp: true, authorization: "Bearer fixture" };
  assert.equal((await request(app, `${base}/capabilities`, options)).body.cloudBackup, true);
  const published = await request(app, `${base}/vault`, { ...options, method: "PUT", body: { expectedRevision: 0, entries: [entry] } });
  assert.equal(published.status, 200);
  assert.equal(published.headers["cache-control"], "no-store");
  assert.deepEqual(published.body, snapshot);
  assert.deepEqual((await request(app, `${base}/vault`, options)).body, snapshot);
  assert.equal((await request(app, `${base}/vault`, { ...options, method: "PUT", body: { expectedRevision: 9 } })).status, 409);
  const tooLarge = await request(app, `${base}/vault`, {
    ...options, method: "PUT", body: { entries: "x".repeat(1_048_576) },
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.error, "invalid_request");
  assert.equal(writes, 2);
  const reorder = await request(app, `${base}/vault/reorder`, {
    ...options, method: "POST", body: { expectedRevision: 1, orderedIds: [entry.id] },
  });
  assert.equal(reorder.status, 200);
  assert.equal(reorder.headers["cache-control"], "no-store");
  assert.deepEqual(reorder.body, snapshot);
  const oversizedReorder = await request(app, `${base}/vault/reorder`, {
    ...options, method: "POST", body: { expectedRevision: 1, orderedIds: Array(800).fill(entry.id) },
  });
  assert.equal(oversizedReorder.status, 413);
  assert.equal(reorders, 1);
  const pending = await request(app, `${base}/providers/google/preview`, { ...options, method: "POST", body: {} });
  assert.equal(pending.status, 202);
  assert.deepEqual(pending.body, { pending: true });
  const unlinked = await request(app, `${base}/providers/google/unlink`, { ...options, method: "POST", body: {} });
  assert.equal(unlinked.status, 200);
  assert.deepEqual(unlinked.body, { user: null });
  const enrolled = await request(app, `${base}/watch/enrollments/${enrollmentId}`, { ...options, method: "PUT" });
  assert.equal(enrolled.status, 200);
  assert.equal(enrolled.headers["cache-control"], "no-store");
  assert.deepEqual(enrolled.body, { accessToken });
  const watch = { ...options, authorization: `Bearer ${accessToken}` };
  const downloaded = await request(app, `${base}/watch/vault`, watch);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers["cache-control"], "no-store");
  assert.deepEqual(downloaded.body, snapshot);
  assert.equal((await request(app, `${base}/watch/vault?accessToken=${accessToken}`, options)).status, 401);
  assert.equal((await request(app, `${base}/watch/vault`, { ...watch, method: "DELETE" })).status, 204);
  assert.equal((await request(app, `${base}/watch/vault`, watch)).status, 401);
  assert.equal(events.mock.callCount(), 0);
  assert.equal((await request(app, "/public/api/v1/security/csrf", options)).status, 200);
  assert.equal(events.mock.callCount(), 1);
});
