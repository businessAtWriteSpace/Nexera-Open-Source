const pool = require("../config/db");
const { pruneStaleScopedApplicationApiKeys } = require("./apiKeyService");
const { runBillingMaintenance } = require("./billingService");
const { recordOperationalEvent } = require("./operationsService");
const { runUsageAggregationWorker } = require("./usageAggregationService");
const { isSandboxDatabase } = require("./usageEventService");

const CLEANUP_RUN_HOUR = Number(process.env.CLEANUP_JOBS_RUN_HOUR || 3);
const CLEANUP_RUN_MINUTE = Number(process.env.CLEANUP_JOBS_RUN_MINUTE || 0);
const CLEANUP_GRACE_MINUTES = Number(process.env.CLEANUP_JOBS_GRACE_MINUTES || 2);
const CLEANUP_JOBS_TIMEZONE = process.env.CLEANUP_JOBS_TIMEZONE || process.env.BILLING_TIMEZONE || "Asia/Kolkata";
const USAGE_RETENTION_YEARS = Number(process.env.USAGE_RETENTION_YEARS || 10);
const INVOICE_RETENTION_YEARS = Number(process.env.INVOICE_RETENTION_YEARS || 10);

let cleanupTimers = [];
let cleanupJobStatuses = new Map();

function clearCleanupTimers() {
  for (const timer of cleanupTimers) {
    if (timer) {
      clearTimeout(timer.timeoutId);
      timer.active = false;
    }
  }

  cleanupTimers = [];
  cleanupJobStatuses = new Map();
}

function getZonedDateParts(date = new Date(), timeZone = CLEANUP_JOBS_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(date);
  const valueFor = (type) => Number(parts.find((part) => part.type === type)?.value || 0);

  return {
    year: valueFor("year"),
    month: valueFor("month"),
    day: valueFor("day"),
    hour: valueFor("hour"),
    minute: valueFor("minute"),
    second: valueFor("second"),
  };
}

function zonedDateTimeToUtc({ year, month, day, hour, minute, second = 0 }, timeZone = CLEANUP_JOBS_TIMEZONE) {
  let utcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = getZonedDateParts(new Date(utcMs), timeZone);
    const actualMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0
    );
    const targetMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
    const delta = actualMs - targetMs;
    if (delta === 0) {
      break;
    }
    utcMs -= delta;
  }

  return new Date(utcMs);
}

function getNextRunDate(hour = CLEANUP_RUN_HOUR, minute = CLEANUP_RUN_MINUTE, timeZone = CLEANUP_JOBS_TIMEZONE) {
  const now = new Date();
  const currentParts = getZonedDateParts(now, timeZone);
  let candidate = zonedDateTimeToUtc(
    {
      year: currentParts.year,
      month: currentParts.month,
      day: currentParts.day,
      hour,
      minute,
    },
    timeZone
  );

  if (candidate <= now) {
    const nextDayParts = getZonedDateParts(new Date(candidate.getTime() + 24 * 60 * 60 * 1000), timeZone);
    candidate = zonedDateTimeToUtc(
      {
        year: nextDayParts.year,
        month: nextDayParts.month,
        day: nextDayParts.day,
        hour,
        minute,
      },
      timeZone
    );
  }

  return candidate;
}

function getNextRunDelayMs(hour = CLEANUP_RUN_HOUR, minute = CLEANUP_RUN_MINUTE) {
  return Math.max(0, getNextRunDate(hour, minute).getTime() - Date.now());
}

function recordCleanupJobFailure(jobName, error) {
  const normalizedJobName = String(jobName || "").toLowerCase();
  const eventType = normalizedJobName.includes("billing")
    ? "billing_failure"
    : normalizedJobName.includes("usage")
      ? "billing_failure"
      : "api_error";

  recordOperationalEvent(eventType, {
    source: "cleanup_job",
    type: jobName,
    reason: error?.code || error?.message || "cleanup_job_failed",
  });
}

