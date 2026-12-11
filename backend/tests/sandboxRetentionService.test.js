const test = require("node:test");
const assert = require("node:assert/strict");
const {
  RETENTION_CONFIRMATION,
  assertSandboxDatabaseTarget,
  assertSandboxRetentionSafety,
  getSandboxDatabaseConfig,
  getSandboxRetentionConfig,
} = require("../services/sandboxRetentionService");
const { capTestDataMarkerToUser } = require("../services/testDataContextService");

test("test-data retention target allows the configured single database", () => {
  const config = getSandboxDatabaseConfig({
    DB_NAME: "nexera_archive_example",
    DB_ENV: "production",
  });

  assert.deepEqual(assertSandboxDatabaseTarget(config), {
    allowed: true,
    reason: "single_database_allowed",
  });
});

test("test-data retention is disabled unless explicitly enabled", () => {
  const config = getSandboxRetentionConfig({
    DB_NAME: "nexera_archive_example",
  });

  assert.deepEqual(assertSandboxRetentionSafety(config), {
    allowed: false,
    reason: "test_data_retention_disabled",
  });
});

test("test-data retention refuses to run without the confirmation phrase", () => {
  const config = getSandboxRetentionConfig({
    DB_NAME: "nexera_archive_example",
    TEST_DATA_RETENTION_ENABLED: "true",
  });

  assert.throws(() => assertSandboxRetentionSafety(config), /TEST_DATA_RETENTION_CONFIRM/);
});

test("test-data retention refuses invalid retention windows", () => {
  const config = getSandboxRetentionConfig({
    DB_NAME: "nexera_archive_example",
    TEST_DATA_RETENTION_ENABLED: "true",
    TEST_DATA_RETENTION_CONFIRM: RETENTION_CONFIRMATION,
    TEST_DATA_RETENTION_DAYS: "0",
  });

  assert.throws(() => assertSandboxRetentionSafety(config), /must be at least 1/);
});

test("test-data retention allows seven-day cleanup with confirmation", () => {
  const config = getSandboxRetentionConfig({
    DB_NAME: "nexera_archive_example",
    TEST_DATA_RETENTION_ENABLED: "true",
    TEST_DATA_RETENTION_CONFIRM: RETENTION_CONFIRMATION,
    TEST_DATA_RETENTION_DAYS: "7",
  });

  assert.deepEqual(assertSandboxRetentionSafety(config), {
    allowed: true,
    reason: "test_data_retention_allowed",
  });
  assert.equal(config.retentionDays, 7);
});

test("test-data markers are capped to the test user's expiry", () => {
  const marker = {
    createdViaTestCredentials: true,
    testDataExpiresAt: new Date("2026-01-12T00:00:00.000Z"),
  };
  const user = {
    created_via_test_credentials: 1,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    test_data_expires_at: new Date("2026-01-08T00:00:00.000Z"),
  };

  const capped = capTestDataMarkerToUser(marker, user);

  assert.equal(capped.testDataExpiresAt.toISOString(), "2026-01-08T00:00:00.000Z");
});
