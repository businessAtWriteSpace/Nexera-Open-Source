const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const pool = require("../config/db");
const { COOKIE_NAMES, PUBLIC_API_PREFIX } = require("../config/constants");
const { recordAuditLog, revokeSession, updateSessionLastUsed } = require("./authService");
const {
  getActiveRefreshToken,
  getRefreshTokenRecord,
  markRefreshTokenUsed,
  revokeRefreshToken,
  revokeTokensForSession,
  storeRefreshToken,
} = require("./refreshTokenService");
const {
  buildAccessToken,
  buildIdToken,
  createRefreshToken,
  getSigningKeyReadiness,
  getPublicJwks,
  recordIssuedToken,
  resolveAudience,
  resolveRefreshTokenExpiryDate,
  verifyAccessToken,
} = require("./tokenService");
const { hashToken } = require("../utils/hash");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const { buildPublicUrl, resolvePublicBaseUrl } = require("../utils/publicBaseUrl");
const { normalizePublicRoleId, normalizePublicSessionId } = require("../utils/publicIds");

const DISCOVERY_CACHE_SECONDS = Number(process.env.OIDC_DISCOVERY_CACHE_SECONDS || 3600);
const JWKS_CACHE_SECONDS = Number(process.env.JWKS_CACHE_SECONDS || 3600);
const AUTHORIZATION_CODE_TTL_SECONDS = Number(process.env.OAUTH_AUTHORIZATION_CODE_TTL_SECONDS || 300);
const VERIFICATION_GUIDE_CACHE_SECONDS = Number(process.env.VERIFICATION_GUIDE_CACHE_SECONDS || 3600);

function getIssuer(req = null) {
  return resolvePublicBaseUrl();
}

function publicUrl(req, path) {
  return buildPublicUrl(path);
}

function publicApiPath(path) {
  const normalizedPath = String(path || "").startsWith("/") ? String(path || "") : `/${path || ""}`;
  return `${PUBLIC_API_PREFIX}${normalizedPath}`;
}

function getBillingProfileSelectSql() {
  return isSandboxDatabase()
    ? "NULL AS billing_status, 'none' AS billing_service_stop_reason"
    : "tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason";
}

function getBillingProfileJoinSql() {
  return isSandboxDatabase() ? "" : "LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = a.tenant_id";
}

function parsePositiveId(value) {
  const normalized = String(value || "").trim().replace(/^(app|tenant|role|ses|session|user|tusr)_/i, "");
  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeScopes(value) {
  if (Array.isArray(value)) {
    return value.map((scope) => String(scope || "").trim()).filter(Boolean);
  }

  if (typeof value === "string" && value.trim()) {
    return value.split(/[,\s]+/).map((scope) => scope.trim()).filter(Boolean);
  }

  return ["openid"];
}

function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function addSeconds(date, seconds) {
  return new Date(date.getTime() + seconds * 1000);
}

function base64UrlSha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("base64url");
}

function hasExpired(value) {
  if (!value) {
    return false;
  }

  const date = value instanceof Date ? value : new Date(value);
  return !Number.isNaN(date.getTime()) && date.getTime() <= Date.now();
}

function buildOAuthErrorRedirect(redirectUri, error, state = null, description = null) {
  const target = new URL(redirectUri);
  target.searchParams.set("error", error);
  if (description) {
    target.searchParams.set("error_description", description);
  }
  if (state) {
    target.searchParams.set("state", state);
  }
  return target.toString();
}

function buildHostedLoginRedirect(req, { clientId, publicRoleId, returnTo }) {
  const target = new URL(publicUrl(req, "/tenant/login"));
  if (clientId) target.searchParams.set("clientId", clientId);
  if (publicRoleId) {
    target.searchParams.set("publicRoleId", publicRoleId);
  }
  target.searchParams.set("returnTo", returnTo);
  return target.toString();
}

function setOidcCacheHeaders(res, seconds) {
  res.set("Cache-Control", `public, max-age=${seconds}, stale-while-revalidate=${seconds}`);
}

function getBearerToken(req) {
  const authorization = req.get("authorization") || "";
  const [scheme, token] = authorization.split(" ");
  if (scheme?.toLowerCase() === "bearer" && token) {
    return token;
  }

  return req.cookies?.[COOKIE_NAMES.access] || null;
}

