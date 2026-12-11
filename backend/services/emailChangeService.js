const crypto = require("crypto");
const pool = require("../config/db");

const DEFAULT_EMAIL_CHANGE_TOKEN_MINUTES = Number(
  process.env.AUTH_EMAIL_CHANGE_TOKEN_MINUTES || 15
);

function generateEmailChangeCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashEmailChangeCode(code) {
  const pepper =
    process.env.EMAIL_CHANGE_TOKEN_PEPPER ||
    process.env.JWT_SECRET ||
    "nexera-email-change";

  return crypto.createHash("sha256").update(`${pepper}:${code}`).digest("hex");
}

function createTokenFamily() {
  return crypto.randomUUID();
}

async function revokeActiveEmailChangeTokens({ role, userId }) {
  await pool.execute(
    `UPDATE PendingEmailChanges
     SET status = 'revoked',
         revoked_at = NOW()
     WHERE user_role = ?
       AND user_id = ?
       AND status = 'pending'`,
    [role, userId]
  );
}

async function createPendingEmailChange({
  tenantId = null,
  appId = null,
  role,
  userId,
  currentEmail,
  newEmail,
  expiresInMinutes = DEFAULT_EMAIL_CHANGE_TOKEN_MINUTES,
}) {
  const code = generateEmailChangeCode();
  const codeHash = hashEmailChangeCode(code);
  const tokenFamily = createTokenFamily();
  const expiresAt = new Date(Date.now() + Math.max(1, Number(expiresInMinutes) || DEFAULT_EMAIL_CHANGE_TOKEN_MINUTES) * 60 * 1000);

  await revokeActiveEmailChangeTokens({ role, userId });

  await pool.execute(
    `INSERT INTO PendingEmailChanges
      (tenant_id, app_id, user_role, user_id, current_email, new_email, code_hash, token_family, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [tenantId, appId, role, userId, currentEmail, newEmail, codeHash, tokenFamily, expiresAt]
  );

  return {
    code,
    tokenFamily,
    expiresAt,
  };
}

async function consumePendingEmailChange({ role, userId, email, code }) {
  const codeHash = hashEmailChangeCode(code);

  const [rows] = await pool.execute(
    `SELECT pending_email_change_id, tenant_id, app_id, user_role, user_id, current_email, new_email, code_hash, token_family, status, expires_at
     FROM PendingEmailChanges
     WHERE user_role = ?
       AND user_id = ?
       AND new_email = ?
       AND code_hash = ?
       AND status = 'pending'
       AND expires_at > NOW()
     LIMIT 1`,
    [role, userId, email, codeHash]
  );

  const change = rows[0];
  if (!change) {
    return null;
  }

  await pool.execute(
    `UPDATE PendingEmailChanges
     SET status = 'verified',
         verified_at = NOW()
     WHERE pending_email_change_id = ?`,
    [change.pending_email_change_id]
  );

  return change;
}

module.exports = {
  DEFAULT_EMAIL_CHANGE_TOKEN_MINUTES,
  createPendingEmailChange,
  consumePendingEmailChange,
  revokeActiveEmailChangeTokens,
  hashEmailChangeCode,
};
