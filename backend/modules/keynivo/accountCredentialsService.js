const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const {
  KeynivoAccountError, accessTokenFromHeader, hashToken, opaqueToken, publicUser, transaction, userFields,
  normalizeEmail, validatePassword, hashPassword, verifyPassword, invalidCredentials,
} = require("./accountService");
const { revokeSessionWatchGrants } = require("./watchGrants");

const emailChange = "email_change";
const passwordReset = "password_reset";
const codeLifetimeMinutes = 10;
const sendWindowMinutes = 15;
const resendSeconds = 60;
const maxSends = 3;
const maxAttempts = 5;
const challengePattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function invalidSession() {
  return new KeynivoAccountError(401, "invalid_session", "Sign in again to continue.");
}

function invalidCode() {
  return new KeynivoAccountError(400, "invalid_verification_code", "The code is invalid or expired. Request a new code and try again.");
}

function emailInUse() {
  return new KeynivoAccountError(409, "email_in_use", "A Keynivo account already uses this email address.");
}

function isChallenge(value) {
  return typeof value === "string" && value.length === 43 && challengePattern.test(value);
}

function challengeHash({ challenge, code }) {
  if (!isChallenge(challenge) || typeof code !== "string" || code.length !== 6 || !/^\d{6}$/.test(code)) throw invalidCode();
  return hashToken(challenge);
}

async function findActiveSession(connection, hash, lock = false) {
  const [[session]] = await connection.execute(`
    SELECT user_id FROM KeynivoSessions WHERE token_hash = ? AND revoked_at IS NULL
      AND expires_at > UTC_TIMESTAMP(3)${lock ? " FOR UPDATE" : ""}`, [hash]);
  return session;
}

async function findUser(connection, id, lock = false) {
  const [[user]] = await connection.execute(`
    SELECT ${userFields} FROM KeynivoUsers u WHERE u.id = ? AND u.email_verified_at IS NOT NULL
    ${lock ? "FOR UPDATE" : ""}`, [id]);
  return user;
}

async function sessionUser(connection, hash, lock = false) {
  const session = await findActiveSession(connection, hash);
  const user = session && await findUser(connection, session.user_id, lock);
  if (!user || (lock && (await findActiveSession(connection, hash, true))?.user_id !== user.id)) throw invalidSession();
  return user;
}

async function expireChallenges(connection, userId, purpose) {
  await connection.execute(`
    UPDATE KeynivoCredentialChallenges SET expires_at = UTC_TIMESTAMP(3), requested_email = NULL, session_hash = NULL
    WHERE user_id = ? AND expires_at > UTC_TIMESTAMP(3)${purpose ? " AND purpose = ?" : ""}`,
  purpose ? [userId, purpose] : [userId]);
}

async function createChallenge(connection, userId, purpose, hash, salt, sessionHash = null, requestedEmail = null) {
  const [recent] = await connection.execute(`
    SELECT created_at > TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)) AS cooling_down
    FROM KeynivoCredentialChallenges WHERE user_id = ? AND purpose = ?
      AND created_at > TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)) FOR UPDATE`,
  [-resendSeconds, userId, purpose, -sendWindowMinutes]);
  if (recent.length >= maxSends || recent.some((row) => Number(row.cooling_down) === 1)) return false;
  await expireChallenges(connection, userId, purpose);
  await connection.execute(`
    INSERT INTO KeynivoCredentialChallenges
      (challenge_hash, user_id, purpose, code_salt, session_hash, requested_email, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)), UTC_TIMESTAMP(3))`,
  [hash, userId, purpose, salt, sessionHash, requestedEmail, codeLifetimeMinutes]);
  return true;
}

async function recordCredentialChange(connection, userId, keepSession) {
  await expireChallenges(connection, userId);
  await connection.execute("DELETE FROM KeynivoDeletionRequests WHERE user_id = ?", [userId]);
  await connection.execute(`
    UPDATE KeynivoSessions SET revoked_at = UTC_TIMESTAMP(3)
    WHERE user_id = ? AND revoked_at IS NULL${keepSession ? " AND token_hash <> ?" : ""}`,
  keepSession ? [userId, keepSession] : [userId]);
  if (keepSession) await revokeSessionWatchGrants(connection, keepSession);
}