async function getApplicationByClient({ clientId = null, appId = null } = {}) {
  const filters = [];
  const values = [];

  if (clientId) {
    filters.push("a.client_id = ?");
    values.push(clientId);
  }

  if (appId) {
    filters.push("a.app_id = ?");
    values.push(parsePositiveId(appId) || appId);
  }

  if (!filters.length) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT a.app_id, a.tenant_id, a.name, a.client_id, a.client_type, a.client_secret_hash,
            a.primary_base_url, a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status, a.service_stop_reason AS app_service_stop_reason,
            a.auth_mode, a.allow_central_validation, a.issue_jwt_access_tokens, a.issue_id_tokens,
            a.allow_revocation_feed, a.access_token_ttl_seconds, a.id_token_ttl_seconds,
            a.refresh_token_ttl_seconds,
            t.status AS tenant_status, t.account_status AS tenant_account_status,
            t.service_status AS tenant_service_status, t.service_stop_reason AS tenant_service_stop_reason,
            ${getBillingProfileSelectSql()}
     FROM Applications a
     INNER JOIN Tenants t ON t.tenant_id = a.tenant_id
     ${getBillingProfileJoinSql()}
     WHERE ${filters.join(" AND ")}
     LIMIT 1`,
    values
  );

  return rows[0] || null;
}

function validateApplicationState(application) {
  if (!application) {
    return "app_not_found";
  }

  if (application.app_status !== "active") {
    return "app_disabled";
  }

  if (application.app_setup_status !== "active") {
    return "app_not_active";
  }

  if (application.app_service_status !== "active") {
    return application.app_service_status === "stopped" ? "app_service_stopped" : "app_service_not_active";
  }

  if (application.tenant_status !== "active") {
    return "tenant_disabled";
  }

  if (application.tenant_account_status !== "active") {
    return application.tenant_account_status === "suspended" ? "tenant_suspended" : "tenant_account_inactive";
  }

  if (application.tenant_service_status !== "active") {
    return "tenant_service_stopped";
  }

  if (application.billing_status && application.billing_status !== "active") {
    return application.billing_service_stop_reason === "overdue_invoice" ? "invoice_overdue" : "billing_not_active";
  }

  return null;
}

async function validateRedirectUri({ appId, redirectUri }) {
  const normalizedRedirectUri = String(redirectUri || "").trim();
  if (!normalizedRedirectUri) {
    return false;
  }

  const [rows] = await pool.execute(
    `SELECT redirect_uri_id
     FROM ApplicationRedirectUris
     WHERE app_id = ?
       AND redirect_uri = ?
       AND status = 'active'
     LIMIT 1`,
    [appId, normalizedRedirectUri]
  );

  return rows.length > 0;
}

async function getRoleByCode({ tenantId, appId, roleCode }) {
  if (!roleCode) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id, public_role_id, role_code, role_name, status
     FROM TenantRoles
     WHERE tenant_id = ? AND app_id = ? AND role_code = ?
     LIMIT 1`,
    [tenantId, appId, String(roleCode).trim()]
  );

  return rows[0] || null;
}

