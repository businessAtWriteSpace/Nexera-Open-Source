const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const { ACCOUNT_STATUS } = require("../config/constants");
const {
  emitRevocationEvent,
  normalizeRevocationReasonForSession,
} = require("./revocationService");
const { recordOperationalEvent } = require("./operationsService");
const { recordAuthEvent } = require("./authEventService");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const { generatePublicDeveloperId, generatePublicSessionId } = require("../utils/publicIds");

const TABLE_BY_ROLE = {
  admin: "Admins",
  developer: "Tenants",
  tenant_user: "TenantUsers",
};

const ID_FIELD_BY_ROLE = {
  admin: "admin_id",
  developer: "tenant_id",
  tenant_user: "tenant_user_id",
};

const DEFAULT_FAILED_LOGIN_LIMIT = Number(process.env.AUTH_MAX_FAILED_LOGIN_ATTEMPTS || 5);
const DEFAULT_LOCKOUT_MINUTES = Number(process.env.AUTH_LOCKOUT_MINUTES || 15);
const DEFAULT_WEB_SESSION_HOURS = Number(process.env.AUTH_DEFAULT_WEB_SESSION_HOURS || 10);
const DEFAULT_MOBILE_SESSION_MONTHS = Number(process.env.AUTH_DEFAULT_MOBILE_SESSION_MONTHS || 6);
const DEFAULT_VERIFICATION_TOKEN_MINUTES = Number(process.env.AUTH_VERIFICATION_TOKEN_MINUTES || 15);
const DEFAULT_PENDING_SIGNUP_MINUTES = Number(process.env.AUTH_PENDING_SIGNUP_MINUTES || 30);
const DEFAULT_PENDING_TENANT_SIGNUP_MINUTES = Number(process.env.AUTH_PENDING_TENANT_SIGNUP_MINUTES || 30);

function getRoleTable(role) {
  return TABLE_BY_ROLE[role];
}

