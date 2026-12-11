const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const { recordOperationalEvent } = require("./operationsService");
const {
  DEFAULT_JWT_AUDIENCE,
  normalizePublicBaseUrl,
  resolvePublicBaseUrl,
} = require("../utils/publicBaseUrl");
const { normalizePublicDeveloperId, normalizePublicTenantUserId } = require("../utils/publicIds");

const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = Number(process.env.JWT_ACCESS_TOKEN_TTL_SECONDS || process.env.JWT_EXPIRY_SECONDS || 900);
const DEFAULT_ID_TOKEN_TTL_SECONDS = Number(process.env.JWT_ID_TOKEN_TTL_SECONDS || process.env.JWT_EXPIRY_SECONDS || 900);
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = Number(process.env.JWT_REFRESH_TOKEN_TTL_SECONDS || 2592000);
const SIGNING_KEY_SECRET = process.env.SIGNING_KEY_ENCRYPTION_SECRET || process.env.JWT_SECRET || "nexera-signing-key";
const SIGNING_KEY_RECOVERY_GRACE_HOURS = Number(process.env.SIGNING_KEY_RECOVERY_GRACE_HOURS || 24);

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.floor(parsed);
  }

  return Math.floor(Number(fallback) || 0);
}

function normalizeBandedInteger(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
    return Math.floor(parsed);
  }

  return normalizePositiveInteger(fallback, min);
}

function resolveIssuer(application = null) {
  return normalizePublicBaseUrl(application?.issuer || resolvePublicBaseUrl());
}

function resolveAudience(application = null) {
  return String(
    application?.audience ||
      application?.client_id ||
      application?.clientId ||
      process.env.JWT_AUDIENCE ||
      DEFAULT_JWT_AUDIENCE
  );
}

function resolveAccessTokenTtlSeconds(application = null, fallback = DEFAULT_ACCESS_TOKEN_TTL_SECONDS) {
  return normalizeBandedInteger(application?.access_token_ttl_seconds, fallback, { min: 300, max: 3600 });
}

function resolveIdTokenTtlSeconds(application = null, fallback = DEFAULT_ID_TOKEN_TTL_SECONDS) {
  return normalizeBandedInteger(application?.id_token_ttl_seconds, fallback, { min: 300, max: 3600 });
}

function resolveRefreshTokenTtlSeconds(application = null, fallback = DEFAULT_REFRESH_TOKEN_TTL_SECONDS) {
  return normalizeBandedInteger(application?.refresh_token_ttl_seconds, fallback, { min: 3600 });
}

function deriveEncryptionKey() {
  return crypto.createHash("sha256").update(String(SIGNING_KEY_SECRET)).digest();
}

function encryptPrivateKey(privateKeyPem) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(privateKeyPem), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [iv, authTag, encrypted].map((chunk) => chunk.toString("base64url")).join(".");
}

