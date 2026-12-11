const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const {
  buildAccessToken,
  getPublicJwks,
  getSigningKeyReadiness,
  resolveAudience,
  verifyAccessToken,
} = require("../services/tokenService");

function createSigningKeyRows() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const retiredKeyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  return {
    active: {
      signing_key_id: 1,
      kid: "kid_active",
      algorithm: "RS256",
      purpose: "access_token_and_id_token",
      status: "active",
      public_key_pem: keyPair.publicKey,
      private_key_encrypted: keyPair.privateKey,
      active_at: new Date(),
      retired_at: null,
      grace_expires_at: null,
    },
    retired: {
      signing_key_id: 2,
      kid: "kid_retired",
      algorithm: "RS256",
      purpose: "access_token_and_id_token",
      status: "retired",
      public_key_pem: retiredKeyPair.publicKey,
      private_key_encrypted: retiredKeyPair.privateKey,
      active_at: new Date(Date.now() - 86_400_000),
      retired_at: new Date(Date.now() - 3_600_000),
      grace_expires_at: new Date(Date.now() + 86_400_000),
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

test("RS256 access tokens include kid headers and validate issuer, audience, and claims", async () => {
  const keys = createSigningKeyRows();
  const application = {
    issuer: "https://issuer.example.test",
    audience: "app_42",
    access_token_ttl_seconds: 900,
  };

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[keys.active]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === keys.active.kid ? [[keys.active]] : [[]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await buildAccessToken({
      userId: 7,
      role: "tenant_user",
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      tenantRoleCode: "1234",
      sessionId: 55,
      publicSessionId: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      publicRoleId: "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      application,
      publicUserId: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    });

    const decoded = jwt.decode(result.token, { complete: true });
    assert.equal(decoded.header.alg, "RS256");
    assert.equal(decoded.header.kid, keys.active.kid);
    assert.equal(result.kid, keys.active.kid);
    assert.ok(result.expiresAt > result.issuedAt);

    const payload = await verifyAccessToken(result.token, application);
    assert.equal(payload.iss, application.issuer);
    assert.equal(payload.aud, application.audience);
    assert.equal(payload.token_type, "access_token");
    assert.equal(payload.tenant_id, undefined);
    assert.equal(payload.app_id, undefined);
    assert.equal(payload.tenant_role_id, undefined);
    assert.equal(payload.user_id, undefined);
    assert.equal(payload.userId, undefined);
    assert.equal(payload.sub, "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.notEqual(payload.sub, "7");
    assert.equal(payload.role_code, undefined);
    assert.equal(payload.session_id, undefined);
    assert.equal(payload.publicRoleId, "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.equal(payload.publicSessionId, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");

    assert.throws(() => {
      jwt.verify(result.token, keys.active.public_key_pem, {
        algorithms: ["RS256"],
        issuer: application.issuer,
        audience: "wrong-audience",
      });
    });
  });
});

test("token audience defaults to the application public client id", () => {
  assert.equal(resolveAudience({ client_id: "nexera_client_abc123" }), "nexera_client_abc123");
  assert.equal(resolveAudience({ clientId: "nexera_client_def456" }), "nexera_client_def456");
  assert.equal(resolveAudience({ audience: "custom-audience", client_id: "nexera_client_abc123" }), "custom-audience");
});

test("JWKS returns only public key material, including retired keys still inside grace", async () => {
  const keys = createSigningKeyRows();

  await withMockPool(async (sql) => {
    if (sql.includes("SELECT kid, public_key_pem")) {
      return [[keys.active, keys.retired]];
    }

    return [{ affectedRows: 1 }];
  }, async () => {
    const jwks = await getPublicJwks();
    assert.equal(jwks.keys.length, 2);
    assert.deepEqual(jwks.keys.map((key) => key.kid), ["kid_active", "kid_retired"]);

    for (const key of jwks.keys) {
      assert.equal(key.alg, "RS256");
      assert.equal(key.use, "sig");
      assert.ok(key.n);
      assert.ok(key.e);
      assert.equal(key.d, undefined);
      assert.equal(key.p, undefined);
      assert.equal(key.q, undefined);
      assert.equal(key.dp, undefined);
      assert.equal(key.dq, undefined);
      assert.equal(key.qi, undefined);
      assert.equal(JSON.stringify(key).includes("PRIVATE KEY"), false);
    }
  });
});

test("local JWKS verification accepts RS256 access tokens using the matching public JWK", async () => {
  const keys = createSigningKeyRows();
  const application = {
    issuer: "https://issuer.example.test",
    audience: "app_42",
    access_token_ttl_seconds: 900,
  };

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[keys.active]];
    }

    if (sql.includes("SELECT kid, public_key_pem")) {
      return [[keys.active]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === keys.active.kid ? [[keys.active]] : [[]];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await buildAccessToken({
      userId: 7,
      role: "tenant_user",
      tenantId: 3,
      appId: 42,
      tenantRoleId: 9,
      tenantRoleCode: "1234",
      sessionId: 55,
      publicSessionId: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      application,
    });
    const jwks = await getPublicJwks();
    const jwk = jwks.keys.find((key) => key.kid === result.kid);
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });

    const payload = jwt.verify(result.token, publicKey, {
      algorithms: ["RS256"],
      issuer: application.issuer,
      audience: application.audience,
    });

    assert.equal(payload.jti, result.jti);
    assert.equal(payload.token_type, "access_token");
    assert.match(payload.sub, /^nexera_user_[0-9a-f]{32}$/);
    assert.equal(payload.user_id, undefined);
    assert.equal(payload.session_id, undefined);
    assert.equal(payload.publicSessionId, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
  });
});

