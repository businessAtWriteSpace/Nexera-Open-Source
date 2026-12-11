const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const test = require("node:test");
const mysql = require("mysql2/promise");
const nodemailer = require("nodemailer");
const { createKeynivoAccountRuntime } = require("../modules/keynivo/accountRuntime");
const { providerSettings } = require("../modules/keynivo/socialAccountFlow");

const production = {
  DB_ENV: "production",
  DB_NAME: "keynivo_fixture_prod",
  DB_PROD_NAME: "keynivo_fixture_prod",
  DB_TEST_NAME: "keynivo_fixture_test",
  DB_HOST: "127.0.0.1",
  DB_USER: "fixture_user",
  DB_PASSWORD: "fixture_password",
  KEYNIVO_PROD_ACCOUNTS_ENABLED: "true",
  KEYNIVO_PROD_AUTH_SECRET: "production fixture verification secret",
  SMTP_HOST: "mail.example.invalid",
  SMTP_USER: "test@example.com",
  SMTP_PASS: "fixture_smtp_password",
};

test("Keynivo production accounts require an exclusive flag and production secret", (t) => {
  const createPool = t.mock.method(mysql, "createPool", () => assert.fail("Disabled modes cannot create a pool"));
  assert.equal(createKeynivoAccountRuntime({ ...production, KEYNIVO_TEST_ACCOUNTS_ENABLED: "true" }), null);
  assert.equal(createKeynivoAccountRuntime({
    ...production, KEYNIVO_PROD_AUTH_SECRET: "", KEYNIVO_TEST_AUTH_SECRET: "test fixture verification secret value",
  }), null);
  assert.equal(createPool.mock.callCount(), 0);
});

test("production social signup works independently of mail and can use a Keynivo-specific relay", async (t) => {
  t.mock.method(mysql, "createPool", () => ({
    async getConnection() {
      return {
        async execute(statement) {
          if (statement === "SELECT DATABASE() AS databaseName") return [[{ databaseName: production.DB_PROD_NAME }]];
          assert.match(statement, /FROM Keynivo(?:SocialFlows|DeletionFences)/);
          return [[]];
        },
        release() {},
      };
    },
  }));
  const createTransport = t.mock.method(nodemailer, "createTransport", () => ({}));
  const env = {
    ...production,
    KEYNIVO_PROD_SOCIAL_ORIGIN: "https://auth.example.com",
    KEYNIVO_PROD_GOOGLE_CLIENT_ID: "production-google-client",
    KEYNIVO_PROD_GOOGLE_CLIENT_SECRET: "production-google-secret",
  };

  for (const settings of [{ ...env, SMTP_PASS: "" }, { ...env, KEYNIVO_PROD_EMAIL_PASSWORD_ENABLED: "false" }]) {
    const runtime = createKeynivoAccountRuntime(settings);
    assert.equal(runtime.emailPasswordAvailable, false);
    assert.equal(Boolean(runtime.deletion.start), Boolean(settings.SMTP_PASS));
    assert.equal(typeof runtime.deletion.direct, "function");
    assert.equal(typeof runtime.deletion.status, "function");
    await runtime.deletion.checkDirectAvailability();
    assert.deepEqual(await runtime.social.availableMethods(), { google: true, apple: false });
  }
  assert.equal(createTransport.mock.callCount(), 1);

  const withRelay = createKeynivoAccountRuntime({
    ...env,
    SMTP_HOST: "shared-mail.example.com",
    SMTP_PORT: "587",
    KEYNIVO_SMTP_HOST: "keynivo-mail.example.com",
    KEYNIVO_SMTP_PORT: "465",
    KEYNIVO_SMTP_SERVER_NAME: "verified-smtp.example.com",
    KEYNIVO_SMTP_HELO_NAME: "nexera.example.com",
  });
  assert.equal(withRelay.emailPasswordAvailable, true);
  const [options] = createTransport.mock.calls.at(-1).arguments;
  assert.equal(options.host, "keynivo-mail.example.com");
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.deepEqual(options.tls, { servername: "verified-smtp.example.com" });
  assert.equal(options.name, "nexera.example.com");
});

