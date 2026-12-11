const pool = require("../config/db");
const { ensureActiveSigningKey } = require("./tokenService");

const RETENTION_CONFIRMATION = "CLEAN_TEST_DATA_OLDER_THAN_7_DAYS";
const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_RETENTION_HOUR = 0;
const DEFAULT_RETENTION_MINUTE = 0;

let sandboxRetentionTimer = null;

function normalizeEnvValue(value) {
  return String(value || "").trim();
}

function normalizeBoolean(value, defaultValue = false) {
  const normalized = normalizeEnvValue(value).toLowerCase();

  if (!normalized) {
    return defaultValue;
  }

  return ["1", "true", "yes", "on"].includes(normalized);
}

function normalizeInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function getSandboxDatabaseConfig(env = process.env) {
  return {
    dbName: normalizeEnvValue(pool.resolveActiveDatabaseName?.(env)),
    configuredDbName: normalizeEnvValue(env.DB_NAME),
  };
}

function getSandboxRetentionConfig(env = process.env) {
  return {
    ...getSandboxDatabaseConfig(env),
    enabled: normalizeBoolean(
      env.TEST_DATA_RETENTION_ENABLED ?? env.SANDBOX_DATA_RETENTION_ENABLED,
      false
    ),
    confirmation: normalizeEnvValue(
      env.TEST_DATA_RETENTION_CONFIRM ?? env.SANDBOX_DATA_RETENTION_CONFIRM
    ),
    retentionDays: normalizeInteger(
      env.TEST_DATA_RETENTION_DAYS ?? env.SANDBOX_DATA_RETENTION_DAYS,
      DEFAULT_RETENTION_DAYS
    ),
    hour: normalizeInteger(
      env.TEST_DATA_RETENTION_RUN_HOUR ?? env.SANDBOX_DATA_RETENTION_RUN_HOUR,
      DEFAULT_RETENTION_HOUR
    ),
    minute: normalizeInteger(
      env.TEST_DATA_RETENTION_RUN_MINUTE ?? env.SANDBOX_DATA_RETENTION_RUN_MINUTE,
      DEFAULT_RETENTION_MINUTE
    ),
    reseedSigningKey: normalizeBoolean(
      env.TEST_DATA_RETENTION_RESEED_SIGNING_KEY ?? env.SANDBOX_DATA_RETENTION_RESEED_SIGNING_KEY,
      true
    ),
  };
}

function assertSandboxDatabaseTarget(config = getSandboxDatabaseConfig()) {
  if (!config.dbName) {
    throw new Error("Refusing test-data cleanup because the active database could not be resolved.");
  }

  return { allowed: true, reason: "single_database_allowed" };
}

function assertSandboxRetentionSafety(config = getSandboxRetentionConfig()) {
  if (!config.enabled) {
    return { allowed: false, reason: "test_data_retention_disabled" };
  }

  assertSandboxDatabaseTarget(config);

  if (config.confirmation !== RETENTION_CONFIRMATION) {
    throw new Error(`Refusing test-data cleanup without TEST_DATA_RETENTION_CONFIRM=${RETENTION_CONFIRMATION}`);
  }

  if (!Number.isInteger(config.retentionDays) || config.retentionDays < 1) {
    throw new Error("Refusing test-data cleanup because TEST_DATA_RETENTION_DAYS must be at least 1.");
  }

  return { allowed: true, reason: "test_data_retention_allowed" };
}

async function deleteRows(label, sql, params = []) {
  const [result] = await pool.execute(sql, params);
  return { label, deletedRows: result.affectedRows || 0 };
}

function mergeResults(results) {
  return results.reduce(
    (acc, result) => {
      acc.deletedRows += result.deletedRows || 0;
      acc.updatedRows += result.updatedRows || 0;
      acc.steps.push(result);
      return acc;
    },
    { deletedRows: 0, updatedRows: 0, steps: [] }
  );
}

function buildExpiredTestWhere(alias = null, retentionDays = DEFAULT_RETENTION_DAYS) {
  const prefix = alias ? `${alias}.` : "";
  const days = Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS);
  return `${prefix}created_via_test_credentials = 1
    AND COALESCE(${prefix}test_data_expires_at, DATE_ADD(${prefix}created_at, INTERVAL ${days} DAY)) < NOW()`;
}

async function cleanupExpiredTestSessions(retentionDays) {
  const expiredSessionWhere = buildExpiredTestWhere("s", retentionDays);

  return [
    await deleteRows(
      "expired test sessions: refresh tokens",
      `DELETE rt
       FROM RefreshTokens rt
       INNER JOIN Sessions s ON s.session_id = rt.session_id
       WHERE ${expiredSessionWhere}`
    ),
    await deleteRows(
      "expired test sessions: issued tokens",
      `DELETE it
       FROM IssuedTokens it
       INNER JOIN Sessions s ON s.session_id = it.session_id
       WHERE ${expiredSessionWhere}`
    ),
    await deleteRows(
      "expired test sessions: revocation events",
      `DELETE re
       FROM RevocationEvents re
       INNER JOIN Sessions s ON s.session_id = re.session_id
       WHERE ${expiredSessionWhere}`
    ),
    await deleteRows(
      "expired test sessions: validation audit logs",
      `DELETE val
       FROM ValidationAuditLogs val
       INNER JOIN Sessions s ON s.session_id = val.session_id
       WHERE ${expiredSessionWhere}`
    ),
    await deleteRows(
      "expired test sessions",
      `DELETE s
       FROM Sessions s
       WHERE ${expiredSessionWhere}`
    ),
  ];
}

