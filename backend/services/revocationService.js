const pool = require("../config/db");
const { normalizePublicTenantUserId, normalizePublicSessionId } = require("../utils/publicIds");

const ACTIVE_CACHE_TTL_SECONDS = Number(process.env.REVOCATION_CHECK_CACHE_TTL_SECONDS || 30);
const INACTIVE_CACHE_TTL_SECONDS = 0;
const MAX_FEED_LIMIT = 500;

const REVOCATION_EVENT_TYPES = new Set([
  "session_revoked",
  "user_disabled",
  "user_banned",
  "user_suspended",
  "user_deleted",
  "user_locked",
  "role_disabled",
  "app_disabled",
  "app_archived",
  "app_service_stopped",
  "tenant_disabled",
  "tenant_suspended",
  "tenant_service_stopped",
  "billing_service_stopped",
  "refresh_family_revoked",
  "refresh_family_compromised",
]);

const SESSION_REASON_CODES = new Set([
  "none",
  "logout",
  "logout_all",
  "user_disabled",
  "role_disabled",
  "app_disabled",
  "tenant_disabled",
  "billing_stop",
  "service_stop",
  "compromised",
  "expired",
  "admin_action",
  "other",
]);

const REFRESH_REASON_CODES = new Set([
  "none",
  "rotation",
  "logout",
  "logout_all",
  "reuse_detected",
  "session_revoked",
  "user_disabled",
  "role_disabled",
  "app_disabled",
  "tenant_disabled",
  "billing_stop",
  "service_stop",
  "compromised",
  "expired",
  "admin_action",
  "other",
]);

const APP_SCOPE_EVENT_TYPES = [
  "app_disabled",
  "app_archived",
  "app_service_stopped",
  "billing_service_stopped",
];

const TENANT_SCOPE_EVENT_TYPES = [
  "tenant_disabled",
  "tenant_suspended",
  "tenant_service_stopped",
  "billing_service_stopped",
];

const USER_SCOPE_EVENT_TYPES = [
  "user_disabled",
  "user_banned",
  "user_suspended",
  "user_deleted",
  "user_locked",
];

function parsePositiveId(value) {
  const normalized = String(value || "").trim().replace(/^(app|tenant|role|ses|session|user|tusr)_/i, "");
  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function encodeCursor(value) {
  const id = parsePositiveId(value);
  return id ? `rev_${Buffer.from(String(id)).toString("base64url")}` : null;
}

function parseCursor(value) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    return null;
  }

  if (normalized.startsWith("rev_")) {
    try {
      return parsePositiveId(Buffer.from(normalized.slice(4), "base64url").toString("utf8"));
    } catch (error) {
      return null;
    }
  }

  return parsePositiveId(normalized);
}

function resolveSessionIdentifier(value) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    return { sessionId: null, publicSessionId: null };
  }

  const publicSessionId = normalizePublicSessionId(normalized);
  if (publicSessionId) {
    return { sessionId: null, publicSessionId };
  }

  const sessionId = parsePositiveId(normalized);
  return {
    sessionId,
    publicSessionId: null,
  };
}

function parseLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return 100;
  }
  return Math.min(parsed, MAX_FEED_LIMIT);
}

