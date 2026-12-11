const crypto = require("crypto");
const pool = require("../config/db");

const DEFAULT_VERIFICATION_TOKEN_MINUTES = Number(process.env.AUTH_VERIFICATION_TOKEN_MINUTES || 15);

function generateVerificationCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashVerificationCode(code) {
  const pepper = process.env.VERIFICATION_TOKEN_PEPPER || process.env.JWT_SECRET || "nexera-verification";
  return crypto.createHash("sha256").update(`${pepper}:${code}`).digest("hex");
}

function createTokenFamily() {
  return crypto.randomUUID();
}

async function revokeActiveVerificationTokens({ role, userId }) {
  await pool.execute(
    `UPDATE VerificationTokens
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE user_role = ?
       AND user_id = ?
       AND status = 'active'`,
    [role, userId]
  );
}

async function createVerificationToken({
  tenantId = null,
  appId = null,
  role,
  userId,
  expiresInMinutes = DEFAULT_VERIFICATION_TOKEN_MINUTES,
}) {
  const code = generateVerificationCode();
  const tokenHash = hashVerificationCode(code);
  const tokenFamily = createTokenFamily();
  const expiresAt = new Date(Date.now() + Math.max(1, expiresInMinutes) * 60 * 1000);

  await revokeActiveVerificationTokens({ role, userId });

  await pool.execute(
    `INSERT INTO VerificationTokens
      (tenant_id, app_id, user_role, user_id, token_hash, token_family, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
    [tenantId, appId, role, userId, tokenHash, tokenFamily, expiresAt]
  );

  return {
    code,
    tokenFamily,
    expiresAt,
  };
}

async function consumeVerificationToken({ role, userId, code }) {
  const tokenHash = hashVerificationCode(code);

  const [rows] = await pool.execute(
    `SELECT verification_token_id, tenant_id, app_id, token_family
     FROM VerificationTokens
     WHERE user_role = ?
       AND user_id = ?
       AND token_hash = ?
       AND status = 'active'
       AND expires_at > NOW()
     LIMIT 1`,
    [role, userId, tokenHash]
  );

  const token = rows[0];
  if (!token) {
    return null;
  }

  await pool.execute(
    `UPDATE VerificationTokens
     SET status = 'used',
         used_at = NOW()
     WHERE verification_token_id = ?`,
    [token.verification_token_id]
  );

  return token;
}

async function markPasswordIdentityVerified({ role, userId, email }) {
  await pool.execute(
    `UPDATE UserIdentities
     SET is_verified = 1
     WHERE user_role = ?
       AND user_id = ?
       AND provider = 'password'
       AND identifier = ?`,
    [role, userId, email]
  );
}

module.exports = {
  DEFAULT_VERIFICATION_TOKEN_MINUTES,
  createVerificationToken,
  consumeVerificationToken,
  markPasswordIdentityVerified,
};