function decryptPrivateKey(privateKeyValue) {
  if (!privateKeyValue) {
    throw new Error("Signing key material is missing.");
  }

  const rawValue = String(privateKeyValue).trim();
  if (rawValue.includes("BEGIN PRIVATE KEY") || rawValue.includes("BEGIN RSA PRIVATE KEY")) {
    return rawValue;
  }

  const parts = rawValue.split(".");
  if (parts.length !== 3) {
    return rawValue;
  }

  const [ivValue, authTagValue, encryptedValue] = parts;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      deriveEncryptionKey(),
      Buffer.from(ivValue, "base64url")
    );
    decipher.setAuthTag(Buffer.from(authTagValue, "base64url"));

    return Buffer.concat([
      decipher.update(Buffer.from(encryptedValue, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch (error) {
    const decryptError = new Error("Active signing key cannot be decrypted with the current encryption secret.");
    decryptError.code = "SIGNING_KEY_DECRYPT_FAILED";
    decryptError.cause = error;
    throw decryptError;
  }
}

function buildSigningKeyKid() {
  return `nexera_${crypto.randomUUID().replace(/-/g, "")}`;
}

async function recordSigningKeyAuditLog({ eventType, signingKeyId = null, kid = null, meta = null }) {
  try {
    await pool.execute(
      `INSERT INTO AuditLogs
        (tenant_id, app_id, actor_role, actor_id, event_type, meta_json, ip_address, user_agent)
       VALUES (NULL, NULL, NULL, NULL, ?, ?, NULL, NULL)`,
      [
        eventType,
        JSON.stringify({
          signingKeyId,
          kid,
          algorithm: "RS256",
          ...(meta || {}),
        }),
      ]
    );
  } catch (error) {
    console.error("Failed to record signing-key audit log:", error);
  }
}

function normalizeClaimAliases(payload = {}) {
  const normalizedTenantId = payload.tenant_id ?? payload.tenantId ?? null;
  const normalizedAppId = payload.app_id ?? payload.appId ?? null;
  const normalizedTenantRoleId = payload.tenant_role_id ?? payload.tenantRoleId ?? null;
  const normalizedPublicRoleId = payload.public_role_id ?? payload.publicRoleId ?? null;
  const normalizedRoleCode = payload.role_code ?? payload.roleCode ?? payload.tenantRoleCode ?? null;
  const normalizedSessionId = payload.session_id ?? payload.sessionId ?? null;
  const normalizedPublicSessionId = payload.public_session_id ?? payload.publicSessionId ?? null;
  const normalizedUserId = payload.user_id ?? payload.userId ?? null;
  const normalizedTokenType = payload.token_type ?? payload.tokenType ?? null;

  const normalized = {
    ...payload,
    token_type: normalizedTokenType,
    tokenType: normalizedTokenType,
  };

  if (normalizedUserId !== null && normalizedUserId !== undefined) {
    normalized.user_id = normalizedUserId;
    normalized.userId = normalizedUserId;
  }

  if (normalizedTenantId !== null && normalizedTenantId !== undefined) {
    normalized.tenant_id = normalizedTenantId;
    normalized.tenantId = normalizedTenantId;
  }

  if (normalizedAppId !== null && normalizedAppId !== undefined) {
    normalized.app_id = normalizedAppId;
    normalized.appId = normalizedAppId;
  }

  if (normalizedTenantRoleId !== null && normalizedTenantRoleId !== undefined) {
    normalized.tenant_role_id = normalizedTenantRoleId;
    normalized.tenantRoleId = normalizedTenantRoleId;
  }

  if (normalizedRoleCode !== null && normalizedRoleCode !== undefined) {
    normalized.role_code = normalizedRoleCode;
    normalized.roleCode = normalizedRoleCode;
  }

  if (normalizedSessionId !== null && normalizedSessionId !== undefined) {
    normalized.session_id = normalizedSessionId;
    normalized.sessionId = normalizedSessionId;
  }

  if (normalizedPublicRoleId !== null && normalizedPublicRoleId !== undefined) {
    normalized.public_role_id = normalizedPublicRoleId;
    normalized.publicRoleId = normalizedPublicRoleId;
  }

  if (normalizedPublicSessionId !== null && normalizedPublicSessionId !== undefined) {
    normalized.public_session_id = normalizedPublicSessionId;
    normalized.publicSessionId = normalizedPublicSessionId;
  }

  return normalized;
}

function toPublicJwk(publicKeyPem, kid) {
  const jwk = crypto.createPublicKey(publicKeyPem).export({ format: "jwk" });

  return {
    ...jwk,
    kid,
    use: "sig",
    alg: "RS256",
    key_ops: ["verify"],
  };
}

async function getActiveSigningKeyRow() {
  const [rows] = await pool.execute(
    `SELECT signing_key_id, kid, algorithm, purpose, status, public_key_pem, private_key_encrypted,
            external_key_ref, active_at, retired_at, grace_expires_at, created_at, updated_at
     FROM SigningKeys
     WHERE status = 'active'
     ORDER BY active_at DESC, signing_key_id DESC
     LIMIT 1`
  );

  return rows[0] || null;
}

async function getSigningKeyRowByKid(kid) {
  const [rows] = await pool.execute(
    `SELECT signing_key_id, kid, algorithm, purpose, status, public_key_pem, private_key_encrypted,
            external_key_ref, active_at, retired_at, grace_expires_at, created_at, updated_at
     FROM SigningKeys
     WHERE kid = ?
       AND (
         status = 'active'
         OR (
           status = 'retired'
           AND (grace_expires_at IS NULL OR grace_expires_at > NOW())
         )
       )
     LIMIT 1`,
    [kid]
  );

  return rows[0] || null;
}

function getSigningKeyRecoveryGraceExpiresAt(now = new Date()) {
  const graceHours = Number.isFinite(SIGNING_KEY_RECOVERY_GRACE_HOURS)
    ? Math.max(1, SIGNING_KEY_RECOVERY_GRACE_HOURS)
    : 24;

  return new Date(now.getTime() + graceHours * 60 * 60 * 1000);
}

async function retireUndecryptableSigningKey(signingKey, error) {
  const now = new Date();
  const graceExpiresAt = getSigningKeyRecoveryGraceExpiresAt(now);

  await pool.execute(
    `UPDATE SigningKeys
     SET status = 'retired',
         retired_at = ?,
         grace_expires_at = COALESCE(grace_expires_at, ?)
     WHERE signing_key_id = ?
       AND status = 'active'`,
    [now, graceExpiresAt, signingKey.signing_key_id]
  );

  await recordSigningKeyAuditLog({
    eventType: "auth.signing_key_recovered_from_decrypt_failure",
    signingKeyId: signingKey.signing_key_id,
    kid: signingKey.kid,
    meta: {
      retiredAt: now,
      graceExpiresAt,
      errorCode: error?.code || "SIGNING_KEY_DECRYPT_FAILED",
    },
  });
  recordOperationalEvent("signing_key_error", {
    code: error?.code || "SIGNING_KEY_DECRYPT_FAILED",
    reason: "active_signing_key_decrypt_failed",
  });
}

async function createActiveSigningKey() {
  const keyPair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: {
      type: "spki",
      format: "pem",
    },
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
    },
  });

  const now = new Date();
  const kid = buildSigningKeyKid();
  const encryptedPrivateKey = encryptPrivateKey(keyPair.privateKey);

  const [result] = await pool.execute(
    `INSERT INTO SigningKeys
      (kid, algorithm, purpose, status, public_key_pem, private_key_encrypted, active_at, created_by_admin_id)
     VALUES (?, 'RS256', 'access_token_and_id_token', 'active', ?, ?, ?, NULL)`,
    [kid, keyPair.publicKey, encryptedPrivateKey, now]
  );
  await recordSigningKeyAuditLog({
    eventType: "auth.signing_key_created",
    signingKeyId: result.insertId,
    kid,
    meta: { status: "active", purpose: "access_token_and_id_token" },
  });
  await recordSigningKeyAuditLog({
    eventType: "auth.signing_key_activated",
    signingKeyId: result.insertId,
    kid,
    meta: { activeAt: now },
  });

  return {
    signing_key_id: result.insertId,
    kid,
    algorithm: "RS256",
    purpose: "access_token_and_id_token",
    status: "active",
    public_key_pem: keyPair.publicKey,
    private_key_encrypted: encryptedPrivateKey,
    external_key_ref: null,
    active_at: now,
    retired_at: null,
    grace_expires_at: null,
    created_at: now,
    updated_at: now,
  };
}

