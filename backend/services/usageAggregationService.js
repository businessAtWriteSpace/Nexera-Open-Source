const pool = require("../config/db");
const { getIndiaYearMonth } = require("./usageEventService");

const DEFAULT_BATCH_SIZE = Number(process.env.USAGE_AGGREGATION_BATCH_SIZE || 500);

const AUTH_USAGE_EVENT_TYPES = new Set([
  "tenant_user.login_password",
  "tenant_user.login_otp",
  "tenant_user.login_passkey",
  "tenant_user.login_google",
  "tenant_user.login_apple",
  "tenant_user.login_facebook",
  "tenant_user.signup_completed",
  "tenant_user.signup_verified",
  // Keep accepting older events that are already in the queue.
  "auth.developer_login_success",
  "auth.tenant_login_success",
  "auth.tenant_signup_verified",
  "auth.tenant_signup_completed",
  "auth.login_otp_verified",
  "auth.tenant_login_otp_verified",
  "auth.refresh_continued",
]);

function parseMetaJson(metaJson) {
  if (!metaJson) {
    return null;
  }

  if (typeof metaJson === "object") {
    return metaJson;
  }

  try {
    return JSON.parse(metaJson);
  } catch (error) {
    return null;
  }
}

function isAuthUsageEvent(eventType) {
  return AUTH_USAGE_EVENT_TYPES.has(String(eventType || ""));
}

function isEndpointUsageEvent(event) {
  return Boolean(event.endpoint_key);
}