function scheduleDailyJob(jobName, jobFn, hour = CLEANUP_RUN_HOUR, minute = CLEANUP_RUN_MINUTE) {
  const status = {
    jobName,
    active: true,
    timezone: CLEANUP_JOBS_TIMEZONE,
    hour,
    minute,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: "scheduled",
    lastResult: null,
    lastError: null,
  };
  cleanupJobStatuses.set(jobName, status);

  const runJob = async () => {
    status.lastRunAt = new Date().toISOString();
    status.lastStatus = "running";
    status.lastError = null;

    try {
      const result = await jobFn();
      status.lastStatus = "succeeded";
      status.lastResult = result || null;
      if (result !== undefined) {
        console.log(`[cleanup] ${jobName}:`, result);
      }
    } catch (error) {
      status.lastStatus = "failed";
      status.lastError = error?.message || "Cleanup job failed.";
      recordCleanupJobFailure(jobName, error);
      console.error(`[cleanup] ${jobName} failed:`, error);
    }
  };

  const timerEntry = {
    timeoutId: null,
    active: true,
  };

  const scheduleNextRun = () => {
    if (!timerEntry.active) {
      return;
    }

    timerEntry.timeoutId = setTimeout(async () => {
      await runJob();
      scheduleNextRun();
    }, getNextRunDelayMs(hour, minute));
    status.nextRunAt = getNextRunDate(hour, minute).toISOString();

    timerEntry.timeoutId.unref?.();
  };

  scheduleNextRun();

  cleanupTimers.push(timerEntry);
}

function getCleanupJobStatus() {
  return Array.from(cleanupJobStatuses.values()).map((status) => ({ ...status }));
}

function getIndiaYearMonth(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  });

  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year")?.value || date.getFullYear());
  const month = Number(parts.find((part) => part.type === "month")?.value || date.getMonth() + 1);

  return { year, month };
}

function getUsageRetentionCutoffYearMonth() {
  const current = getIndiaYearMonth();
  return {
    year: current.year - USAGE_RETENTION_YEARS,
    month: current.month,
  };
}

async function runLoginOtpCleanup() {
  const [rowCleanupResult] = await pool.execute(
    `DELETE FROM LoginOtpTokens
     WHERE created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
       AND (
         status IN ('used', 'revoked', 'expired')
         OR (status = 'active' AND expires_at <= NOW())
       )`,
    [CLEANUP_GRACE_MINUTES]
  );

  const [familyCleanupResult] = await pool.execute(
    `DELETE lt
     FROM LoginOtpTokens lt
     INNER JOIN (
       SELECT token_family
       FROM LoginOtpTokens
       GROUP BY token_family
       HAVING SUM(CASE WHEN status = 'active' AND expires_at > NOW() THEN 1 ELSE 0 END) = 0
          AND MAX(created_at) <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
     ) stale_families ON stale_families.token_family = lt.token_family`,
    [CLEANUP_GRACE_MINUTES]
  );

  return {
    deletedRows: (rowCleanupResult.affectedRows || 0) + (familyCleanupResult.affectedRows || 0),
  };
}

async function runFamilyTokenCleanup(tableName) {
  const [rowCleanupResult] = await pool.execute(
    `DELETE FROM ${tableName}
     WHERE created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
       AND (
         status IN ('used', 'revoked', 'expired')
         OR (status = 'active' AND expires_at <= NOW())
       )`,
    [CLEANUP_GRACE_MINUTES]
  );

  const [familyCleanupResult] = await pool.execute(
    `DELETE t
     FROM ${tableName} t
     INNER JOIN (
       SELECT token_family
       FROM ${tableName}
       GROUP BY token_family
       HAVING SUM(CASE WHEN status = 'active' AND expires_at > NOW() THEN 1 ELSE 0 END) = 0
          AND MAX(created_at) <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
     ) stale_families ON stale_families.token_family = t.token_family`,
    [CLEANUP_GRACE_MINUTES]
  );

  return {
    deletedRows: (rowCleanupResult.affectedRows || 0) + (familyCleanupResult.affectedRows || 0),
  };
}

async function runPendingDeveloperSignupCleanup() {
  const [result] = await pool.execute(
    `DELETE FROM PendingDeveloperSignups
     WHERE created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
       AND (
         status IN ('verified', 'revoked', 'expired')
         OR (status = 'pending' AND expires_at <= NOW())
       )`,
    [CLEANUP_GRACE_MINUTES]
  );

  return { deletedRows: result.affectedRows || 0 };
}

async function runPendingTenantUserSignupCleanup() {
  const [result] = await pool.execute(
    `DELETE FROM PendingTenantUserSignups
     WHERE created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
       AND (
         status IN ('verified', 'revoked', 'expired')
         OR (status = 'pending' AND expires_at <= NOW())
       )`,
    [CLEANUP_GRACE_MINUTES]
  );

  return { deletedRows: result.affectedRows || 0 };
}

async function runPasswordResetCleanup() {
  return runFamilyTokenCleanup("PasswordResetTokens");
}

async function runVerificationCleanup() {
  return runFamilyTokenCleanup("VerificationTokens");
}

