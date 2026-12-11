const { createHash, createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const bcrypt = require("bcryptjs");
const { hasDeletionFence } = require("./deletionFence");

const passwordCost = 12;
const dummyPasswordHash = "$2b$12$TaZws/dachrO4d4eyflyt.WtShEiYZGvdTfLRzAi.mbut.XsSKAsW";
const codeLifetimeMinutes = 10;
const resendSeconds = 60;
const maxCodeAttempts = 5;
const sessionLifetimeMilliseconds = 30 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const codePattern = /^\d{6}$/;

const userFields = `
  u.id, u.public_user_id, u.email, u.display_name, u.password_hash, u.email_verified_at,
  EXISTS(SELECT 1 FROM KeynivoSocialIdentities i WHERE i.user_id = u.id AND i.provider = 'google') AS has_google,
  EXISTS(SELECT 1 FROM KeynivoSocialIdentities i WHERE i.user_id = u.id AND i.provider = 'apple') AS has_apple`;

class KeynivoAccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalizeEmail(input) {
  const email = typeof input === "string" ? input.trim().toLowerCase() : "";
  const [localPart, domain, extra] = email.split("@");
  const validLocalPart = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
  const validDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (extra !== undefined || email.length > 254 || localPart.length > 64 ||
      !validLocalPart.test(localPart) || !domain || !validDomain.test(domain)) {
    throw new KeynivoAccountError(400, "invalid_email", "Enter a valid email address.");
  }
  return email;
}

function validatePassword(password) {
  if (typeof password !== "string" || [...password].length < 12 || Buffer.byteLength(password) > 72) {
    throw new KeynivoAccountError(400, "invalid_password", "Enter a password with at least 12 characters and at most 72 bytes.");
  }
  return password;
}

function hashPassword(password) {
  return bcrypt.hash(password, passwordCost);
}

async function verifyPassword(password, passwordHash) {
  return await bcrypt.compare(password, passwordHash || dummyPasswordHash) && Boolean(passwordHash);
}

function invalidCredentials() {
  return new KeynivoAccountError(401, "invalid_credentials", "The email or password is incorrect.");
}

function normalizeDisplayName(input) {
  const displayName = typeof input === "string" ? input.trim() : "";
  if (!displayName || [...displayName].length > 120 || /[\p{Cc}\p{Cs}]/u.test(displayName)) {
    throw new KeynivoAccountError(400, "invalid_display_name", "Enter a name with 1 to 120 characters.");
  }
  return displayName;
}

function validateVerification(code, challenge) {
  if (typeof code !== "string" || code.length !== 6 || !codePattern.test(code) ||
      typeof challenge !== "string" || challenge.length !== 43 || !tokenPattern.test(challenge)) {
    throw verificationError();
  }
}

function verificationError() {
  return new KeynivoAccountError(400, "invalid_verification_code", "The verification code is invalid or expired. Request a new code and try again.");
}

function accessTokenFromHeader(header) {
  const match = typeof header === "string" && /^Bearer (\S+)$/i.exec(header);
  const token = match?.[1];
  if (token?.length !== 43 || !tokenPattern.test(token)) throw sessionError();
  return token;
}

function sessionError() {
  return new KeynivoAccountError(401, "invalid_session", "Sign in again to continue.");
}

function opaqueToken() {
  return randomBytes(32).toString("base64url");
}

function hashToken(token) {
  return createHash("sha256").update(token).digest();
}

function publicUser(user) {
  return {
    id: user.public_user_id,
    email: user.email,
    displayName: user.display_name,
    emailVerified: Boolean(user.email_verified_at),
    signInMethods: {
      emailPassword: Boolean(user.password_hash),
      google: Number(user.has_google) === 1,
      apple: Number(user.has_apple) === 1,
    },
  };
}

async function transaction(connection, operation) {
  await connection.beginTransaction();
  try {
    const result = await operation();
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

function createKeynivoAccountService({ withConnection, sendVerification, secret }) {
  function verificationCode(challenge) {
    const digest = createHmac("sha256", secret).update(`keynivo:verify-email:${challenge}`).digest();
    return String(digest.readUIntBE(0, 6) % 1000000).padStart(6, "0");
  }

  async function lockSignupUser(connection, email) {
    const [[user]] = await connection.execute(`
      SELECT id, email_verified_at, password_hash FROM KeynivoUsers WHERE email = ? FOR UPDATE`, [email]);
    return user;
  }

  async function issueSession(connection, user) {
    const accessToken = opaqueToken();
    const expiresAt = new Date(Date.now() + sessionLifetimeMilliseconds);
    await connection.execute(`
      INSERT INTO KeynivoSessions (user_id, token_hash, expires_at)
      VALUES (?, ?, ?)`, [user.id, hashToken(accessToken), expiresAt]);
    return { user: publicUser(user), accessToken, expiresAt: expiresAt.toISOString() };
  }

  async function checkAvailability() {
    await withConnection((connection) => connection.execute(`
      SELECT ${userFields}, v.failed_attempts, s.revoked_at
      FROM KeynivoUsers u
      LEFT JOIN KeynivoVerificationTokens v ON v.user_id = u.id
      LEFT JOIN KeynivoSessions s ON s.user_id = u.id
      LIMIT 0`));
  }

  async function signup(input) {
    const email = normalizeEmail(input.email);
    const password = validatePassword(input.password);
    const displayName = normalizeDisplayName(input.displayName);
    const retryNonce = input.verificationChallenge;
    if (retryNonce !== undefined && (typeof retryNonce !== "string" || retryNonce.length !== 43 || !tokenPattern.test(retryNonce))) {
      throw new KeynivoAccountError(400, "invalid_verification_code", "Start email verification again.");
    }

    const passwordHash = await hashPassword(password);
    const derive = (purpose, hash = null) => createHmac("sha256", secret)
      .update(JSON.stringify(["keynivo:signup", purpose, email, password, displayName, retryNonce, hash])).digest();
    const verificationChallenge = retryNonce ? derive("challenge", passwordHash).toString("base64url") : opaqueToken();
    const fallbackChallenge = retryNonce ? derive("fallback").toString("base64url") : verificationChallenge;
    // Pending reservations throttle delivery but cannot verify until SMTP succeeds and the credentials become active.
    const reservationHash = retryNonce ? derive("delivery") : hashToken(`keynivo:signup-delivery:${verificationChallenge}`);

    const reservation = await withConnection((connection) => transaction(connection, async () => {
      const publicId = `keynivo_user_${randomBytes(16).toString("hex")}`;
      await connection.execute(`
        INSERT INTO KeynivoUsers (public_user_id, email, display_name, password_hash)
        VALUES (?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE id = id`, [publicId, email, displayName, passwordHash]);
      const user = await lockSignupUser(connection, email);
      if (!user) throw new Error("Keynivo account could not be reserved.");
      if (user.email_verified_at) return { challenge: fallbackChallenge };

      if (retryNonce) {
        const challenge = derive("challenge", user.password_hash).toString("base64url");
        const [[retry]] = await connection.execute(`
          SELECT token_hash FROM KeynivoVerificationTokens
          WHERE user_id = ? AND purpose = 'verify_email' AND token_hash IN (?, ?)
            AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`, [user.id, hashToken(challenge), reservationHash]);
        if (retry?.token_hash.equals(reservationHash)) {
          throw new KeynivoAccountError(429, "rate_limited", "Keynivo is still sending the verification email. Try again shortly.");
        }
        if (retry) return { challenge };
      }

      const [[recentToken]] = await connection.execute(`
        SELECT id FROM KeynivoVerificationTokens
        WHERE user_id = ? AND purpose = 'verify_email' AND consumed_at IS NULL
          AND created_at > TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3))
        LIMIT 1`, [user.id, -resendSeconds]);
      if (recentToken) return { challenge: fallbackChallenge };

      await connection.execute(`
        DELETE FROM KeynivoVerificationTokens
        WHERE user_id = ? AND purpose = 'verify_email' AND expires_at <= UTC_TIMESTAMP(3)`, [user.id]);
      const [inserted] = await connection.execute(`
        INSERT INTO KeynivoVerificationTokens (user_id, purpose, token_hash, expires_at, created_at)
        VALUES (?, 'verify_email', ?, TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)), UTC_TIMESTAMP(3))`,
      [user.id, reservationHash, codeLifetimeMinutes]);
      return { userId: user.id, tokenId: inserted.insertId };
    }));

    if (reservation.challenge) {
      return { verificationRequired: true, verificationChallenge: reservation.challenge };
    }

    try {
      await sendVerification(email, verificationCode(verificationChallenge), codeLifetimeMinutes);
    } catch {
      await withConnection((connection) => connection.execute(`
        DELETE FROM KeynivoVerificationTokens
        WHERE id = ? AND token_hash = ? AND purpose = 'verify_email' AND consumed_at IS NULL`, [reservation.tokenId, reservationHash]));
      throw new KeynivoAccountError(503, "verification_delivery_failed", "Keynivo could not send the verification email. Try again shortly.");
    }

    await withConnection((connection) => transaction(connection, async () => {
      const user = await lockSignupUser(connection, email);
      if (!user || user.id !== reservation.userId || user.email_verified_at) return;
      const [[latestToken]] = await connection.execute(`
        SELECT id, token_hash FROM KeynivoVerificationTokens
        WHERE user_id = ? AND purpose = 'verify_email' AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
        ORDER BY id DESC LIMIT 1 FOR UPDATE`, [user.id]);
      if (String(latestToken?.id) !== String(reservation.tokenId) || !latestToken?.token_hash.equals(reservationHash)) {
        throw new KeynivoAccountError(409, "invalid_verification_code", "A newer signup request was started. Use the latest verification email.");
      }
      await connection.execute(`
        UPDATE KeynivoUsers SET display_name = ?, password_hash = ? WHERE id = ?`, [displayName, passwordHash, user.id]);
      await connection.execute(`
        DELETE FROM KeynivoVerificationTokens WHERE user_id = ? AND purpose = 'verify_email' AND id <> ?`, [user.id, latestToken.id]);
      await connection.execute(`
        UPDATE KeynivoVerificationTokens SET token_hash = ?, expires_at = TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3))
        WHERE id = ?`, [hashToken(verificationChallenge), codeLifetimeMinutes, latestToken.id]);
    }));

    return { verificationRequired: true, verificationChallenge };
  }

  async function verifyEmail(input) {
    const email = normalizeEmail(input.email);
    const { code, verificationChallenge } = input;
    validateVerification(code, verificationChallenge);

    const session = await withConnection((connection) => transaction(connection, async () => {
      const [[user]] = await connection.execute(`
        SELECT ${userFields} FROM KeynivoUsers u WHERE u.email = ? FOR UPDATE`, [email]);
      if (!user || user.email_verified_at) return null;

      const [[token]] = await connection.execute(`
        SELECT id, failed_attempts FROM KeynivoVerificationTokens
        WHERE user_id = ? AND purpose = 'verify_email' AND token_hash = ?
          AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
        FOR UPDATE`, [user.id, hashToken(verificationChallenge)]);
      if (!token || token.failed_attempts >= maxCodeAttempts) return null;

      if (!timingSafeEqual(Buffer.from(code), Buffer.from(verificationCode(verificationChallenge)))) {
        await connection.execute(`
          UPDATE KeynivoVerificationTokens SET failed_attempts = failed_attempts + 1 WHERE id = ?`, [token.id]);
        return null;
      }

      await connection.execute(`
        UPDATE KeynivoVerificationTokens SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ?`, [token.id]);
      await connection.execute(`
        UPDATE KeynivoUsers SET email_verified_at = UTC_TIMESTAMP(3) WHERE id = ?`, [user.id]);
      return issueSession(connection, { ...user, email_verified_at: true });
    }));

    if (!session) throw verificationError();
    return session;
  }

  async function login(input) {
    const email = normalizeEmail(input.email);
    const password = validatePassword(input.password);
    const [[user]] = await withConnection((connection) => connection.execute(`
      SELECT ${userFields} FROM KeynivoUsers u WHERE u.email = ?`, [email]));
    if (!await verifyPassword(password, user?.password_hash)) throw invalidCredentials();
    return withConnection((connection) => transaction(connection, async () => {
      const [[current]] = await connection.execute(`
        SELECT ${userFields} FROM KeynivoUsers u WHERE u.id = ? FOR UPDATE`, [user.id]);
      if (!current || current.email !== email || current.password_hash !== user.password_hash) throw invalidCredentials();
      if (!current.email_verified_at) {
        throw new KeynivoAccountError(403, "email_verification_required", "Verify your email address before signing in.");
      }
      return issueSession(connection, current);
    }));
  }

  async function completeSocialFlow(provider, flowHash, codeChallenge) {
    const invalidFlow = () => new KeynivoAccountError(400, "social_flow_invalid", "This sign-in attempt is invalid or expired. Try again.");
    let result;
    try {
      result = await withConnection((connection) => transaction(connection, async () => {
        const [[flow]] = await connection.execute(`
          SELECT code_challenge, intent, status, provider_subject, provider_email, display_name
          FROM KeynivoSocialFlows
          WHERE flow_hash = ? AND provider = ? AND expires_at > UTC_TIMESTAMP(3)
          FOR UPDATE`, [flowHash, provider]);
        if (!flow || flow.status === "consumed" || !timingSafeEqual(flow.code_challenge, codeChallenge)) return invalidFlow();
        if (flow.status === "pending" || flow.status === "processing") return { pending: true };

        await connection.execute(`
          UPDATE KeynivoSocialFlows
          SET status = 'consumed', provider_subject = NULL, provider_email = NULL, display_name = NULL
          WHERE flow_hash = ?`, [flowHash]);

        if (flow.status !== "ready") {
          return new KeynivoAccountError(400, "social_authorization_failed", "The provider did not complete sign-in. Try again.");
        }
        const [[linked]] = await connection.execute(`
          SELECT ${userFields}
          FROM KeynivoSocialIdentities linked JOIN KeynivoUsers u ON u.id = linked.user_id
          WHERE linked.provider = ? AND linked.provider_subject = ? FOR UPDATE`, [provider, flow.provider_subject]);

        if (flow.intent === "login") {
          if (!linked?.email_verified_at) {
            return new KeynivoAccountError(401, "social_account_not_found", "This provider is not linked to a Keynivo account. Set up an account or use your existing sign-in method.");
          }
          return issueSession(connection, linked);
        }
        if (linked) {
          return new KeynivoAccountError(409, "social_account_exists", "This provider is already linked to a Keynivo account. Choose Log in.");
        }
        if (!flow.provider_email) {
          return new KeynivoAccountError(400, "social_email_unverified", "The provider must share a verified email to set up a Keynivo account.");
        }
        const [[registered]] = await connection.execute("SELECT id FROM KeynivoUsers WHERE email = ? FOR UPDATE", [flow.provider_email]);
        if (registered) {
          return new KeynivoAccountError(409, "social_email_in_use", "An account already uses this email. Log in with its existing sign-in method.");
        }
        if (await hasDeletionFence(connection, secret, flowHash, { ...flow, provider })) return invalidFlow();

        const publicId = `keynivo_user_${randomBytes(16).toString("hex")}`;
        const [created] = await connection.execute(`
          INSERT INTO KeynivoUsers (public_user_id, email, display_name, email_verified_at)
          VALUES (?, ?, ?, UTC_TIMESTAMP(3))`, [publicId, flow.provider_email, flow.display_name]);
        await connection.execute(`
          INSERT INTO KeynivoSocialIdentities (user_id, provider, provider_subject, provider_email)
          VALUES (?, ?, ?, ?)`, [created.insertId, provider, flow.provider_subject, flow.provider_email]);
        return issueSession(connection, {
          id: created.insertId,
          public_user_id: publicId,
          email: flow.provider_email,
          display_name: flow.display_name,
          email_verified_at: true,
          has_google: provider === "google",
          has_apple: provider === "apple",
        });
      }));
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in information is already in use. Log in with your existing sign-in method.");
      }
      throw error;
    }
    if (result instanceof KeynivoAccountError) throw result;
    return result;
  }

  async function account(header) {
    const accessToken = accessTokenFromHeader(header);
    return withConnection(async (connection) => {
      const [[user]] = await connection.execute(`
        SELECT ${userFields} FROM KeynivoSessions s JOIN KeynivoUsers u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)
          AND u.email_verified_at IS NOT NULL`, [hashToken(accessToken)]);
      if (!user) throw sessionError();
      return { user: publicUser(user) };
    });
  }

  async function logout(header) {
    const accessToken = accessTokenFromHeader(header);
    await withConnection((connection) => connection.execute(`
      UPDATE KeynivoSessions SET revoked_at = UTC_TIMESTAMP(3)
      WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`, [hashToken(accessToken)]));
  }

  return { checkAvailability, signup, verifyEmail, login, completeSocialFlow, account, logout };
}

module.exports = {
  createKeynivoAccountService, KeynivoAccountError, normalizeEmail, validatePassword, hashPassword, verifyPassword, invalidCredentials,
  accessTokenFromHeader, hashToken, opaqueToken, publicUser, transaction, userFields,
};