async function ensureActiveSigningKey() {
  const existing = await getActiveSigningKeyRow();
  if (existing) {
    try {
      decryptPrivateKey(existing.private_key_encrypted);
      return existing;
    } catch (error) {
      if (error?.code !== "SIGNING_KEY_DECRYPT_FAILED") {
        throw error;
      }

      await retireUndecryptableSigningKey(existing, error);
    }
  }

  try {
    return await createActiveSigningKey();
  } catch (error) {
    recordOperationalEvent("key_rotation_failure", {
      source: "ensure_active_signing_key",
      reason: error?.code || error?.message || "signing_key_creation_failed",
    });
    throw error;
  }
}

async function getSigningKeyReadiness({ validatePrivateKey = false } = {}) {
  const active = await getActiveSigningKeyRow();
  let decryptable = null;
  let reason = active ? "active" : "missing_active_signing_key";

  if (active && validatePrivateKey) {
    try {
      decryptPrivateKey(active.private_key_encrypted);
      decryptable = true;
    } catch (error) {
      decryptable = false;
      reason = "decrypt_failed";
    }
  }

  return {
    ready: Boolean(active) && decryptable !== false,
    missing_active_signing_key: !active,
    active_kid: active?.kid || null,
    algorithm: "RS256",
    private_key_decryptable: decryptable,
    reason,
    checked_at: new Date().toISOString(),
  };
}

