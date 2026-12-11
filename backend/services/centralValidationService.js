const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const { getRefreshTokenRecord } = require("./refreshTokenService");
const { buildPublicSubject, verifyAccessToken } = require("./tokenService");
const { recordOperationalEvent } = require("./operationsService");
const { recordUsageEvent } = require("./usageEventService");
const { getTestDataExpiresAt } = require("./testDataContextService");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const { normalizePublicTenantUserId, normalizePublicSessionId } = require("../utils/publicIds");

const ACTIVE_CACHE_TTL_SECONDS = Number(process.env.CENTRAL_VALIDATION_CACHE_TTL_SECONDS || 30);
const INACTIVE_CACHE_TTL_SECONDS = 0;
const INTERNAL_SESSION_ID = Symbol("internalSessionId");

function attachInternalSessionId(result, sessionId) {
  if (sessionId) {
    Object.defineProperty(result, INTERNAL_SESSION_ID, {
      value: sessionId,
      enumerable: false,
      configurable: true,
    });
  }

  return result;
}

function getInternalSessionId(result) {
  return result?.[INTERNAL_SESSION_ID] || null;
}

function parsePositiveId(value) {
  const normalized = String(value || "").trim().replace(/^(app|ses|session|tenant|user|tusr|role)_/i, "");
  const parsed = Number(normalized);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function toIso(value) {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isExpired(value) {
  if (!value) {
    return false;
  }

  const date = value instanceof Date ? value : new Date(value);
  return !Number.isNaN(date.getTime()) && date.getTime() <= Date.now();
}

function normalizeBoolean(value, fallback = false) {
  if (typeof value === "boolean") {
    return value;
  }

  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function normalizeStringList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || "").trim()).filter(Boolean);
  }

  if (typeof value === "string" && value.trim()) {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }

  return [];
}

function getRequestId(req) {
  return String(
    req?.get?.("x-request-id") ||
      req?.get?.("idempotency-key") ||
      req?.get?.("x-idempotency-key") ||
      ""
  ).trim();
}

function getEndpointKey(req) {
  return `${String(req?.method || "GET").toUpperCase()} ${String(req?.baseUrl || "")}${String(req?.path || req?.originalUrl || "").split("?")[0]}`.slice(0, 190);
}

function getBillingProfileSelectSql() {
  return isSandboxDatabase()
    ? "NULL AS billing_status, 'none' AS billing_service_stop_reason"
    : "tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason";
}

function getBillingProfileJoinSql(tenantAlias) {
  return isSandboxDatabase() ? "" : `LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = ${tenantAlias}.tenant_id`;
}

function buildSubject(role, userId, clientId = null, publicUserId = null) {
  return buildPublicSubject({ role: role || "tenant_user", userId, clientId, publicUserId });
}

function resolveSessionLookup(sessionId) {
  const normalizedText = String(sessionId || "").trim();
  if (!normalizedText) {
    return null;
  }

  const publicSessionId = normalizePublicSessionId(normalizedText);
  if (publicSessionId) {
    return { sessionId: null, publicSessionId };
  }

  const numericSessionId = parsePositiveId(normalizedText);
  if (numericSessionId) {
    return { sessionId: numericSessionId, publicSessionId: null };
  }

  return { sessionId: null, publicSessionId: null };
}

function inactive(reason, extra = {}) {
  return {
    active: false,
    reason,
    cache_ttl_seconds: INACTIVE_CACHE_TTL_SECONDS,
    ...extra,
  };
}

function active(extra = {}) {
  return {
    active: true,
    reason: "active",
    cache_ttl_seconds: ACTIVE_CACHE_TTL_SECONDS,
    ...extra,
  };
}

function resultCode(result) {
  if (result?.allowed === false) {
    return "denied";
  }

  return result?.active ? "allowed" : "denied";
}

