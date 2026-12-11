const pool = require("../config/db");
const { getCleanupJobStatus } = require("../services/cleanupJobsService");
const {
  getOperationalAlerts,
  getOperationalMetricsSnapshot,
  recordOperationalEvent,
} = require("../services/operationsService");
const { verifyValidationSchemaIntegrity } = require("../services/bootstrapService");
const { getSigningKeyReadiness } = require("../services/tokenService");
const { validateProductionSecurityConfig } = require("../utils/securityConfig");

const REQUIRED_ENV_KEYS = [
  "DB_HOST",
  "DB_USER",
  "DB_NAME",
  "JWT_SECRET",
  "SIGNING_KEY_ENCRYPTION_SECRET",
];

function safeErrorMessage(error) {
  if (process.env.NODE_ENV === "production") {
    return "Check failed.";
  }

  return error?.message || "Check failed.";
}

function getRequiredEnvCheck() {
  const missing = REQUIRED_ENV_KEYS.filter((key) => !String(process.env[key] || "").trim());
  const productionSecurity = validateProductionSecurityConfig();
  const errors = [...missing.map((key) => `${key} is required.`), ...productionSecurity.errors];

  return {
    ok: errors.length === 0,
    missing,
    warnings: productionSecurity.warnings,
    errors: process.env.NODE_ENV === "production" ? [] : errors,
  };
}

async function getDatabaseCheck() {
  const connection = await pool.getConnection();

  try {
    await connection.ping();
    return { ok: true };
  } finally {
    connection.release();
  }
}

async function getSchemaCheck() {
  await verifyValidationSchemaIntegrity();
  return { ok: true };
}

async function getHealth(req, res) {
  try {
    return res.status(200).json({
      status: "ok",
      service: "nexera-backend",
      checkedAt: new Date().toISOString(),
      roles: ["admin", "developer", "tenant_user"],
    });
  } catch (error) {
    return res.status(500).json({ status: "error", message: safeErrorMessage(error) });
  }
}

async function getReadiness(req, res) {
  const checks = {
    env: getRequiredEnvCheck(),
    database: { ok: false },
    schema: { ok: false },
    signingKey: { ready: false },
    cleanupJobs: getCleanupJobStatus(),
  };

  try {
    checks.database = await getDatabaseCheck();
  } catch (error) {
    recordOperationalEvent("db_error", {
      source: "readiness_database_check",
      reason: error?.code || error?.message,
    });
    checks.database = { ok: false, error: safeErrorMessage(error) };
  }

  try {
    checks.schema = await getSchemaCheck();
  } catch (error) {
    recordOperationalEvent("migration_failure", {
      source: "readiness_schema_check",
      reason: error?.message || "schema_integrity_failed",
    });
    checks.schema = { ok: false, error: safeErrorMessage(error) };
  }

  try {
    checks.signingKey = await getSigningKeyReadiness({ validatePrivateKey: true });
  } catch (error) {
    recordOperationalEvent("signing_key_error", {
      source: "readiness_signing_key_check",
      code: error?.code,
      reason: error?.message,
    });
    checks.signingKey = { ready: false, reason: "check_failed", error: safeErrorMessage(error) };
  }

  const ready = Boolean(
    checks.env.ok &&
      checks.database.ok &&
      checks.schema.ok &&
      checks.signingKey.ready
  );
  const alerts = getOperationalAlerts({
    signingKeyReadiness: checks.signingKey,
    cleanupJobs: checks.cleanupJobs,
  });

  return res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    service: "nexera-backend",
    checkedAt: new Date().toISOString(),
    checks,
    alerts,
  });
}

async function getAdminHealth(req, res) {
  const checkedAt = new Date().toISOString();
  const checks = {
    env: getRequiredEnvCheck(),
    database: { ok: false },
    schema: { ok: false },
    signingKey: { ready: false },
  };

  try {
    checks.database = await getDatabaseCheck();
  } catch (error) {
    recordOperationalEvent("db_error", {
      source: "admin_health_database_check",
      reason: error?.code || error?.message,
    });
    checks.database = { ok: false, error: safeErrorMessage(error) };
  }

  try {
    checks.schema = await getSchemaCheck();
  } catch (error) {
    recordOperationalEvent("migration_failure", {
      source: "admin_health_schema_check",
      reason: error?.message || "schema_integrity_failed",
    });
    checks.schema = { ok: false, error: safeErrorMessage(error) };
  }

  try {
    checks.signingKey = await getSigningKeyReadiness({ validatePrivateKey: true });
  } catch (error) {
    recordOperationalEvent("signing_key_error", {
      source: "admin_health_signing_key_check",
      code: error?.code,
      reason: error?.message,
    });
    checks.signingKey = { ready: false, reason: "check_failed", error: safeErrorMessage(error) };
  }

  const cleanupJobs = getCleanupJobStatus();
  const alerts = getOperationalAlerts({
    signingKeyReadiness: checks.signingKey,
    cleanupJobs,
  });

  const ready = Boolean(
    checks.env.ok &&
      checks.database.ok &&
      checks.schema.ok &&
      checks.signingKey.ready
  );

  return res.status(ready ? 200 : 207).json({
    status: ready ? "healthy" : "attention",
    service: "nexera-backend",
    checkedAt,
    server: {
      ok: true,
      uptimeSeconds: Math.floor(process.uptime()),
      nodeEnv: process.env.NODE_ENV || "development",
      appEnv: process.env.APP_ENV || null,
    },
    checks,
    operations: {
      metrics: getOperationalMetricsSnapshot(),
      cleanupJobs,
      alerts,
    },
  });
}

async function getOperations(req, res) {
  const cleanupJobs = getCleanupJobStatus();
  let signingKeyReadiness = null;

  try {
    signingKeyReadiness = await getSigningKeyReadiness({ validatePrivateKey: true });
  } catch (error) {
    signingKeyReadiness = { ready: false, reason: "check_failed", error: safeErrorMessage(error) };
  }

  return res.status(200).json({
    status: "ok",
    metrics: getOperationalMetricsSnapshot(),
    cleanupJobs,
    alerts: getOperationalAlerts({ signingKeyReadiness, cleanupJobs }),
  });
}

module.exports = {
  getAdminHealth,
  getHealth,
  getOperations,
  getReadiness,
  getRequiredEnvCheck,
};
