const { createHmac, timingSafeEqual } = require("node:crypto");
const {
  KeynivoAccountError, accessTokenFromHeader, hashToken, normalizeEmail, opaqueToken, transaction,
} = require("./accountService");
const { deletionFenceKeys, purgeExpiredDeletionFences, socialFlowLifetimeMinutes } = require("./deletionFence");

const codeLifetimeMinutes = 10;
const sendWindowMinutes = 15;
const resendSeconds = 60;
const maxSends = 3;
const maxCodeAttempts = 5;
const challengePattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const publicUserIdPattern = /^keynivo_user_[a-f0-9]{32}$/;

function validChallenge(challenge) {
  return typeof challenge === "string" && challenge.length === 43 && challengePattern.test(challenge);
}

function invalidCode() {
  return new KeynivoAccountError(400, "invalid_deletion_code", "The deletion code is invalid or expired. Request a new code and try again.");
}

function invalidSession() {
  return new KeynivoAccountError(401, "invalid_session", "Sign in again to continue.");
}

function sessionHash(authorization) {
  return authorization === undefined ? null : hashToken(accessTokenFromHeader(authorization));
}

async function findActiveSession(connection, hash, lock = false) {
  const [[session]] = await connection.execute(`
    SELECT user_id FROM KeynivoSessions WHERE token_hash = ?
      AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)${lock ? " FOR UPDATE" : ""}`, [hash]);
  return session;
}

async function lockVerifiedUser(connection, userId) {
  const [[user]] = await connection.execute(`
    SELECT id, email, public_user_id FROM KeynivoUsers WHERE id = ? AND email_verified_at IS NOT NULL FOR UPDATE`, [userId]);
  return user;
}

async function lockSessionUser(connection, hash) {
  const session = await findActiveSession(connection, hash);
  const user = session && await lockVerifiedUser(connection, session.user_id);
  if (!user) return null;
  const active = await findActiveSession(connection, hash, true);
  return active?.user_id === user.id ? user : null;
}

async function fenceDeletedIdentities(connection, secret, email, identities) {
  for (const fence of deletionFenceKeys(secret, email, identities)) {
    await connection.execute(`
      INSERT INTO KeynivoDeletionFences (identity_hash, deleted_at) VALUES (?, UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE deleted_at = UTC_TIMESTAMP(3)`, [fence]);
  }
  const filters = identities.map(() => "(provider = ? AND provider_subject = ?)");
  const params = identities.flatMap(({ provider, provider_subject }) => [provider, provider_subject]);
  if (email) {
    filters.unshift("provider_email = ?");
    params.unshift(email);
  }
  if (filters.length) await connection.execute(`DELETE FROM KeynivoSocialFlows WHERE ${filters.join(" OR ")}`, params);
}

async function deleteKeynivoAccount(connection, secret, user) {
  const [identities] = await connection.execute(`
    SELECT provider, provider_subject FROM KeynivoSocialIdentities WHERE user_id = ?`, [user.id]);
  await fenceDeletedIdentities(connection, secret, user.email, identities);
  // The verified Keynivo schema cascades to sessions, linked identities, challenges and account-owned vaults.
  const [result] = await connection.execute("DELETE FROM KeynivoUsers WHERE id = ?", [user.id]);
  if (result.affectedRows !== 1) throw new Error("Keynivo account deletion did not complete.");
}