async function assertActiveSigningKeyReady() {
  const readiness = await getSigningKeyReadiness({ validatePrivateKey: true });
  if (!readiness.ready) {
    const error = new Error(
      readiness.reason === "decrypt_failed"
        ? "Active signing key cannot be decrypted with the current encryption secret."
        : "No active signing key is available."
    );
    error.code = readiness.reason === "decrypt_failed" ? "SIGNING_KEY_DECRYPT_FAILED" : "NO_ACTIVE_SIGNING_KEY";
    throw error;
  }

  return readiness;
}

async function getPublicJwks() {
  const [rows] = await pool.execute(
    `SELECT kid, public_key_pem
     FROM SigningKeys
     WHERE status = 'active'
        OR (status = 'retired' AND (grace_expires_at IS NULL OR grace_expires_at > NOW()))
     ORDER BY active_at DESC, signing_key_id DESC`
  );

  return {
    keys: rows.map((row) => toPublicJwk(row.public_key_pem, row.kid)),
  };
}

function getJwtExpirationDate(token) {
  const decoded = jwt.decode(token);
  if (!decoded?.exp) {
    return null;
  }

  return new Date(decoded.exp * 1000);
}

function getSubjectSecret() {
  return (
    process.env.AUTH_SUBJECT_PEPPER ||
    process.env.JWT_SECRET ||
    process.env.SIGNING_KEY_ENCRYPTION_SECRET ||
    "nexera-dev-subject-pepper"
  );
}

function buildPublicSubject({ role, userId, application = null, clientId = null, publicUserId = null } = {}) {
  const normalizedPublicDeveloperId = normalizePublicDeveloperId(publicUserId);
  if (normalizedPublicDeveloperId) {
    return normalizedPublicDeveloperId;
  }

  const normalizedPublicUserId = normalizePublicTenantUserId(publicUserId);
  if (normalizedPublicUserId) {
    return normalizedPublicUserId;
  }

  const subjectScope =
    clientId ||
    application?.client_id ||
    application?.clientId ||
    resolveAudience(application) ||
    "global";
  const subjectRole = String(role || "user").trim() || "user";
  const digest = crypto
    .createHmac("sha256", String(getSubjectSecret()))
    .update([subjectScope, subjectRole, String(userId)].join(":"))
    .digest("hex")
    .slice(0, 32);
  const prefix = subjectRole === "tenant_user" ? "nexera_user_" : "nexera_subject_";

  return `${prefix}${digest}`;
}

function buildSubject(role, userId, application = null, publicUserId = null) {
  return buildPublicSubject({ role, userId, application, publicUserId });
}

