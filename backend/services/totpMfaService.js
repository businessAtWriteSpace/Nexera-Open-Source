const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const { encryptSecret, decryptSecret } = require("../utils/credentialCrypto");
const { hashToken } = require("../utils/hash");
const { generatePublicTotpFactorId, normalizePublicTotpFactorId } = require("../utils/publicIds");

const TOTP_DIGITS = 6;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_ALGORITHM = "SHA1";
const TOTP_SECRET_BYTES = 20;
const TOTP_WINDOW = 1;
const TOTP_ENROLLMENT_MINUTES = Number(process.env.AUTH_TOTP_ENROLLMENT_MINUTES || 10);
const TOTP_LOGIN_CHALLENGE_MINUTES = Number(process.env.AUTH_TOTP_LOGIN_CHALLENGE_MINUTES || 5);
const TOTP_MAX_ATTEMPTS = Number(process.env.AUTH_TOTP_MAX_ATTEMPTS || 5);
const RECOVERY_CODE_COUNT = Number(process.env.AUTH_TOTP_RECOVERY_CODE_COUNT || 10);
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function normalizeDate(value) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function createTotpError(message, statusCode = 400, code = "TOTP_ERROR") {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function normalizeTotpMfaPolicy(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return ["off", "optional", "required"].includes(normalized) ? normalized : "optional";
}

function base32Encode(buffer) {
  const bytes = Buffer.from(buffer || []);
  let bits = "";
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, "0");
  }

  let output = "";
  for (let index = 0; index < bits.length; index += 5) {
    const chunk = bits.slice(index, index + 5).padEnd(5, "0");
    output += BASE32_ALPHABET[parseInt(chunk, 2)];
  }

  return output;
}

function base32Decode(value) {
  const normalized = String(value || "")
    .replace(/=+$/g, "")
    .replace(/\s+/g, "")
    .toUpperCase();

  let bits = "";
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      throw createTotpError("TOTP secret is not valid base32.", 400, "TOTP_SECRET_INVALID");
    }
    bits += index.toString(2).padStart(5, "0");
  }

  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(parseInt(bits.slice(index, index + 8), 2));
  }

  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(TOTP_SECRET_BYTES));
}

function generateTotpCode(secret, { timestamp = Date.now(), periodSeconds = TOTP_PERIOD_SECONDS, digits = TOTP_DIGITS } = {}) {
  const key = base32Decode(secret);
  const counter = Math.floor(Number(timestamp) / 1000 / periodSeconds);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, "0");
}

function verifyTotpCode(secret, code, { timestamp = Date.now(), window = TOTP_WINDOW } = {}) {
  const normalizedCode = String(code || "").trim();
  if (!/^\d{6}$/.test(normalizedCode)) {
    return false;
  }

  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = generateTotpCode(secret, {
      timestamp: Number(timestamp) + offset * TOTP_PERIOD_SECONDS * 1000,
    });
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(normalizedCode))) {
      return true;
    }
  }

  return false;
}

