const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const {
  generatePublicTenantUserId,
  generatePublicRoleId,
} = require("../utils/publicIds");

function normalizeTenantRoleCode(roleCode) {
  if (!roleCode) {
    return null;
  }

  const normalized = String(roleCode).trim().replace(/[^0-9]/g, "");
  if (!normalized || normalized.length !== 4) {
    return null;
  }

  return normalized;
}

function normalizeTenantUserEmail(email) {
  if (!email) {
    return null;
  }

  const normalized = String(email).trim().toLowerCase();
  return normalized || null;
}

function normalizeRoleTimeoutUnit(value, fallback = "hours") {
  const normalized = String(value || "").trim().toLowerCase();
  if (["hours", "days", "months"].includes(normalized)) {
    return normalized;
  }

  return fallback;
}

const ROLE_TIMEOUT_LIMITS = {
  hours: 24,
  days: 30,
  months: 36,
};
const ROLE_CODE_MAX = 9999;
const ROLE_CODE_CREATE_RETRIES = 5;

function normalizeTotpMfaPolicy(value, fallback = "optional") {
  const normalized = String(value || "").trim().toLowerCase();
  if (["off", "optional", "required"].includes(normalized)) {
    return normalized;
  }

  return fallback;
}

function validateRoleTimeoutValue(label, value, unit, fallbackUnit) {
  const normalizedUnit = normalizeRoleTimeoutUnit(unit, fallbackUnit);
  const limit = ROLE_TIMEOUT_LIMITS[normalizedUnit] || ROLE_TIMEOUT_LIMITS.hours;
  const rawValue = String(value ?? "").trim();

  if (!rawValue) {
    const error = new Error(`${label} is required.`);
    error.statusCode = 400;
    throw error;
  }

  if (!/^\d+$/.test(rawValue)) {
    const error = new Error(`${label} must be a whole number.`);
    error.statusCode = 400;
    throw error;
  }

  const parsed = Number(rawValue);
  if (parsed < 1 || parsed > limit) {
    const error = new Error(`${label} must be between 1 and ${limit} ${normalizedUnit}.`);
    error.statusCode = 400;
    throw error;
  }

  return parsed;
}

function createRoleDeleteConflict(message, code) {
  const error = new Error(message);
  error.statusCode = 409;
  error.code = code;
  return error;
}

function createRoleConflict(message, code) {
  const error = new Error(message);
  error.statusCode = 409;
  error.code = code;
  return error;
}

function isDuplicateRoleCodeError(error) {
  return error?.code === "ER_DUP_ENTRY" && /uniq_tenant_role_code/i.test(String(error?.sqlMessage || error?.message || ""));
}

async function generateTenantRoleCode({ tenantId, appId, connection = pool } = {}) {
  if (!tenantId || !appId) {
    return String(crypto.randomInt(0, 10000)).padStart(4, "0");
  }

  const [rows] = await connection.execute(
    `SELECT role_code
     FROM TenantRoles
     WHERE tenant_id = ?
       AND app_id = ?
     ORDER BY role_code ASC
     FOR UPDATE`,
    [tenantId, appId]
  );

  const usedCodes = new Set(
    rows
      .map((row) => normalizeTenantRoleCode(row.role_code))
      .filter(Boolean)
  );

  for (let codeNumber = 1; codeNumber <= ROLE_CODE_MAX; codeNumber += 1) {
    const candidate = String(codeNumber).padStart(4, "0");
    if (!usedCodes.has(candidate)) {
      return candidate;
    }
  }

  throw createRoleConflict("A single application cannot have more than 9999 generated role codes.", "ROLE_CODE_EXHAUSTED");
}