function parseDateCandidate(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === "number" || /^\d+$/.test(String(value).trim())) {
    const numeric = Number(value);
    const milliseconds = numeric < 100000000000 ? numeric * 1000 : numeric;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function toIso(value) {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function safeJsonParse(value) {
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function mapUserStatusToRevocationEventType(status) {
  const normalized = String(status || "").trim().toLowerCase();

  if (normalized === "banned") return "user_banned";
  if (normalized === "suspended") return "user_suspended";
  if (normalized === "disabled") return "user_disabled";
  if (normalized === "deleted") return "user_deleted";
  if (normalized === "locked") return "user_locked";

  return null;
}

function mapTenantStatusToRevocationEventType(status) {
  const normalized = String(status || "").trim().toLowerCase();

  if (normalized === "disabled") return "tenant_disabled";
  if (normalized === "suspended") return "tenant_suspended";
  if (normalized === "stopped" || normalized === "service_stopped") return "tenant_service_stopped";

  return null;
}

function normalizeRevocationReasonForSession(reasonCode = "other") {
  const normalized = String(reasonCode || "other").trim().toLowerCase();

  if (SESSION_REASON_CODES.has(normalized)) {
    return normalized;
  }

  if (normalized.startsWith("user_")) return "user_disabled";
  if (normalized.startsWith("role_")) return "role_disabled";
  if (normalized.startsWith("app_")) return "app_disabled";
  if (normalized.startsWith("tenant_")) return "tenant_disabled";
  if (normalized.includes("billing")) return "billing_stop";
  if (normalized.includes("service")) return "service_stop";
  if (normalized.includes("compromised")) return "compromised";

  return "other";
}

function normalizeRevocationReasonForRefreshToken(reasonCode = "other") {
  const normalized = String(reasonCode || "other").trim().toLowerCase();

  if (REFRESH_REASON_CODES.has(normalized)) {
    return normalized;
  }

  if (normalized.startsWith("user_")) return "user_disabled";
  if (normalized.startsWith("role_")) return "role_disabled";
  if (normalized.startsWith("app_")) return "app_disabled";
  if (normalized.startsWith("tenant_")) return "tenant_disabled";
  if (normalized.includes("billing")) return "billing_stop";
  if (normalized.includes("service")) return "service_stop";
  if (normalized.includes("compromised")) return "compromised";

  return "other";
}

function buildEvent(row) {
  return {
    cursor: encodeCursor(row.revocation_event_id),
    publicSessionId: row.public_session_id || null,
    public_session_id: row.public_session_id || null,
    jti: row.jti,
    eventType: row.event_type,
    reasonCode: row.reason_code,
    reasonDetail: row.reason_detail,
    occurredAt: toIso(row.occurred_at),
    createdAt: toIso(row.created_at),
    meta: safeJsonParse(row.meta_json),
  };
}

async function emitRevocationEvent({
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantUserId = null,
  sessionId = null,
  refreshTokenFamily = null,
  jti = null,
  eventType,
  reasonCode = null,
  reasonDetail = null,
  occurredAt = new Date(),
  meta = null,
}) {
  if (!REVOCATION_EVENT_TYPES.has(eventType)) {
    throw new Error(`Unsupported revocation event type: ${eventType}`);
  }

  const metaJson = meta === null || meta === undefined ? null : JSON.stringify(meta);

  const [result] = await pool.execute(
    `INSERT INTO RevocationEvents
      (tenant_id, app_id, tenant_role_id, tenant_user_id, session_id, refresh_token_family,
       jti, event_type, reason_code, reason_detail, occurred_at, meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId || null,
      appId || null,
      tenantRoleId || null,
      tenantUserId || null,
      sessionId || null,
      refreshTokenFamily || null,
      jti || null,
      eventType,
      reasonCode || null,
      reasonDetail || null,
      occurredAt,
      metaJson,
    ]
  );

  return result.insertId;
}

async function emitRevocationEvents(events = []) {
  const eventIds = [];
  for (const event of events) {
    eventIds.push(await emitRevocationEvent(event));
  }
  return eventIds;
}

async function listRevocationEvents({ tenantId, appId, cursor = null, since = null, limit = 100 }) {
  const normalizedTenantId = parsePositiveId(tenantId);
  const normalizedAppId = parsePositiveId(appId);

  if (!normalizedTenantId || !normalizedAppId) {
    const error = new Error("Tenant id and app id are required.");
    error.statusCode = 400;
    throw error;
  }

  const normalizedCursor = parseCursor(cursor);
  const normalizedSince = parseDateCandidate(since);
  const normalizedLimit = parseLimit(limit);
  const filters = ["tenant_id = ?", "(app_id = ? OR app_id IS NULL)"];
  const values = [normalizedTenantId, normalizedAppId];

  if (cursor !== null && cursor !== undefined && cursor !== "" && !normalizedCursor) {
      const error = new Error("Cursor is invalid.");
    error.statusCode = 400;
    throw error;
  }

  if (normalizedCursor) {
    filters.push("revocation_event_id > ?");
    values.push(normalizedCursor);
  }

  if (since !== null && since !== undefined && since !== "") {
    if (!normalizedSince) {
      const error = new Error("Since must be a valid ISO timestamp or epoch value.");
      error.statusCode = 400;
      throw error;
    }
    filters.push("occurred_at >= ?");
    values.push(normalizedSince);
  }

  values.push(normalizedLimit);

  const [rows] = await pool.query(
    `SELECT re.*, s.public_session_id
     FROM RevocationEvents re
     LEFT JOIN Sessions s ON s.session_id = re.session_id
     WHERE ${filters.map((filter) => filter.replace(/\btenant_id\b/g, "re.tenant_id").replace(/\bapp_id\b/g, "re.app_id").replace(/\brevocation_event_id\b/g, "re.revocation_event_id").replace(/\boccurred_at\b/g, "re.occurred_at")).join(" AND ")}
     ORDER BY re.revocation_event_id ASC
     LIMIT ?`,
    values
  );

  const items = rows.map(buildEvent);
  const nextCursor = items.length ? items[items.length - 1].cursor : encodeCursor(normalizedCursor);

  return {
    items,
    next_cursor: nextCursor,
    limit: normalizedLimit,
  };
}

async function getIssuedTokenContext({ tenantId, appId, jti }) {
  if (!jti) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT jti, tenant_id, app_id, tenant_role_id, tenant_user_id, session_id, issued_at
     FROM IssuedTokens
     WHERE jti = ?
       AND tenant_id = ?
       AND app_id = ?
     LIMIT 1`,
    [jti, tenantId, appId]
  );

  return rows[0] || null;
}

async function getIssuedTokenContextBySubject({ tenantId, appId, subject }) {
  const normalizedSubject = String(subject || "").trim();
  if (!normalizedSubject) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT jti, tenant_id, app_id, tenant_role_id, tenant_user_id, session_id, issued_at
     FROM IssuedTokens
     WHERE subject = ?
       AND tenant_id = ?
       AND app_id = ?
       AND tenant_user_id IS NOT NULL
     ORDER BY issued_at DESC
     LIMIT 1`,
    [normalizedSubject, tenantId, appId]
  );

  return rows[0] || null;
}

async function getTenantUserContextBySubject({ tenantId, appId, subject }) {
  const publicUserId = normalizePublicTenantUserId(subject);
  if (!publicUserId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_user_id
     FROM TenantUsers
     WHERE public_user_id = ?
       AND tenant_id = ?
       AND app_id = ?
     LIMIT 1`,
    [publicUserId, tenantId, appId]
  );

  return rows[0] || null;
}

async function checkRevocation({ tenantId, appId, sessionId = null, publicRoleId = null, sub = null, jti = null, iat = null }) {
  const normalizedTenantId = parsePositiveId(tenantId);
  const normalizedAppId = parsePositiveId(appId);

  if (!normalizedTenantId || !normalizedAppId) {
    const error = new Error("Tenant id and app id are required.");
    error.statusCode = 400;
    throw error;
  }

  const tokenContext =
    (await getIssuedTokenContext({
      tenantId: normalizedTenantId,
      appId: normalizedAppId,
      jti: jti ? String(jti).trim() : null,
    })) ||
    (await getIssuedTokenContextBySubject({
      tenantId: normalizedTenantId,
      appId: normalizedAppId,
      subject: sub,
    }));
  const subjectContext = await getTenantUserContextBySubject({
    tenantId: normalizedTenantId,
    appId: normalizedAppId,
    subject: sub,
  });
  const sessionIdentifier = resolveSessionIdentifier(sessionId || tokenContext?.session_id);
  let normalizedSessionId = sessionIdentifier.sessionId;
  if (!normalizedSessionId && sessionIdentifier.publicSessionId) {
    const [sessionRows] = await pool.execute(
      `SELECT session_id
       FROM Sessions
       WHERE public_session_id = ?
       LIMIT 1`,
      [sessionIdentifier.publicSessionId]
    );
    normalizedSessionId = parsePositiveId(sessionRows[0]?.session_id || null);
  }
  const normalizedTenantUserId = parsePositiveId(subjectContext?.tenant_user_id) || parsePositiveId(tokenContext?.tenant_user_id);
  const normalizedJti = String(jti || "").trim();
  const issuedAt = parseDateCandidate(iat) || parseDateCandidate(tokenContext?.issued_at);
  const filters = ["tenant_id = ?", "(app_id = ? OR app_id IS NULL)"];
  const values = [normalizedTenantId, normalizedAppId];
  const identityFilters = [];

  if (issuedAt) {
    filters.push("occurred_at >= ?");
    values.push(issuedAt);
  }

  if (normalizedSessionId) {
    identityFilters.push("session_id = ?");
    values.push(normalizedSessionId);
  }

  if (normalizedJti) {
    identityFilters.push("jti = ?");
    values.push(normalizedJti);
  }

  if (normalizedTenantUserId) {
    identityFilters.push(`(tenant_user_id = ? AND event_type IN (${USER_SCOPE_EVENT_TYPES.map(() => "?").join(", ")}))`);
    values.push(normalizedTenantUserId, ...USER_SCOPE_EVENT_TYPES);
  }

  identityFilters.push(`(app_id = ? AND event_type IN (${APP_SCOPE_EVENT_TYPES.map(() => "?").join(", ")}))`);
  values.push(normalizedAppId, ...APP_SCOPE_EVENT_TYPES);
  identityFilters.push(`(app_id IS NULL AND event_type IN (${TENANT_SCOPE_EVENT_TYPES.map(() => "?").join(", ")}))`);
  values.push(...TENANT_SCOPE_EVENT_TYPES);

  const [rows] = await pool.execute(
    `SELECT *
     FROM RevocationEvents
     WHERE ${filters.join(" AND ")}
       AND (${identityFilters.join(" OR ")})
     ORDER BY revocation_event_id DESC
     LIMIT 1`,
    values
  );

  const event = rows[0] ? buildEvent(rows[0]) : null;

  return {
    revoked: Boolean(event),
    reason: event?.eventType || null,
    cache_ttl_seconds: event ? INACTIVE_CACHE_TTL_SECONDS : ACTIVE_CACHE_TTL_SECONDS,
    checked_at: new Date().toISOString(),
    event,
  };
}

module.exports = {
  REVOCATION_EVENT_TYPES,
  checkRevocation,
  emitRevocationEvent,
  emitRevocationEvents,
  listRevocationEvents,
  mapTenantStatusToRevocationEventType,
  mapUserStatusToRevocationEventType,
  normalizeRevocationReasonForRefreshToken,
  normalizeRevocationReasonForSession,
};