async function cleanupExpiredTestTenantUserSessions(retentionDays) {
  const expiredUserWhere = buildExpiredTestWhere("tu", retentionDays);

  return [
    await deleteRows(
      "expired test users: refresh tokens",
      `DELETE rt
       FROM RefreshTokens rt
       INNER JOIN Sessions s ON s.session_id = rt.session_id
       INNER JOIN TenantUsers tu ON s.user_role = 'tenant_user' AND tu.tenant_user_id = s.user_id
       WHERE ${expiredUserWhere}`
    ),
    await deleteRows(
      "expired test users: issued tokens by session",
      `DELETE it
       FROM IssuedTokens it
       INNER JOIN Sessions s ON s.session_id = it.session_id
       INNER JOIN TenantUsers tu ON s.user_role = 'tenant_user' AND tu.tenant_user_id = s.user_id
       WHERE ${expiredUserWhere}`
    ),
    await deleteRows(
      "expired test users: revocation events by session",
      `DELETE re
       FROM RevocationEvents re
       INNER JOIN Sessions s ON s.session_id = re.session_id
       INNER JOIN TenantUsers tu ON s.user_role = 'tenant_user' AND tu.tenant_user_id = s.user_id
       WHERE ${expiredUserWhere}`
    ),
    await deleteRows(
      "expired test users: validation audit logs by session",
      `DELETE val
       FROM ValidationAuditLogs val
       INNER JOIN Sessions s ON s.session_id = val.session_id
       INNER JOIN TenantUsers tu ON s.user_role = 'tenant_user' AND tu.tenant_user_id = s.user_id
       WHERE ${expiredUserWhere}`
    ),
    await deleteRows(
      "expired test users: sessions",
      `DELETE s
       FROM Sessions s
       INNER JOIN TenantUsers tu ON s.user_role = 'tenant_user' AND tu.tenant_user_id = s.user_id
       WHERE ${expiredUserWhere}`
    ),
  ];
}

async function deleteTenantUserColumnRows(tableName, label, retentionDays) {
  return deleteRows(
    label,
    `DELETE target
     FROM ${tableName} target
     INNER JOIN TenantUsers tu ON tu.tenant_user_id = target.tenant_user_id
     WHERE ${buildExpiredTestWhere("tu", retentionDays)}`
  );
}

async function deleteUserRoleRows(tableName, label, retentionDays) {
  return deleteRows(
    label,
    `DELETE target
     FROM ${tableName} target
     INNER JOIN TenantUsers tu ON target.user_role = 'tenant_user' AND tu.tenant_user_id = target.user_id
     WHERE ${buildExpiredTestWhere("tu", retentionDays)}`
  );
}

async function deleteActorRows(tableName, label, retentionDays) {
  return deleteRows(
    label,
    `DELETE target
     FROM ${tableName} target
     INNER JOIN TenantUsers tu ON target.actor_role = 'tenant_user' AND tu.tenant_user_id = target.actor_id
     WHERE ${buildExpiredTestWhere("tu", retentionDays)}`
  );
}

async function cleanupExpiredTestTenantUsers(retentionDays) {
  const results = [];
  const expiredUserWhere = buildExpiredTestWhere("tu", retentionDays);

  results.push(...(await cleanupExpiredTestTenantUserSessions(retentionDays)));

  results.push(
    await deleteRows(
      "expired test users: webhook deliveries",
      `DELETE wd
       FROM WebhookDeliveries wd
       INNER JOIN AuthEvents ae ON ae.auth_event_id = wd.auth_event_id
       INNER JOIN TenantUsers tu ON ae.actor_role = 'tenant_user' AND tu.tenant_user_id = ae.actor_id
       WHERE ${expiredUserWhere}`
    )
  );

  for (const [tableName, label] of [
    ["UsageEvents", "expired test users: usage events"],
    ["RoleMonthlyActiveUsers", "expired test users: role monthly active users"],
    ["IssuedTokens", "expired test users: issued tokens"],
    ["AuthorizationCodes", "expired test users: authorization codes"],
    ["RevocationEvents", "expired test users: revocation events"],
  ]) {
    results.push(await deleteTenantUserColumnRows(tableName, label, retentionDays));
  }

  for (const [tableName, label] of [
    ["PasswordResetTokens", "expired test users: password reset tokens"],
    ["PendingEmailChanges", "expired test users: pending email changes"],
    ["LoginOtpTokens", "expired test users: login OTP tokens"],
    ["VerificationTokens", "expired test users: verification tokens"],
    ["TotpLoginChallenges", "expired test users: TOTP login challenges"],
    ["UserTotpRecoveryCodes", "expired test users: TOTP recovery codes"],
    ["UserTotpFactors", "expired test users: TOTP factors"],
    ["SecurityEvents", "expired test users: security events"],
    ["UserIdentities", "expired test users: user identities"],
    ["SocialIdentityLinkingTransactions", "expired test users: social linking transactions"],
  ]) {
    results.push(await deleteUserRoleRows(tableName, label, retentionDays));
  }

  for (const [tableName, label] of [
    ["AuditLogs", "expired test users: audit logs"],
    ["AuthEvents", "expired test users: auth events"],
  ]) {
    results.push(await deleteActorRows(tableName, label, retentionDays));
  }

  results.push(
    await deleteRows(
      "expired test tenant users",
      `DELETE tu
       FROM TenantUsers tu
       WHERE ${expiredUserWhere}`
    )
  );

  return results;
}

