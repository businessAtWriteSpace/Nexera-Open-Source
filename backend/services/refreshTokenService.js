const pool = require("../config/db");
const { hashToken } = require("../utils/hash");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const {
  emitRevocationEvent,
  normalizeRevocationReasonForRefreshToken,
  normalizeRevocationReasonForSession,
} = require("./revocationService");

function getBillingProfileSelectSql() {
  return isSandboxDatabase()
    ? "NULL AS billing_status, 'none' AS billing_service_stop_reason"
    : "tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason";
}

function getBillingProfileJoinSql() {
  return isSandboxDatabase() ? "" : "LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = s.tenant_id";
}

function tenantUserIdFromSession(row) {
  return row?.user_role === "tenant_user" ? row.user_id : null;
}

function revocationMeta(row, meta = null) {
  return {
    ...(meta || {}),
    userRole: row.user_role || null,
    userId: row.user_id || null,
    roleCode: row.role_code || null,
  };
}

async function emitSessionRevokedEvents(rows, { reasonCode = "session_revoked", reasonDetail = null, meta = null } = {}) {
  for (const row of rows || []) {
    await emitRevocationEvent({
      tenantId: row.tenant_id || null,
      appId: row.app_id || null,
      tenantRoleId: row.tenant_role_id || null,
      tenantUserId: tenantUserIdFromSession(row),
      sessionId: row.session_id,
      refreshTokenFamily: row.refresh_token_family || null,
      jti: row.session_jti || null,
      eventType: "session_revoked",
      reasonCode,
      reasonDetail,
      meta: revocationMeta(row, {
        ...(meta || {}),
        previousStatus: row.status || null,
      }),
    });
  }
}

async function emitRefreshFamilyEvents(
  rows,
  {
    eventType = "refresh_family_revoked",
    reasonCode = "session_revoked",
    reasonDetail = null,
    meta = null,
  } = {}
) {
  for (const row of rows || []) {
    await emitRevocationEvent({
      tenantId: row.tenant_id || null,
      appId: row.app_id || null,
      tenantRoleId: row.tenant_role_id || null,
      tenantUserId: tenantUserIdFromSession(row),
      sessionId: row.session_id,
      refreshTokenFamily: row.token_family || row.refresh_token_family || null,
      jti: row.session_jti || null,
      eventType,
      reasonCode,
      reasonDetail,
      meta: revocationMeta(row, {
        ...(meta || {}),
        previousTokenStatus: row.token_status || null,
      }),
    });
  }
}

async function getActiveSessions(whereSql, values) {
  const [rows] = await pool.execute(
    `SELECT session_id, tenant_id, app_id, tenant_role_id, user_role, user_id,
            role_code, session_jti, refresh_token_family, status
     FROM Sessions
     WHERE ${whereSql}`,
    values
  );

  return rows;
}

async function getActiveRefreshFamilies(whereSql, values) {
  const [rows] = await pool.execute(
    `SELECT DISTINCT rt.token_family, rt.status AS token_status,
            s.session_id, s.tenant_id, s.app_id, s.tenant_role_id, s.user_role, s.user_id,
            s.role_code, s.session_jti, s.refresh_token_family
     FROM RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     WHERE ${whereSql}`,
    values
  );

  return rows;
}

async function storeRefreshToken({ sessionId, rawToken, expiresAt }) {
  const tokenHash = hashToken(rawToken);
  const [sessions] = await pool.execute(
    `SELECT refresh_token_family
     FROM Sessions
     WHERE session_id = ?
     LIMIT 1`,
    [sessionId]
  );
  const tokenFamily = sessions?.[0]?.refresh_token_family || `session:${sessionId}`;

  await pool.execute(
    `INSERT INTO RefreshTokens
      (session_id, token_hash, token_family, status, expires_at)
     VALUES (?, ?, ?, 'active', ?)`,
    [sessionId, tokenHash, tokenFamily, expiresAt]
  );
}