async function getTenantRoleByCode({ tenantId, appId, roleCode }) {
  const normalizedRoleCode = normalizeTenantRoleCode(roleCode);
  if (!tenantId || !appId || !normalizedRoleCode) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id, tenant_id, app_id, public_role_id, role_code, role_name, status,
            permissions_json, created_at, updated_at,
            web_session_timeout_value, web_session_timeout_unit,
            mobile_session_timeout_value, mobile_session_timeout_unit,
            require_signup_otp, totp_mfa_policy
     FROM TenantRoles
     WHERE tenant_id = ?
       AND app_id = ?
       AND role_code = ?
     LIMIT 1`,
    [tenantId, appId, normalizedRoleCode]
  );

  return rows[0] || null;
}

async function getTenantRoleByPublicId({ tenantId, appId, publicRoleId }) {
  if (!tenantId || !appId || !publicRoleId) {
    return null;
  }

  const normalizedPublicRoleId = String(publicRoleId).trim().toLowerCase();
  if (!/^nexera_role_[0-9a-f]{32}$/.test(normalizedPublicRoleId)) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id, tenant_id, app_id, public_role_id, role_code, role_name, status,
            permissions_json, created_at, updated_at,
            web_session_timeout_value, web_session_timeout_unit,
            mobile_session_timeout_value, mobile_session_timeout_unit,
            require_signup_otp, totp_mfa_policy
     FROM TenantRoles
     WHERE tenant_id = ?
       AND app_id = ?
       AND public_role_id = ?
     LIMIT 1`,
    [tenantId, appId, normalizedPublicRoleId]
  );

  return rows[0] || null;
}

