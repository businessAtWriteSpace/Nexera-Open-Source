const DEFAULT_RECENT_EVENT_LIMIT = Number(process.env.OPERATIONS_RECENT_EVENT_LIMIT || 1000);
const DEFAULT_ALERT_WINDOW_MS = Number(process.env.OPERATIONS_ALERT_WINDOW_MS || 15 * 60 * 1000);
const DEFAULT_VALIDATION_FAILURE_ALERT_THRESHOLD = Number(
  process.env.OPERATIONS_VALIDATION_FAILURE_ALERT_THRESHOLD || 50
);

const MONITORED_EVENT_TYPES = [
  "api_error",
  "login_failure",
  "otp_failure",
  "refresh_failure",
  "validation_failure",
  "db_error",
  "email_failure",
  "billing_failure",
  "webhook_failure",
  "signing_key_error",
  "key_rotation_failure",
  "migration_failure",
  "service_stop_restore_failure",
];

const counters = new Map();
const recentEvents = [];
const startedAt = new Date();

function normalizeEventType(type) {
  const normalized = String(type || "").trim().toLowerCase();
  return MONITORED_EVENT_TYPES.includes(normalized) ? normalized : "api_error";
}

function pickEventMeta(meta = {}) {
  const allowedKeys = [
    "appId",
    "code",
    "method",
    "path",
    "reason",
    "source",
    "statusCode",
    "tenantId",
    "type",
  ];

  return allowedKeys.reduce((picked, key) => {
    if (meta[key] !== undefined && meta[key] !== null && meta[key] !== "") {
      picked[key] = meta[key];
    }
    return picked;
  }, {});
}

function recordOperationalEvent(type, meta = {}) {
  const eventType = normalizeEventType(type);
  const now = new Date();
  const current = counters.get(eventType) || {
    count: 0,
    lastEventAt: null,
    lastMeta: null,
  };

  current.count += 1;
  current.lastEventAt = now.toISOString();
  current.lastMeta = pickEventMeta(meta);
  counters.set(eventType, current);

  recentEvents.push({
    type: eventType,
    occurredAt: current.lastEventAt,
    meta: current.lastMeta,
  });

  while (recentEvents.length > DEFAULT_RECENT_EVENT_LIMIT) {
    recentEvents.shift();
  }

  return current;
}

function countRecentEvents(type, windowMs = DEFAULT_ALERT_WINDOW_MS) {
  const eventType = normalizeEventType(type);
  const cutoff = Date.now() - Math.max(1, Number(windowMs) || DEFAULT_ALERT_WINDOW_MS);

  return recentEvents.filter(
    (event) => event.type === eventType && new Date(event.occurredAt).getTime() >= cutoff
  ).length;
}

function getCountersSnapshot() {
  return MONITORED_EVENT_TYPES.reduce((snapshot, type) => {
    const counter = counters.get(type);
    snapshot[type] = {
      count: counter?.count || 0,
      lastEventAt: counter?.lastEventAt || null,
      lastMeta: counter?.lastMeta || null,
    };
    return snapshot;
  }, {});
}

function getOperationalMetricsSnapshot() {
  return {
    service: "nexera-backend",
    startedAt: startedAt.toISOString(),
    checkedAt: new Date().toISOString(),
    counters: getCountersSnapshot(),
    recentEvents: recentEvents.slice(-25),
  };
}

function pushAlert(alerts, alert) {
  alerts.push({
    severity: alert.severity || "warning",
    code: alert.code,
    message: alert.message,
  });
}

function getOperationalAlerts({
  signingKeyReadiness = null,
  cleanupJobs = [],
  alertWindowMs = DEFAULT_ALERT_WINDOW_MS,
} = {}) {
  const alerts = [];
  const validationFailures = countRecentEvents("validation_failure", alertWindowMs);
  const validationFailureThreshold = Math.max(
    1,
    Number(process.env.OPERATIONS_VALIDATION_FAILURE_ALERT_THRESHOLD) ||
      DEFAULT_VALIDATION_FAILURE_ALERT_THRESHOLD
  );

  if (signingKeyReadiness && !signingKeyReadiness.ready) {
    pushAlert(alerts, {
      severity: "critical",
      code: signingKeyReadiness.reason === "decrypt_failed" ? "signing_key_error" : "no_active_signing_key",
      message:
        signingKeyReadiness.reason === "decrypt_failed"
          ? "Active signing key cannot be decrypted with the current encryption secret."
          : "No active signing key is available.",
    });
  }

  if (validationFailures >= validationFailureThreshold) {
    pushAlert(alerts, {
      severity: "warning",
      code: "high_validation_failure_rate",
      message: "Central validation failures exceeded the configured alert threshold.",
    });
  }

  for (const type of [
    "signing_key_error",
    "key_rotation_failure",
    "migration_failure",
    "service_stop_restore_failure",
  ]) {
    if (countRecentEvents(type, alertWindowMs) > 0) {
      pushAlert(alerts, {
        severity: type === "signing_key_error" || type === "migration_failure" ? "critical" : "warning",
        code: type,
        message: `${type.replace(/_/g, " ")} was recorded inside the alert window.`,
      });
    }
  }

  for (const job of cleanupJobs) {
    if (job.lastStatus === "failed") {
      pushAlert(alerts, {
        severity: "warning",
        code: "cleanup_job_failure",
        message: `${job.jobName} failed during its last run.`,
      });
    }
  }

  return alerts;
}

function resetOperationalMetricsForTests() {
  counters.clear();
  recentEvents.splice(0, recentEvents.length);
}

module.exports = {
  MONITORED_EVENT_TYPES,
  countRecentEvents,
  getOperationalAlerts,
  getOperationalMetricsSnapshot,
  recordOperationalEvent,
  resetOperationalMetricsForTests,
};