async function deleteExpiredMarkedRows(tableName, label, retentionDays) {
  return deleteRows(
    label,
    `DELETE FROM ${tableName}
     WHERE ${buildExpiredTestWhere(null, retentionDays)}`
  );
}

async function cleanupExpiredTestRows(retentionDays) {
  const results = [];

  results.push(...(await cleanupExpiredTestSessions(retentionDays)));
  results.push(...(await cleanupExpiredTestTenantUsers(retentionDays)));

  for (const [tableName, label] of [
    ["PendingTenantUserSignups", "expired test pending tenant signups"],
    ["AuthorizationCodes", "expired test authorization codes"],
    ["IssuedTokens", "expired test issued tokens"],
    ["RevocationEvents", "expired test revocation events"],
    ["ValidationAuditLogs", "expired test validation audit logs"],
    ["UsageEvents", "expired test usage events"],
    ["WebhookDeliveries", "expired test webhook deliveries"],
    ["TotpLoginChallenges", "expired test TOTP login challenges"],
    ["UserTotpRecoveryCodes", "expired test TOTP recovery codes"],
    ["UserTotpFactors", "expired test TOTP factors"],
    ["AuthEvents", "expired test auth events"],
    ["AuditLogs", "expired test audit logs"],
  ]) {
    results.push(await deleteExpiredMarkedRows(tableName, label, retentionDays));
  }

  return results;
}

async function runSandboxDataRetentionCleanup() {
  const config = getSandboxRetentionConfig();
  const safety = assertSandboxRetentionSafety(config);

  if (!safety.allowed) {
    return safety;
  }

  const results = await cleanupExpiredTestRows(config.retentionDays);

  if (config.reseedSigningKey) {
    await ensureActiveSigningKey();
  }

  const summary = mergeResults(results);

  return {
    allowed: true,
    database: config.dbName,
    retentionDays: config.retentionDays,
    deletedRows: summary.deletedRows,
    updatedRows: summary.updatedRows,
    steps: summary.steps,
    cleanedAt: new Date().toISOString(),
  };
}

function getNextSandboxRetentionDelayMs(hour, minute) {
  const now = new Date();
  const nextRun = new Date(now);
  nextRun.setHours(hour, minute, 0, 0);

  if (nextRun <= now) {
    nextRun.setDate(nextRun.getDate() + 1);
  }

  return nextRun.getTime() - now.getTime();
}

function clearSandboxRetentionTimer() {
  if (sandboxRetentionTimer) {
    clearTimeout(sandboxRetentionTimer);
    sandboxRetentionTimer = null;
  }
}

function startSandboxRetentionJob() {
  clearSandboxRetentionTimer();

  const config = getSandboxRetentionConfig();
  const safety = assertSandboxRetentionSafety(config);

  if (!safety.allowed) {
    return safety;
  }

  const scheduleNextRun = () => {
    sandboxRetentionTimer = setTimeout(async () => {
      try {
        const result = await runSandboxDataRetentionCleanup();
        console.log("[test-data-retention] cleanup completed:", result);
      } catch (error) {
        console.error("[test-data-retention] cleanup failed:", error);
      } finally {
        scheduleNextRun();
      }
    }, getNextSandboxRetentionDelayMs(config.hour, config.minute));

    sandboxRetentionTimer.unref?.();
  };

  scheduleNextRun();

  return {
    allowed: true,
    scheduled: true,
    hour: config.hour,
    minute: config.minute,
    database: config.dbName,
    retentionDays: config.retentionDays,
  };
}

module.exports = {
  RETENTION_CONFIRMATION,
  assertSandboxDatabaseTarget,
  assertSandboxRetentionSafety,
  clearSandboxRetentionTimer,
  getSandboxDatabaseConfig,
  getSandboxRetentionConfig,
  runSandboxDataRetentionCleanup,
  startSandboxRetentionJob,
};