async function getRefreshTokenRecord(rawToken) {
  const tokenHash = hashToken(rawToken);

  const [rows] = await pool.execute(
    `SELECT rt.*, s.public_session_id, s.user_role, s.user_id, s.tenant_id, s.app_id, s.tenant_role_id,
            s.created_via_test_credentials, s.test_data_expires_at,
            s.platform,
            s.role_code,
            s.status AS session_status, s.expires_at AS session_expires_at,
            a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status,
            t.status AS tenant_status,
            t.account_status AS tenant_account_status,
            t.service_status AS tenant_service_status,
            t.service_stop_reason AS tenant_service_stop_reason,
            ${getBillingProfileSelectSql()},
	            tr.public_role_id,
	            tr.status AS role_status,
            CASE WHEN s.user_role = 'developer' THEN t.public_developer_id ELSE u.public_user_id END AS public_user_id,
            t.public_developer_id,
            u.account_status AS user_status,
            CASE WHEN s.user_role = 'developer' THEN COALESCE(t.owner_name, t.name) ELSE u.name END AS user_name,
            CASE WHEN s.user_role = 'developer' THEN t.email ELSE u.email END AS user_email,
            u.email_verified
     FROM RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     LEFT JOIN Applications a ON a.app_id = s.app_id
     LEFT JOIN Tenants t ON t.tenant_id = s.tenant_id
     ${getBillingProfileJoinSql()}
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
     LEFT JOIN TenantUsers u ON u.tenant_user_id = s.user_id AND s.user_role = 'tenant_user'
     WHERE rt.token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );

  return rows[0] || null;
}

async function getActiveRefreshToken(rawToken) {
  const token = await getRefreshTokenRecord(rawToken);

  if (!token || token.status !== "active") {
    return null;
  }

  return token;
}

async function markRefreshTokenUsed(rawToken) {
  const tokenHash = hashToken(rawToken);

  await pool.execute(
    `UPDATE RefreshTokens
     SET status = 'used',
         used_at = NOW()
     WHERE token_hash = ? AND status = 'active'`,
    [tokenHash]
  );
}

async function revokeRefreshToken(rawToken, options = {}) {
  const tokenHash = hashToken(rawToken);
  const [rows] = await pool.execute(
    `SELECT rt.token_family, rt.status AS token_status,
            s.session_id, s.tenant_id, s.app_id, s.tenant_role_id, s.user_role, s.user_id,
            s.role_code, s.session_jti, s.refresh_token_family
     FROM RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     WHERE rt.token_hash = ?
       AND rt.status = 'active'
     LIMIT 1`,
    [tokenHash]
  );
  const refreshReason = normalizeRevocationReasonForRefreshToken(options.reasonCode || "session_revoked");

  await pool.execute(
    `UPDATE RefreshTokens
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE token_hash = ? AND status = 'active'`,
    [refreshReason, tokenHash]
  );

  await emitRefreshFamilyEvents(rows, {
    reasonCode: options.reasonCode || "session_revoked",
    reasonDetail: options.reasonDetail || null,
    meta: options.meta || null,
  });
}

async function revokeTokensForSession(sessionId, options = {}) {
  const refreshRows = await getActiveRefreshFamilies("rt.session_id = ? AND rt.status = 'active'", [sessionId]);
  const refreshReason = normalizeRevocationReasonForRefreshToken(options.reasonCode || "session_revoked");

  await pool.execute(
    `UPDATE RefreshTokens
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE session_id = ? AND status = 'active'`,
    [refreshReason, sessionId]
  );

  await emitRefreshFamilyEvents(refreshRows, {
    reasonCode: options.reasonCode || "session_revoked",
    reasonDetail: options.reasonDetail || null,
    meta: options.meta || null,
  });
}

async function revokeAllForUser({ role, userId, reasonCode = "user_disabled", reasonDetail = null, meta = null }) {
  const sessionRows = await getActiveSessions(
    "user_role = ? AND user_id = ? AND status = 'active'",
    [role, userId]
  );
  const refreshRows = await getActiveRefreshFamilies(
    "s.user_role = ? AND s.user_id = ? AND rt.status = 'active'",
    [role, userId]
  );
  const sessionReason = normalizeRevocationReasonForSession(reasonCode);
  const refreshReason = normalizeRevocationReasonForRefreshToken(reasonCode);

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE user_role = ? AND user_id = ? AND status = 'active'`,
    [sessionReason, role, userId]
  );

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.status = 'revoked',
         rt.revoked_at = NOW(),
         rt.revoked_reason = ?
     WHERE s.user_role = ? AND s.user_id = ? AND rt.status = 'active'`,
    [refreshReason, role, userId]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode, reasonDetail, meta });
  await emitRefreshFamilyEvents(refreshRows, { reasonCode, reasonDetail, meta });
}

async function revokeAllForUserExceptSession({
  role,
  userId,
  sessionId,
  reasonCode = "session_revoked",
  reasonDetail = null,
  meta = null,
}) {
  const sessionRows = await getActiveSessions(
    "user_role = ? AND user_id = ? AND session_id <> ? AND status = 'active'",
    [role, userId, sessionId]
  );
  const refreshRows = await getActiveRefreshFamilies(
    "s.user_role = ? AND s.user_id = ? AND s.session_id <> ? AND rt.status = 'active'",
    [role, userId, sessionId]
  );
  const sessionReason = normalizeRevocationReasonForSession(reasonCode);
  const refreshReason = normalizeRevocationReasonForRefreshToken(reasonCode);

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE user_role = ?
       AND user_id = ?
       AND session_id <> ?
       AND status = 'active'`,
    [sessionReason, role, userId, sessionId]
  );

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.status = 'revoked',
         rt.revoked_at = NOW(),
         rt.revoked_reason = ?
     WHERE s.user_role = ?
       AND s.user_id = ?
       AND s.session_id <> ?
       AND rt.status = 'active'`,
    [refreshReason, role, userId, sessionId]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode, reasonDetail, meta });
  await emitRefreshFamilyEvents(refreshRows, { reasonCode, reasonDetail, meta });
}

async function revokeAllForApplication(appId, options = {}) {
  const reasonCode = options.reasonCode || "app_disabled";
  const reasonDetail = options.reasonDetail || null;
  const meta = options.meta || null;
  const sessionRows = await getActiveSessions("app_id = ? AND status = 'active'", [appId]);
  const refreshRows = await getActiveRefreshFamilies("s.app_id = ? AND rt.status = 'active'", [appId]);
  const sessionReason = normalizeRevocationReasonForSession(reasonCode);
  const refreshReason = normalizeRevocationReasonForRefreshToken(reasonCode);

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE app_id = ? AND status = 'active'`,
    [sessionReason, appId]
  );

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.status = 'revoked',
         rt.revoked_at = NOW(),
         rt.revoked_reason = ?
     WHERE s.app_id = ? AND rt.status = 'active'`,
    [refreshReason, appId]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode, reasonDetail, meta });
  await emitRefreshFamilyEvents(refreshRows, { reasonCode, reasonDetail, meta });
}

async function revokeAllForTenantRole({
  tenantRoleId,
  tenantId = null,
  appId = null,
  reasonCode = "role_disabled",
  reasonDetail = null,
  meta = null,
}) {
  const filters = ["tenant_role_id = ?", "user_role = 'tenant_user'", "status = 'active'"];
  const values = [tenantRoleId];
  const tokenFilters = ["s.tenant_role_id = ?", "s.user_role = 'tenant_user'", "rt.status = 'active'"];
  const tokenValues = [tenantRoleId];

  if (tenantId) {
    filters.push("tenant_id = ?");
    values.push(tenantId);
    tokenFilters.push("s.tenant_id = ?");
    tokenValues.push(tenantId);
  }

  if (appId) {
    filters.push("app_id = ?");
    values.push(appId);
    tokenFilters.push("s.app_id = ?");
    tokenValues.push(appId);
  }

  const sessionRows = await getActiveSessions(filters.join(" AND "), values);
  const refreshRows = await getActiveRefreshFamilies(tokenFilters.join(" AND "), tokenValues);
  const sessionReason = normalizeRevocationReasonForSession(reasonCode);
  const refreshReason = normalizeRevocationReasonForRefreshToken(reasonCode);

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE ${filters.join(" AND ")}`,
    [sessionReason, ...values]
  );

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.status = 'revoked',
         rt.revoked_at = NOW(),
         rt.revoked_reason = ?
     WHERE ${tokenFilters.join(" AND ")}`,
    [refreshReason, ...tokenValues]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode, reasonDetail, meta });
  await emitRefreshFamilyEvents(refreshRows, { reasonCode, reasonDetail, meta });
}

async function revokeAllForTenant({ tenantId, reasonCode = "tenant_disabled", reasonDetail = null, meta = null }) {
  const sessionRows = await getActiveSessions("tenant_id = ? AND status = 'active'", [tenantId]);
  const refreshRows = await getActiveRefreshFamilies("s.tenant_id = ? AND rt.status = 'active'", [tenantId]);
  const sessionReason = normalizeRevocationReasonForSession(reasonCode);
  const refreshReason = normalizeRevocationReasonForRefreshToken(reasonCode);

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE tenant_id = ? AND status = 'active'`,
    [sessionReason, tenantId]
  );

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.status = 'revoked',
         rt.revoked_at = NOW(),
         rt.revoked_reason = ?
     WHERE s.tenant_id = ? AND rt.status = 'active'`,
    [refreshReason, tenantId]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode, reasonDetail, meta });
  await emitRefreshFamilyEvents(refreshRows, { reasonCode, reasonDetail, meta });
}

async function markSessionCompromised(sessionId) {
  const sessionRows = await getActiveSessions("session_id = ? AND status = 'active'", [sessionId]);
  const refreshRows = await getActiveRefreshFamilies(
    "rt.session_id = ? AND rt.status IN ('active', 'used')",
    [sessionId]
  );

  await pool.execute(
    `UPDATE Sessions
     SET status = 'compromised',
         revoked_at = NOW(),
         revoked_reason = 'compromised'
     WHERE session_id = ? AND status = 'active'`,
    [sessionId]
  );

  await pool.execute(
    `UPDATE RefreshTokens
     SET status = 'compromised',
         revoked_at = NOW(),
         revoked_reason = 'compromised'
     WHERE session_id = ? AND status IN ('active', 'used')`,
    [sessionId]
  );

  await emitSessionRevokedEvents(sessionRows, { reasonCode: "compromised" });
  await emitRefreshFamilyEvents(refreshRows, {
    eventType: "refresh_family_compromised",
    reasonCode: "compromised",
  });
}

module.exports = {
  storeRefreshToken,
  getRefreshTokenRecord,
  getActiveRefreshToken,
  markRefreshTokenUsed,
  revokeRefreshToken,
  revokeTokensForSession,
  revokeAllForUser,
  revokeAllForUserExceptSession,
  revokeAllForApplication,
  revokeAllForTenantRole,
  revokeAllForTenant,
  markSessionCompromised,
};
