const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const { decryptSecret } = require("../utils/credentialCrypto");
const {
  buildOtpauthUri,
  createEnrollmentOptions,
  createLoginChallengeIfNeeded,
  generateTotpCode,
  verifyLoginChallenge,
  verifyTotpCode,
} = require("../services/totpMfaService");

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

async function withMockConnection(connection, fn) {
  const originalGetConnection = pool.getConnection;
  pool.getConnection = async () => connection;
  try {
    return await fn();
  } finally {
    pool.getConnection = originalGetConnection;
  }
}

test("TOTP generation matches RFC 6238 SHA-1 test vectors", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const vectors = [
    [59_000, "94287082"],
    [1_111_111_109_000, "07081804"],
    [1_111_111_111_000, "14050471"],
    [1_234_567_890_000, "89005924"],
    [2_000_000_000_000, "69279037"],
    [20_000_000_000_000, "65353130"],
  ];

  for (const [timestamp, expected] of vectors) {
    assert.equal(generateTotpCode(secret, { timestamp, digits: 8 }), expected);
  }
});

test("TOTP verifier allows previous, current, and next 30-second windows", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const timestamp = 1_234_567_890_000;
  const previousWindowCode = generateTotpCode(secret, { timestamp: timestamp - 30_000 });
  const currentWindowCode = generateTotpCode(secret, { timestamp });
  const nextWindowCode = generateTotpCode(secret, { timestamp: timestamp + 30_000 });

  assert.equal(verifyTotpCode(secret, previousWindowCode, { timestamp }), true);
  assert.equal(verifyTotpCode(secret, currentWindowCode, { timestamp }), true);
  assert.equal(verifyTotpCode(secret, nextWindowCode, { timestamp }), true);
  assert.equal(verifyTotpCode(secret, "000000", { timestamp }), false);
});

test("otpauth URI is compatible with authenticator apps", () => {
  const uri = buildOtpauthUri({
    issuer: "Tenant Shop",
    accountLabel: "customer@example.test",
    secret: "JBSWY3DPEHPK3PXP",
  });
  const parsed = new URL(uri);

  assert.equal(parsed.protocol, "otpauth:");
  assert.equal(parsed.hostname, "totp");
  assert.equal(parsed.searchParams.get("issuer"), "Tenant Shop");
  assert.equal(parsed.searchParams.get("secret"), "JBSWY3DPEHPK3PXP");
  assert.equal(parsed.searchParams.get("algorithm"), "SHA1");
  assert.equal(parsed.searchParams.get("digits"), "6");
  assert.equal(parsed.searchParams.get("period"), "30");
});

test("enrollment options store encrypted TOTP secrets", async () => {
  const calls = [];
  const connection = {
    beginTransaction: async () => calls.push({ type: "begin" }),
    commit: async () => calls.push({ type: "commit" }),
    rollback: async () => calls.push({ type: "rollback" }),
    release: () => calls.push({ type: "release" }),
    execute: async (sql, params = []) => {
      calls.push({ type: "execute", sql, params });
      if (sql.includes("INSERT INTO UserTotpFactors")) {
        return [{ insertId: 91 }];
      }
      return [{ affectedRows: 1 }];
    },
  };

  await withMockConnection(connection, async () => {
    const result = await createEnrollmentOptions({
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      user: { id: 7, email: "customer@example.test" },
      issuer: "Tenant Shop",
      accountLabel: "customer@example.test",
    });
    const insertCall = calls.find((call) => call.sql?.includes("INSERT INTO UserTotpFactors"));
    const encryptedSecret = insertCall.params[5];

    assert.ok(result.secret);
    assert.notEqual(encryptedSecret, result.secret);
    assert.equal(decryptSecret(encryptedSecret), result.secret);
    assert.equal(result.factor.otpauthUri.includes("otpauth://totp/"), true);
  });
});

test("policy off does not create an MFA challenge", async () => {
  const challenge = await createLoginChallengeIfNeeded({
    policy: "off",
    tenantId: 3,
    appId: 42,
    tenantRoleId: 9,
    user: { id: 7 },
    loginMethod: "password",
  });

  assert.equal(challenge, null);
});

test("expired and replayed MFA challenges are rejected", async () => {
  const expiredChallenge = {
    totp_challenge_id: 21,
    purpose: "totp_login",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    user_id: 7,
    login_method: "password",
    status: "active",
    expires_at: new Date(Date.now() - 1000),
    attempt_count: 0,
    max_attempts: 5,
  };

  await withMockPool(async (sql) => {
    if (sql.includes("FROM TotpLoginChallenges")) {
      return [[expiredChallenge]];
    }
    if (sql.includes("UPDATE TotpLoginChallenges")) {
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL in expired challenge test: ${sql}`);
  }, async () => {
    await assert.rejects(
      verifyLoginChallenge({ token: "mfa_expired", code: "123456" }),
      (error) => {
        assert.equal(error.code, "MFA_CHALLENGE_EXPIRED");
        assert.equal(error.statusCode, 401);
        return true;
      }
    );
  });

  await withMockPool(async (sql) => {
    if (sql.includes("FROM TotpLoginChallenges")) {
      return [[]];
    }
    throw new Error(`Unexpected SQL in replay challenge test: ${sql}`);
  }, async () => {
    await assert.rejects(
      verifyLoginChallenge({ token: "mfa_replayed", code: "123456" }),
      (error) => {
        assert.equal(error.code, "MFA_CHALLENGE_INVALID");
        assert.equal(error.statusCode, 401);
        return true;
      }
    );
  });
});

test("recovery codes are hashed and consumed once when completing MFA", async () => {
  const recoveryCode = "ABCD-EFGH-IJKL-MNOP";
  const recoveryHash = await bcrypt.hash("ABCDEFGHIJKLMNOP", 12);
  const calls = [];

  await withMockPool(async (sql, params = []) => {
    calls.push({ sql, params });

    if (sql.includes("FROM TotpLoginChallenges")) {
      return [[{
        totp_challenge_id: 21,
        purpose: "totp_login",
        tenant_id: 3,
        app_id: 42,
        tenant_role_id: 9,
        user_role: "tenant_user",
        user_id: 7,
        login_method: "password",
        platform: "web",
        status: "active",
        expires_at: new Date(Date.now() + 60_000),
        attempt_count: 0,
        max_attempts: 5,
        meta_json: "{}",
      }]];
    }

    if (sql.includes("FROM UserTotpFactors")) {
      return [[{
        totp_factor_id: 91,
        secret_encrypted: "unused-for-recovery-code",
        status: "active",
      }]];
    }

    if (sql.includes("FROM UserTotpRecoveryCodes")) {
      return [[{
        recovery_code_id: 31,
        code_hash: recoveryHash,
      }]];
    }

    if (sql.includes("UPDATE UserTotpRecoveryCodes")) {
      assert.deepEqual(params, [31]);
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("UPDATE UserTotpFactors")) {
      assert.deepEqual(params, [91]);
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("UPDATE TotpLoginChallenges")) {
      assert.deepEqual(params, [21]);
      return [{ affectedRows: 1 }];
    }

    throw new Error(`Unexpected SQL in recovery code test: ${sql}`);
  }, async () => {
    const result = await verifyLoginChallenge({ token: "mfa_valid", recoveryCode });
    assert.equal(result.mfaMethod, "recovery_code");
    assert.equal(result.userId, 7);
  });

  assert.ok(calls.some((call) => call.sql.includes("SET status = 'used'")));
  assert.ok(calls.some((call) => call.sql.includes("SET status = 'used'") && call.sql.includes("TotpLoginChallenges")));
});