async function signJwtToken({
  tokenType,
  payload,
  ttlSeconds,
  application = null,
  subject,
}) {
  const signingKey = await ensureActiveSigningKey();
  const expiresInSeconds = tokenType === "id_token"
    ? resolveIdTokenTtlSeconds(application, ttlSeconds)
    : resolveAccessTokenTtlSeconds(application, ttlSeconds);
  const tokenJti = crypto.randomUUID();

  const signedPayload = normalizeClaimAliases({
    ...payload,
    sub: subject,
    token_type: tokenType,
    tokenType,
  });

  const token = jwt.sign(signedPayload, decryptPrivateKey(signingKey.private_key_encrypted), {
    algorithm: "RS256",
    keyid: signingKey.kid,
    issuer: resolveIssuer(application),
    audience: resolveAudience(application),
    expiresIn: expiresInSeconds,
    jwtid: tokenJti,
  });

  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + expiresInSeconds * 1000);

  return {
    token,
    jti: tokenJti,
    kid: signingKey.kid,
    signingKeyId: signingKey.signing_key_id,
    issuer: resolveIssuer(application),
    audience: resolveAudience(application),
    issuedAt,
    expiresAt,
    expiresInSeconds,
    subject,
  };
}

async function buildAccessToken({
  userId,
  role,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantRoleCode = null,
  sessionId = null,
  publicSessionId = null,
  publicRoleId = null,
  loginMethod = "password",
  application = null,
  ttlSeconds = null,
  name = null,
  email = null,
  emailVerified = null,
  publicUserId = null,
  mfaMethod = "none",
  mfaVerifiedAt = null,
}) {
  const subject = buildSubject(role, userId, application, publicUserId);
  const mfaVerified = ["totp", "recovery_code"].includes(String(mfaMethod || ""));
  const mfaVerifiedDate = mfaVerifiedAt ? new Date(mfaVerifiedAt) : null;
  const authMethods = [String(loginMethod || "password")];
  if (mfaVerified) {
    authMethods.push(mfaMethod);
  }

  return signJwtToken({
    tokenType: "access_token",
    payload: {
      role,
      publicRoleId,
      public_role_id: publicRoleId,
      publicSessionId,
      public_session_id: publicSessionId,
      name,
      email,
      email_verified: emailVerified,
      emailVerified,
      amr: authMethods,
      acr: mfaVerified ? "urn:nexera:mfa:verified" : "urn:nexera:mfa:none",
      mfa: {
        verified: mfaVerified,
        method: mfaVerified ? mfaMethod : null,
        verified_at: mfaVerifiedDate && !Number.isNaN(mfaVerifiedDate.getTime()) ? mfaVerifiedDate.toISOString() : null,
      },
    },
    ttlSeconds,
    application,
    subject,
  });
}

async function buildIdToken({
  userId,
  role,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantRoleCode = null,
  sessionId = null,
  publicSessionId = null,
  publicRoleId = null,
  loginMethod = "password",
  application = null,
  ttlSeconds = null,
  name = null,
  email = null,
  emailVerified = null,
  nonce = null,
  publicUserId = null,
  mfaMethod = "none",
  mfaVerifiedAt = null,
}) {
  const subject = buildSubject(role, userId, application, publicUserId);
  const mfaVerified = ["totp", "recovery_code"].includes(String(mfaMethod || ""));
  const mfaVerifiedDate = mfaVerifiedAt ? new Date(mfaVerifiedAt) : null;
  const authMethods = [String(loginMethod || "password")];
  if (mfaVerified) {
    authMethods.push(mfaMethod);
  }

  return signJwtToken({
    tokenType: "id_token",
    payload: {
      role,
      publicRoleId,
      public_role_id: publicRoleId,
      publicSessionId,
      public_session_id: publicSessionId,
      name,
      email,
      email_verified: emailVerified,
      emailVerified,
      nonce,
      auth_time: Math.floor(Date.now() / 1000),
      amr: authMethods,
      acr: mfaVerified ? "urn:nexera:mfa:verified" : "urn:nexera:mfa:none",
      mfa: {
        verified: mfaVerified,
        method: mfaVerified ? mfaMethod : null,
        verified_at: mfaVerifiedDate && !Number.isNaN(mfaVerifiedDate.getTime()) ? mfaVerifiedDate.toISOString() : null,
      },
    },
    ttlSeconds,
    application,
    subject,
  });
}

function createRefreshToken() {
  return `rt_${crypto.randomBytes(32).toString("base64url")}`;
}