async function getRoleByPublicId({ tenantId, appId, publicRoleId }) {
  if (!publicRoleId) {
    return null;
  }

  const normalizedPublicRoleId = normalizePublicRoleId(publicRoleId);
  if (!normalizedPublicRoleId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id, public_role_id, role_code, role_name, status
     FROM TenantRoles
     WHERE tenant_id = ? AND app_id = ? AND public_role_id = ?
     LIMIT 1`,
    [tenantId, appId, normalizedPublicRoleId]
  );

  return rows[0] || null;
}

async function getValidatedSessionForToken({ token, application, publicRoleId = null }) {
  const payload = await verifyAccessToken(token, application);
  const publicSessionId = normalizePublicSessionId(payload.public_session_id || payload.publicSessionId);
  const sessionId = parsePositiveId(payload.session_id || payload.sessionId);
  const tokenJti = payload.jti || null;

  if ((!publicSessionId && !sessionId) || !tokenJti) {
    return { error: "session_not_found" };
  }

  const [rows] = await pool.execute(
    `SELECT s.session_id, s.public_session_id, s.tenant_id, s.app_id, s.tenant_role_id, s.role_code,
            s.user_role, s.user_id, s.status AS session_status, s.expires_at AS session_expires_at,
            s.platform, s.mfa_method, s.mfa_verified_at,
            u.tenant_user_id, u.public_user_id, u.name AS user_name, u.email AS user_email,
            u.account_status AS user_status, u.email_verified,
            tr.status AS role_status, tr.role_name, tr.public_role_id
     FROM Sessions s
     INNER JOIN TenantUsers u ON u.tenant_user_id = s.user_id AND s.user_role = 'tenant_user'
     INNER JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
     INNER JOIN IssuedTokens it ON it.session_id = s.session_id AND it.jti = ? AND it.status = 'active'
     WHERE (s.public_session_id = ? OR s.session_id = ?)
       AND s.tenant_id = ?
       AND s.app_id = ?
     LIMIT 1`,
    [tokenJti, publicSessionId || null, sessionId || null, application.tenant_id, application.app_id]
  );

  const session = rows[0] || null;
  if (!session) {
    return { error: "session_not_found" };
  }

  if (session.session_status !== "active") {
    return { error: "session_revoked" };
  }

  if (hasExpired(session.session_expires_at)) {
    return { error: "session_expired" };
  }

  if (session.role_status !== "active") {
    return { error: "role_disabled" };
  }

  if (publicRoleId && String(session.public_role_id || "") !== String(publicRoleId)) {
    return { error: "role_mismatch" };
  }

  if (session.user_status !== "active") {
    return { error: session.user_status === "banned" ? "user_banned" : "user_inactive" };
  }

  return { payload, session };
}

function serializeDiscovery(req, application = null) {
  const issuer = getIssuer(req);

  return {
    issuer,
    authorization_endpoint: publicUrl(req, publicApiPath("/oauth2/authorize")),
    token_endpoint: publicUrl(req, publicApiPath("/oauth2/token")),
    userinfo_endpoint: publicUrl(req, publicApiPath("/oauth2/userinfo")),
    jwks_uri: publicUrl(req, publicApiPath("/.well-known/jwks.json")),
    revocation_endpoint: publicUrl(req, publicApiPath("/oauth2/revoke")),
    introspection_endpoint: publicUrl(req, publicApiPath("/oauth2/introspect")),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    scopes_supported: ["openid", "profile", "email"],
    subject_types_supported: ["public"],
    code_challenge_methods_supported: ["S256"],
    id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    auth_modes_supported: ["central_session", "local_jwt", "hybrid"],
    cache_ttl_seconds: DISCOVERY_CACHE_SECONDS,
    audience: application ? resolveAudience(application) : undefined,
  };
}

async function getSigningKeyStatus() {
  const [rows] = await pool.execute(
    `SELECT kid, status, algorithm, active_at, retired_at, grace_expires_at
     FROM SigningKeys
     WHERE status = 'active'
        OR (status = 'retired' AND (grace_expires_at IS NULL OR grace_expires_at > NOW()))
     ORDER BY active_at DESC, signing_key_id DESC`
  );

  const active = rows.find((row) => row.status === "active") || null;
  const readiness = await getSigningKeyReadiness();

  return {
    ready: readiness.ready,
    missing_active_signing_key: readiness.missing_active_signing_key,
    active_kid: active?.kid || null,
    previous_kids: rows.filter((row) => row.status === "retired").map((row) => row.kid),
    algorithm: "RS256",
    keys_in_jwks: rows.map((row) => ({
      kid: row.kid,
      status: row.status,
      active_at: toIso(row.active_at),
      retired_at: toIso(row.retired_at),
      grace_expires_at: toIso(row.grace_expires_at),
    })),
    readiness,
  };
}

async function handleAuthorize(req, res) {
  const {
    response_type: responseType,
    client_id: legacyClientId,
    clientId: camelClientId,
    redirect_uri: legacyRedirectUri,
    redirectUri: camelRedirectUri,
    scope,
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
    public_role_id: legacyPublicRoleId,
    publicRoleId: camelPublicRoleId,
  } = req.query;
  const clientId = camelClientId || legacyClientId;
  const redirectUri = camelRedirectUri || legacyRedirectUri;
  const requestedRoleIdentifier = camelPublicRoleId || legacyPublicRoleId;

  if (responseType !== "code") {
    return res.status(400).json({ error: "unsupported_response_type", reason_code: "unsupported_response_type" });
  }

  const application = await getApplicationByClient({ clientId });
  const appFailure = validateApplicationState(application);
  if (appFailure) {
    return res.status(400).json({ error: appFailure, reason_code: appFailure });
  }

  if (!redirectUri || !(await validateRedirectUri({ appId: application.app_id, redirectUri }))) {
    return res.status(400).json({ error: "redirect_uri_not_allowed", reason_code: "redirect_uri_not_allowed" });
  }

  const normalizedMethod = String(codeChallengeMethod || "").trim();
  if (!codeChallenge || normalizedMethod !== "S256") {
    return res.redirect(buildOAuthErrorRedirect(redirectUri, "invalid_request", state, "PKCE S256 is required."));
  }

  if (!state || !nonce) {
    return res.redirect(buildOAuthErrorRedirect(redirectUri, "invalid_request", state, "state and nonce are required."));
  }

  const normalizedPublicRoleId = normalizePublicRoleId(requestedRoleIdentifier);
  const role = normalizedPublicRoleId
    ? await getRoleByPublicId({
        tenantId: application.tenant_id,
        appId: application.app_id,
        publicRoleId: normalizedPublicRoleId,
      })
    : null;

  if (requestedRoleIdentifier && (!role || role.status !== "active")) {
    return res.redirect(buildOAuthErrorRedirect(redirectUri, "access_denied", state, "role_disabled"));
  }

  const accessToken = getBearerToken(req);
  if (!accessToken) {
    return res.redirect(
      buildHostedLoginRedirect(req, {
        clientId: application.client_id,
        publicRoleId: role?.public_role_id || normalizedPublicRoleId || "",
        returnTo: req.originalUrl,
      })
    );
  }

  let validated;
  try {
    validated = await getValidatedSessionForToken({
      token: accessToken,
      application,
      publicRoleId: role?.public_role_id || normalizedPublicRoleId || null,
    });
  } catch (error) {
    validated = { error: "login_required" };
  }

  if (validated.error) {
    return res.redirect(buildOAuthErrorRedirect(redirectUri, "login_required", state, validated.error));
  }

  const rawCode = `code_${crypto.randomBytes(32).toString("base64url")}`;
  const expiresAt = addSeconds(new Date(), AUTHORIZATION_CODE_TTL_SECONDS);
  const scopes = normalizeScopes(scope);

  await pool.execute(
    `INSERT INTO AuthorizationCodes
      (code_hash, tenant_id, app_id, tenant_role_id, tenant_user_id, session_id, client_id,
       redirect_uri, code_challenge, code_challenge_method, nonce, state_hash, scopes_json,
       status, expires_at, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'S256', ?, ?, ?, 'active', ?, ?, ?)`,
    [
      hashToken(rawCode),
      application.tenant_id,
      application.app_id,
      validated.session.tenant_role_id,
      validated.session.tenant_user_id,
      validated.session.session_id,
      application.client_id,
      redirectUri,
      codeChallenge,
      nonce,
      hashToken(state),
      JSON.stringify(scopes),
      expiresAt,
      req.ip || null,
      req.get("user-agent") || null,
    ]
  );

  const target = new URL(redirectUri);
  target.searchParams.set("code", rawCode);
  target.searchParams.set("state", state);

  await updateSessionLastUsed(validated.session.session_id);

  return res.redirect(target.toString());
}

async function authenticateTokenClient({ clientId, clientSecret = null }) {
  const application = await getApplicationByClient({ clientId });
  const appFailure = validateApplicationState(application);
  if (appFailure) {
    return { error: appFailure };
  }

  if (application.client_type === "confidential") {
    if (!clientSecret || !application.client_secret_hash) {
      return { error: "invalid_client" };
    }

    const isValidSecret = await bcrypt.compare(clientSecret, application.client_secret_hash);
    if (!isValidSecret) {
      return { error: "invalid_client" };
    }
  }

  return { application };
}

async function fetchAuthorizationCode(rawCode) {
  const [rows] = await pool.execute(
    `SELECT ac.*, tr.public_role_id, tr.role_code, tr.status AS role_status, u.account_status AS user_status,
            u.public_user_id, u.name AS user_name, u.email AS user_email, u.email_verified,
            s.public_session_id, s.status AS session_status, s.expires_at AS session_expires_at,
            a.client_type
     FROM AuthorizationCodes ac
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = ac.tenant_role_id
     LEFT JOIN TenantUsers u ON u.tenant_user_id = ac.tenant_user_id
     LEFT JOIN Sessions s ON s.session_id = ac.session_id
     LEFT JOIN Applications a ON a.app_id = ac.app_id
     WHERE ac.code_hash = ?
     LIMIT 1`,
    [hashToken(rawCode)]
  );

  return rows[0] || null;
}

function verifyPkce({ codeVerifier, codeChallenge, method }) {
  if (!codeVerifier || !codeChallenge || method !== "S256") {
    return false;
  }

  return base64UrlSha256(codeVerifier) === codeChallenge;
}

async function issueTokensForSession({ application, session, nonce = null, scopes = [] }) {
  const accessTokenResult = await buildAccessToken({
    userId: session.tenant_user_id,
    role: "tenant_user",
    tenantId: session.tenant_id,
    appId: session.app_id,
    tenantRoleId: session.tenant_role_id,
    tenantRoleCode: session.role_code,
    sessionId: session.session_id,
    publicSessionId: session.public_session_id,
    publicRoleId: session.public_role_id,
    application,
    name: session.user_name,
    email: session.user_email,
    emailVerified: Boolean(session.email_verified),
    publicUserId: session.public_user_id,
  });

  const idTokenResult = scopes.includes("openid") || application.issue_id_tokens
    ? await buildIdToken({
        userId: session.tenant_user_id,
        role: "tenant_user",
        tenantId: session.tenant_id,
        appId: session.app_id,
        tenantRoleId: session.tenant_role_id,
        tenantRoleCode: session.role_code,
        sessionId: session.session_id,
        publicSessionId: session.public_session_id,
        publicRoleId: session.public_role_id,
        application,
        name: session.user_name,
        email: session.user_email,
        emailVerified: Boolean(session.email_verified),
        nonce,
        publicUserId: session.public_user_id,
      })
    : null;

  const refreshToken = createRefreshToken();
  const refreshExpiresAt = resolveRefreshTokenExpiryDate({
    sessionExpiresAt: session.session_expires_at,
    application,
  });

  await storeRefreshToken({
    sessionId: session.session_id,
    rawToken: refreshToken,
    expiresAt: refreshExpiresAt,
  });

  await recordIssuedToken({
    jti: accessTokenResult.jti,
    tokenType: "access_token",
    tenantId: session.tenant_id,
    appId: session.app_id,
    tenantRoleId: session.tenant_role_id,
    tenantUserId: session.tenant_user_id,
    sessionId: session.session_id,
    signingKeyId: accessTokenResult.signingKeyId,
    kid: accessTokenResult.kid,
    issuer: accessTokenResult.issuer,
    audience: accessTokenResult.audience,
    subject: accessTokenResult.subject,
    issuedAt: accessTokenResult.issuedAt,
    expiresAt: accessTokenResult.expiresAt,
  });

  if (idTokenResult) {
    await recordIssuedToken({
      jti: idTokenResult.jti,
      tokenType: "id_token",
      tenantId: session.tenant_id,
      appId: session.app_id,
      tenantRoleId: session.tenant_role_id,
      tenantUserId: session.tenant_user_id,
      sessionId: session.session_id,
      signingKeyId: idTokenResult.signingKeyId,
      kid: idTokenResult.kid,
      issuer: idTokenResult.issuer,
      audience: idTokenResult.audience,
      subject: idTokenResult.subject,
      issuedAt: idTokenResult.issuedAt,
      expiresAt: idTokenResult.expiresAt,
    });
  }

  return {
    token_type: "Bearer",
    access_token: accessTokenResult.token,
    id_token: idTokenResult?.token || undefined,
    refresh_token: refreshToken,
    expires_in: accessTokenResult.expiresInSeconds,
    refresh_expires_in: Math.max(0, Math.floor((refreshExpiresAt.getTime() - Date.now()) / 1000)),
    publicSessionId: session.public_session_id || null,
    public_session_id: session.public_session_id || null,
  };
}

async function exchangeAuthorizationCode(req) {
  const body = req.body || {};
  const clientId = body.client_id || body.clientId;
  const clientSecret = body.client_secret || body.clientSecret || null;
  const { application, error } = await authenticateTokenClient({ clientId, clientSecret });
  if (error) {
    return { status: 401, body: { error, error_description: "Client authentication failed." } };
  }

  const authorizationCode = await fetchAuthorizationCode(body.code);
  if (!authorizationCode || authorizationCode.client_id !== application.client_id) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Authorization code is invalid." } };
  }

  if (authorizationCode.status !== "active" || hasExpired(authorizationCode.expires_at)) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Authorization code has expired." } };
  }

  if (authorizationCode.redirect_uri !== body.redirect_uri) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Redirect URI does not match." } };
  }

  if (!verifyPkce({
    codeVerifier: body.code_verifier || body.codeVerifier,
    codeChallenge: authorizationCode.code_challenge,
    method: authorizationCode.code_challenge_method,
  })) {
    return { status: 400, body: { error: "invalid_grant", error_description: "PKCE verifier is invalid." } };
  }

  if (authorizationCode.session_status !== "active" || hasExpired(authorizationCode.session_expires_at)) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Session is no longer active." } };
  }

  if (authorizationCode.role_status !== "active") {
    return { status: 400, body: { error: "invalid_grant", error_description: "Role is no longer active." } };
  }

  if (authorizationCode.user_status !== "active") {
    return { status: 400, body: { error: "invalid_grant", error_description: "User is no longer active." } };
  }

  const [updateResult] = await pool.execute(
    `UPDATE AuthorizationCodes
     SET status = 'used', used_at = NOW()
     WHERE authorization_code_id = ?
       AND status = 'active'
       AND expires_at > NOW()`,
    [authorizationCode.authorization_code_id]
  );

  if (!updateResult.affectedRows) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Authorization code is no longer usable." } };
  }

  const scopes = authorizationCode.scopes_json ? JSON.parse(authorizationCode.scopes_json) : ["openid"];
  const tokenResponse = await issueTokensForSession({
    application,
    session: authorizationCode,
    nonce: authorizationCode.nonce,
    scopes,
  });

  await recordAuditLog({
    tenantId: authorizationCode.tenant_id,
    appId: authorizationCode.app_id,
    actorRole: "tenant_user",
    actorId: authorizationCode.tenant_user_id,
    eventType: "oauth.authorization_code_exchanged",
    meta: { sessionId: authorizationCode.session_id },
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
  });

  return { status: 200, body: tokenResponse };
}

async function exchangeRefreshToken(req) {
  const body = req.body || {};
  const clientId = body.client_id || body.clientId;
  const clientSecret = body.client_secret || body.clientSecret || null;
  const { application, error } = await authenticateTokenClient({ clientId, clientSecret });
  if (error) {
    return { status: 401, body: { error, error_description: "Client authentication failed." } };
  }

  const stored = await getActiveRefreshToken(body.refresh_token || body.refreshToken);
  if (!stored || Number(stored.app_id) !== Number(application.app_id)) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Refresh token is invalid." } };
  }

  if (stored.session_status !== "active" || hasExpired(stored.session_expires_at)) {
    return { status: 400, body: { error: "invalid_grant", error_description: "Session is no longer active." } };
  }

  if (stored.app_status !== "active" || stored.app_setup_status !== "active" || stored.app_service_status !== "active") {
    return { status: 400, body: { error: "invalid_grant", error_description: "Application is not active." } };
  }

  if (stored.role_status !== "active" || stored.user_status !== "active") {
    return { status: 400, body: { error: "invalid_grant", error_description: "User or role is not active." } };
  }

  await markRefreshTokenUsed(body.refresh_token || body.refreshToken);

  const session = {
    ...stored,
    session_id: stored.session_id,
    public_session_id: stored.public_session_id,
    tenant_user_id: stored.user_id,
    public_user_id: stored.public_user_id,
    public_role_id: stored.public_role_id,
    role_code: stored.role_code,
    session_expires_at: stored.session_expires_at,
  };
  const tokenResponse = await issueTokensForSession({
    application,
    session,
    scopes: ["openid", "profile", "email"],
  });

  return { status: 200, body: tokenResponse };
}

async function exchangeToken(req) {
  const grantType = String(req.body?.grant_type || req.body?.grantType || "").trim();
  if (grantType === "authorization_code") {
    return exchangeAuthorizationCode(req);
  }

  if (grantType === "refresh_token") {
    return exchangeRefreshToken(req);
  }

  return {
    status: 400,
    body: {
      error: "unsupported_grant_type",
      error_description: "Only authorization_code and refresh_token grants are supported.",
    },
  };
}

async function getUserinfo(req) {
  const token = getBearerToken(req);
  if (!token) {
    return { status: 401, body: { error: "access_token_required" } };
  }

  let payload;
  try {
    payload = await verifyAccessToken(token);
  } catch (error) {
    return { status: 401, body: { error: "invalid_token" } };
  }

  const publicSessionId = normalizePublicSessionId(payload.public_session_id || payload.publicSessionId);
  const sessionId = parsePositiveId(payload.session_id || payload.sessionId);
  const tokenJti = payload.jti || null;

  if ((!publicSessionId && !sessionId) || !tokenJti) {
    return { status: 401, body: { error: "invalid_token" } };
  }

  const [rows] = await pool.execute(
    `SELECT u.tenant_user_id, u.public_user_id, u.name,
            u.email, u.email_verified, u.account_status,
            tr.public_role_id, tr.role_code,
            s.public_session_id, s.status AS session_status, s.expires_at AS session_expires_at,
            s.mfa_method, s.mfa_verified_at
     FROM TenantUsers u
     INNER JOIN TenantRoles tr ON tr.tenant_role_id = u.tenant_role_id
     INNER JOIN Sessions s ON (s.public_session_id = ? OR s.session_id = ?) AND s.user_id = u.tenant_user_id AND s.user_role = 'tenant_user'
     INNER JOIN IssuedTokens it ON it.session_id = s.session_id AND it.jti = ? AND it.status = 'active'
     LIMIT 1`,
    [publicSessionId || null, sessionId || null, tokenJti]
  );

  const row = rows[0] || null;
  if (!row || row.session_status !== "active" || hasExpired(row.session_expires_at) || row.account_status !== "active") {
    return { status: 401, body: { error: "invalid_token" } };
  }

  return {
    status: 200,
    body: {
      sub: payload.sub,
      public_user_id: row.public_user_id || payload.sub,
      publicUserId: row.public_user_id || payload.sub,
      email: row.email,
      email_verified: Boolean(row.email_verified),
      name: row.name,
      public_role_id: row.public_role_id || null,
      publicRoleId: row.public_role_id || null,
      public_session_id: row.public_session_id || null,
      publicSessionId: row.public_session_id || null,
      mfa: {
        verified: ["totp", "recovery_code"].includes(String(row.mfa_method || "")),
        method: row.mfa_method && row.mfa_method !== "none" ? row.mfa_method : null,
        verified_at: row.mfa_verified_at ? new Date(row.mfa_verified_at).toISOString() : null,
      },
    },
  };
}

async function revokeOAuthToken(req) {
  const body = req.body || {};
  const clientId = body.client_id || body.clientId;
  const clientSecret = body.client_secret || body.clientSecret || null;
  const { application, error } = await authenticateTokenClient({ clientId, clientSecret });
  if (error) {
    return { status: 401, body: { error } };
  }

  const token = body.token;
  const tokenTypeHint = String(body.token_type_hint || body.tokenTypeHint || "").trim().toLowerCase();

  if (!token) {
    return { status: 400, body: { error: "invalid_request" } };
  }

  if (tokenTypeHint === "refresh_token") {
    const stored = await getRefreshTokenRecord(token);
    if (stored && Number(stored.app_id) === Number(application.app_id)) {
      await revokeRefreshToken(token, { reasonCode: "admin_action", reasonDetail: "oauth_revoke" });
      await revokeTokensForSession(stored.session_id, { reasonCode: "admin_action", reasonDetail: "oauth_revoke" });
      await pool.execute(
        `UPDATE Sessions
         SET status = 'revoked',
             revoked_at = NOW(),
             revoked_reason = 'admin_action'
         WHERE session_id = ? AND status = 'active'`,
        [stored.session_id]
      );
    }

    return { status: 200, body: { revoked: true } };
  }

  let payload;
  try {
    payload = await verifyAccessToken(token, application);
  } catch (error) {
    return { status: 200, body: { revoked: true } };
  }

  const [issuedRows] = await pool.execute(
    `SELECT jti, app_id, session_id
     FROM IssuedTokens
     WHERE jti = ?
     LIMIT 1`,
    [payload.jti]
  );
  const issuedToken = issuedRows[0] || null;

  if (issuedToken && Number(issuedToken.app_id) === Number(application.app_id)) {
    await pool.execute(
      `UPDATE IssuedTokens
       SET status = 'revoked',
           revoked_at = NOW(),
           revoked_reason = 'oauth_revoke'
       WHERE jti = ? AND status = 'active'`,
      [payload.jti]
    );

    const sessionId = parsePositiveId(issuedToken.session_id) || parsePositiveId(payload.session_id || payload.sessionId);
    if (sessionId) {
      await revokeSession(sessionId, { reasonCode: "admin_action", reasonDetail: "oauth_revoke" });
      await revokeTokensForSession(sessionId, { reasonCode: "admin_action", reasonDetail: "oauth_revoke" });
    }
  }

  return { status: 200, body: { revoked: true } };
}

function getVerificationGuide(req, application) {
  const issuer = getIssuer(req);
  const jwksUrl = publicUrl(req, publicApiPath("/.well-known/jwks.json"));

  return {
    issuer,
    audience: resolveAudience(application),
    jwks_url: jwksUrl,
    algorithms: ["RS256"],
    cache: {
      jwks_cache_ttl_seconds: JWKS_CACHE_SECONDS,
      discovery_cache_ttl_seconds: DISCOVERY_CACHE_SECONDS,
      refresh_on_unknown_kid: true,
    },
    required_claims: [
      "iss",
      "sub",
      "aud",
      "exp",
      "iat",
      "jti",
      "token_type",
      "role_code",
      "session_id",
      "public_session_id",
      "public_role_id",
    ],
    expected_claims: {
      iss: issuer,
      aud: resolveAudience(application),
      token_type: "access_token",
    },
    endpoints: {
      discovery_url: publicUrl(req, publicApiPath("/.well-known/openid-configuration")),
      client_discovery_url: publicUrl(req, publicApiPath(`/clients/${application.client_id}/.well-known/openid-configuration`)),
      jwks_url: jwksUrl,
      token_validation_url: publicUrl(req, publicApiPath("/integration/tokens/validate")),
      session_validation_url: publicUrl(req, publicApiPath("/integration/sessions/validate")),
      central_validation_url: publicUrl(req, publicApiPath("/integration/sessions/validate")),
      introspection_url: publicUrl(req, publicApiPath("/oauth2/introspect")),
      revocation_url: publicUrl(req, publicApiPath("/oauth2/revoke")),
      revocation_feed_url: publicUrl(req, publicApiPath("/integration/revocations")),
      revocation_check_url: publicUrl(req, publicApiPath("/integration/revocations/check")),
      application_status_url: publicUrl(req, publicApiPath("/integration/application/status")),
      application_config_url: publicUrl(req, publicApiPath("/integration/application/config")),
    },
    sample_middleware: {
      runtime: "node-express",
      library: "jsonwebtoken or jose",
      metadata: {
        jwksUrl,
        issuer,
        audience: resolveAudience(application),
        algorithms: ["RS256"],
        requiredTokenType: "access_token",
        rejectIdTokensForApiAuthorization: true,
      },
    },
    recommended_access_token_ttl_seconds: Number(application.access_token_ttl_seconds || 900),
  };
}

module.exports = {
  DISCOVERY_CACHE_SECONDS,
  JWKS_CACHE_SECONDS,
  VERIFICATION_GUIDE_CACHE_SECONDS,
  exchangeToken,
  getApplicationByClient,
  getPublicJwks,
  getSigningKeyStatus,
  getUserinfo,
  getVerificationGuide,
  handleAuthorize,
  publicUrl,
  revokeOAuthToken,
  serializeDiscovery,
  setOidcCacheHeaders,
  validateApplicationState,
};