async function recordValidationAudit({
  req,
  apiKey,
  endpointKey,
  validationMode,
  result,
  tenantId = null,
  appId = null,
  sessionId = null,
  subject = null,
  jti = null,
}) {
  if (resultCode(result) !== "allowed") {
    recordOperationalEvent("validation_failure", {
      tenantId: tenantId || apiKey?.tenantId || null,
      appId: appId || apiKey?.appId || null,
      source: validationMode,
      reason: result?.reason || "validation_denied",
    });
  }

  try {
    await pool.execute(
      `INSERT INTO ValidationAuditLogs
        (tenant_id, app_id, api_key_record_id, session_id, endpoint_key, validation_mode,
         subject, jti, result, reason_code, cache_ttl_seconds, ip_address, user_agent, request_id,
         created_via_test_credentials, test_data_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        tenantId || apiKey?.tenantId || null,
        appId || apiKey?.appId || null,
        apiKey?.apiKeyRecordId || null,
        sessionId || null,
        endpointKey,
        validationMode,
        subject,
        jti,
        resultCode(result),
        result?.reason || null,
        result?.cache_ttl_seconds ?? null,
        req?.ip || null,
        req?.get?.("user-agent") || null,
        getRequestId(req) || null,
        apiKey?.testCredential ? 1 : 0,
        apiKey?.testCredential ? getTestDataExpiresAt() : null,
      ]
    );
  } catch (error) {
    console.error("Failed to record validation audit:", error);
  }
}

async function recordValidationUsage({
  req,
  endpointKey,
  tenantId,
  appId,
  tenantRoleId = null,
  tenantUserId = null,
}) {
  if (!tenantId || !appId) {
    return;
  }

  try {
    const requestId = getRequestId(req) || crypto.randomUUID();
    await recordUsageEvent({
      tenantId,
      appId,
      tenantRoleId,
      tenantUserId,
      eventType: "integration.validation_request",
      endpointKey,
      idempotencyKey: ["validation", tenantId, appId, tenantRoleId || "global", endpointKey, requestId].join(":"),
      meta: {
        endpointKey,
        requestId,
      },
      createdViaTestCredentials: Boolean(req?.apiKey?.testCredential),
      testDataExpiresAt: req?.apiKey?.testCredential ? getTestDataExpiresAt() : null,
    });
  } catch (error) {
    console.error("Failed to record validation usage event:", error);
  }
}

async function resolveSubjectForApiKey({ sub, apiKey }) {
  const normalizedSubject = String(sub || "").trim();
  if (!normalizedSubject) {
    return null;
  }

  const publicUserId = normalizePublicTenantUserId(normalizedSubject);
  if (publicUserId) {
    const [userRows] = await pool.execute(
      `SELECT tenant_user_id
       FROM TenantUsers
       WHERE public_user_id = ?
         AND tenant_id = ?
         AND app_id = ?
       LIMIT 1`,
      [publicUserId, apiKey?.tenantId, apiKey?.appId]
    );

    if (userRows.length) {
      return {
        role: "tenant_user",
        userId: userRows[0].tenant_user_id,
        publicUserId,
      };
    }
  }

  const [rows] = await pool.execute(
    `SELECT tenant_user_id, subject
     FROM IssuedTokens
     WHERE subject = ?
       AND tenant_id = ?
       AND app_id = ?
       AND tenant_user_id IS NOT NULL
     ORDER BY issued_at DESC
     LIMIT 1`,
    [normalizedSubject, apiKey?.tenantId, apiKey?.appId]
  );

  if (!rows.length) {
    return null;
  }

  return {
    role: "tenant_user",
    userId: rows[0].tenant_user_id,
    publicUserId: normalizePublicTenantUserId(rows[0].subject),
  };
}

function resolveUserInactiveReason(status) {
  const normalized = String(status || "").toLowerCase();

  if (normalized === "banned") return "user_banned";
  if (normalized === "suspended") return "user_suspended";
  if (normalized === "disabled") return "user_disabled";
  if (normalized === "deleted") return "user_deleted";
  if (normalized === "locked") return "user_locked";

  return "user_inactive";
}

function evaluateApplicationState(row) {
  if (!row?.app_id) {
    return inactive("app_not_found");
  }

  if (String(row.app_status || "") !== "active") {
    return inactive("app_disabled");
  }

  if (String(row.app_setup_status || "") !== "active") {
    return inactive("app_not_active");
  }

  if (String(row.app_service_status || "") !== "active") {
    return inactive(row.app_service_status === "stopped" ? "app_service_stopped" : "app_service_not_active");
  }

  if (String(row.tenant_status || "") !== "active") {
    return inactive("tenant_disabled");
  }

  if (String(row.tenant_account_status || "") !== "active") {
    return inactive(row.tenant_account_status === "suspended" ? "tenant_suspended" : "tenant_account_inactive");
  }

  if (String(row.tenant_service_status || "") !== "active") {
    return inactive("tenant_service_stopped");
  }

  if (row.billing_status && String(row.billing_status) !== "active") {
    return inactive(
      row.billing_service_stop_reason === "overdue_invoice" ? "invoice_overdue" : "billing_not_active"
    );
  }

  return null;
}

function evaluateSessionRow(row, { requiredRoleCodes = [], requiredPublicRoleIds = [] } = {}) {
  const appFailure = evaluateApplicationState(row);
  if (appFailure) {
    return appFailure;
  }

  if (String(row.session_status || "") !== "active") {
    if (row.session_status === "compromised") {
      return inactive("session_compromised");
    }

    if (row.session_status === "expired") {
      return inactive("session_expired");
    }

    return inactive("session_revoked");
  }

  if (isExpired(row.session_expires_at)) {
    return inactive("session_expired");
  }

  if (row.user_role !== "tenant_user") {
    return inactive("unsupported_subject");
  }

  if (!row.tenant_user_id) {
    return inactive("user_not_found");
  }

  if (String(row.role_status || "") !== "active") {
    return inactive("role_disabled");
  }

  if (String(row.user_status || "") !== "active") {
    return inactive(resolveUserInactiveReason(row.user_status));
  }

  if (
    requiredPublicRoleIds.length > 0 &&
    !requiredPublicRoleIds.map((id) => String(id)).includes(String(row.public_role_id || ""))
  ) {
    return inactive("role_not_allowed");
  }

  if (
    requiredPublicRoleIds.length === 0 &&
    requiredRoleCodes.length > 0 &&
    !requiredRoleCodes.map((code) => String(code)).includes(String(row.role_code || ""))
  ) {
    return inactive("role_not_allowed");
  }

  return null;
}

function ensureApiKeyScopeMatches(apiKey, { tenantId = null, appId = null } = {}) {
  const requestedTenantId = parsePositiveId(tenantId);
  const requestedAppId = parsePositiveId(appId);

  if (requestedTenantId && String(requestedTenantId) !== String(apiKey?.tenantId || "")) {
    return inactive("tenant_scope_mismatch");
  }

  if (requestedAppId && String(requestedAppId) !== String(apiKey?.appId || "")) {
    return inactive("app_scope_mismatch");
  }

  return null;
}

function serializeSession(row) {
  return {
    publicSessionId: row.public_session_id || null,
    public_session_id: row.public_session_id || null,
    status: row.session_status,
    expires_at: toIso(row.session_expires_at),
    last_used_at: toIso(row.session_last_used_at),
    last_validated_at: toIso(row.session_last_validated_at),
    revoked_at: toIso(row.session_revoked_at),
    revoked_reason: row.session_revoked_reason || "none",
    mfa: {
      verified: ["totp", "recovery_code"].includes(String(row.session_mfa_method || "")),
      method: row.session_mfa_method && row.session_mfa_method !== "none" ? row.session_mfa_method : null,
      verifiedAt: toIso(row.session_mfa_verified_at),
      verified_at: toIso(row.session_mfa_verified_at),
    },
  };
}

function serializeUser(row) {
  const publicUserId = buildSubject(row.user_role, row.user_id, row.client_id, row.public_user_id);

  return {
    sub: publicUserId,
    publicUserId,
    public_user_id: publicUserId,
    email: row.user_email,
    name: row.user_name,
    status: row.user_status,
    email_verified: Boolean(row.email_verified),
    status_changed_at: toIso(row.user_status_changed_at),
    status_reason: row.user_status_reason,
  };
}

function serializeRole(row) {
  return {
    publicRoleId: row.public_role_id || null,
    public_role_id: row.public_role_id || null,
    name: row.role_name,
    status: row.role_status,
  };
}

function serializeClaims(row) {
  const publicUserId = buildSubject(row.user_role, row.user_id, row.client_id, row.public_user_id);

  return {
    sub: publicUserId,
    publicUserId,
    public_user_id: publicUserId,
    aud: row.client_id || null,
    publicRoleId: row.public_role_id || null,
    public_role_id: row.public_role_id || null,
    publicSessionId: row.public_session_id || null,
    public_session_id: row.public_session_id || null,
    token_type: "access_token",
  };
}

function sanitizePublicClaims(claims = {}) {
  const {
    tenant_id,
    tenantId,
    app_id,
    appId,
    tenant_role_id,
    tenantRoleId,
    tenant_user_id,
    tenantUserId,
    user_id,
    userId,
    session_id,
    sessionId,
    role_id,
    roleId,
    role_code,
    roleCode,
    ...publicClaims
  } = claims || {};

  return publicClaims;
}

async function expireSessionIfNeeded(row) {
  if (row?.session_id && row.session_status === "active" && isExpired(row.session_expires_at)) {
    await pool.execute(
      `UPDATE Sessions
       SET status = 'expired',
           revoked_at = NOW(),
           revoked_reason = 'expired'
       WHERE session_id = ? AND status = 'active'`,
      [row.session_id]
    );
  }
}

async function touchValidatedSession(row, { updateLastUsed = false } = {}) {
  if (!row?.session_id) {
    return;
  }

  await pool.execute(
    `UPDATE Sessions
     SET last_validated_at = NOW(),
         last_used_at = CASE WHEN ? = 1 THEN NOW() ELSE last_used_at END
     WHERE session_id = ? AND status = 'active'`,
    [updateLastUsed ? 1 : 0, row.session_id]
  );
}

async function getSessionValidationRow(sessionId) {
  const lookup = resolveSessionLookup(sessionId);
  if (!lookup) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT s.session_id, s.public_session_id, s.tenant_id, s.app_id, s.tenant_role_id, s.user_role, s.user_id,
            s.status AS session_status, s.expires_at AS session_expires_at,
            s.last_used_at AS session_last_used_at, s.last_validated_at AS session_last_validated_at,
            s.revoked_at AS session_revoked_at, s.revoked_reason AS session_revoked_reason,
            s.mfa_method AS session_mfa_method, s.mfa_verified_at AS session_mfa_verified_at,
            a.client_id, a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status, a.service_stop_reason AS app_service_stop_reason,
            t.status AS tenant_status, t.account_status AS tenant_account_status,
            t.service_status AS tenant_service_status, t.service_stop_reason AS tenant_service_stop_reason,
            ${getBillingProfileSelectSql()},
            tr.public_role_id, tr.status AS role_status, tr.role_code, tr.role_name,
            u.tenant_user_id, u.public_user_id, u.name AS user_name, u.email AS user_email,
            u.account_status AS user_status, u.email_verified,
            u.status_changed_at AS user_status_changed_at, u.status_reason AS user_status_reason
     FROM Sessions s
     LEFT JOIN Applications a ON a.app_id = s.app_id
     LEFT JOIN Tenants t ON t.tenant_id = s.tenant_id
     ${getBillingProfileJoinSql("s")}
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
     LEFT JOIN TenantUsers u ON u.tenant_user_id = s.user_id AND s.user_role = 'tenant_user'
     WHERE (s.session_id = ? OR s.public_session_id = ?)
     LIMIT 1`,
    [lookup.sessionId || null, lookup.publicSessionId || null]
  );

  return rows[0] || null;
}

async function evaluateSession({
  apiKey,
  sessionId,
  tenantId = null,
  appId = null,
  requiredRoleCodes = [],
  requiredPublicRoleIds = [],
  includeUser = true,
  includeRole = true,
  includeClaims = true,
  updateLastUsed = true,
  req = null,
  endpointKey = null,
}) {
  const scopeFailure = ensureApiKeyScopeMatches(apiKey, { tenantId, appId });
  if (scopeFailure) {
    return scopeFailure;
  }

  const parsedSessionLookup = resolveSessionLookup(sessionId);
  if (!parsedSessionLookup?.sessionId && !parsedSessionLookup?.publicSessionId) {
    return inactive("session_id_invalid");
  }

  const row = await getSessionValidationRow(sessionId);
  if (!row) {
    return inactive("session_not_found");
  }

  if (String(row.tenant_id || "") !== String(apiKey?.tenantId || "")) {
    return attachInternalSessionId(inactive("tenant_scope_mismatch"), row.session_id);
  }

  if (String(row.app_id || "") !== String(apiKey?.appId || "")) {
    return attachInternalSessionId(inactive("app_scope_mismatch"), row.session_id);
  }

  const stateFailure = evaluateSessionRow(row, { requiredRoleCodes, requiredPublicRoleIds });
  if (stateFailure) {
    await expireSessionIfNeeded(row);
    return attachInternalSessionId({
      ...stateFailure,
      publicSessionId: row.public_session_id || null,
      public_session_id: row.public_session_id || null,
      session: serializeSession(row),
    }, row.session_id);
  }

  await touchValidatedSession(row, { updateLastUsed });

  if (req && endpointKey) {
    await recordValidationUsage({
      req,
      endpointKey,
      tenantId: row.tenant_id,
      appId: row.app_id,
      tenantRoleId: row.tenant_role_id,
      tenantUserId: row.tenant_user_id,
    });
  }

  return attachInternalSessionId(active({
    publicSessionId: row.public_session_id || null,
    public_session_id: row.public_session_id || null,
    session: serializeSession(row),
    user: includeUser ? serializeUser(row) : undefined,
    role: includeRole ? serializeRole(row) : undefined,
    claims: includeClaims ? serializeClaims(row) : undefined,
  }), row.session_id);
}

async function validateSessionForIntegration({ req, apiKey }) {
  const endpointKey = getEndpointKey(req);
  const body = req.body || {};
  const result = await evaluateSession({
    apiKey,
    sessionId: body.publicSessionId || body.public_session_id,
    requiredRoleCodes: [],
    requiredPublicRoleIds: normalizeStringList(body.required_public_role_ids || body.requiredPublicRoleIds),
    includeUser: normalizeBoolean(body.include_user ?? body.includeUser, true),
    includeRole: normalizeBoolean(body.include_role ?? body.includeRole, true),
    includeClaims: normalizeBoolean(body.include_claims ?? body.includeClaims, true),
    updateLastUsed: true,
    req,
    endpointKey,
  });

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "central_session",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    sessionId: getInternalSessionId(result),
    subject: result.user?.sub || result.claims?.sub || null,
  });

  return result;
}

