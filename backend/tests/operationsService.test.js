const test = require("node:test");
const assert = require("node:assert/strict");
const {
  countRecentEvents,
  getOperationalAlerts,
  getOperationalMetricsSnapshot,
  recordOperationalEvent,
  resetOperationalMetricsForTests,
} = require("../services/operationsService");
const {
  clearCleanupTimers,
  getCleanupJobStatus,
  startCleanupJobs,
} = require("../services/cleanupJobsService");

test("operational metrics count monitored failures and produce signing-key alerts", () => {
  resetOperationalMetricsForTests();

  recordOperationalEvent("validation_failure", {
    tenantId: 10,
    appId: 20,
    source: "central",
    reason: "session_revoked",
  });
  recordOperationalEvent("email_failure", {
    source: "login_otp_email",
    reason: "smtp_unavailable",
  });

  const snapshot = getOperationalMetricsSnapshot();
  assert.equal(snapshot.counters.validation_failure.count, 1);
  assert.equal(snapshot.counters.email_failure.count, 1);
  assert.equal(countRecentEvents("validation_failure"), 1);

  const alerts = getOperationalAlerts({
    signingKeyReadiness: {
      ready: false,
      reason: "missing_active_signing_key",
    },
  });

  assert.equal(alerts.some((alert) => alert.code === "no_active_signing_key"), true);
});

test("cleanup job scheduler exposes production job status for monitoring", () => {
  const originalDbEnv = process.env.DB_ENV;
  process.env.DB_ENV = "production";

  try {
    const result = startCleanupJobs();
    const statuses = getCleanupJobStatus();
    const jobNames = statuses.map((job) => job.jobName);

    assert.equal(result.scheduled, true);
    assert.equal(result.billingJobsSkipped, false);
    assert.ok(jobNames.includes("LoginOtpTokens cleanup"));
    assert.ok(jobNames.includes("PendingDeveloperSignups cleanup"));
    assert.ok(jobNames.includes("PasswordResetTokens cleanup"));
    assert.ok(jobNames.includes("VerificationTokens cleanup"));
    assert.ok(jobNames.includes("Revoked sessions cleanup"));
    assert.ok(jobNames.includes("Scoped API key history cleanup"));
    assert.ok(jobNames.includes("Usage aggregation worker"));
    assert.ok(jobNames.includes("Billing maintenance"));
    assert.ok(jobNames.includes("Usage retention cleanup"));
    assert.ok(jobNames.includes("Invoice retention cleanup"));
    assert.equal(statuses.every((job) => job.timezone === "Asia/Kolkata"), true);
    assert.equal(statuses.every((job) => Boolean(job.nextRunAt)), true);
  } finally {
    if (originalDbEnv === undefined) {
      delete process.env.DB_ENV;
    } else {
      process.env.DB_ENV = originalDbEnv;
    }
    clearCleanupTimers();
  }
});