function buildOtpauthUri({ issuer, accountLabel, secret }) {
  const resolvedIssuer = String(issuer || "Nexera").trim() || "Nexera";
  const resolvedLabel = String(accountLabel || "tenant-user").trim() || "tenant-user";
  const label = `${resolvedIssuer}:${resolvedLabel}`;
  const params = new URLSearchParams({
    secret,
    issuer: resolvedIssuer,
    algorithm: TOTP_ALGORITHM,
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

function createChallengeToken() {
  return `mfa_${crypto.randomBytes(32).toString("base64url")}`;
}

function generateRecoveryCode() {
  const raw = crypto.randomBytes(10).toString("base64url").replace(/[^a-zA-Z0-9]/g, "").slice(0, 16).toUpperCase();
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function normalizeRecoveryCode(value) {
  return String(value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function hashRecoveryCode(code) {
  return bcrypt.hash(normalizeRecoveryCode(code), 12);
}

async function recoveryCodeMatches(code, hash) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized || !hash) {
    return false;
  }
  return bcrypt.compare(normalized, hash);
}

function serializeFactor(row, { includeSecret = false, secret = null, otpauthUri = null } = {}) {
  if (!row) {
    return null;
  }

  const activeRecoveryCodes = row.active_recovery_codes === undefined ? null : Number(row.active_recovery_codes || 0);
  const payload = {
    publicTotpFactorId: row.public_totp_factor_id,
    public_totp_factor_id: row.public_totp_factor_id,
    status: row.status,
    issuer: row.issuer,
    accountLabel: row.account_label,
    account_label: row.account_label,
    algorithm: row.algorithm || TOTP_ALGORITHM,
    digits: Number(row.digits || TOTP_DIGITS),
    periodSeconds: Number(row.period_seconds || TOTP_PERIOD_SECONDS),
    period_seconds: Number(row.period_seconds || TOTP_PERIOD_SECONDS),
    activeRecoveryCodes,
    active_recovery_codes: activeRecoveryCodes,
    createdAt: normalizeDate(row.created_at)?.toISOString() || null,
    created_at: normalizeDate(row.created_at)?.toISOString() || null,
    activatedAt: normalizeDate(row.activated_at)?.toISOString() || null,
    activated_at: normalizeDate(row.activated_at)?.toISOString() || null,
    lastUsedAt: normalizeDate(row.last_used_at)?.toISOString() || null,
    last_used_at: normalizeDate(row.last_used_at)?.toISOString() || null,
  };

  if (includeSecret) {
    payload.secret = secret;
    payload.otpauthUri = otpauthUri;
    payload.otpauth_uri = otpauthUri;
  }

  return payload;
}

async function getActiveTotpFactor({ tenantId, appId, tenantRoleId, userId }) {
  const [rows] = await pool.execute(
    `SELECT f.*,
            (SELECT COUNT(*)
             FROM UserTotpRecoveryCodes rc
             WHERE rc.totp_factor_id = f.totp_factor_id
               AND rc.status = 'active') AS active_recovery_codes
     FROM UserTotpFactors f
     WHERE f.tenant_id = ?
       AND f.app_id = ?
       AND f.tenant_role_id = ?
       AND f.user_role = 'tenant_user'
       AND f.user_id = ?
       AND f.status = 'active'
     ORDER BY f.activated_at DESC, f.totp_factor_id DESC
     LIMIT 1`,
    [tenantId, appId, tenantRoleId, userId]
  );

  return rows[0] || null;
}

async function listTotpFactorsForUser({ tenantId, appId, tenantRoleId, userId }) {
  const [rows] = await pool.execute(
    `SELECT f.*,
            (SELECT COUNT(*)
             FROM UserTotpRecoveryCodes rc
             WHERE rc.totp_factor_id = f.totp_factor_id
               AND rc.status = 'active') AS active_recovery_codes
     FROM UserTotpFactors f
     WHERE f.tenant_id = ?
       AND f.app_id = ?
       AND f.tenant_role_id = ?
       AND f.user_role = 'tenant_user'
       AND f.user_id = ?
       AND f.status IN ('pending','active')
     ORDER BY f.created_at DESC, f.totp_factor_id DESC`,
    [tenantId, appId, tenantRoleId, userId]
  );

  return rows.map((row) => serializeFactor(row));
}

async function getTotpStatus({ tenantId, appId, tenantRoleId, userId, policy = "optional" }) {
  const factors = await listTotpFactorsForUser({ tenantId, appId, tenantRoleId, userId });
  const activeFactor = factors.find((factor) => factor.status === "active") || null;
  return {
    policy: normalizeTotpMfaPolicy(policy),
    enabled: Boolean(activeFactor),
    factor: activeFactor,
    factors,
  };
}

async function revokePendingFactors({ tenantId, appId, tenantRoleId, userId }, connection = pool) {
  await connection.execute(
    `UPDATE UserTotpFactors
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE tenant_id = ?
       AND app_id = ?
       AND tenant_role_id = ?
       AND user_role = 'tenant_user'
       AND user_id = ?
       AND status = 'pending'`,
    [tenantId, appId, tenantRoleId, userId]
  );
}

async function createRecoveryCodes({
  tenantId,
  appId,
  tenantRoleId,
  userId,
  totpFactorId,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}, connection = pool) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => generateRecoveryCode());
  for (const code of codes) {
    await connection.execute(
      `INSERT INTO UserTotpRecoveryCodes
        (tenant_id, app_id, tenant_role_id, user_role, user_id, totp_factor_id, code_hash, status,
         created_via_test_credentials, test_data_expires_at)
       VALUES (?, ?, ?, 'tenant_user', ?, ?, ?, 'active', ?, ?)`,
      [
        tenantId,
        appId,
        tenantRoleId,
        userId,
        totpFactorId,
        await hashRecoveryCode(code),
        createdViaTestCredentials ? 1 : 0,
        createdViaTestCredentials ? testDataExpiresAt : null,
      ]
    );
  }
  return codes;
}

async function createEnrollmentOptions({
  tenantId,
  appId,
  tenantRoleId,
  user,
  issuer = null,
  accountLabel = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  if (!tenantId || !appId || !tenantRoleId || !user?.id) {
    throw createTotpError("Tenant-user context is required.", 400, "TOTP_CONTEXT_REQUIRED");
  }

  const publicTotpFactorId = generatePublicTotpFactorId();
  const secret = generateTotpSecret();
  const resolvedIssuer = String(issuer || "Nexera").trim() || "Nexera";
  const resolvedAccountLabel = String(accountLabel || user.email || user.publicUserId || user.id).trim();
  const expiresAt = addMinutes(new Date(), TOTP_ENROLLMENT_MINUTES);
  const otpauthUri = buildOtpauthUri({ issuer: resolvedIssuer, accountLabel: resolvedAccountLabel, secret });
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();
    await revokePendingFactors({ tenantId, appId, tenantRoleId, userId: user.id }, conn);

    const [result] = await conn.execute(
      `INSERT INTO UserTotpFactors
        (public_totp_factor_id, tenant_id, app_id, tenant_role_id, user_role, user_id, secret_encrypted,
         issuer, account_label, algorithm, digits, period_seconds, status, expires_at,
         created_via_test_credentials, test_data_expires_at)
       VALUES (?, ?, ?, ?, 'tenant_user', ?, ?, ?, ?, 'SHA1', ?, ?, 'pending', ?, ?, ?)`,
      [
        publicTotpFactorId,
        tenantId,
        appId,
        tenantRoleId,
        user.id,
        encryptSecret(secret),
        resolvedIssuer,
        resolvedAccountLabel,
        TOTP_DIGITS,
        TOTP_PERIOD_SECONDS,
        expiresAt,
        createdViaTestCredentials ? 1 : 0,
        createdViaTestCredentials ? testDataExpiresAt : null,
      ]
    );

    await conn.commit();

    return {
      factor: serializeFactor(
        {
          totp_factor_id: result.insertId,
          public_totp_factor_id: publicTotpFactorId,
          status: "pending",
          issuer: resolvedIssuer,
          account_label: resolvedAccountLabel,
          algorithm: TOTP_ALGORITHM,
          digits: TOTP_DIGITS,
          period_seconds: TOTP_PERIOD_SECONDS,
          active_recovery_codes: 0,
          created_at: new Date(),
          activated_at: null,
          last_used_at: null,
        },
        { includeSecret: true, secret, otpauthUri }
      ),
      secret,
      otpauthUri,
      publicTotpFactorId,
      expiresAt,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function getPendingFactor({ tenantId, appId, tenantRoleId, userId, publicTotpFactorId }) {
  const normalizedPublicTotpFactorId = normalizePublicTotpFactorId(publicTotpFactorId);
  if (!normalizedPublicTotpFactorId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT *
     FROM UserTotpFactors
     WHERE public_totp_factor_id = ?
       AND tenant_id = ?
       AND app_id = ?
       AND tenant_role_id = ?
       AND user_role = 'tenant_user'
       AND user_id = ?
       AND status = 'pending'
       AND expires_at > NOW()
     LIMIT 1`,
    [normalizedPublicTotpFactorId, tenantId, appId, tenantRoleId, userId]
  );

  return rows[0] || null;
}

async function verifyEnrollment({
  tenantId,
  appId,
  tenantRoleId,
  user,
  publicTotpFactorId,
  code,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const pending = await getPendingFactor({
    tenantId,
    appId,
    tenantRoleId,
    userId: user?.id,
    publicTotpFactorId,
  });

  if (!pending) {
    throw createTotpError("TOTP enrollment is invalid or expired.", 401, "TOTP_ENROLLMENT_INVALID");
  }

  const secret = decryptSecret(pending.secret_encrypted);
  if (!secret || !verifyTotpCode(secret, code)) {
    throw createTotpError("Invalid authenticator code.", 401, "TOTP_CODE_INVALID");
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE UserTotpFactors
       SET status = 'revoked',
           revoked_at = NOW()
       WHERE tenant_id = ?
         AND app_id = ?
         AND tenant_role_id = ?
         AND user_role = 'tenant_user'
         AND user_id = ?
         AND status = 'active'`,
      [tenantId, appId, tenantRoleId, user.id]
    );

    await conn.execute(
      `UPDATE UserTotpFactors
       SET status = 'active',
           activated_at = NOW(),
           expires_at = NULL
       WHERE totp_factor_id = ?`,
      [pending.totp_factor_id]
    );

    const recoveryCodes = await createRecoveryCodes(
      {
        tenantId,
        appId,
        tenantRoleId,
        userId: user.id,
        totpFactorId: pending.totp_factor_id,
        createdViaTestCredentials,
        testDataExpiresAt,
      },
      conn
    );

    await conn.commit();

    return {
      factor: serializeFactor({ ...pending, status: "active", activated_at: new Date(), active_recovery_codes: recoveryCodes.length }),
      recoveryCodes,
      recovery_codes: recoveryCodes,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function verifyActiveTotpFactorCode({ factor, code }) {
  const secret = decryptSecret(factor?.secret_encrypted);
  if (!secret || !verifyTotpCode(secret, code)) {
    return false;
  }

  await pool.execute(
    `UPDATE UserTotpFactors
     SET last_used_at = NOW()
     WHERE totp_factor_id = ?`,
    [factor.totp_factor_id]
  );
  return true;
}

async function consumeRecoveryCode({ factor, code, markUsed = true }) {
  const normalizedCode = normalizeRecoveryCode(code);
  if (!factor?.totp_factor_id || !normalizedCode) {
    return false;
  }

  const [rows] = await pool.execute(
    `SELECT recovery_code_id, code_hash
     FROM UserTotpRecoveryCodes
     WHERE totp_factor_id = ?
       AND status = 'active'
     ORDER BY recovery_code_id ASC`,
    [factor.totp_factor_id]
  );

  for (const row of rows) {
    if (await recoveryCodeMatches(normalizedCode, row.code_hash)) {
      if (markUsed) {
        await pool.execute(
          `UPDATE UserTotpRecoveryCodes
           SET status = 'used',
               used_at = NOW()
           WHERE recovery_code_id = ?
             AND status = 'active'`,
          [row.recovery_code_id]
        );
      }

      await pool.execute(
        `UPDATE UserTotpFactors
         SET last_used_at = NOW()
         WHERE totp_factor_id = ?`,
        [factor.totp_factor_id]
      );
      return true;
    }
  }

  return false;
}

async function rotateRecoveryCodes({
  tenantId,
  appId,
  tenantRoleId,
  user,
  code = null,
  recoveryCode = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const factor = await getActiveTotpFactor({ tenantId, appId, tenantRoleId, userId: user?.id });
  if (!factor) {
    throw createTotpError("No active TOTP factor is enrolled.", 404, "TOTP_FACTOR_NOT_FOUND");
  }

  const verified = code
    ? await verifyActiveTotpFactorCode({ factor, code })
    : await consumeRecoveryCode({ factor, code: recoveryCode, markUsed: false });

  if (!verified) {
    throw createTotpError("Invalid authenticator or recovery code.", 401, "TOTP_CODE_INVALID");
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE UserTotpRecoveryCodes
       SET status = 'revoked'
       WHERE totp_factor_id = ?
         AND status = 'active'`,
      [factor.totp_factor_id]
    );

    const recoveryCodes = await createRecoveryCodes(
      {
        tenantId,
        appId,
        tenantRoleId,
        userId: user.id,
        totpFactorId: factor.totp_factor_id,
        createdViaTestCredentials,
        testDataExpiresAt,
      },
      conn
    );
    await conn.commit();
    return {
      factor: serializeFactor({ ...factor, active_recovery_codes: recoveryCodes.length }),
      recoveryCodes,
      recovery_codes: recoveryCodes,
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function disableTotp({ tenantId, appId, tenantRoleId, user, code = null, recoveryCode = null }) {
  const factor = await getActiveTotpFactor({ tenantId, appId, tenantRoleId, userId: user?.id });
  if (!factor) {
    return { disabled: false };
  }

  const verified = code
    ? await verifyActiveTotpFactorCode({ factor, code })
    : await consumeRecoveryCode({ factor, code: recoveryCode, markUsed: true });

  if (!verified) {
    throw createTotpError("Invalid authenticator or recovery code.", 401, "TOTP_CODE_INVALID");
  }

  await pool.execute(
    `UPDATE UserTotpFactors
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE totp_factor_id = ?`,
    [factor.totp_factor_id]
  );
  await pool.execute(
    `UPDATE UserTotpRecoveryCodes
     SET status = 'revoked'
     WHERE totp_factor_id = ?
       AND status = 'active'`,
    [factor.totp_factor_id]
  );

  return { disabled: true };
}

async function createLoginChallenge({
  purpose,
  tenantId,
  appId,
  tenantRoleId,
  user,
  loginMethod,
  platform = "web",
  ipAddress = null,
  userAgent = null,
  meta = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const token = createChallengeToken();
  const expiresAt = addMinutes(new Date(), TOTP_LOGIN_CHALLENGE_MINUTES);
  await pool.execute(
    `INSERT INTO TotpLoginChallenges
      (challenge_hash, purpose, tenant_id, app_id, tenant_role_id, user_role, user_id, login_method, platform,
       status, expires_at, max_attempts, ip_address, user_agent, meta_json, created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, 'tenant_user', ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
    [
      hashToken(token),
      purpose,
      tenantId,
      appId,
      tenantRoleId,
      user.id,
      loginMethod,
      platform || "web",
      expiresAt,
      TOTP_MAX_ATTEMPTS,
      ipAddress,
      userAgent,
      meta ? JSON.stringify(meta) : null,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  return {
    token,
    expiresAt,
    expires_at: expiresAt,
    methods: purpose === "totp_enrollment" ? ["totp"] : ["totp", "recovery_code"],
  };
}

function serializeMfaChallenge({ challenge, enrollmentRequired = false, policy = "optional", message = null }) {
  return {
    message: message || (enrollmentRequired ? "Authenticator app setup required." : "Additional verification required."),
    mfaRequired: true,
    mfa_required: true,
    mfaEnrollmentRequired: Boolean(enrollmentRequired),
    mfa_enrollment_required: Boolean(enrollmentRequired),
    mfaChallengeToken: challenge.token,
    mfa_challenge_token: challenge.token,
    methods: challenge.methods,
    expiresAt: challenge.expiresAt,
    expires_at: challenge.expiresAt,
    policy: normalizeTotpMfaPolicy(policy),
    totp: {
      digits: TOTP_DIGITS,
      periodSeconds: TOTP_PERIOD_SECONDS,
      period_seconds: TOTP_PERIOD_SECONDS,
      algorithm: TOTP_ALGORITHM,
    },
  };
}

async function createLoginChallengeIfNeeded({
  policy,
  tenantId,
  appId,
  tenantRoleId,
  user,
  loginMethod,
  platform = "web",
  ipAddress = null,
  userAgent = null,
  meta = null,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const normalizedPolicy = normalizeTotpMfaPolicy(policy);
  if (normalizedPolicy === "off") {
    return null;
  }

  const activeFactor = await getActiveTotpFactor({ tenantId, appId, tenantRoleId, userId: user.id });
  if (activeFactor) {
    const challenge = await createLoginChallenge({
      purpose: "totp_login",
      tenantId,
      appId,
      tenantRoleId,
      user,
      loginMethod,
      platform,
      ipAddress,
      userAgent,
      meta,
      createdViaTestCredentials,
      testDataExpiresAt,
    });
    return serializeMfaChallenge({ challenge, policy: normalizedPolicy });
  }

  if (normalizedPolicy === "required") {
    const challenge = await createLoginChallenge({
      purpose: "totp_enrollment",
      tenantId,
      appId,
      tenantRoleId,
      user,
      loginMethod,
      platform,
      ipAddress,
      userAgent,
      meta,
      createdViaTestCredentials,
      testDataExpiresAt,
    });
    return serializeMfaChallenge({ challenge, enrollmentRequired: true, policy: normalizedPolicy });
  }

  return null;
}

async function consumeLoginChallenge({ token, expectedPurpose = null }) {
  const challengeHash = hashToken(String(token || "").trim());
  const [rows] = await pool.execute(
    `SELECT *
     FROM TotpLoginChallenges
     WHERE challenge_hash = ?
       AND status = 'active'
     LIMIT 1`,
    [challengeHash]
  );

  const challenge = rows[0] || null;
  if (!challenge) {
    throw createTotpError("MFA challenge is invalid.", 401, "MFA_CHALLENGE_INVALID");
  }

  if (expectedPurpose && challenge.purpose !== expectedPurpose) {
    throw createTotpError("MFA challenge cannot be used for this action.", 401, "MFA_CHALLENGE_PURPOSE_INVALID");
  }

  if (new Date(challenge.expires_at).getTime() <= Date.now()) {
    await pool.execute(
      `UPDATE TotpLoginChallenges
       SET status = 'expired'
       WHERE totp_challenge_id = ?`,
      [challenge.totp_challenge_id]
    );
    throw createTotpError("MFA challenge has expired.", 401, "MFA_CHALLENGE_EXPIRED");
  }

  if (Number(challenge.attempt_count || 0) >= Number(challenge.max_attempts || TOTP_MAX_ATTEMPTS)) {
    await pool.execute(
      `UPDATE TotpLoginChallenges
       SET status = 'revoked'
       WHERE totp_challenge_id = ?`,
      [challenge.totp_challenge_id]
    );
    throw createTotpError("Too many MFA attempts.", 423, "MFA_CHALLENGE_LOCKED");
  }

  return challenge;
}

async function incrementChallengeAttempt(challengeId) {
  await pool.execute(
    `UPDATE TotpLoginChallenges
     SET attempt_count = attempt_count + 1
     WHERE totp_challenge_id = ?`,
    [challengeId]
  );
}

async function markChallengeUsed(challengeId) {
  await pool.execute(
    `UPDATE TotpLoginChallenges
     SET status = 'used',
         used_at = NOW()
     WHERE totp_challenge_id = ?
       AND status = 'active'`,
    [challengeId]
  );
}

function parseChallengeMeta(challenge) {
  if (!challenge?.meta_json) {
    return {};
  }

  try {
    const parsed = JSON.parse(challenge.meta_json);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    return {};
  }
}

async function verifyLoginChallenge({ token, code = null, recoveryCode = null }) {
  const challenge = await consumeLoginChallenge({ token, expectedPurpose: "totp_login" });
  const factor = await getActiveTotpFactor({
    tenantId: challenge.tenant_id,
    appId: challenge.app_id,
    tenantRoleId: challenge.tenant_role_id,
    userId: challenge.user_id,
  });

  if (!factor) {
    throw createTotpError("No active TOTP factor is enrolled.", 401, "TOTP_FACTOR_NOT_FOUND");
  }

  const mfaMethod = recoveryCode ? "recovery_code" : "totp";
  const verified = recoveryCode
    ? await consumeRecoveryCode({ factor, code: recoveryCode, markUsed: true })
    : await verifyActiveTotpFactorCode({ factor, code });

  if (!verified) {
    await incrementChallengeAttempt(challenge.totp_challenge_id);
    throw createTotpError("Invalid authenticator or recovery code.", 401, "TOTP_CODE_INVALID");
  }

  await markChallengeUsed(challenge.totp_challenge_id);
  return {
    challenge,
    meta: parseChallengeMeta(challenge),
    mfaMethod,
    verifiedAt: new Date(),
    userId: challenge.user_id,
    tenantId: challenge.tenant_id,
    appId: challenge.app_id,
    tenantRoleId: challenge.tenant_role_id,
    loginMethod: challenge.login_method,
    platform: challenge.platform,
  };
}

async function getEnrollmentChallenge(token) {
  return consumeLoginChallenge({ token, expectedPurpose: "totp_enrollment" });
}

async function markEnrollmentChallengeUsed(challengeId) {
  return markChallengeUsed(challengeId);
}

module.exports = {
  TOTP_ALGORITHM,
  TOTP_DIGITS,
  TOTP_PERIOD_SECONDS,
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  createEnrollmentOptions,
  createLoginChallengeIfNeeded,
  createTotpError,
  disableTotp,
  generateTotpCode,
  generateTotpSecret,
  getActiveTotpFactor,
  getEnrollmentChallenge,
  getTotpStatus,
  markEnrollmentChallengeUsed,
  normalizeTotpMfaPolicy,
  rotateRecoveryCodes,
  serializeFactor,
  verifyEnrollment,
  verifyLoginChallenge,
  verifyTotpCode,
};