test("every production account connection verifies the physical schema before querying Keynivo tables", async (t) => {
  const statements = [];
  let selected = production.DB_TEST_NAME;
  let released = 0;
  t.mock.method(mysql, "createPool", (config) => {
    assert.equal(config.database, production.DB_PROD_NAME);
    return {
      async getConnection() {
        return {
          async execute(statement) {
            statements.push(statement);
            if (statement === "SELECT DATABASE() AS databaseName") return [[{ databaseName: selected }]];
            return [[]];
          },
          release() { released += 1; },
        };
      },
    };
  });

  const runtime = createKeynivoAccountRuntime(production);
  assert.ok(runtime);
  await assert.rejects(runtime.checkAvailability(), /production database|DB_PROD_NAME/);
  assert.deepEqual(statements, ["SELECT DATABASE() AS databaseName"]);
  assert.equal(released, 1);

  selected = production.DB_PROD_NAME;
  await runtime.checkAvailability();
  assert.deepEqual(await runtime.social.availableMethods(), { google: false, apple: false });
  assert.equal(statements[1], "SELECT DATABASE() AS databaseName");
  assert.match(statements[2], /FROM KeynivoUsers/);
  assert.equal(statements.length, 3);
  assert.equal(released, 2);
});

test("explicit Test mode keeps its account schema and ignores production provider credentials", async (t) => {
  const createPool = t.mock.method(mysql, "createPool", () => ({}));
  const runtime = createKeynivoAccountRuntime({
    ...production,
    KEYNIVO_PROD_ACCOUNTS_ENABLED: "false",
    KEYNIVO_TEST_ACCOUNTS_ENABLED: "true",
    KEYNIVO_TEST_AUTH_SECRET: "test fixture verification secret value",
    KEYNIVO_PROD_SOCIAL_ORIGIN: "https://auth.example.com",
    KEYNIVO_PROD_GOOGLE_CLIENT_ID: "production-google-client",
    KEYNIVO_PROD_GOOGLE_CLIENT_SECRET: "production-google-secret",
  });
  assert.ok(runtime);
  assert.equal(createPool.mock.calls[0].arguments[0].database, production.DB_TEST_NAME);
  assert.deepEqual(await runtime.social.availableMethods(), { google: false, apple: false });
});

test("cloud vault requires explicit Test configuration and its own encryption key outside production", (t) => {
  t.mock.method(mysql, "createPool", () => ({}));
  const key = "42".repeat(32);
  const testMode = {
    ...production,
    KEYNIVO_PROD_ACCOUNTS_ENABLED: "false",
    KEYNIVO_TEST_ACCOUNTS_ENABLED: "true",
    KEYNIVO_TEST_AUTH_SECRET: "independent fixture auth secret value",
    KEYNIVO_TEST_CLOUD_BACKUP_ENABLED: "true",
    KEYNIVO_TEST_CLOUD_BACKUP_KEY: key,
  };
  assert.ok(createKeynivoAccountRuntime(testMode).cloud);
  assert.equal(typeof createKeynivoAccountRuntime(testMode).deletion.status, "function");
  for (const overrides of [
    { KEYNIVO_TEST_CLOUD_BACKUP_ENABLED: "false" },
    { KEYNIVO_TEST_CLOUD_BACKUP_KEY: "invalid" },
    { KEYNIVO_TEST_AUTH_SECRET: key },
    { NODE_ENV: "production" },
    { APP_ENV: "production" },
    { KEYNIVO_PROD_ACCOUNTS_ENABLED: "true", KEYNIVO_TEST_ACCOUNTS_ENABLED: "false" },
  ]) {
    assert.equal(createKeynivoAccountRuntime({ ...testMode, ...overrides }).cloud, null);
  }
  for (const override of [{ NODE_ENV: "production" }, { APP_ENV: "production" }]) {
    assert.equal(createKeynivoAccountRuntime({ ...testMode, ...override }).deletion.status, undefined);
    assert.equal(createKeynivoAccountRuntime({ ...testMode, ...override }).deletion.direct, undefined);
  }
});