async function getTenantRoleById(tenantRoleId) {
  if (!tenantRoleId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id, tenant_id, app_id, public_role_id, role_code, role_name, status,
            permissions_json, created_at, updated_at,
            web_session_timeout_value, web_session_timeout_unit,
            mobile_session_timeout_value, mobile_session_timeout_unit,
            require_signup_otp, totp_mfa_policy
     FROM TenantRoles
     WHERE tenant_role_id = ?
     LIMIT 1`,
    [tenantRoleId]
  );

  return rows[0] || null;
}

async function listTenantRoles({ tenantId, appId }) {
  const [rows] = await pool.execute(
    `SELECT tenant_role_id, tenant_id, app_id, public_role_id, role_code, role_name, status,
            permissions_json, created_at, updated_at,
            web_session_timeout_value, web_session_timeout_unit,
            mobile_session_timeout_value, mobile_session_timeout_unit,
            require_signup_otp, totp_mfa_policy
     FROM TenantRoles
     WHERE tenant_id = ?
       AND app_id = ?
     ORDER BY created_at ASC, tenant_role_id ASC`,
    [tenantId, appId]
  );

  return rows;
}

async function createTenantRole({
  tenantId,
  appId,
  roleName,
  permissions = null,
}) {
  const normalizedRoleName = String(roleName || "").trim();
  if (!tenantId || !appId || !normalizedRoleName) {
    throw new Error("Tenant role details are required.");
  }

  const permissionsJson = permissions === null || permissions === undefined ? null : JSON.stringify(permissions);

  let lastDuplicateError = null;

  for (let attempt = 1; attempt <= ROLE_CODE_CREATE_RETRIES; attempt += 1) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const generatedRoleCode = await generateTenantRoleCode({ tenantId, appId, connection: conn });
      const publicRoleId = generatePublicRoleId();

      const [result] = await conn.execute(
        `INSERT INTO TenantRoles
          (public_role_id, tenant_id, app_id, role_code, role_name, status, permissions_json)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`,
        [publicRoleId, tenantId, appId, generatedRoleCode, normalizedRoleName, permissionsJson]
      );

      await conn.commit();

      return {
        tenantRoleId: result.insertId,
        publicRoleId,
        tenantId,
        appId,
        roleCode: generatedRoleCode,
        roleName: normalizedRoleName,
        status: "active",
        totpMfaPolicy: "optional",
        totp_mfa_policy: "optional",
        permissions: permissionsJson ? JSON.parse(permissionsJson) : null,
      };
    } catch (error) {
      await conn.rollback();

      if (isDuplicateRoleCodeError(error) && attempt < ROLE_CODE_CREATE_RETRIES) {
        lastDuplicateError = error;
        continue;
      }

      if (isDuplicateRoleCodeError(error)) {
        throw createRoleConflict(
          "Role code generation collided with another request. Please try again.",
          "ROLE_CODE_COLLISION"
        );
      }

      throw error;
    } finally {
      conn.release();
    }
  }

  throw lastDuplicateError || createRoleConflict("Unable to generate a unique role code.", "ROLE_CODE_COLLISION");
}

async function updateTenantRole({
  tenantId,
  appId,
  tenantRoleId,
  roleName = null,
  status = null,
  webSessionTimeoutValue = null,
  webSessionTimeoutUnit = null,
  mobileSessionTimeoutValue = null,
  mobileSessionTimeoutUnit = null,
  requireSignupOtp = null,
  totpMfaPolicy = null,
}) {
  if (!tenantId || !appId || !tenantRoleId) {
    throw new Error("Tenant role details are required.");
  }

  const currentRole = await getTenantRoleById(tenantRoleId);
  if (!currentRole) {
    return null;
  }

  if (Number(currentRole.tenant_id) !== Number(tenantId) || Number(currentRole.app_id) !== Number(appId)) {
    return null;
  }

  const updates = [];
  const values = [];
  const nextWebUnit = normalizeRoleTimeoutUnit(
    webSessionTimeoutUnit !== null && webSessionTimeoutUnit !== undefined
      ? webSessionTimeoutUnit
      : currentRole.web_session_timeout_unit,
    "hours"
  );
  const nextMobileUnit = normalizeRoleTimeoutUnit(
    mobileSessionTimeoutUnit !== null && mobileSessionTimeoutUnit !== undefined
      ? mobileSessionTimeoutUnit
      : currentRole.mobile_session_timeout_unit,
    "months"
  );

  if (roleName !== null && roleName !== undefined) {
    updates.push("role_name = ?");
    values.push(String(roleName).trim());
  }

  if (status !== null && status !== undefined) {
    const normalizedStatus = ["active", "disabled"].includes(String(status).trim().toLowerCase())
      ? String(status).trim().toLowerCase()
      : null;
    if (!normalizedStatus) {
      throw new Error("Invalid role status.");
    }
    updates.push("status = ?");
    values.push(normalizedStatus);
  }

  if (webSessionTimeoutValue !== null && webSessionTimeoutValue !== undefined) {
    updates.push("web_session_timeout_value = ?");
    values.push(validateRoleTimeoutValue("Web timeout", webSessionTimeoutValue, nextWebUnit, "hours"));
  }

  if (webSessionTimeoutUnit !== null && webSessionTimeoutUnit !== undefined) {
    updates.push("web_session_timeout_unit = ?");
    values.push(nextWebUnit);
  }

  if (mobileSessionTimeoutValue !== null && mobileSessionTimeoutValue !== undefined) {
    updates.push("mobile_session_timeout_value = ?");
    values.push(validateRoleTimeoutValue("Mobile timeout", mobileSessionTimeoutValue, nextMobileUnit, "months"));
  }

  if (mobileSessionTimeoutUnit !== null && mobileSessionTimeoutUnit !== undefined) {
    updates.push("mobile_session_timeout_unit = ?");
    values.push(nextMobileUnit);
  }

  if (requireSignupOtp !== null && requireSignupOtp !== undefined) {
    updates.push("require_signup_otp = ?");
    values.push(Boolean(requireSignupOtp) ? 1 : 0);
  }

  if (totpMfaPolicy !== null && totpMfaPolicy !== undefined) {
    updates.push("totp_mfa_policy = ?");
    values.push(normalizeTotpMfaPolicy(totpMfaPolicy, currentRole.totp_mfa_policy || "optional"));
  }

  if (!updates.length) {
    throw new Error("No role fields provided to update.");
  }

  values.push(tenantId, appId, tenantRoleId);

  await pool.execute(
    `UPDATE TenantRoles
     SET ${updates.join(", ")}
     WHERE tenant_id = ?
       AND app_id = ?
       AND tenant_role_id = ?`,
    values
  );

  return getTenantRoleById(tenantRoleId);
}

async function deleteTenantRole({ tenantId, appId, tenantRoleId }) {
  if (!tenantId || !appId || !tenantRoleId) {
    throw new Error("Tenant role details are required.");
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [roleRows] = await conn.execute(
      `SELECT tenant_role_id, tenant_id, app_id, role_code, role_name, status
       FROM TenantRoles
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?
       LIMIT 1
       FOR UPDATE`,
      [tenantId, appId, tenantRoleId]
    );

    const role = roleRows[0] || null;
    if (!role) {
      await conn.rollback();
      return null;
    }

    const [roleCountRows] = await conn.execute(
      `SELECT COUNT(*) AS total_roles
       FROM TenantRoles
       WHERE tenant_id = ?
         AND app_id = ?`,
      [tenantId, appId]
    );

    if (Number(roleCountRows[0]?.total_roles || 0) <= 1) {
      throw createRoleDeleteConflict("At least one role is required for every application.", "ROLE_DELETE_LAST_ROLE");
    }

    const [tenantUserRows] = await conn.execute(
      `SELECT COUNT(*) AS total_users
       FROM TenantUsers
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?`,
      [tenantId, appId, tenantRoleId]
    );

    if (Number(tenantUserRows[0]?.total_users || 0) > 0) {
      throw createRoleDeleteConflict(
        "This role has tenant users attached. Disable it or move the users before deleting it.",
        "ROLE_DELETE_HAS_USERS"
      );
    }

    const [pendingSignupRows] = await conn.execute(
      `SELECT COUNT(*) AS total_pending_signups
       FROM PendingTenantUserSignups
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?
         AND status = 'pending'`,
      [tenantId, appId, tenantRoleId]
    );

    if (Number(pendingSignupRows[0]?.total_pending_signups || 0) > 0) {
      throw createRoleDeleteConflict(
        "This role has pending signup requests. Resolve those requests before deleting it.",
        "ROLE_DELETE_HAS_PENDING_SIGNUPS"
      );
    }

    await conn.execute(
      `DELETE FROM TenantRoles
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?`,
      [tenantId, appId, tenantRoleId]
    );

    await conn.commit();

    return {
      deletedRole: role,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function findTenantUserByCredentials({ tenantId, appId, roleCode, email }) {
  const normalizedRoleCode = normalizeTenantRoleCode(roleCode);
  const normalizedEmail = normalizeTenantUserEmail(email);

  if (!tenantId || !appId || !normalizedRoleCode || !normalizedEmail) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       r.public_role_id,
       u.name,
       u.email,
       u.password_hash,
       u.account_status,
       u.failed_login_attempts,
       u.last_failed_login_at,
       u.locked_until,
       u.email_verified,
       u.created_via_test_credentials,
       u.test_data_expires_at,
       u.created_at,
       u.updated_at,
       r.role_code,
       r.role_name,
       r.status AS role_status,
       r.totp_mfa_policy,
       a.status AS app_status,
       a.setup_status AS app_setup_status,
       a.service_status AS app_service_status,
       a.service_stop_reason AS app_service_stop_reason,
       a.name AS app_name
     FROM TenantUsers u
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     LEFT JOIN Applications a ON a.app_id = u.app_id
     WHERE u.tenant_id = ?
       AND u.app_id = ?
       AND r.role_code = ?
       AND u.email = ?
     LIMIT 1`,
    [tenantId, appId, normalizedRoleCode, normalizedEmail]
  );

  return rows[0] || null;
}