function createKeynivoAccountDeletionService({ withConnection, secret, sendCode, statusEnabled = false, directEnabled = false }) {
  function codeFor(challenge) {
    const hmac = createHmac("sha256", secret).update(`keynivo:delete-account:${challenge}`).digest();
    return String(hmac.readUIntBE(0, 6) % 1000000).padStart(6, "0");
  }

  function receiptKey(challenge, hash) {
    return createHmac("sha256", secret).update(`keynivo:delete-account-receipt:${challenge}:`).update(hash).digest();
  }

  function directReceiptKey(userId, challenge, hash) {
    return createHmac("sha256", secret).update(`keynivo:direct-deletion-receipt:${userId}:${challenge}:`).update(hash).digest();
  }

  async function hasReceipt(connection, key, lock = false) {
    const [[receipt]] = await connection.execute(`
      SELECT 1 AS confirmed FROM KeynivoDeletionFences WHERE identity_hash = ?
        AND deleted_at > TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3))${lock ? " FOR UPDATE" : ""}`,
    [key, -socialFlowLifetimeMinutes]);
    return Boolean(receipt);
  }

  function saveReceipt(connection, key) {
    return connection.execute(`
      INSERT INTO KeynivoDeletionFences (identity_hash, deleted_at) VALUES (?, UTC_TIMESTAMP(3))`, [key]);
  }

  async function status({ challenge }, authorization) {
    const hash = hashToken(accessTokenFromHeader(authorization));
    if (!validChallenge(challenge)) throw invalidCode();
    return withConnection(async (connection) => ({ deleted: await hasReceipt(connection, receiptKey(challenge, hash)) }));
  }

  async function checkAvailability() {
    await withConnection(async (connection) => {
      await connection.execute("SELECT challenge_hash, session_hash, failed_attempts FROM KeynivoDeletionRequests LIMIT 0");
      await connection.execute("SELECT identity_hash, deleted_at FROM KeynivoDeletionFences LIMIT 0");
    });
  }

  async function checkDirectAvailability() {
    await withConnection(async (connection) => {
      await connection.execute("SELECT identity_hash, deleted_at FROM KeynivoDeletionFences LIMIT 0");
      await connection.execute("SELECT provider, provider_subject, provider_email FROM KeynivoSocialFlows LIMIT 0");
    });
  }

  async function direct({ userId, challenge, confirmed }, authorization) {
    const hash = hashToken(accessTokenFromHeader(authorization));
    if (confirmed !== true || typeof userId !== "string" || userId.length !== 45 ||
        !publicUserIdPattern.test(userId) || !validChallenge(challenge)) {
      throw new KeynivoAccountError(400, "invalid_request", "Confirm the Keynivo account deletion and try again.");
    }
    const retryKey = directReceiptKey(userId, challenge, hash);
    await withConnection((connection) => transaction(connection, async () => {
      const user = await lockSessionUser(connection, hash);
      // A locking read observes a concurrent deletion after the transaction's first session read.
      if (!user && await hasReceipt(connection, retryKey, true)) return;
      if (!user || user.public_user_id !== userId) throw invalidSession();

      await saveReceipt(connection, retryKey);
      await saveReceipt(connection, receiptKey(challenge, hash));
      await deleteKeynivoAccount(connection, secret, user);
    }));
  }

  async function start({ email }, authorization) {
    const hash = sessionHash(authorization);
    const address = hash ? null : normalizeEmail(email);
    const challenge = opaqueToken();
    const createRequest = async (connection) => {
      let user;
      if (hash) {
        user = await lockSessionUser(connection, hash);
        if (!user) throw invalidSession();
      } else {
        [[user]] = await connection.execute(`
          SELECT id, email FROM KeynivoUsers WHERE email = ? AND email_verified_at IS NOT NULL FOR UPDATE`, [address]);
      }
      if (!user) return null;

      await connection.execute(`
        DELETE FROM KeynivoDeletionRequests WHERE user_id = ?
          AND created_at <= TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3))`, [user.id, -sendWindowMinutes]);
      const [[rate]] = await connection.execute(`
        SELECT COUNT(*) AS sends,
          MAX(created_at > TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3))) AS in_cooldown
        FROM KeynivoDeletionRequests WHERE user_id = ? AND (session_hash IS NULL) = ?`,
      [-resendSeconds, user.id, hash ? 0 : 1]);
      if (Number(rate.sends) >= maxSends || Number(rate.in_cooldown) === 1) {
        if (hash) throw new KeynivoAccountError(429, "rate_limited", "Wait before requesting another deletion code.");
        return null;
      }
      await connection.execute(`
        INSERT INTO KeynivoDeletionRequests (challenge_hash, user_id, session_hash, created_at, expires_at)
        VALUES (?, ?, ?, UTC_TIMESTAMP(3), TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)))`,
      [hashToken(challenge), user.id, hash, codeLifetimeMinutes]);
      return user.email;
    };
    const recipient = await withConnection(async (connection) => {
      await purgeExpiredDeletionFences(connection);
      return transaction(connection, () => createRequest(connection));
    });

    // Keep delivery separate from the response so the public endpoint doesn't disclose account existence.
    if (recipient) {
      setImmediate(async () => {
        try {
          await sendCode(recipient, codeFor(challenge), codeLifetimeMinutes);
        } catch {
          console.warn("Keynivo account deletion code delivery failed.");
        }
      });
    }
    return { challenge };
  }

  async function confirm({ challenge, code }, authorization) {
    if (!validChallenge(challenge) || typeof code !== "string" || !/^\d{6}$/.test(code)) throw invalidCode();
    const hash = sessionHash(authorization);
    const tokenHash = hashToken(challenge);
    const deleted = await withConnection((connection) => transaction(connection, async () => {
      const [[candidate]] = await connection.execute(`
        SELECT user_id FROM KeynivoDeletionRequests WHERE challenge_hash = ?`, [tokenHash]);
      const user = candidate && await lockVerifiedUser(connection, candidate.user_id);
      if (!user) return false;
      const [[request]] = await connection.execute(`
        SELECT session_hash, failed_attempts FROM KeynivoDeletionRequests
        WHERE challenge_hash = ? AND user_id = ? AND expires_at > UTC_TIMESTAMP(3)
        FOR UPDATE`, [tokenHash, user.id]);
      if (!request || Number(request.failed_attempts) >= maxCodeAttempts ||
          (hash ? !request.session_hash?.equals(hash) : request.session_hash !== null)) return false;
      if (hash) {
        const active = await findActiveSession(connection, hash, true);
        if (active?.user_id !== user.id) return false;
      }
      if (!timingSafeEqual(Buffer.from(code), Buffer.from(codeFor(challenge)))) {
        await connection.execute(`
          UPDATE KeynivoDeletionRequests SET failed_attempts = failed_attempts + 1 WHERE challenge_hash = ?`, [tokenHash]);
        return false;
      }

      if (statusEnabled && hash) await saveReceipt(connection, receiptKey(challenge, hash));
      await deleteKeynivoAccount(connection, secret, user);
      return true;
    }));
    if (!deleted) throw invalidCode();
  }

  return {
    ...(sendCode && { checkAvailability, start, confirm }),
    ...(directEnabled && { checkDirectAvailability, direct }),
    ...((statusEnabled || directEnabled) && { status }),
  };
}

module.exports = { createKeynivoAccountDeletionService, deleteKeynivoAccount, fenceDeletedIdentities };