function getRoleIdField(role) {
  return ID_FIELD_BY_ROLE[role];
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function addMonths(date, months) {
  const result = new Date(date.getTime());
  result.setMonth(result.getMonth() + months);
  return result;
}

function addDuration(date, value, unit) {
  const amount = Number(value);
  const normalizedUnit = String(unit || "hours").toLowerCase();

  if (!Number.isFinite(amount) || amount <= 0) {
    return new Date(date.getTime());
  }

  if (normalizedUnit === "days") {
    return new Date(date.getTime() + amount * 24 * 60 * 60 * 1000);
  }

  if (normalizedUnit === "months") {
    const result = new Date(date.getTime());
    result.setMonth(result.getMonth() + amount);
    return result;
  }

  return addHours(date, amount);
}

function normalizeTenantUserEmail(email) {
  const normalized = String(email || "").trim().toLowerCase();
  return normalized || null;
}

function resolveRolePlatform(roleSettings, platform = null) {
  const requestedPlatform = String(platform || "").trim().toLowerCase();

  if (requestedPlatform === "mobile") {
    if (roleSettings?.supports_mobile === 0 || roleSettings?.supports_mobile === false) {
      return "web";
    }
    return "mobile";
  }

  if (requestedPlatform === "web") {
    if (roleSettings?.supports_web === 0 || roleSettings?.supports_web === false) {
      return "mobile";
    }
    return "web";
  }

  if (roleSettings?.supports_web === 0 || roleSettings?.supports_web === false) {
    return "mobile";
  }

  return "web";
}

async function getTenantRoleSessionSettings(tenantRoleId) {
  if (!tenantRoleId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT r.tenant_role_id, r.tenant_id, r.app_id, r.web_session_timeout_value, r.web_session_timeout_unit,
            r.mobile_session_timeout_value, r.mobile_session_timeout_unit, r.require_signup_otp, r.totp_mfa_policy,
            a.supports_web, a.supports_mobile, a.setup_status, a.status AS app_status,
            a.service_status AS app_service_status
     FROM TenantRoles r
     INNER JOIN Applications a ON a.app_id = r.app_id
     WHERE r.tenant_role_id = ?
     LIMIT 1`,
    [tenantRoleId]
  );

  return rows[0] || null;
}

function resolveRoleSessionExpiry(roleSettings, platform = null) {
  const normalizedPlatform = resolveRolePlatform(roleSettings, platform);

  if (normalizedPlatform === "mobile") {
    return addDuration(
      new Date(),
      roleSettings?.mobile_session_timeout_value || DEFAULT_MOBILE_SESSION_MONTHS,
      roleSettings?.mobile_session_timeout_unit || "months"
    );
  }

  return addDuration(
    new Date(),
    roleSettings?.web_session_timeout_value || DEFAULT_WEB_SESSION_HOURS,
    roleSettings?.web_session_timeout_unit || "hours"
  );
}

async function getApplicationById(appId) {
  if (!appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, app_type, client_type, supports_web, supports_mobile,
            web_session_timeout_hours, mobile_session_timeout_months, require_email_verification,
            setup_status, activated_at, client_id, client_secret_hash, api_credentials_generated_at,
            auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens,
            allow_revocation_feed, access_token_ttl_seconds, id_token_ttl_seconds,
            refresh_token_ttl_seconds, status, service_status, service_stop_reason
     FROM Applications
     WHERE app_id = ?
     LIMIT 1`,
    [appId]
  );

  return rows[0] || null;
}

async function getApplicationByClientId(clientId) {
  const normalizedClientId = String(clientId || "").trim();
  if (!normalizedClientId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, app_type, client_type, supports_web, supports_mobile,
            web_session_timeout_hours, mobile_session_timeout_months, require_email_verification,
            setup_status, activated_at, client_id, client_secret_hash, api_credentials_generated_at,
            auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens,
            allow_revocation_feed, access_token_ttl_seconds, id_token_ttl_seconds,
            refresh_token_ttl_seconds, status, service_status, service_stop_reason
     FROM Applications
     WHERE client_id = ?
     LIMIT 1`,
    [normalizedClientId]
  );

  return rows[0] || null;
}

async function getPrimaryApplicationForTenant(tenantId) {
  if (!tenantId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, app_type, client_type, supports_web, supports_mobile,
            web_session_timeout_hours, mobile_session_timeout_months, require_email_verification,
            setup_status, activated_at, client_id, client_secret_hash, api_credentials_generated_at,
            auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens,
            allow_revocation_feed, access_token_ttl_seconds, id_token_ttl_seconds,
            refresh_token_ttl_seconds, status, service_status, service_stop_reason
     FROM Applications
     WHERE tenant_id = ?
     ORDER BY app_id ASC
     LIMIT 1`,
    [tenantId]
  );

  return rows[0] || null;
}

function normalizeBaseUrlCandidate(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim().toLowerCase();
  if (!raw) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch (error) {
    return null;
  }
}

async function resolveApplicationBaseUrl({ appId = null, tenantId = null } = {}) {
  let application = null;

  if (appId) {
    application = await getApplicationById(appId);
  } else if (tenantId) {
    application = await getPrimaryApplicationForTenant(tenantId);
  }

  if (!application) {
    return null;
  }

  const normalizedBaseUrl = normalizeBaseUrlCandidate(application.primary_base_url);
  if (normalizedBaseUrl) {
    return normalizedBaseUrl;
  }

  if (isSandboxDatabase()) {
    return null;
  }

  const [domainRows] = await pool.execute(
    `SELECT domain
     FROM ApplicationDomains
     WHERE app_id = ?
       AND status = 'active'
       AND is_primary = 1
     ORDER BY created_at ASC
     LIMIT 1`,
    [application.app_id]
  );

  const primaryDomain = domainRows[0]?.domain || null;
  if (!primaryDomain) {
    return null;
  }

  const domainValue = String(primaryDomain).trim().toLowerCase();
  if (!domainValue) {
    return null;
  }

  if (/^https?:\/\//i.test(domainValue)) {
    return normalizeBaseUrlCandidate(domainValue);
  }

  return `https://${domainValue.replace(/\/+$/, "")}`;
}

async function findExistingAccountByEmail(email) {
  const [rows] = await pool.execute(
    `SELECT 'developer' AS account_role, tenant_id AS account_id, tenant_id, email
     FROM Tenants
     WHERE email = ?
     UNION ALL
     SELECT 'admin' AS account_role, admin_id AS account_id, NULL AS tenant_id, email
     FROM Admins
     WHERE email = ?
     LIMIT 1`,
    [email, email]
  );

  return rows[0] || null;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

async function resolveSessionExpiry({ appId = null, tenantRoleId = null, platform = null } = {}) {
  const roleSettings = tenantRoleId ? await getTenantRoleSessionSettings(tenantRoleId) : null;

  if (roleSettings) {
    return resolveRoleSessionExpiry(roleSettings, platform);
  }

  const application = await getApplicationById(appId);
  const normalizedPlatform = resolveRolePlatform(application, platform);

  if (normalizedPlatform === "mobile") {
    return addMonths(new Date(), DEFAULT_MOBILE_SESSION_MONTHS);
  }

  return addHours(new Date(), DEFAULT_WEB_SESSION_HOURS);
}

async function findUserByEmail(role, email) {
  const table = getRoleTable(role);
  if (!table) return null;

  const idField = getRoleIdField(role);
  const [rows] = await pool.execute(
    `SELECT u.*, ui.is_verified AS email_verified
     FROM ${table} u
     LEFT JOIN UserIdentities ui
       ON ui.user_role = ?
      AND ui.user_id = u.${idField}
      AND ui.provider = 'password'
      AND ui.identifier = u.email
     WHERE u.email = ?
     LIMIT 1`,
    [role, email]
  );

  return rows[0] || null;
}

async function findUserById(role, userId) {
  const table = getRoleTable(role);
  if (!table) return null;

  if (role === "tenant_user") {
    const [rows] = await pool.execute(
      `SELECT u.*, r.public_role_id, r.role_code, r.role_name, r.status AS role_status
       FROM TenantUsers u
       INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
       WHERE u.tenant_user_id = ?
       LIMIT 1`,
      [userId]
    );

    return rows[0] || null;
  }

  const idField = getRoleIdField(role);
  const [rows] = await pool.execute(
    `SELECT *
     FROM ${table}
     WHERE ${idField} = ?
     LIMIT 1`,
    [userId]
  );

  return rows[0] || null;
}

async function listSessionsForUser({ role, userId, limit = 25 }) {
  const requestedLimit = Number(limit);
  const rowLimit = Number.isSafeInteger(requestedLimit) ? Math.max(1, requestedLimit || 25) : 25;
  const [rows] = await pool.query(
    `SELECT session_id, public_session_id, tenant_id, app_id, tenant_role_id, user_role, user_id, login_method, status, ip_address, user_agent,
            created_at, last_used_at, expires_at, revoked_at,
            (SELECT name FROM Applications a WHERE a.app_id = s.app_id LIMIT 1) AS app_name
     FROM Sessions s
     WHERE s.user_role = ?
       AND s.user_id = ?
     ORDER BY s.created_at DESC
     LIMIT ?`,
    [role, userId, rowLimit]
  );

  return rows;
}

async function findPendingDeveloperSignupByEmail(email) {
  const [rows] = await pool.execute(
    `SELECT pending_signup_id, email, name, tenant_name, password_hash, status, expires_at, verified_at, created_at, updated_at
     FROM PendingDeveloperSignups
     WHERE email = ?
     LIMIT 1`,
    [email]
  );

  return rows[0] || null;
}

async function upsertPendingDeveloperSignup({ name, email, password, tenantName, expiresInMinutes = DEFAULT_PENDING_SIGNUP_MINUTES }) {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await findPendingDeveloperSignupByEmail(normalizedEmail);
  const expiresAt = addMinutes(new Date(), Math.max(1, Number(expiresInMinutes) || DEFAULT_PENDING_SIGNUP_MINUTES));

  if (existing) {
    await pool.execute(
      `UPDATE PendingDeveloperSignups
       SET name = ?,
           tenant_name = ?,
           password_hash = ?,
           status = 'pending',
           expires_at = ?,
           verified_at = NULL
       WHERE pending_signup_id = ?`,
      [name, tenantName, passwordHash, expiresAt, existing.pending_signup_id]
    );

    return {
      pendingSignupId: existing.pending_signup_id,
      email: normalizedEmail,
      name,
      tenantName,
      passwordHash,
      expiresAt,
      status: "pending",
    };
  }

  const [result] = await pool.execute(
    `INSERT INTO PendingDeveloperSignups
      (email, name, tenant_name, password_hash, status, expires_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [normalizedEmail, name, tenantName, passwordHash, expiresAt]
  );

  return {
    pendingSignupId: result.insertId,
    email: normalizedEmail,
    name,
    tenantName,
    passwordHash,
    expiresAt,
    status: "pending",
  };
}

function generateSignupVerificationCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashSignupVerificationCode(code) {
  const pepper = process.env.VERIFICATION_TOKEN_PEPPER || process.env.JWT_SECRET || "nexera-signup-verification";
  return crypto.createHash("sha256").update(`${pepper}:${code}`).digest("hex");
}

function createTokenFamily() {
  return crypto.randomUUID();
}

async function findPendingTenantUserSignup({ tenantId, appId, tenantRoleId, email }) {
  if (!tenantId || !appId || !tenantRoleId || !email) {
    return null;
  }

  const normalizedEmail = normalizeTenantUserEmail(email);
  if (!normalizedEmail) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT pending_tenant_user_signup_id, tenant_id, app_id, tenant_role_id, name, email, password_hash,
            token_hash, token_family, status, expires_at, verified_at, created_at, updated_at,
            created_via_test_credentials, test_data_expires_at
     FROM PendingTenantUserSignups
     WHERE tenant_id = ?
       AND app_id = ?
       AND tenant_role_id = ?
       AND email = ?
     LIMIT 1`,
    [tenantId, appId, tenantRoleId, normalizedEmail]
  );

  return rows[0] || null;
}

async function upsertPendingTenantUserSignup({
  tenantId,
  appId,
  tenantRoleId,
  name = null,
  email,
  password,
  expiresInMinutes = DEFAULT_PENDING_TENANT_SIGNUP_MINUTES,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const normalizedEmail = normalizeTenantUserEmail(email);
  if (!tenantId || !appId || !tenantRoleId || !normalizedEmail || !password) {
    throw new Error("Pending tenant user signup details are required.");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const code = generateSignupVerificationCode();
  const tokenHash = hashSignupVerificationCode(code);
  const tokenFamily = createTokenFamily();
  const expiresAt = addMinutes(new Date(), Math.max(1, Number(expiresInMinutes) || DEFAULT_PENDING_TENANT_SIGNUP_MINUTES));
  const existing = await findPendingTenantUserSignup({ tenantId, appId, tenantRoleId, email: normalizedEmail });
  const normalizedName = String(name || "").trim() || null;

  if (existing) {
    await pool.execute(
      `UPDATE PendingTenantUserSignups
       SET name = ?,
           password_hash = ?,
           token_hash = ?,
           token_family = ?,
           status = 'pending',
           expires_at = ?,
           created_via_test_credentials = ?,
           test_data_expires_at = ?,
           verified_at = NULL
       WHERE pending_tenant_user_signup_id = ?`,
      [
        normalizedName,
        passwordHash,
        tokenHash,
        tokenFamily,
        expiresAt,
        createdViaTestCredentials ? 1 : 0,
        createdViaTestCredentials ? testDataExpiresAt : null,
        existing.pending_tenant_user_signup_id,
      ]
    );

    return {
      pendingTenantUserSignupId: existing.pending_tenant_user_signup_id,
      code,
      tokenHash,
      tokenFamily,
      expiresAt,
      status: "pending",
      passwordHash,
      email: normalizedEmail,
      name: normalizedName,
    };
  }

  const [result] = await pool.execute(
    `INSERT INTO PendingTenantUserSignups
      (tenant_id, app_id, tenant_role_id, name, email, password_hash, token_hash, token_family, status, expires_at,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      tenantId,
      appId,
      tenantRoleId,
      normalizedName,
      normalizedEmail,
      passwordHash,
      tokenHash,
      tokenFamily,
      expiresAt,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  return {
    pendingTenantUserSignupId: result.insertId,
    code,
    tokenHash,
    tokenFamily,
    expiresAt,
    status: "pending",
    passwordHash,
    email: normalizedEmail,
    name: normalizedName,
  };
}

async function consumePendingTenantUserSignupCode({ tenantId, appId, tenantRoleId, email, code }) {
  const normalizedEmail = normalizeTenantUserEmail(email);
  if (!tenantId || !appId || !tenantRoleId || !normalizedEmail || !code) {
    return null;
  }

  const tokenHash = hashSignupVerificationCode(String(code).trim());
  const [rows] = await pool.execute(
    `SELECT pending_tenant_user_signup_id, tenant_id, app_id, tenant_role_id, name, email, password_hash,
            token_hash, token_family, status, expires_at, verified_at, created_at, updated_at,
            created_via_test_credentials, test_data_expires_at
     FROM PendingTenantUserSignups
     WHERE tenant_id = ?
       AND app_id = ?
       AND tenant_role_id = ?
       AND email = ?
       AND token_hash = ?
       AND status = 'pending'
       AND expires_at > NOW()
     LIMIT 1`,
    [tenantId, appId, tenantRoleId, normalizedEmail, tokenHash]
  );

  const pending = rows[0] || null;
  if (!pending) {
    return null;
  }

  await pool.execute(
    `UPDATE PendingTenantUserSignups
     SET status = 'verified',
         verified_at = NOW()
     WHERE pending_tenant_user_signup_id = ?`,
    [pending.pending_tenant_user_signup_id]
  );

  return pending;
}

async function resendPendingTenantUserSignupCode({ tenantId, appId, tenantRoleId, email, expiresInMinutes = DEFAULT_PENDING_TENANT_SIGNUP_MINUTES }) {
  const existing = await findPendingTenantUserSignup({ tenantId, appId, tenantRoleId, email });

  if (!existing || existing.status !== "pending") {
    return null;
  }

  const code = generateSignupVerificationCode();
  const tokenHash = hashSignupVerificationCode(code);
  const tokenFamily = createTokenFamily();
  const expiresAt = addMinutes(new Date(), Math.max(1, Number(expiresInMinutes) || DEFAULT_PENDING_TENANT_SIGNUP_MINUTES));

  await pool.execute(
    `UPDATE PendingTenantUserSignups
     SET token_hash = ?,
         token_family = ?,
         status = 'pending',
         expires_at = ?,
         verified_at = NULL
     WHERE pending_tenant_user_signup_id = ?`,
    [tokenHash, tokenFamily, expiresAt, existing.pending_tenant_user_signup_id]
  );

  return {
    ...existing,
    code,
    tokenHash,
    tokenFamily,
    expiresAt,
    status: "pending",
  };
}

async function markPendingTenantUserSignupRevoked(pendingTenantUserSignupId) {
  await pool.execute(
    `UPDATE PendingTenantUserSignups
     SET status = 'revoked'
     WHERE pending_tenant_user_signup_id = ?`,
    [pendingTenantUserSignupId]
  );
}

async function getPendingDeveloperSignupById(pendingSignupId) {
  const [rows] = await pool.execute(
    `SELECT pending_signup_id, email, name, tenant_name, password_hash, status, expires_at, verified_at, created_at, updated_at
     FROM PendingDeveloperSignups
     WHERE pending_signup_id = ?
     LIMIT 1`,
    [pendingSignupId]
  );

  return rows[0] || null;
}

async function markPendingDeveloperSignupVerified(pendingSignupId) {
  await pool.execute(
    `UPDATE PendingDeveloperSignups
     SET status = 'verified',
         verified_at = NOW()
     WHERE pending_signup_id = ?`,
    [pendingSignupId]
  );
}

async function createDeveloperAccount({
  name,
  email,
  password,
  passwordHash = null,
  tenantName,
  isVerified = true,
}) {
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const existingAccount = await findExistingAccountByEmail(email);
    if (existingAccount) {
      throw new Error("An account with this email already exists.");
    }

    const resolvedPasswordHash = passwordHash || (password ? await bcrypt.hash(password, 12) : null);
    if (!resolvedPasswordHash) {
      throw new Error("Password hash is required.");
    }

    const publicDeveloperId = generatePublicDeveloperId();
    const [tenantResult] = await conn.execute(
      `INSERT INTO Tenants
        (public_developer_id, name, owner_name, slug, default_domain, email, password_hash, account_status, failed_login_attempts, last_failed_login_at, locked_until)
       VALUES (?, ?, ?, LOWER(REPLACE(?, ' ', '-')), NULL, ?, ?, ?, 0, NULL, NULL)`,
      [publicDeveloperId, tenantName, name, tenantName, email, resolvedPasswordHash, ACCOUNT_STATUS.active]
    );

    await conn.execute(
      `INSERT INTO UserIdentities
        (tenant_id, user_role, user_id, provider, identifier, provider_subject, is_verified)
       VALUES (?, 'developer', ?, 'password', ?, NULL, ?)`,
      [tenantResult.insertId, tenantResult.insertId, email, isVerified ? 1 : 0]
    );

    await conn.commit();

    const developer = {
      id: tenantResult.insertId,
      publicUserId: publicDeveloperId,
      public_user_id: publicDeveloperId,
      publicDeveloperId,
      public_developer_id: publicDeveloperId,
      role: "developer",
      tenantId: tenantResult.insertId,
      name,
      email,
      emailVerified: Boolean(isVerified),
    };

    return developer;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function createDeveloperAccountFromPendingSignup(pendingSignup) {
  if (!pendingSignup) {
    throw new Error("Pending signup is required.");
  }

  return createDeveloperAccount({
    name: pendingSignup.name,
    email: pendingSignup.email,
    passwordHash: pendingSignup.password_hash,
    tenantName: pendingSignup.tenant_name,
    isVerified: true,
  });
}

async function getPasswordIdentityVerification(role, userId, email) {
  const [rows] = await pool.execute(
    `SELECT is_verified
     FROM UserIdentities
     WHERE user_role = ?
       AND user_id = ?
       AND provider = 'password'
       AND identifier = ?
     LIMIT 1`,
    [role, userId, email]
  );

  return rows[0] || null;
}

async function setPasswordIdentityVerification(role, userId, email, isVerified = true) {
  await pool.execute(
    `UPDATE UserIdentities
     SET is_verified = ?
     WHERE user_role = ?
       AND user_id = ?
       AND provider = 'password'
       AND identifier = ?`,
    [isVerified ? 1 : 0, role, userId, email]
  );
}

async function updatePasswordForUser(role, userId, passwordHash) {
  const table = getRoleTable(role);
  const idField = getRoleIdField(role);

  if (!table || !idField) {
    return;
  }

  await pool.execute(
    `UPDATE ${table}
     SET password_hash = ?,
         failed_login_attempts = 0,
         last_failed_login_at = NULL,
         locked_until = NULL
     WHERE ${idField} = ?`,
    [passwordHash, userId]
  );
}

async function updateEmailForUser(role, userId, currentEmail, nextEmail) {
  const table = getRoleTable(role);
  const idField = getRoleIdField(role);

  if (!table || !idField) {
    return;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.execute(
      `UPDATE ${table}
       SET email = ?
       WHERE ${idField} = ?`,
      [nextEmail, userId]
    );

    await conn.execute(
      `UPDATE UserIdentities
       SET identifier = ?, is_verified = 1
       WHERE user_role = ?
         AND user_id = ?
         AND provider = 'password'
         AND identifier = ?`,
      [nextEmail, role, userId, currentEmail]
    );

    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function verifyPassword(candidatePassword, passwordHash) {
  if (!passwordHash) {
    return false;
  }

  return bcrypt.compare(candidatePassword, passwordHash);
}

async function incrementFailedLoginAttempt(role, userId, { limit = DEFAULT_FAILED_LOGIN_LIMIT, lockoutMinutes = DEFAULT_LOCKOUT_MINUTES } = {}) {
  const table = getRoleTable(role);
  const idField = getRoleIdField(role);

  if (!table || !idField) {
    return null;
  }

  await pool.execute(
    `UPDATE ${table}
     SET failed_login_attempts = COALESCE(failed_login_attempts, 0) + 1,
         last_failed_login_at = NOW(),
         locked_until = CASE
           WHEN COALESCE(failed_login_attempts, 0) + 1 >= ?
             THEN DATE_ADD(NOW(), INTERVAL ? MINUTE)
           ELSE locked_until
         END
     WHERE ${idField} = ?`,
    [limit, lockoutMinutes, userId]
  );

  const [rows] = await pool.execute(
    `SELECT failed_login_attempts, last_failed_login_at, locked_until
     FROM ${table}
     WHERE ${idField} = ?
     LIMIT 1`,
    [userId]
  );

  return rows[0] || null;
}

async function resetFailedLoginAttempts(role, userId) {
  const table = getRoleTable(role);
  const idField = getRoleIdField(role);

  if (!table || !idField) {
    return;
  }

  await pool.execute(
    `UPDATE ${table}
     SET failed_login_attempts = 0,
         last_failed_login_at = NULL,
         locked_until = NULL
     WHERE ${idField} = ?`,
    [userId]
  );
}

async function createSession({
  role,
  userId,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  platform = null,
  loginMethod = "password",
  mfaMethod = "none",
  mfaVerifiedAt = null,
  ipAddress = null,
  userAgent = null,
  expiresAt = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const sessionExpiresAt = expiresAt || (await resolveSessionExpiry({ appId, tenantRoleId, platform }));
  const publicSessionId = generatePublicSessionId();
  const normalizedMfaMethod = ["totp", "recovery_code"].includes(String(mfaMethod || "")) ? mfaMethod : "none";

  const [result] = await pool.execute(
    `INSERT INTO Sessions
      (public_session_id, tenant_id, app_id, tenant_role_id, platform, user_role, user_id, login_method, mfa_method, mfa_verified_at, status,
       ip_address, user_agent, expires_at, created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    [
      publicSessionId,
      tenantId,
      appId,
      tenantRoleId,
      platform,
      role,
      userId,
      loginMethod,
      normalizedMfaMethod,
      mfaVerifiedAt || null,
      ipAddress,
      userAgent,
      sessionExpiresAt,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  await pool.execute(
    `UPDATE Sessions s
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
     SET s.session_jti = ?,
         s.refresh_token_family = ?,
         s.role_code = COALESCE(tr.role_code, s.role_code)
     WHERE s.session_id = ?`,
    [crypto.randomUUID(), `session:${result.insertId}`, result.insertId]
  );

  return {
    sessionId: result.insertId,
    publicSessionId,
    expiresAt: sessionExpiresAt,
    mfaMethod: normalizedMfaMethod,
    mfaVerifiedAt: mfaVerifiedAt || null,
  };
}

function tenantUserIdFromSession(row) {
  return row?.user_role === "tenant_user" ? row.user_id : null;
}

async function emitSessionRevokedEvent(row, { reasonCode = "session_revoked", reasonDetail = null, meta = null } = {}) {
  if (!row) {
    return;
  }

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
    meta: {
      ...(meta || {}),
      userRole: row.user_role || null,
      userId: row.user_id || null,
      previousStatus: row.status || null,
    },
  });
}

async function revokeSession(sessionId, options = {}) {
  const [rows] = await pool.execute(
    `SELECT session_id, public_session_id, tenant_id, app_id, tenant_role_id, user_role, user_id,
            session_jti, refresh_token_family, status
     FROM Sessions
     WHERE session_id = ?
     LIMIT 1`,
    [sessionId]
  );
  const session = rows[0] || null;
  const sessionReason = normalizeRevocationReasonForSession(options.reasonCode || "session_revoked");

  await pool.execute(
    `UPDATE Sessions
     SET status = 'revoked',
         revoked_at = NOW(),
         revoked_reason = ?
     WHERE session_id = ?`,
    [sessionReason, sessionId]
  );

  if (session && session.status === "active") {
    await emitSessionRevokedEvent(session, options);
  }
}

async function updateSessionLastUsed(sessionId) {
  await pool.execute(
    `UPDATE Sessions
     SET last_used_at = NOW()
     WHERE session_id = ? AND status = 'active'`,
    [sessionId]
  );
}

async function getSessionById(sessionId) {
  const [rows] = await pool.execute(
    `SELECT *
     FROM Sessions
     WHERE session_id = ?
     LIMIT 1`,
    [sessionId]
  );

  return rows[0] || null;
}

async function getSessionByPublicId(publicSessionId) {
  const [rows] = await pool.execute(
    `SELECT *
     FROM Sessions
     WHERE public_session_id = ?
     LIMIT 1`,
    [publicSessionId]
  );

  return rows[0] || null;
}

async function markSessionCompromised(sessionId) {
  const [rows] = await pool.execute(
    `SELECT session_id, public_session_id, tenant_id, app_id, tenant_role_id, user_role, user_id,
            session_jti, refresh_token_family, status
     FROM Sessions
     WHERE session_id = ?
     LIMIT 1`,
    [sessionId]
  );
  const session = rows[0] || null;

  await pool.execute(
    `UPDATE Sessions
     SET status = 'compromised',
         revoked_at = NOW(),
         revoked_reason = 'compromised'
     WHERE session_id = ? AND status = 'active'`,
    [sessionId]
  );

  if (session && session.status === "active") {
    await emitSessionRevokedEvent(session, { reasonCode: "compromised" });
  }
}

async function getCurrentUser({ role, userId }) {
  const table = getRoleTable(role);
  if (!table) return null;

  const idField = role === "admin" ? "admin_id" : "tenant_id";
  if (role === "tenant_user") {
    const [rows] = await pool.execute(
      `SELECT u.*, r.public_role_id, r.role_code, r.role_name, r.status AS role_status
       FROM TenantUsers u
       INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
       WHERE u.tenant_user_id = ?
       LIMIT 1`,
      [userId]
    );

    return rows[0] || null;
  }

  const [rows] = await pool.execute(
    `SELECT * FROM ${table} WHERE ${idField} = ? LIMIT 1`,
    [userId]
  );

  return rows[0] || null;
}

async function recordAuditLog({
  tenantId = null,
  appId = null,
  actorRole = null,
  actorId = null,
  eventType,
  meta = null,
  ipAddress = null,
  userAgent = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  if (String(eventType || "").includes("login_failed") || String(eventType || "").includes("login_locked_out")) {
    recordOperationalEvent("login_failure", {
      tenantId,
      appId,
      reason: eventType,
    });
  }

  if (String(eventType || "").includes("refresh_token_reuse_detected")) {
    recordOperationalEvent("refresh_failure", {
      tenantId,
      appId,
      reason: eventType,
    });
  }

  await pool.execute(
    `INSERT INTO AuditLogs
      (tenant_id, app_id, actor_role, actor_id, event_type, meta_json, ip_address, user_agent,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId,
      appId,
      actorRole,
      actorId,
      eventType,
      meta ? JSON.stringify(meta) : null,
      ipAddress,
      userAgent,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  void recordAuthEvent({
    tenantId,
    appId,
    actorRole,
    actorId,
    eventType,
    source: "audit",
    meta,
    ipAddress,
    userAgent,
    createdViaTestCredentials,
    testDataExpiresAt,
  }).catch(() => {});
}

module.exports = {
  TABLE_BY_ROLE,
  findUserByEmail,
  createDeveloperAccount,
  verifyPassword,
  getApplicationById,
  getApplicationByClientId,
  getPrimaryApplicationForTenant,
  resolveApplicationBaseUrl,
  findExistingAccountByEmail,
  findPendingDeveloperSignupByEmail,
  upsertPendingDeveloperSignup,
  getPendingDeveloperSignupById,
  markPendingDeveloperSignupVerified,
  resolveSessionExpiry,
  incrementFailedLoginAttempt,
  resetFailedLoginAttempts,
  createSession,
  revokeSession,
  updateSessionLastUsed,
  getSessionById,
  getSessionByPublicId,
  markSessionCompromised,
  getCurrentUser,
  recordAuditLog,
  getPasswordIdentityVerification,
  setPasswordIdentityVerification,
  findUserById,
  listSessionsForUser,
  updatePasswordForUser,
  updateEmailForUser,
  DEFAULT_VERIFICATION_TOKEN_MINUTES,
  DEFAULT_PENDING_SIGNUP_MINUTES,
  DEFAULT_PENDING_TENANT_SIGNUP_MINUTES,
  createDeveloperAccountFromPendingSignup,
  findPendingTenantUserSignup,
  upsertPendingTenantUserSignup,
  consumePendingTenantUserSignupCode,
  resendPendingTenantUserSignupCode,
  markPendingTenantUserSignupRevoked,
};