function resolveRefreshTokenExpiryDate({
  sessionExpiresAt = null,
  application = null,
  ttlSeconds = null,
} = {}) {
  const sessionExpiry = sessionExpiresAt ? new Date(sessionExpiresAt) : null;
  const refreshTtlSeconds = resolveRefreshTokenTtlSeconds(application, ttlSeconds);
  const ttlExpiry = new Date(Date.now() + refreshTtlSeconds * 1000);

  if (!sessionExpiry) {
    return ttlExpiry;
  }

  return sessionExpiry < ttlExpiry ? sessionExpiry : ttlExpiry;
}

async function recordIssuedToken({
  jti,
  tokenType,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantUserId = null,
  sessionId = null,
  signingKeyId = null,
  kid,
  issuer,
  audience,
  subject,
  status = "active",
  issuedAt = new Date(),
  expiresAt,
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  await pool.execute(
    `INSERT INTO IssuedTokens
      (jti, token_type, tenant_id, app_id, tenant_role_id, tenant_user_id, session_id,
       signing_key_id, kid, issuer, audience, subject, status, issued_at, expires_at,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      jti,
      tokenType,
      tenantId,
      appId,
      tenantRoleId,
      tenantUserId,
      sessionId,
      signingKeyId,
      kid,
      issuer,
      audience,
      subject,
      status,
      issuedAt,
      expiresAt,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );
}

async function getIssuedTokenVerificationApplication(token) {
  const decodedPayload = jwt.decode(String(token || ""));
  const tokenJti = decodedPayload?.jti || decodedPayload?.jwtid || null;
  if (!tokenJti) return null;

  try {
    const result = await pool.execute(
      `SELECT issuer, audience
       FROM IssuedTokens
       WHERE jti = ?
       LIMIT 1`,
      [tokenJti]
    );
    const rows = Array.isArray(result) ? result[0] : [];
    const issuedToken = Array.isArray(rows) ? rows[0] : null;

    if (!issuedToken?.issuer && !issuedToken?.audience) {
      return null;
    }

    return {
      issuer: issuedToken.issuer || undefined,
      audience: issuedToken.audience || undefined,
    };
  } catch (error) {
    return null;
  }
}

async function verifyAccessToken(token, application = null) {
  const verificationApplication = application || await getIssuedTokenVerificationApplication(token);
  const header = jwt.decode(token, { complete: true })?.header;
  if (header?.kid) {
    const signingKey = await getSigningKeyRowByKid(header.kid);
    if (signingKey) {
      try {
        const payload = jwt.verify(token, signingKey.public_key_pem, {
          algorithms: ["RS256"],
          issuer: resolveIssuer(verificationApplication),
          audience: resolveAudience(verificationApplication),
        });

        if (payload.token_type !== "access_token") {
          throw new Error("Invalid token type.");
        }

        if (!payload.jti) {
          throw new Error("Token identifier is missing.");
        }

        return normalizeClaimAliases(payload);
      } catch (error) {
        // Fall through to the legacy HS256 bridge below if the token is an older access token.
      }
    }
  }

  const legacyPayload = jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: ["HS256"],
    issuer: resolveIssuer(verificationApplication),
    audience: resolveAudience(verificationApplication),
  });

  return normalizeClaimAliases({
    ...legacyPayload,
    token_type: legacyPayload.token_type || legacyPayload.tokenType || "access_token",
    tokenType: legacyPayload.tokenType || legacyPayload.token_type || "access_token",
    jti: legacyPayload.jti || legacyPayload.jwtid || null,
  });
}

module.exports = {
  assertActiveSigningKeyReady,
  ensureActiveSigningKey,
  getSigningKeyReadiness,
  getPublicJwks,
  getJwtExpirationDate,
  buildAccessToken,
  buildIdToken,
  createRefreshToken,
  resolveAccessTokenTtlSeconds,
  resolveIdTokenTtlSeconds,
  resolveRefreshTokenTtlSeconds,
  resolveRefreshTokenExpiryDate,
  recordIssuedToken,
  buildPublicSubject,
  resolveAudience,
  resolveIssuer,
  verifyAccessToken,
  normalizeClaimAliases,
};