function createKeynivoAccountCredentialsService({ withConnection, secret, sendEmailChange, sendPasswordReset }) {
  async function checkAvailability() {
    await withConnection(async (connection) => {
      await connection.execute(`
        SELECT challenge_hash, user_id, purpose, code_salt, session_hash, requested_email, failed_attempts, created_at, expires_at
        FROM KeynivoCredentialChallenges LIMIT 0`);
      await connection.execute("SELECT user_id FROM KeynivoDeletionRequests LIMIT 0");
    });
  }

  function codeFor(purpose, challenge, salt) {
    const digest = createHmac("sha256", secret).update(`keynivo:credentials:${purpose}:${challenge}:`).update(salt).digest();
    return String(digest.readUIntBE(0, 6) % 1000000).padStart(6, "0");
  }

  function matchesCode(purpose, { challenge, code }, salt) {
    return timingSafeEqual(Buffer.from(code), Buffer.from(codeFor(purpose, challenge, salt)));
  }

  async function authorizedPassword(authorization, currentPassword) {
    const hash = hashToken(accessTokenFromHeader(authorization));
    const password = validatePassword(currentPassword);
    const original = await withConnection((connection) => sessionUser(connection, hash));
    if (!await verifyPassword(password, original.password_hash)) throw invalidCredentials();
    return { hash, original };
  }

  async function recheckPassword(connection, { hash, original }) {
    const user = await sessionUser(connection, hash, true);
    if (user.id !== original.id || user.email !== original.email || user.password_hash !== original.password_hash) {
      throw invalidCredentials();
    }
    return user;
  }

  async function checkCode(connection, userId, purpose, token, input, sessionHash) {
    const [[request]] = await connection.execute(`
      SELECT session_hash, requested_email, failed_attempts, code_salt FROM KeynivoCredentialChallenges
      WHERE challenge_hash = ? AND user_id = ? AND purpose = ? AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE`,
    [token, userId, purpose]);
    if (!request || Number(request.failed_attempts) >= maxAttempts ||
        (sessionHash ? !request.session_hash?.equals(sessionHash) : request.session_hash !== null)) return null;

    if (matchesCode(purpose, input, request.code_salt)) return request;
    await connection.execute(`
      UPDATE KeynivoCredentialChallenges SET failed_attempts = failed_attempts + 1 WHERE challenge_hash = ?`, [token]);
    return null;
  }

  function purgeChallenges(connection) {
    return connection.execute(`
      DELETE FROM KeynivoCredentialChallenges WHERE created_at <= TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)) LIMIT 100`,
    [-sendWindowMinutes]);
  }

  async function startEmailChange({ email, currentPassword }, authorization) {
    const address = normalizeEmail(email);
    const verified = await authorizedPassword(authorization, currentPassword);
    const challenge = opaqueToken();
    const token = hashToken(challenge);
    const salt = randomBytes(16);
    const started = await withConnection(async (connection) => {
      await purgeChallenges(connection);
      return transaction(connection, async () => {
        const user = await recheckPassword(connection, verified);
        const [[existing]] = await connection.execute("SELECT id FROM KeynivoUsers WHERE email = ?", [address]);
        if (existing) throw emailInUse();
        return createChallenge(connection, user.id, emailChange, token, salt, verified.hash, address);
      });
    });
    if (!started) throw new KeynivoAccountError(429, "rate_limited", "Wait before requesting another code.");

    try {
      await sendEmailChange(address, codeFor(emailChange, challenge, salt), codeLifetimeMinutes);
    } catch {
      await withConnection((connection) => connection.execute(`
        UPDATE KeynivoCredentialChallenges SET expires_at = UTC_TIMESTAMP(3), requested_email = NULL, session_hash = NULL
        WHERE challenge_hash = ?`, [token]));
      throw new KeynivoAccountError(503, "verification_delivery_failed", "Keynivo could not send the verification email. Try again shortly.");
    }
    return { challenge };
  }

  async function confirmEmailChange(input, authorization) {
    const hash = hashToken(accessTokenFromHeader(authorization));
    const token = challengeHash(input);
    const updated = await withConnection((connection) => transaction(connection, async () => {
      const user = await sessionUser(connection, hash, true);
      const request = await checkCode(connection, user.id, emailChange, token, input, hash);
      if (!request?.requested_email) return null;
      try {
        await connection.execute(`
          UPDATE KeynivoUsers SET email = ?, email_verified_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [request.requested_email, user.id]);
      } catch (error) {
        if (error.code === "ER_DUP_ENTRY") throw emailInUse();
        throw error;
      }
      await recordCredentialChange(connection, user.id, hash);
      return publicUser({ ...user, email: request.requested_email });
    }));
    if (!updated) throw invalidCode();
    return { user: updated };
  }

  async function changePassword({ currentPassword, newPassword }, authorization) {
    const password = validatePassword(newPassword);
    const verified = await authorizedPassword(authorization, currentPassword);
    const nextHash = await hashPassword(password);
    await withConnection((connection) => transaction(connection, async () => {
      const user = await recheckPassword(connection, verified);
      await connection.execute("UPDATE KeynivoUsers SET password_hash = ? WHERE id = ?", [nextHash, user.id]);
      await recordCredentialChange(connection, user.id, verified.hash);
    }));
  }

  async function startPasswordReset({ email, requestNonce }) {
    const address = normalizeEmail(email);
    if (requestNonce !== undefined && !isChallenge(requestNonce)) {
      throw new KeynivoAccountError(400, "invalid_request", "Start password reset again from Keynivo.");
    }
    const challenge = requestNonce === undefined ? opaqueToken() : createHmac("sha256", secret)
      .update(JSON.stringify(["keynivo:password-reset-start", address, requestNonce])).digest("base64url");
    const token = hashToken(challenge);
    const salt = randomBytes(16);
    const started = await withConnection(async (connection) => {
      await purgeChallenges(connection);
      return transaction(connection, async () => {
        const [[candidate]] = await connection.execute(`
          SELECT id FROM KeynivoUsers WHERE email = ? AND email_verified_at IS NOT NULL
            AND password_hash IS NOT NULL`, [address]);
        const user = candidate && await findUser(connection, candidate.id, true);
        if (!user?.password_hash || user.email !== address) return false;
        if (requestNonce !== undefined) {
          const [[existing]] = await connection.execute(`
            SELECT 1 AS present FROM KeynivoCredentialChallenges WHERE challenge_hash = ? FOR UPDATE`, [token]);
          if (existing) return false;
        }
        return createChallenge(connection, user.id, passwordReset, token, salt);
      });
    });

    if (started) setImmediate(async () => {
      try {
        await sendPasswordReset(address, codeFor(passwordReset, challenge, salt), codeLifetimeMinutes);
      } catch {
        console.warn("Keynivo password reset code delivery failed.");
      }
    });
    return { challenge };
  }

  async function confirmPasswordReset(input) {
    const token = challengeHash(input);
    const password = validatePassword(input.newPassword);
    const [[candidate]] = await withConnection((connection) => connection.execute(`
      SELECT user_id, code_salt FROM KeynivoCredentialChallenges
      WHERE challenge_hash = ? AND purpose = ? AND expires_at > UTC_TIMESTAMP(3) AND failed_attempts < ?`,
    [token, passwordReset, maxAttempts]));
    if (!candidate) throw invalidCode();
    // Hash off the account lock and recheck the same issued code and attempt count under the lock.
    const nextHash = matchesCode(passwordReset, input, candidate.code_salt) ? await hashPassword(password) : null;
    const changed = await withConnection((connection) => transaction(connection, async () => {
      const user = await findUser(connection, candidate.user_id, true);
      if (!user?.password_hash) return false;
      const request = await checkCode(connection, user.id, passwordReset, token, input);
      if (!nextHash || !request?.code_salt.equals(candidate.code_salt)) return false;
      await connection.execute("UPDATE KeynivoUsers SET password_hash = ? WHERE id = ?", [nextHash, user.id]);
      await recordCredentialChange(connection, user.id);
      return true;
    }));
    if (!changed) throw invalidCode();
  }

  return { checkAvailability, startEmailChange, confirmEmailChange, changePassword, startPasswordReset, confirmPasswordReset };
}

module.exports = { createKeynivoAccountCredentialsService };
