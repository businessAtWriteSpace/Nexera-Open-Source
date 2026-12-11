const crypto = require("crypto");
const pool = require("../config/db");
const { recordOperationalEvent } = require("./operationsService");

const DEFAULT_LOGIN_OTP_TOKEN_MINUTES = Number(process.env.AUTH_LOGIN_OTP_TOKEN_MINUTES || 10);
const DEFAULT_LOGIN_OTP_MAX_ATTEMPTS = Number(process.env.AUTH_LOGIN_OTP_MAX_ATTEMPTS || 5);

function generateLoginOtpCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashLoginOtpCode(code) {
  const pepper = process.env.LOGIN_OTP_TOKEN_PEPPER || process.env.JWT_SECRET || "nexera-login-otp";
  return crypto.createHash("sha256").update(`${pepper}:${code}`).digest("hex");
}

function createTokenFamily() {
  return crypto.randomUUID();
}

async function revokeActiveLoginOtpTokens({ role, userId }) {
  await pool.execute(
    `UPDATE LoginOtpTokens
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE user_role = ?
       AND user_id = ?
       AND status = 'active'`,
    [role, userId]
  );
}

async function createLoginOtpToken({
  tenantId = null,
  appId = null,
  role,
  userId,
  email,
  expiresInMinutes = DEFAULT_LOGIN_OTP_TOKEN_MINUTES,
  maxAttempts = DEFAULT_LOGIN_OTP_MAX_ATTEMPTS,
}) {
  const code = generateLoginOtpCode();
  const tokenHash = hashLoginOtpCode(code);
  const tokenFamily = createTokenFamily();
  const expiresAt = new Date(Date.now() + Math.max(1, Number(expiresInMinutes) || DEFAULT_LOGIN_OTP_TOKEN_MINUTES) * 60 * 1000);

  await revokeActiveLoginOtpTokens({ role, userId });

  await pool.execute(
    `INSERT INTO LoginOtpTokens
      (tenant_id, app_id, user_role, user_id, email, token_hash, token_family, status, expires_at, attempt_count, max_attempts)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?)`,
    [tenantId, appId, role, userId, email, tokenHash, tokenFamily, expiresAt, Math.max(1, Number(maxAttempts) || DEFAULT_LOGIN_OTP_MAX_ATTEMPTS)]
  );

  return {
    code,
    tokenFamily,
    expiresAt,
  };
}

async function consumeLoginOtpToken({ role, userId, email, code }) {
  const [rows] = await pool.execute(
    `SELECT login_otp_token_id, tenant_id, app_id, user_role, user_id, email, token_hash, token_family,
            status, expires_at, attempt_count, max_attempts
     FROM LoginOtpTokens
     WHERE user_role = ?
       AND user_id = ?
       AND email = ?
       AND status = 'active'
     ORDER BY created_at DESC
     LIMIT 1`,
    [role, userId, email]
  );

  const token = rows[0];
  if (!token) {
    recordOperationalEvent("otp_failure", {
      source: "login_otp",
      reason: "token_not_found",
    });
    return null;
  }

  if (token.expires_at && new Date(token.expires_at).getTime() <= Date.now()) {
    await pool.execute(
      `UPDATE LoginOtpTokens
       SET status = 'expired'
       WHERE login_otp_token_id = ?`,
      [token.login_otp_token_id]
    );

    recordOperationalEvent("otp_failure", {
      tenantId: token.tenant_id || null,
      appId: token.app_id || null,
      source: "login_otp",
      reason: "token_expired",
    });
    return null;
  }

  const candidateHash = hashLoginOtpCode(code);
  if (candidateHash !== token.token_hash) {
    const nextAttempts = Number(token.attempt_count || 0) + 1;
    const maxAttempts = Number(token.max_attempts || DEFAULT_LOGIN_OTP_MAX_ATTEMPTS);

    await pool.execute(
      `UPDATE LoginOtpTokens
       SET attempt_count = ?, revoked_at = CASE WHEN ? >= max_attempts THEN NOW() ELSE revoked_at END,
           status = CASE WHEN ? >= max_attempts THEN 'revoked' ELSE status END
       WHERE login_otp_token_id = ?`,
      [nextAttempts, nextAttempts, nextAttempts, token.login_otp_token_id]
    );

    recordOperationalEvent("otp_failure", {
      tenantId: token.tenant_id || null,
      appId: token.app_id || null,
      source: "login_otp",
      reason: nextAttempts >= maxAttempts ? "max_attempts_reached" : "invalid_code",
    });
    return null;
  }

  await pool.execute(
    `UPDATE LoginOtpTokens
     SET status = 'used',
         used_at = NOW()
     WHERE login_otp_token_id = ?`,
    [token.login_otp_token_id]
  );

  return token;
}

module.exports = {
  DEFAULT_LOGIN_OTP_TOKEN_MINUTES,
  DEFAULT_LOGIN_OTP_MAX_ATTEMPTS,
  createLoginOtpToken,
  consumeLoginOtpToken,
  revokeActiveLoginOtpTokens,
  hashLoginOtpCode,
};
