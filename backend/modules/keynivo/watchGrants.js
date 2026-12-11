const { createHmac, randomBytes } = require("node:crypto");
const { KeynivoAccountError, hashToken, transaction } = require("./accountService");

const enrollmentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const watchTokenPattern = /^kw1\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function invalidWatchSession() {
  return new KeynivoAccountError(401, "invalid_session", "Enable Keynivo sync again on your iPhone.");
}

async function revokeSessionWatchGrants(connection, sessionHash) {
  try {
    await connection.execute(`
      UPDATE KeynivoWatchGrants SET revoked_at = UTC_TIMESTAMP(3)
      WHERE parent_session_hash = ? AND revoked_at IS NULL`, [sessionHash]);
  } catch (error) {
    // Account operations must still work when the optional cloud migration has not run.
    if (error.code !== "ER_NO_SUCH_TABLE") throw error;
  }
}

function createWatchGrants({ withConnection, authSecret, authorized, lockSessionUser }) {
  function issue(authorization, enrollmentId) {
    if (typeof enrollmentId !== "string" || enrollmentId.length !== 36 || !enrollmentIdPattern.test(enrollmentId)) {
      throw new KeynivoAccountError(400, "invalid_watch_enrollment", "Send a valid watch enrollment ID.");
    }
    const enrollment = Buffer.from(enrollmentId.replaceAll("-", ""), "hex");
    return authorized(authorization, async (connection, _user, parentHash) => {
      const [[grant]] = await connection.execute(`
        SELECT nonce, token_hash, revoked_at FROM KeynivoWatchGrants
        WHERE parent_session_hash = ? AND enrollment_id = ? FOR UPDATE`, [parentHash, enrollment]);
      if (grant?.revoked_at) {
        throw new KeynivoAccountError(409, "watch_enrollment_revoked", "Enable Keynivo sync again on your iPhone.");
      }
      const nonce = grant?.nonce ?? randomBytes(32);
      const proof = createHmac("sha256", authSecret)
        .update("keynivo:watch-vault:v1\0").update(parentHash).update(enrollment).update(nonce).digest("base64url");
      const accessToken = `kw1.${proof}`;
      const tokenHash = hashToken(accessToken);
      if (!grant) {
        await connection.execute(`
          INSERT INTO KeynivoWatchGrants (parent_session_hash, enrollment_id, token_hash, nonce)
          VALUES (?, ?, ?, ?)`, [parentHash, enrollment, tokenHash, nonce]);
      } else if (!grant.token_hash.equals(tokenHash)) {
        await connection.execute(`
          UPDATE KeynivoWatchGrants SET token_hash = ? WHERE parent_session_hash = ? AND enrollment_id = ?`,
        [tokenHash, parentHash, enrollment]);
      }
      return { accessToken };
    });
  }

  function withGrant(authorization, operation) {
    const match = typeof authorization === "string" && /^Bearer (\S+)$/i.exec(authorization);
    const bearer = match?.[1];
    if (bearer?.length !== 47 || !watchTokenPattern.test(bearer)) throw invalidWatchSession();
    const tokenHash = hashToken(bearer);
    return withConnection((connection) => transaction(connection, async () => {
      const [[grant]] = await connection.execute(`
        SELECT parent_session_hash FROM KeynivoWatchGrants WHERE token_hash = ?`, [tokenHash]);
      if (!grant) throw invalidWatchSession();
      const user = await lockSessionUser(connection, grant.parent_session_hash);
      const [[locked]] = await connection.execute(`
        SELECT parent_session_hash, revoked_at FROM KeynivoWatchGrants WHERE token_hash = ? FOR UPDATE`, [tokenHash]);
      if (!locked?.parent_session_hash.equals(grant.parent_session_hash)) throw invalidWatchSession();
      return operation(connection, user, tokenHash, locked.revoked_at);
    }));
  }

  function read(authorization, readVault) {
    return withGrant(authorization, (connection, user, _tokenHash, revokedAt) => {
      if (revokedAt) throw invalidWatchSession();
      return readVault(connection, user);
    });
  }

  function revoke(authorization) {
    return withGrant(authorization, async (connection, _user, tokenHash, revokedAt) => {
      if (!revokedAt) {
        await connection.execute(`
          UPDATE KeynivoWatchGrants SET revoked_at = UTC_TIMESTAMP(3) WHERE token_hash = ?`, [tokenHash]);
      }
    });
  }

  return { issue, read, revoke };
}

module.exports = { createWatchGrants, revokeSessionWatchGrants };