async function findTenantUserByEmailRole({ tenantId, appId, tenantRoleId, email }) {
  const normalizedEmail = normalizeTenantUserEmail(email);
  if (!tenantId || !appId || !tenantRoleId || !normalizedEmail) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       r.public_role_id,
       u.name,
       u.email,
       u.password_hash,
       u.account_status,
       u.email_verified,
       u.created_via_test_credentials,
       u.test_data_expires_at,
       u.created_at,
       u.failed_login_attempts,
       u.last_failed_login_at,
       u.locked_until,
       r.role_code,
       r.role_name,
       r.status AS role_status,
       r.totp_mfa_policy
     FROM TenantUsers u
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     WHERE u.tenant_id = ?
       AND u.app_id = ?
       AND u.tenant_role_id = ?
       AND u.email = ?
     LIMIT 1`,
    [tenantId, appId, tenantRoleId, normalizedEmail]
  );

  return rows[0] || null;
}

async function findTenantUserById(tenantUserId) {
  if (!tenantUserId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       r.public_role_id,
       u.name,
       u.email,
       u.account_status,
       u.email_verified,
       u.created_via_test_credentials,
       u.test_data_expires_at,
       u.created_at,
       r.role_code,
       r.role_name,
       r.status AS role_status,
       r.totp_mfa_policy,
       a.status AS app_status,
       a.setup_status AS app_setup_status,
       a.service_status AS app_service_status,
       a.service_stop_reason AS app_service_stop_reason,
       a.name AS app_name
     FROM TenantUsers u
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     LEFT JOIN Applications a ON a.app_id = u.app_id
     WHERE u.tenant_user_id = ?
     LIMIT 1`,
    [tenantUserId]
  );

  return rows[0] || null;
}