test("RS256 access-token verification rejects invalid local JWT contexts", async () => {
  const keys = createSigningKeyRows();
  const otherKeys = createSigningKeyRows();
  const application = {
    issuer: "https://issuer.example.test",
    audience: "app_42",
    access_token_ttl_seconds: 900,
    id_token_ttl_seconds: 900,
  };
  const basePayload = {
    sub: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    user_id: 7,
    role: "tenant_user",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    role_code: "1234",
    session_id: 55,
    token_type: "access_token",
    jti: "jti_context_test",
  };

  function sign(payloadOverrides = {}, optionsOverrides = {}) {
    return jwt.sign(
      {
        ...basePayload,
        ...payloadOverrides,
      },
      optionsOverrides.privateKey || keys.active.private_key_encrypted,
      {
        algorithm: "RS256",
        keyid: optionsOverrides.kid || keys.active.kid,
        issuer: optionsOverrides.issuer || application.issuer,
        audience: optionsOverrides.audience || application.audience,
        expiresIn: optionsOverrides.expiresIn || "15m",
        noTimestamp: Boolean(optionsOverrides.noTimestamp),
      }
    );
  }

  await withMockPool(async (sql, params) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE kid = ?")) {
      return params[0] === keys.active.kid ? [[keys.active]] : [[]];
    }

    return [{ affectedRows: 1 }];
  }, async () => {
    await assert.rejects(
      () => verifyAccessToken(sign({}, { privateKey: otherKeys.active.private_key_encrypted }), application),
      /invalid|signature|secret|key/i
    );

    await assert.rejects(
      () => verifyAccessToken(sign({}, { issuer: "https://wrong-issuer.example.test" }), application),
      /invalid|issuer|secret|key/i
    );

    await assert.rejects(
      () => verifyAccessToken(sign({}, { audience: "wrong-audience" }), application),
      /invalid|audience|secret|key/i
    );

    await assert.rejects(
      () => verifyAccessToken(sign({ token_type: "id_token" }), application),
      /invalid|type|secret|key/i
    );

    await assert.rejects(
      () => verifyAccessToken(sign({}, { kid: "retired_unknown_kid" }), application),
      /invalid|secret|key/i
    );

    const expiredToken = jwt.sign(
      {
        ...basePayload,
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      keys.active.private_key_encrypted,
      {
        algorithm: "RS256",
        keyid: keys.active.kid,
        issuer: application.issuer,
        audience: application.audience,
        noTimestamp: true,
      }
    );

    await assert.rejects(
      () => verifyAccessToken(expiredToken, application),
      /expired|invalid|secret|key/i
    );
  });
});

test("signing-key readiness detects a missing active signing key without creating one", async () => {
  let insertAttempted = false;

  await withMockPool(async (sql) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[]];
    }

    if (sql.includes("INSERT INTO SigningKeys")) {
      insertAttempted = true;
    }

    return [{ affectedRows: 1 }];
  }, async () => {
    const readiness = await getSigningKeyReadiness();
    assert.equal(readiness.ready, false);
    assert.equal(readiness.missing_active_signing_key, true);
    assert.equal(readiness.active_kid, null);
    assert.equal(insertAttempted, false);
  });
});

test("token signing recovers when the active private key cannot be decrypted", async () => {
  const badActiveKey = {
    signing_key_id: 9,
    kid: "kid_bad_active",
    algorithm: "RS256",
    purpose: "access_token_and_id_token",
    status: "active",
    public_key_pem: createSigningKeyRows().active.public_key_pem,
    private_key_encrypted: "bad.auth.tag",
    active_at: new Date(),
    retired_at: null,
    grace_expires_at: null,
  };
  let retiredBadKey = false;
  let insertedReplacement = false;

  await withMockPool(async (sql) => {
    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [[badActiveKey]];
    }

    if (sql.includes("UPDATE SigningKeys") && sql.includes("status = 'retired'")) {
      retiredBadKey = true;
      return [{ affectedRows: 1 }];
    }

    if (sql.includes("INSERT INTO SigningKeys")) {
      insertedReplacement = true;
      return [{ affectedRows: 1, insertId: 99 }];
    }

    return [{ affectedRows: 1, insertId: 1 }];
  }, async () => {
    const result = await buildAccessToken({
      userId: 7,
      role: "developer",
      tenantId: 3,
      sessionId: 55,
    });

    const decoded = jwt.decode(result.token, { complete: true });
    assert.equal(decoded.header.alg, "RS256");
    assert.match(decoded.header.kid, /^nexera_/);
    assert.equal(retiredBadKey, true);
    assert.equal(insertedReplacement, true);
    assert.equal(result.signingKeyId, 99);
  });
});