async function upsertMonthlyActiveUser({
  conn,
  tenantId,
  appId,
  tenantRoleId,
  tenantUserId,
  billingYear,
  billingMonth,
  eventAt,
}) {
  const [insertResult] = await conn.execute(
    `INSERT IGNORE INTO RoleMonthlyActiveUsers
      (tenant_id, app_id, tenant_role_id, tenant_user_id, billing_year, billing_month, first_event_at, last_event_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [tenantId, appId, tenantRoleId, tenantUserId, billingYear, billingMonth, eventAt, eventAt]
  );

  const inserted = (insertResult.affectedRows || 0) > 0;

  if (!inserted) {
    await conn.execute(
      `UPDATE RoleMonthlyActiveUsers
       SET last_event_at = GREATEST(COALESCE(last_event_at, ?), ?)
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?
         AND tenant_user_id = ?
         AND billing_year = ?
         AND billing_month = ?`,
      [eventAt, eventAt, tenantId, appId, tenantRoleId, tenantUserId, billingYear, billingMonth]
    );
  }

  return inserted;
}

async function bumpRoleMonthlyUsage({
  conn,
  tenantId,
  appId,
  tenantRoleId,
  billingYear,
  billingMonth,
  eventAt,
  activeUserDelta,
}) {
  await conn.execute(
    `INSERT INTO RoleMonthlyUsage
      (tenant_id, app_id, tenant_role_id, billing_year, billing_month, active_user_count, first_event_at, last_event_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       active_user_count = active_user_count + VALUES(active_user_count),
       first_event_at = CASE
         WHEN first_event_at IS NULL OR VALUES(first_event_at) < first_event_at THEN VALUES(first_event_at)
         ELSE first_event_at
       END,
       last_event_at = CASE
         WHEN last_event_at IS NULL OR VALUES(last_event_at) > last_event_at THEN VALUES(last_event_at)
         ELSE last_event_at
       END`,
    [tenantId, appId, tenantRoleId, billingYear, billingMonth, activeUserDelta ? 1 : 0, eventAt, eventAt]
  );
}

async function bumpEndpointUsageCounter({
  conn,
  tenantId,
  appId,
  tenantRoleId,
  endpointKey,
  billingYear,
  billingMonth,
  eventAt,
  successCountDelta = 1,
  failureCountDelta = 0,
}) {
  await conn.execute(
    `INSERT INTO EndpointUsageCounters
      (tenant_id, app_id, tenant_role_id, endpoint_key, billing_year, billing_month, call_count, success_count, failure_count)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON DUPLICATE KEY UPDATE
       call_count = call_count + 1,
       success_count = success_count + VALUES(success_count),
       failure_count = failure_count + VALUES(failure_count),
       updated_at = NOW()`,
    [tenantId, appId, tenantRoleId, endpointKey, billingYear, billingMonth, successCountDelta, failureCountDelta]
  );
}

async function processUsageEventBatch(batchSize = DEFAULT_BATCH_SIZE) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 0) {
    throw new RangeError("Usage aggregation batch size must be a nonnegative integer.");
  }
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // MySQL requires an integer LIMIT, while mysql2 binds JS numbers as DOUBLE in prepared statements.
    const [events] = await conn.query(
      `SELECT usage_event_id, tenant_id, app_id, tenant_role_id, tenant_user_id, event_type, endpoint_key,
              billing_year, billing_month, occurred_at, meta_json
       FROM UsageEvents
       WHERE processed_at IS NULL
         AND created_via_test_credentials = 0
       ORDER BY usage_event_id ASC
       LIMIT ?`,
      [batchSize]
    );

    if (!events.length) {
      await conn.commit();
      return { processedEvents: 0, activeUsers: 0, endpointEvents: 0 };
    }

    let activeUsers = 0;
    let endpointEvents = 0;

    for (const event of events) {
      const meta = parseMetaJson(event.meta_json);
      const billingYear = Number(event.billing_year);
      const billingMonth = Number(event.billing_month);
      const occurredAt = event.occurred_at;

      if (
        isAuthUsageEvent(event.event_type) &&
        event.tenant_id && event.app_id && event.tenant_role_id && event.tenant_user_id
      ) {
        const inserted = await upsertMonthlyActiveUser({
          conn,
          tenantId: event.tenant_id,
          appId: event.app_id,
          tenantRoleId: event.tenant_role_id,
          tenantUserId: event.tenant_user_id,
          billingYear,
          billingMonth,
          eventAt: occurredAt,
        });

        if (inserted) {
          activeUsers += 1;
          await bumpRoleMonthlyUsage({
            conn,
            tenantId: event.tenant_id,
            appId: event.app_id,
            tenantRoleId: event.tenant_role_id,
            billingYear,
            billingMonth,
            eventAt: occurredAt,
            activeUserDelta: true,
          });
        }
      }

      if (isEndpointUsageEvent(event)) {
        const isFailure = Boolean(meta && (meta.success === false || meta.status === "failure" || meta.statusCode >= 400));
        await bumpEndpointUsageCounter({
          conn,
          tenantId: event.tenant_id,
          appId: event.app_id,
          tenantRoleId: event.tenant_role_id,
          endpointKey: event.endpoint_key,
          billingYear,
          billingMonth,
          eventAt: occurredAt,
          successCountDelta: isFailure ? 0 : 1,
          failureCountDelta: isFailure ? 1 : 0,
        });
        endpointEvents += 1;
      }
    }

    const processedIds = events.map((event) => event.usage_event_id);
    await conn.query(
      `UPDATE UsageEvents
       SET processed_at = NOW()
       WHERE usage_event_id IN (?)`,
      [processedIds]
    );

    await conn.commit();

    return {
      processedEvents: events.length,
      activeUsers,
      endpointEvents,
      lastEventId: events[events.length - 1]?.usage_event_id || null,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function runUsageAggregationWorker({ maxBatches = 20, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  let processedEvents = 0;
  let activeUsers = 0;
  let endpointEvents = 0;
  let batches = 0;

  while (batches < maxBatches) {
    const result = await processUsageEventBatch(batchSize);
    if (!result.processedEvents) {
      break;
    }

    processedEvents += result.processedEvents;
    activeUsers += result.activeUsers || 0;
    endpointEvents += result.endpointEvents || 0;
    batches += 1;
  }

  return { processedEvents, activeUsers, endpointEvents, batches };
}

async function countUnprocessedUsageEventsForPeriod({ billingYear, billingMonth }) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS total_unprocessed
     FROM UsageEvents
     WHERE billing_year = ?
       AND billing_month = ?
       AND processed_at IS NULL
       AND created_via_test_credentials = 0`,
    [billingYear, billingMonth]
  );

  return Number(rows[0]?.total_unprocessed || 0);
}

module.exports = {
  AUTH_USAGE_EVENT_TYPES,
  countUnprocessedUsageEventsForPeriod,
  getIndiaYearMonth,
  processUsageEventBatch,
  runUsageAggregationWorker,
};
