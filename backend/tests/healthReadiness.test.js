const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const pool = require("../config/db");
const {
  getReadiness,
  getRequiredEnvCheck,
} = require("../controllers/healthController");
const { resetOperationalMetricsForTests } = require("../services/operationsService");

function createSigningKeyRow() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  return {
    signing_key_id: 1,
    kid: "kid_ready",
    algorithm: "RS256",
    purpose: "access_token_and_id_token",
    status: "active",
    public_key_pem: keyPair.publicKey,
    private_key_encrypted: keyPair.privateKey,
    active_at: new Date(),
  };
}

function createRes() {
  return {
    statusCode: null,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

function createSchemaHandler(signingKeyRows = [createSigningKeyRow()]) {
  return async (sql, params = []) => {
    if (sql.includes("information_schema.TABLES")) {
      return [[{ table_count: 1 }]];
    }

    if (sql.includes("information_schema.COLUMNS")) {
      return [[{ column_count: 1 }]];
    }

    if (sql.includes("FROM SigningKeys") && sql.includes("WHERE status = 'active'")) {
      return [signingKeyRows];
    }

    throw new Error(`Unexpected SQL in readiness test: ${sql}`);
  };
}

async function withReadinessMocks({ signingKeyRows = [createSigningKeyRow()] } = {}, fn) {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const originalEnv = {
    DB_HOST: process.env.DB_HOST,
    DB_USER: process.env.DB_USER,
    DB_NAME: process.env.DB_NAME,
    JWT_SECRET: process.env.JWT_SECRET,
    SIGNING_KEY_ENCRYPTION_SECRET: process.env.SIGNING_KEY_ENCRYPTION_SECRET,
  };

  pool.execute = createSchemaHandler(signingKeyRows);
  pool.getConnection = async () => ({
    async ping() {},
    release() {},
  });

  process.env.DB_HOST = "localhost";
  process.env.DB_USER = "nexera";
  process.env.DB_NAME = "nexera";
  process.env.JWT_SECRET = "local_jwt_secret_for_readiness_tests_12345";
  process.env.SIGNING_KEY_ENCRYPTION_SECRET = "local_signing_secret_for_readiness_tests_12345";

  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test("required env readiness check reports missing critical runtime values", () => {
  const originalDbHost = process.env.DB_HOST;
  delete process.env.DB_HOST;

  try {
    const check = getRequiredEnvCheck();
    assert.equal(check.ok, false);
    assert.ok(check.missing.includes("DB_HOST"));
  } finally {
    if (originalDbHost === undefined) {
      delete process.env.DB_HOST;
    } else {
      process.env.DB_HOST = originalDbHost;
    }
  }
});

test("readiness endpoint returns ready when env, DB, schema, and signing key pass", async () => {
  resetOperationalMetricsForTests();

  await withReadinessMocks({}, async () => {
    const res = createRes();
    await getReadiness({}, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.status, "ready");
    assert.equal(res.payload.checks.database.ok, true);
    assert.equal(res.payload.checks.schema.ok, true);
    assert.equal(res.payload.checks.signingKey.ready, true);
  });
});

test("readiness endpoint fails closed when no active signing key exists", async () => {
  resetOperationalMetricsForTests();

  await withReadinessMocks({ signingKeyRows: [] }, async () => {
    const res = createRes();
    await getReadiness({}, res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.payload.status, "not_ready");
    assert.equal(res.payload.checks.signingKey.ready, false);
    assert.equal(res.payload.alerts.some((alert) => alert.code === "no_active_signing_key"), true);
  });
});
