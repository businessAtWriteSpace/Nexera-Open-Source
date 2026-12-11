const pool = require("../config/db");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");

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

function buildAuthUsageIdempotencyKey({
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantUserId = null,
  occurredAt = new Date(),
}) {
  const { year, month } = getIndiaYearMonth(occurredAt);

  return [
    // Earlier events can have occupied the monthly key without being counted.
    // The worker still deduplicates both versions by app, role, user, and month.
    "auth-v2",
    tenantId || "global",
    appId || "global",
    tenantRoleId || "global",
    tenantUserId || "global",
    year,
    month,
  ].join(":");
}

async function recordUsageEvent({
  tenantId,
  appId,
  tenantRoleId = null,
  tenantUserId = null,
  eventType,
  endpointKey = null,
  idempotencyKey = null,
  occurredAt = new Date(),
  meta = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const { year: billingYear, month: billingMonth } = getIndiaYearMonth(occurredAt);
  const normalizedIdempotencyKey = String(
    idempotencyKey || `${eventType}:${tenantId || "global"}:${appId || "global"}:${tenantRoleId || "global"}:${tenantUserId || "global"}:${billingYear}:${billingMonth}`
  ).slice(0, 191);

  if (isSandboxDatabase()) {
    return {
      affectedRows: 0,
      billingYear,
      billingMonth,
      idempotencyKey: normalizedIdempotencyKey,
      skipped: true,
      reason: "sandbox_usage_disabled",
    };
  }

  const metaJson = meta === null || meta === undefined ? null : typeof meta === "string" ? meta : JSON.stringify(meta);

  const [result] = await pool.execute(
    `INSERT IGNORE INTO UsageEvents
      (tenant_id, app_id, tenant_role_id, tenant_user_id, event_type, endpoint_key, idempotency_key,
       billing_year, billing_month, occurred_at, meta_json, processed_at,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [
      tenantId,
      appId,
      tenantRoleId,
      tenantUserId,
      eventType,
      endpointKey,
      normalizedIdempotencyKey,
      billingYear,
      billingMonth,
      occurredAt,
      metaJson,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  return {
    affectedRows: result.affectedRows || 0,
    billingYear,
    billingMonth,
    idempotencyKey: normalizedIdempotencyKey,
  };
}

module.exports = {
  buildAuthUsageIdempotencyKey,
  getIndiaYearMonth,
  isSandboxDatabase,
  recordUsageEvent,
};