async function runRevokedSessionCleanup() {
  const [result] = await pool.execute(
    `DELETE FROM Sessions
     WHERE status = 'revoked'
       AND COALESCE(revoked_at, created_at) <= DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [CLEANUP_GRACE_MINUTES]
  );

  return { deletedRows: result.affectedRows || 0 };
}

async function runScopedApiKeyHistoryCleanup() {
  return pruneStaleScopedApplicationApiKeys();
}

async function runUsageRetentionCleanup() {
  const cutoff = getUsageRetentionCutoffYearMonth();
  const params = [cutoff.year, cutoff.year, cutoff.month];

  const [usageEventResult] = await pool.execute(
    `DELETE FROM UsageEvents
     WHERE billing_year < ?
        OR (billing_year = ? AND billing_month < ?)`,
    params
  );

  const [roleMonthlyUsageResult] = await pool.execute(
    `DELETE FROM RoleMonthlyUsage
     WHERE billing_year < ?
        OR (billing_year = ? AND billing_month < ?)`,
    params
  );

  const [roleMonthlyActiveUsersResult] = await pool.execute(
    `DELETE FROM RoleMonthlyActiveUsers
     WHERE billing_year < ?
        OR (billing_year = ? AND billing_month < ?)`,
    params
  );

  const [endpointUsageResult] = await pool.execute(
    `DELETE FROM EndpointUsageCounters
     WHERE billing_year < ?
        OR (billing_year = ? AND billing_month < ?)`,
    params
  );

  return {
    deletedRows:
      (usageEventResult.affectedRows || 0) +
      (roleMonthlyUsageResult.affectedRows || 0) +
      (roleMonthlyActiveUsersResult.affectedRows || 0) +
      (endpointUsageResult.affectedRows || 0),
    cutoffYear: cutoff.year,
    cutoffMonth: cutoff.month,
    retentionYears: USAGE_RETENTION_YEARS,
  };
}

async function runInvoiceRetentionCleanup() {
  const cutoffDate = new Date();
  cutoffDate.setFullYear(cutoffDate.getFullYear() - INVOICE_RETENTION_YEARS);
  const cutoff = cutoffDate.toISOString().slice(0, 19).replace("T", " ");
  const [invoiceResult] = await pool.execute(
    `DELETE FROM TenantInvoices
     WHERE generated_at < ?`,
    [cutoff]
  );

  return {
    deletedInvoices: invoiceResult.affectedRows || 0,
    cutoff,
    retentionYears: INVOICE_RETENTION_YEARS,
  };
}

function startCleanupJobs() {
  clearCleanupTimers();
  scheduleDailyJob("LoginOtpTokens cleanup", runLoginOtpCleanup);
  scheduleDailyJob("PendingDeveloperSignups cleanup", runPendingDeveloperSignupCleanup);
  scheduleDailyJob("PendingTenantUserSignups cleanup", runPendingTenantUserSignupCleanup);
  scheduleDailyJob("PasswordResetTokens cleanup", runPasswordResetCleanup);
  scheduleDailyJob("VerificationTokens cleanup", runVerificationCleanup);
  scheduleDailyJob("Revoked sessions cleanup", runRevokedSessionCleanup);

  if (isSandboxDatabase()) {
    return {
      scheduled: true,
      billingJobsSkipped: true,
      reason: "sandbox_database",
    };
  }

  scheduleDailyJob("Scoped API key history cleanup", runScopedApiKeyHistoryCleanup);
  scheduleDailyJob("Usage aggregation worker", runUsageAggregationWorker);
  scheduleDailyJob("Billing maintenance", runBillingMaintenance);
  scheduleDailyJob("Usage retention cleanup", runUsageRetentionCleanup);
  scheduleDailyJob("Invoice retention cleanup", runInvoiceRetentionCleanup);

  return {
    scheduled: true,
    billingJobsSkipped: false,
  };
}

module.exports = {
  CLEANUP_RUN_HOUR,
  CLEANUP_RUN_MINUTE,
  CLEANUP_GRACE_MINUTES,
  CLEANUP_JOBS_TIMEZONE,
  INVOICE_RETENTION_YEARS,
  clearCleanupTimers,
  getCleanupJobStatus,
  runLoginOtpCleanup,
  runPendingDeveloperSignupCleanup,
  runPendingTenantUserSignupCleanup,
  runPasswordResetCleanup,
  runVerificationCleanup,
  runRevokedSessionCleanup,
  runScopedApiKeyHistoryCleanup,
  runBillingMaintenance,
  runInvoiceRetentionCleanup,
  runUsageAggregationWorker,
  runUsageRetentionCleanup,
  startCleanupJobs,
};