test("production cloud vault uses the verified production schema and a separate encryption key", async (t) => {
  const statements = [];
  let database = production.DB_TEST_NAME;
  t.mock.method(mysql, "createPool", (config) => {
    assert.equal(config.database, production.DB_PROD_NAME);
    return {
      async getConnection() {
        return {
          async execute(statement) {
            statements.push(statement);
            if (statement === "SELECT DATABASE() AS databaseName") return [[{ databaseName: database }]];
            return [[]];
          },
          release() {},
        };
      },
    };
  });
  const key = "ab".repeat(32);
  const settings = {
    ...production, NODE_ENV: "production", KEYNIVO_PROD_CLOUD_BACKUP_ENABLED: "true",
    KEYNIVO_PROD_CLOUD_BACKUP_KEY: key,
  };
  const runtime = createKeynivoAccountRuntime(settings);
  await assert.rejects(runtime.cloud.checkAvailability(), /DB_PROD_NAME/);
  assert.deepEqual(statements, ["SELECT DATABASE() AS databaseName"]);
  database = production.DB_PROD_NAME;
  await runtime.cloud.checkAvailability();
  assert.equal(statements[1], "SELECT DATABASE() AS databaseName");
  assert.match(statements[2], /FROM KeynivoVaults LIMIT 0/);

  for (const overrides of [
    { KEYNIVO_PROD_CLOUD_BACKUP_ENABLED: "false", KEYNIVO_TEST_CLOUD_BACKUP_ENABLED: "true" },
    { KEYNIVO_PROD_CLOUD_BACKUP_KEY: "", KEYNIVO_TEST_CLOUD_BACKUP_KEY: key },
    { KEYNIVO_PROD_CLOUD_BACKUP_KEY: "invalid" },
    { KEYNIVO_PROD_AUTH_SECRET: key.toUpperCase() },
    { KEYNIVO_TEST_CLOUD_BACKUP_KEY: key.toUpperCase() },
  ]) {
    assert.equal(createKeynivoAccountRuntime({ ...settings, ...overrides }).cloud, null);
  }
});

test("production provider settings use only production credentials and exact HTTPS callbacks", () => {
  const env = {
    KEYNIVO_TEST_SOCIAL_ORIGIN: "https://test.example.com",
    KEYNIVO_TEST_GOOGLE_CLIENT_ID: "test-google-client",
    KEYNIVO_TEST_GOOGLE_CLIENT_SECRET: "test-google-secret",
    KEYNIVO_PROD_SOCIAL_ORIGIN: "https://auth.example.com",
    KEYNIVO_PROD_GOOGLE_CLIENT_ID: "production-google-client",
  };
  assert.deepEqual(providerSettings(env, "PROD"), {});
  assert.equal(providerSettings(env).google.callbackUrl, "https://test.example.com/public/api/v1/keynivo/account/social/google/callback");

  env.KEYNIVO_PROD_GOOGLE_CLIENT_SECRET = "production-google-secret";
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const appleSettings = {
    KEYNIVO_PROD_APPLE_CLIENT_ID: "com.example.keynivo.signin",
    KEYNIVO_PROD_APPLE_TEAM_ID: "TEAMID1234",
    KEYNIVO_PROD_APPLE_KEY_ID: "APPLEKEY01",
    KEYNIVO_PROD_APPLE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, "\\n"),
  };
  assert.deepEqual(Object.keys(providerSettings(env, "PROD")), ["google"]);
  const settings = providerSettings({ ...env, ...appleSettings }, "PROD");
  assert.equal(settings.google.callbackUrl, "https://auth.example.com/public/api/v1/keynivo/account/social/google/callback");
  assert.equal(settings.apple.callbackUrl, "https://auth.example.com/public/api/v1/keynivo/account/social/apple/callback");
  assert.deepEqual(Object.keys(providerSettings({ ...env, ...appleSettings, KEYNIVO_PROD_APPLE_PRIVATE_KEY: "invalid" }, "PROD")), ["google"]);

  for (const origin of ["http://auth.example.com", "https://auth.example.com/child", "https://auth.example.com/?", "https://username@auth.example.com"]) {
    assert.deepEqual(providerSettings({ ...env, ...appleSettings, KEYNIVO_PROD_SOCIAL_ORIGIN: origin }, "PROD"), {});
  }
});