async function listTenantUsers({ tenantId, appId, roleCode = null }) {
  const normalizedRoleCode = normalizeTenantRoleCode(roleCode);
  const params = [tenantId, appId];
  let roleFilter = "";

  if (normalizedRoleCode) {
    roleFilter = " AND r.role_code = ?";
    params.push(normalizedRoleCode);
  }

  const [rows] = await pool.execute(
    `SELECT
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       r.public_role_id,
       u.name,
       u.email,
       u.account_status,
       u.email_verified,
       u.created_via_test_credentials,
       u.test_data_expires_at,
       u.failed_login_attempts,
       u.last_failed_login_at,
       u.locked_until,
       u.created_at,
       u.updated_at,
       r.role_code,
       r.role_name,
       r.status AS role_status
     FROM TenantUsers u
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     WHERE u.tenant_id = ?
       AND u.app_id = ?${roleFilter}
     ORDER BY u.created_at DESC`,
    params
  );

  return rows;
}

async function createTenantUser({
  tenantId,
  appId,
  roleCode,
  email,
  password,
  passwordHash = null,
  name = null,
  accountStatus = "active",
  emailVerified = true,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const role = await getTenantRoleByCode({ tenantId, appId, roleCode });
  if (!role) {
    throw new Error("Tenant role not found.");
  }

  if (role.status !== "active") {
    throw new Error("Tenant role is not active.");
  }

  const normalizedEmail = normalizeTenantUserEmail(email);
  if (!tenantId || !appId || !normalizedEmail || (!password && passwordHash === undefined)) {
    throw new Error("Tenant user details are required.");
  }

  const resolvedPasswordHash = passwordHash || (password ? await bcrypt.hash(password, 12) : null);
  const normalizedName = String(name || "").trim() || null;

  let publicUserId = null;
  let result = null;
  for (let attempt = 0; attempt < 5 && !result; attempt += 1) {
    publicUserId = generatePublicTenantUserId();
    try {
      [result] = await pool.execute(
        `INSERT INTO TenantUsers
          (public_user_id, tenant_id, app_id, tenant_role_id, name, email, password_hash, account_status, email_verified,
           created_via_test_credentials, test_data_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          publicUserId,
          tenantId,
          appId,
          role.tenant_role_id,
          normalizedName,
          normalizedEmail,
          resolvedPasswordHash,
          accountStatus,
          emailVerified ? 1 : 0,
          createdViaTestCredentials ? 1 : 0,
          createdViaTestCredentials ? testDataExpiresAt : null,
        ]
      );
    } catch (error) {
      if (error?.code !== "ER_DUP_ENTRY" || !String(error?.message || "").includes("uniq_tenant_user_public_id")) {
        throw error;
      }
    }
  }

  if (!result) {
    throw new Error("Unable to generate a unique tenant user subject.");
  }

  return {
    tenantUserId: result.insertId,
    publicUserId,
    tenantId,
    appId,
    tenantRoleId: role.tenant_role_id,
    publicRoleId: role.public_role_id,
    roleCode: role.role_code,
    roleName: role.role_name,
    name: normalizedName,
    email: normalizedEmail,
    accountStatus,
    emailVerified: Boolean(emailVerified),
    created_via_test_credentials: createdViaTestCredentials ? 1 : 0,
    test_data_expires_at: createdViaTestCredentials ? testDataExpiresAt : null,
    createdViaTestCredentials: Boolean(createdViaTestCredentials),
    testDataExpiresAt: createdViaTestCredentials ? testDataExpiresAt : null,
  };
}

module.exports = {
  createTenantRole,
  createTenantUser,
  deleteTenantRole,
  findTenantUserByCredentials,
  findTenantUserByEmailRole,
  findTenantUserById,
  generateTenantRoleCode,
  getTenantRoleByCode,
  getTenantRoleByPublicId,
  getTenantRoleById,
  listTenantRoles,
  listTenantUsers,
  normalizeTenantRoleCode,
  normalizeTenantUserEmail,
  normalizeRoleTimeoutUnit,
  normalizeTotpMfaPolicy,
  ROLE_TIMEOUT_LIMITS,
  updateTenantRole,
};
