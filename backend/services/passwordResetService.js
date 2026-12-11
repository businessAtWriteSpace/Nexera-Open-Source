const crypto = require("crypto");
const pool = require("../config/db");

const DEFAULT_PASSWORD_RESET_TOKEN_MINUTES = Number(
  process.env.AUTH_PASSWORD_RESET_TOKEN_MINUTES || 30
);

function generatePasswordResetToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashPasswordResetToken(token) {
  const pepper =
    process.env.PASSWORD_RESET_TOKEN_PEPPER ||
    process.env.JWT_SECRET ||
    "nexera-password-reset";

  return crypto.createHash("sha256").update(`${pepper}:${token}`).digest("hex");
}

function createTokenFamily() {
  return crypto.randomUUID();
}

async function revokeActivePasswordResetTokens({ role, userId }) {
  await pool.execute(
    `UPDATE PasswordResetTokens
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE user_role = ?
       AND user_id = ?
       AND status = 'active'`,
    [role, userId]
  );
}

async function expireStalePasswordResetTokens() {
  await pool.execute(
    `UPDATE PasswordResetTokens
     SET status = 'expired'
     WHERE status = 'active'
       AND expires_at <= NOW()`
  );
}

async function createPasswordResetToken({
  tenantId = null,
  appId = null,
  role,
  userId,
  expiresInMinutes = DEFAULT_PASSWORD_RESET_TOKEN_MINUTES,
}) {
  const resetToken = generatePasswordResetToken();
  const tokenHash = hashPasswordResetToken(resetToken);
  const tokenFamily = createTokenFamily();
  const expiresAt = new Date(Date.now() + Math.max(1, Number(expiresInMinutes) || DEFAULT_PASSWORD_RESET_TOKEN_MINUTES) * 60 * 1000);

  await revokeActivePasswordResetTokens({ role, userId });

  await pool.execute(
    `INSERT INTO PasswordResetTokens
      (tenant_id, app_id, user_role, user_id, token_hash, token_family, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
    [tenantId, appId, role, userId, tokenHash, tokenFamily, expiresAt]
  );

  return {
    resetToken,
    tokenFamily,
    expiresAt,
  };
}

async function consumePasswordResetToken(rawToken) {
  const tokenHash = hashPasswordResetToken(rawToken);

  const [rows] = await pool.execute(
    `SELECT reset_token_id, tenant_id, app_id, user_role, user_id, token_family, status, expires_at, created_at, used_at, revoked_at
     FROM PasswordResetTokens
     WHERE token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );

  const token = rows[0];
  if (!token) {
    return null;
  }

  if (token.status !== "active") {
    return null;
  }

  if (token.expires_at && new Date(token.expires_at).getTime() <= Date.now()) {
    await pool.execute(
      `UPDATE PasswordResetTokens
       SET status = 'expired'
       WHERE reset_token_id = ? AND status = 'active'`,
      [token.reset_token_id]
    );

    return null;
  }

  await pool.execute(
    `UPDATE PasswordResetTokens
     SET status = 'used',
         used_at = NOW()
     WHERE reset_token_id = ? AND status = 'active'`,
    [token.reset_token_id]
  );

  return token;
}

module.exports = {
  DEFAULT_PASSWORD_RESET_TOKEN_MINUTES,
  createPasswordResetToken,
  consumePasswordResetToken,
  expireStalePasswordResetTokens,
  hashPasswordResetToken,
  revokeActivePasswordResetTokens,
};