async function getIssuedTokenByJti(jti) {
  if (!jti) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT issued_token_id, jti, token_type, tenant_id, app_id, tenant_role_id, tenant_user_id,
            session_id, kid, issuer, audience, subject, status, issued_at, expires_at,
            revoked_at, revoked_reason
     FROM IssuedTokens
     WHERE jti = ?
     LIMIT 1`,
    [jti]
  );

  return rows[0] || null;
}

function decodedTokenReason(token, tokenTypeHint = null) {
  const decoded = jwt.decode(String(token || ""));

  if (!decoded) {
    return null;
  }

  const hintedType = String(tokenTypeHint || "").trim().toLowerCase();
  const payloadType = String(decoded.token_type || decoded.tokenType || "").trim().toLowerCase();

  if (hintedType === "id_token" || payloadType === "id_token") {
    return "id_token_not_authorization_token";
  }

  if (decoded.exp && decoded.exp * 1000 <= Date.now()) {
    return "token_expired";
  }

  return null;
}

async function evaluateAccessToken({
  apiKey,
  token,
  tokenTypeHint = null,
  includeUser = true,
  includeSession = true,
  updateLastUsed = true,
  req = null,
  endpointKey = null,
}) {
  if (!token || typeof token !== "string") {
    return inactive("token_required");
  }

  const preflightReason = decodedTokenReason(token, tokenTypeHint);
  if (preflightReason) {
    return inactive(preflightReason);
  }

  const decodedPayload = jwt.decode(String(token || ""));
  const decodedJti = decodedPayload?.jti || decodedPayload?.jwtid || null;
  const issuedToken = await getIssuedTokenByJti(decodedJti);
  const verificationApplication = issuedToken
    ? {
        issuer: issuedToken.issuer,
        audience: issuedToken.audience,
      }
    : null;

  let payload;
  try {
    payload = await verifyAccessToken(token, verificationApplication);
  } catch (error) {
    return inactive(error?.name === "TokenExpiredError" ? "token_expired" : "token_invalid");
  }

  const tokenSessionId = parsePositiveId(payload.session_id || payload.sessionId);
  const tokenJti = payload.jti || null;

  if (!tokenJti) {
    return inactive("token_jti_missing");
  }

  if (!issuedToken) {
    return inactive("token_not_recorded", { jti: tokenJti });
  }

  if (String(issuedToken.tenant_id || "") !== String(apiKey?.tenantId || "")) {
    return inactive("tenant_scope_mismatch", { jti: tokenJti });
  }

  if (String(issuedToken.app_id || "") !== String(apiKey?.appId || "")) {
    return inactive("app_scope_mismatch", { jti: tokenJti });
  }

  const sessionId = parsePositiveId(issuedToken.session_id) || tokenSessionId;
  if (!sessionId) {
    return inactive("session_id_missing", { jti: tokenJti });
  }

  if (issuedToken.token_type !== "access_token") {
    return inactive("access_token_required", { jti: tokenJti });
  }

  if (issuedToken.status !== "active") {
    return inactive(issuedToken.status === "expired" ? "token_expired" : "token_revoked", { jti: tokenJti });
  }

  if (isExpired(issuedToken.expires_at)) {
    await pool.execute(
      `UPDATE IssuedTokens
       SET status = 'expired'
       WHERE jti = ? AND status = 'active'`,
      [tokenJti]
    );

    return inactive("token_expired", { jti: tokenJti });
  }

  const sessionResult = await evaluateSession({
    apiKey,
    sessionId,
    includeUser,
    includeRole: includeUser,
    includeClaims: true,
    updateLastUsed,
    req,
    endpointKey,
  });

  if (!sessionResult.active) {
    return {
      ...sessionResult,
      jti: tokenJti,
    };
  }

  return {
    ...sessionResult,
    jti: tokenJti,
    sub: payload.sub,
    token_type: "access_token",
    expires_at: toIso(issuedToken.expires_at),
    claims: sanitizePublicClaims({
      ...(sessionResult.claims || {}),
      ...payload,
    }),
    session: includeSession ? sessionResult.session : undefined,
  };
}

async function validateTokenForIntegration({ req, apiKey }) {
  const endpointKey = getEndpointKey(req);
  const body = req.body || {};
  const tokenTypeHint = String(body.token_type_hint || body.tokenTypeHint || "").trim().toLowerCase();
  const requiredPublicRoleIds = normalizeStringList(body.required_public_role_ids || body.requiredPublicRoleIds);
  let result =
    tokenTypeHint === "session_token"
      ? {
          ...(await evaluateSession({
            apiKey,
            sessionId: body.publicSessionId || body.public_session_id || body.token,
            requiredPublicRoleIds,
            includeUser: normalizeBoolean(body.include_user ?? body.includeUser, true),
            includeRole: true,
            includeClaims: true,
            updateLastUsed: true,
            req,
            endpointKey,
          })),
          token_type: "session_token",
        }
      : await evaluateAccessToken({
          apiKey,
          token: body.token,
          tokenTypeHint,
          includeUser: normalizeBoolean(body.include_user ?? body.includeUser, true),
          includeSession: normalizeBoolean(body.include_session ?? body.includeSession, true),
          updateLastUsed: true,
          req,
          endpointKey,
        });

  if (
    result.active &&
    requiredPublicRoleIds.length > 0 &&
    !requiredPublicRoleIds.includes(String(result.role?.public_role_id || result.claims?.public_role_id || ""))
  ) {
    result = inactive("role_not_allowed", {
      token_type: result.token_type || tokenTypeHint || "access_token",
      jti: result.jti || null,
    });
  }

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: tokenTypeHint === "session_token" ? "central_session" : "local_jwt",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    sessionId: getInternalSessionId(result),
    subject: result.sub || result.user?.sub || result.claims?.sub || null,
    jti: result.jti || null,
  });

  return result;
}

async function evaluateRefreshToken({ apiKey, token, req = null, endpointKey = null }) {
  if (!token || typeof token !== "string") {
    return inactive("token_required");
  }

  const stored = await getRefreshTokenRecord(token);
  if (!stored) {
    return inactive("refresh_token_not_found");
  }

  if (String(stored.tenant_id || "") !== String(apiKey?.tenantId || "")) {
    return inactive("tenant_scope_mismatch");
  }

  if (String(stored.app_id || "") !== String(apiKey?.appId || "")) {
    return inactive("app_scope_mismatch");
  }

  if (stored.status !== "active") {
    return inactive(stored.status === "compromised" ? "refresh_token_compromised" : "refresh_token_revoked");
  }

  if (isExpired(stored.expires_at)) {
    return inactive("refresh_token_expired");
  }

  const sessionResult = await evaluateSession({
    apiKey,
    sessionId: stored.session_id,
    includeUser: true,
    includeRole: true,
    includeClaims: true,
    updateLastUsed: false,
    req,
    endpointKey,
  });

  if (!sessionResult.active) {
    return sessionResult;
  }

  return {
    ...sessionResult,
    token_type: "refresh_token",
    expires_at: toIso(stored.expires_at),
  };
}

async function introspectToken({ req, apiKey }) {
  const endpointKey = getEndpointKey(req);
  const body = req.body || {};
  const token = body.token;
  const tokenTypeHint = String(body.token_type_hint || body.tokenTypeHint || "").trim().toLowerCase();
  const result =
    tokenTypeHint === "refresh_token"
      ? await evaluateRefreshToken({ apiKey, token, req, endpointKey })
      : tokenTypeHint === "session_token"
        ? {
            ...(await evaluateSession({
              apiKey,
              sessionId: body.publicSessionId || body.public_session_id || token,
              includeUser: true,
              includeRole: true,
              includeClaims: true,
              updateLastUsed: false,
              req,
              endpointKey,
            })),
            token_type: "session_token",
          }
      : await evaluateAccessToken({
          apiKey,
          token,
          tokenTypeHint,
          includeUser: true,
          includeSession: true,
          updateLastUsed: false,
          req,
          endpointKey,
        });

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "oauth_introspection",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    sessionId: getInternalSessionId(result),
    subject: result.sub || result.user?.sub || result.claims?.sub || null,
    jti: result.jti || null,
  });

  if (!result.active) {
    return {
      active: false,
      reason: result.reason,
    };
  }

  return {
    active: true,
    iss: result.claims?.iss || null,
    sub: result.sub || result.user?.sub || result.claims?.sub || null,
    public_user_id: result.user?.public_user_id || result.claims?.public_user_id || result.sub || result.user?.sub || result.claims?.sub || null,
    publicUserId: result.user?.publicUserId || result.claims?.publicUserId || result.user?.public_user_id || result.claims?.public_user_id || result.sub || result.user?.sub || result.claims?.sub || null,
    aud: result.claims?.aud || null,
    exp: result.claims?.exp || (result.expires_at ? Math.floor(new Date(result.expires_at).getTime() / 1000) : null),
    iat: result.claims?.iat || null,
    jti: result.jti || result.claims?.jti || null,
    public_role_id: result.role?.public_role_id || result.claims?.public_role_id || null,
    publicRoleId: result.role?.publicRoleId || result.claims?.publicRoleId || result.role?.public_role_id || result.claims?.public_role_id || null,
    public_session_id: result.session?.public_session_id || result.claims?.public_session_id || null,
    publicSessionId: result.session?.publicSessionId || result.claims?.publicSessionId || result.session?.public_session_id || result.claims?.public_session_id || null,
    token_type: result.token_type || "access_token",
  };
}

async function getSessionStatus({ req, apiKey, sessionId }) {
  const endpointKey = getEndpointKey(req);
  const result = await evaluateSession({
    apiKey,
    sessionId,
    includeUser: true,
    includeRole: true,
    includeClaims: false,
    updateLastUsed: false,
    req: null,
    endpointKey: null,
  });

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "hybrid",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    sessionId: getInternalSessionId(result) || parsePositiveId(sessionId),
    subject: result.user?.sub || null,
  });

  return {
    active: result.active,
    reason: result.reason,
    cache_ttl_seconds: result.cache_ttl_seconds,
    publicSessionId: result.session?.publicSessionId || result.session?.public_session_id || null,
    public_session_id: result.session?.public_session_id || result.session?.publicSessionId || null,
    status: result.session?.status || null,
    expires_at: result.session?.expires_at || null,
    user_status: result.user?.status || null,
    role_status: result.role?.status || null,
    app_status: result.active ? "active" : null,
    service_status: result.active ? "active" : null,
  };
}

async function getUserStatus({ req, apiKey, sub, roleCode = null, publicRoleId = null }) {
  const endpointKey = getEndpointKey(req);
  const parsedSubject = await resolveSubjectForApiKey({ sub, apiKey });

  if (!parsedSubject) {
    const result = inactive("subject_invalid");
    await recordValidationAudit({
      req,
      apiKey,
      endpointKey,
      validationMode: "hybrid",
      result,
      subject: sub || null,
    });
    return result;
  }

  const [rows] = await pool.execute(
    `SELECT u.tenant_user_id, u.public_user_id, u.tenant_id, u.app_id, u.tenant_role_id, u.name AS user_name,
            u.email AS user_email, u.account_status AS user_status, u.email_verified,
            u.status_changed_at AS user_status_changed_at, u.status_reason AS user_status_reason,
            tr.public_role_id, tr.status AS role_status, tr.role_code, tr.role_name,
            a.app_id, a.client_id, a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status, a.service_stop_reason AS app_service_stop_reason,
            t.status AS tenant_status, t.account_status AS tenant_account_status,
            t.service_status AS tenant_service_status, t.service_stop_reason AS tenant_service_stop_reason,
            ${getBillingProfileSelectSql()}
     FROM TenantUsers u
     INNER JOIN TenantRoles tr ON tr.tenant_role_id = u.tenant_role_id
     INNER JOIN Applications a ON a.app_id = u.app_id
     INNER JOIN Tenants t ON t.tenant_id = u.tenant_id
     ${getBillingProfileJoinSql("u")}
     WHERE u.tenant_user_id = ?
       AND u.tenant_id = ?
       AND u.app_id = ?
     LIMIT 1`,
    [parsedSubject.userId, apiKey.tenantId, apiKey.appId]
  );

  const row = rows[0] || null;
  let result;

  if (!row) {
    result = inactive("user_not_found");
  } else {
    const appFailure = evaluateApplicationState(row);
    if (appFailure) {
      result = appFailure;
    } else if (publicRoleId && String(row.public_role_id || "") !== String(publicRoleId)) {
      result = inactive("role_mismatch");
    } else if (roleCode && String(row.role_code || "") !== String(roleCode)) {
      result = inactive("role_mismatch");
    } else if (String(row.role_status || "") !== "active") {
      result = inactive("role_disabled");
    } else if (String(row.user_status || "") !== "active") {
      result = inactive(resolveUserInactiveReason(row.user_status));
    } else {
      result = active();
    }

    const publicUserId = buildSubject("tenant_user", row.tenant_user_id, row.client_id, row.public_user_id);
    result = {
      ...result,
      sub: publicUserId,
      public_user_id: row.public_user_id || publicUserId,
      publicUserId: row.public_user_id || publicUserId,
      status: row.user_status,
      banned: row.user_status === "banned",
      suspended: row.user_status === "suspended",
      disabled: row.user_status === "disabled",
      public_role_id: row.public_role_id || null,
      publicRoleId: row.public_role_id || null,
      role_status: row.role_status,
      session_revoked_after: toIso(row.user_status_changed_at),
    };
  }

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "hybrid",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    subject: result.sub || sub || null,
  });

  return result;
}

async function authorizeRequest({ req, apiKey }) {
  const endpointKey = getEndpointKey(req);
  const body = req.body || {};
  const requiredRoleCodes = [];
  const requiredPublicRoleIds = normalizeStringList(body.required_public_role_ids || body.requiredPublicRoleIds);
  const requiredScopes = normalizeStringList(body.required_scopes || body.requiredScopes);
  const sessionId = body.publicSessionId || body.public_session_id;
  const token = body.access_token || body.accessToken || body.token;

  let validationResult;
  if (token) {
    validationResult = await evaluateAccessToken({
      apiKey,
      token,
      tokenTypeHint: "access_token",
      includeUser: true,
      includeSession: true,
      updateLastUsed: true,
      req,
      endpointKey,
    });
  } else {
    validationResult = await evaluateSession({
      apiKey,
      sessionId,
      includeUser: true,
      includeRole: true,
      includeClaims: true,
      updateLastUsed: true,
      requiredPublicRoleIds,
      req,
      endpointKey,
    });
  }

  let result;
  if (!validationResult.active) {
    result = {
      allowed: false,
      active: false,
      reason: validationResult.reason,
      cache_ttl_seconds: INACTIVE_CACHE_TTL_SECONDS,
    };
  } else if (
    requiredPublicRoleIds.length > 0 &&
    !requiredPublicRoleIds.includes(
      String(validationResult.role?.public_role_id || validationResult.claims?.public_role_id || "")
    )
  ) {
    result = {
      allowed: false,
      active: true,
      reason: "role_not_allowed",
      cache_ttl_seconds: INACTIVE_CACHE_TTL_SECONDS,
    };
  } else if (
    requiredPublicRoleIds.length === 0 &&
    requiredRoleCodes.length > 0 &&
    !requiredRoleCodes.includes(String(validationResult.role?.role_code || validationResult.claims?.role_code || ""))
  ) {
    result = {
      allowed: false,
      active: true,
      reason: "role_not_allowed",
      cache_ttl_seconds: INACTIVE_CACHE_TTL_SECONDS,
    };
  } else if (requiredScopes.length > 0) {
    result = {
      allowed: false,
      active: true,
      reason: "scope_authorization_not_configured",
      cache_ttl_seconds: INACTIVE_CACHE_TTL_SECONDS,
    };
  } else {
    result = {
      allowed: true,
      active: true,
      reason: "role_allowed",
      cache_ttl_seconds: ACTIVE_CACHE_TTL_SECONDS,
    };
  }

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "hybrid",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
    sessionId: getInternalSessionId(validationResult),
    subject: validationResult.sub || validationResult.user?.sub || validationResult.claims?.sub || null,
    jti: validationResult.jti || null,
  });

  return {
    ...result,
    publicSessionId: validationResult.session?.publicSessionId || validationResult.claims?.publicSessionId || validationResult.session?.public_session_id || validationResult.claims?.public_session_id || null,
    public_session_id: validationResult.session?.public_session_id || validationResult.claims?.public_session_id || validationResult.session?.publicSessionId || validationResult.claims?.publicSessionId || null,
    sub: validationResult.sub || validationResult.user?.sub || validationResult.claims?.sub || null,
  };
}

async function getApplicationStatus({ req, apiKey, appId = null }) {
  const endpointKey = getEndpointKey(req);
  const requestedAppId = parsePositiveId(appId || apiKey?.appId);

  if (!requestedAppId || String(requestedAppId) !== String(apiKey?.appId || "")) {
    const result = inactive("app_scope_mismatch");
    await recordValidationAudit({
      req,
      apiKey,
      endpointKey,
      validationMode: "central_session",
      result,
    });
    return result;
  }

  const [rows] = await pool.execute(
    `SELECT a.app_id, a.tenant_id, a.name, a.status AS app_status,
            a.setup_status AS app_setup_status, a.service_status AS app_service_status,
            a.service_stop_reason AS app_service_stop_reason, a.auth_mode,
            a.allow_central_validation, a.issue_jwt_access_tokens, a.issue_id_tokens,
            t.status AS tenant_status, t.account_status AS tenant_account_status,
            t.service_status AS tenant_service_status, t.service_stop_reason AS tenant_service_stop_reason,
            ${getBillingProfileSelectSql()}
     FROM Applications a
     INNER JOIN Tenants t ON t.tenant_id = a.tenant_id
     ${getBillingProfileJoinSql("a")}
     WHERE a.app_id = ? AND a.tenant_id = ?
     LIMIT 1`,
    [requestedAppId, apiKey.tenantId]
  );

  const row = rows[0] || null;
  let result;

  if (!row) {
    result = inactive("app_not_found");
  } else {
    const appFailure = evaluateApplicationState(row);
    result = appFailure || active();
    result = {
      ...result,
      name: row.name,
      status: row.app_status,
      setup_status: row.app_setup_status,
      service_status: row.app_service_status,
      service_stop_reason: row.app_service_stop_reason,
      billing_status: row.billing_status || "active",
      auth_mode: row.auth_mode,
      allow_central_validation: Boolean(row.allow_central_validation),
      issue_jwt_access_tokens: Boolean(row.issue_jwt_access_tokens),
      issue_id_tokens: Boolean(row.issue_id_tokens),
    };
  }

  await recordValidationAudit({
    req,
    apiKey,
    endpointKey,
    validationMode: "central_session",
    result,
    tenantId: apiKey?.tenantId || null,
    appId: apiKey?.appId || null,
  });

  return result;
}

module.exports = {
  authorizeRequest,
  getApplicationStatus,
  getSessionStatus,
  getUserStatus,
  introspectToken,
  validateSessionForIntegration,
  validateTokenForIntegration,
};
