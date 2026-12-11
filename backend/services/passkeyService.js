const {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} = require("@simplewebauthn/server");
const pool = require("../config/db");
const { hashToken } = require("../utils/hash");
const { generatePublicPasskeyId, normalizePublicPasskeyId } = require("../utils/publicIds");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");

const PASSKEY_CHALLENGE_MINUTES = Number(process.env.AUTH_PASSKEY_CHALLENGE_MINUTES || 5);
const PASSKEY_TIMEOUT_MS = Number(process.env.AUTH_PASSKEY_TIMEOUT_MS || 60000);

function createPasskeyError(message, statusCode = 400, code = "PASSKEY_ERROR") {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function normalizeDate(value) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

function parseJsonArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function parseTransports(value) {
  return parseJsonArray(value)
    .filter((item) => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeWebOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;

  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }

    return {
      type: "web",
      origin: parsed.origin.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
    };
  } catch (error) {
    return null;
  }
}

function normalizePasskeyOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;

  const webOrigin = normalizeWebOrigin(raw);
  if (webOrigin) {
    return webOrigin;
  }

  if (/^android:apk-key-hash:/i.test(raw)) {
    return {
      type: "native",
      origin: raw,
      hostname: null,
    };
  }

  return null;
}

function normalizeRegisteredDomain(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return null;
  return raw.replace(/^https?:\/\//i, "").split("/")[0].split(":")[0] || null;
}

function isDomainAllowed(hostname, domain) {
  const normalizedHost = String(hostname || "").trim().toLowerCase();
  const normalizedDomain = normalizeRegisteredDomain(domain);

  if (!normalizedHost || !normalizedDomain) {
    return false;
  }

  if (normalizedDomain.startsWith("*.")) {
    const suffix = normalizedDomain.slice(1);
    return normalizedHost.endsWith(suffix) && normalizedHost !== normalizedDomain.slice(2);
  }

  return normalizedHost === normalizedDomain;
}

function isLocalhostOrigin(normalizedOrigin) {
  if (!normalizedOrigin || normalizedOrigin.type !== "web") {
    return false;
  }

  return ["localhost", "127.0.0.1", "::1"].includes(normalizedOrigin.hostname);
}

function addOrigin(registry, value) {
  const normalized = normalizePasskeyOrigin(value);
  if (normalized) {
    registry.origins.add(normalized.origin);
  }
}

function addDomain(registry, value) {
  const domain = normalizeRegisteredDomain(value);
  if (domain) {
    registry.domains.add(domain);
  }
}

function getRequestOrigin(req) {
  const headerOrigin =
    req?.get?.("origin") ||
    req?.get?.("Origin") ||
    "";

  return normalizePasskeyOrigin(headerOrigin);
}

function readResponseChallenge(response) {
  const clientDataJson = response?.response?.clientDataJSON;
  if (!clientDataJson) {
    throw createPasskeyError("Passkey response is missing client data.", 400, "PASSKEY_CLIENT_DATA_REQUIRED");
  }

  try {
    const parsed = JSON.parse(Buffer.from(String(clientDataJson), "base64url").toString("utf8"));
    const challenge = String(parsed.challenge || "").trim();
    if (!challenge) {
      throw new Error("missing challenge");
    }
    return {
      challenge,
      origin: normalizePasskeyOrigin(parsed.origin),
      rawOrigin: parsed.origin || null,
      tokenBinding: parsed.tokenBinding || null,
    };
  } catch (error) {
    throw createPasskeyError("Passkey response client data is invalid.", 400, "PASSKEY_CLIENT_DATA_INVALID");
  }
}

function serializePasskey(row) {
  if (!row) {
    return null;
  }

  return {
    publicPasskeyId: row.public_passkey_id,
    name: row.name,
    rpId: row.rp_id,
    origin: row.origin,
    transports: parseTransports(row.transports_json),
    deviceType: row.device_type,
    backedUp: Boolean(row.backed_up),
    status: row.status,
    createdAt: normalizeDate(row.created_at)?.toISOString() || null,
    updatedAt: normalizeDate(row.updated_at)?.toISOString() || null,
    lastUsedAt: normalizeDate(row.last_used_at)?.toISOString() || null,
  };
}

async function getApplicationPasskeySources(appId) {
  const registry = {
    origins: new Set(),
    domains: new Set(),
    primaryOrigin: null,
  };

  const [applicationRows] = await pool.execute(
    `SELECT app_id, name, primary_base_url, allowed_origins_json
     FROM Applications
     WHERE app_id = ?
     LIMIT 1`,
    [appId]
  );
  const application = applicationRows[0] || null;
  const primaryOrigin = normalizeWebOrigin(application?.primary_base_url);
  if (primaryOrigin) {
    registry.primaryOrigin = primaryOrigin;
    registry.origins.add(primaryOrigin.origin);
  }

  for (const item of parseJsonArray(application?.allowed_origins_json)) {
    const originValue = typeof item === "string"
      ? item
      : item?.origin || item?.allowed_origin || item?.allowedOrigin || item?.passkeyOrigin || null;
    addOrigin(registry, originValue);
  }

  const [originRows] = await pool.execute(
    `SELECT allowed_origin
     FROM ApplicationAllowedOrigins
     WHERE app_id = ?
       AND status = 'active'`,
    [appId]
  );

  for (const row of originRows) {
    addOrigin(registry, row.allowed_origin);
  }

  const [domainRows] = await pool.execute(
    `SELECT domain
     FROM ApplicationDomains
     WHERE app_id = ?
       AND status = 'active'`,
    [appId]
  );

  for (const row of domainRows) {
    addDomain(registry, row.domain);
  }

  return {
    application,
    registry,
  };
}

function getPrimaryConfiguredOrigin(registry) {
  if (registry.primaryOrigin) {
    return registry.primaryOrigin;
  }

  for (const domain of registry.domains) {
    const normalizedDomain = normalizeRegisteredDomain(domain);
    if (normalizedDomain && !normalizedDomain.startsWith("*.")) {
      return normalizeWebOrigin(`https://${normalizedDomain}`);
    }
  }

  return null;
}

function assertOriginAllowed(normalizedOrigin, registry) {
  if (!normalizedOrigin) {
    throw createPasskeyError("A valid passkey origin is required.", 400, "PASSKEY_ORIGIN_REQUIRED");
  }

  if (registry.origins.has(normalizedOrigin.origin)) {
    return;
  }

  if (normalizedOrigin.type === "web") {
    for (const domain of registry.domains) {
      if (isDomainAllowed(normalizedOrigin.hostname, domain)) {
        return;
      }
    }

    if (isSandboxDatabase() && isLocalhostOrigin(normalizedOrigin)) {
      return;
    }
  }

  throw createPasskeyError("This origin is not allowed for passkeys on this application.", 403, "PASSKEY_ORIGIN_NOT_ALLOWED");
}

async function resolvePasskeyRpContext({ req, appId, application = null }) {
  const sources = await getApplicationPasskeySources(appId);
  const requestOrigin = getRequestOrigin(req);
  const configuredOrigin = getPrimaryConfiguredOrigin(sources.registry);
  const issuedOrigin = requestOrigin || configuredOrigin;

  assertOriginAllowed(issuedOrigin, sources.registry);

  const rpID = issuedOrigin.type === "web"
    ? issuedOrigin.hostname
    : configuredOrigin?.hostname;

  if (!rpID) {
    throw createPasskeyError(
      "Passkey RP ID could not be resolved for this application. Configure an application origin or domain first.",
      400,
      "PASSKEY_RP_ID_REQUIRED"
    );
  }

  return {
    rpID,
    origin: issuedOrigin.origin,
    rpName: application?.name || sources.application?.name || "Nexera",
    registry: sources.registry,
  };
}

async function findActiveChallenge({ challenge, purpose, tenantId, appId, tenantRoleId, userRole, userId }) {
  const params = [
    hashToken(challenge),
    purpose,
    tenantId || null,
    appId || null,
    tenantRoleId || null,
    userRole || null,
    userId || null,
  ];

  const [rows] = await pool.execute(
    `SELECT *
     FROM PasskeyChallenges
     WHERE challenge_hash = ?
       AND purpose = ?
       AND status = 'active'
       AND expires_at > NOW()
       AND (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = ?
       AND user_id = ?
     LIMIT 1`,
    params
  );

  return rows[0] || null;
}

async function createChallenge({
  challenge,
  purpose,
  tenantId,
  appId,
  tenantRoleId,
  userRole,
  userId,
  email,
  platform,
  rpID,
  origin,
  req,
  meta = null,
  testDataMarker = null,
}) {
  const expiresAt = addMinutes(new Date(), PASSKEY_CHALLENGE_MINUTES);

  await pool.execute(
    `INSERT INTO PasskeyChallenges
      (challenge_hash, purpose, tenant_id, app_id, tenant_role_id, user_role, user_id, email,
       platform, rp_id, origin, status, expires_at, ip_address, user_agent, meta_json,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    [
      hashToken(challenge),
      purpose,
      tenantId || null,
      appId || null,
      tenantRoleId || null,
      userRole,
      userId,
      email || null,
      platform || null,
      rpID,
      origin || null,
      expiresAt,
      req?.ip || null,
      req?.get?.("user-agent") || null,
      meta ? JSON.stringify(meta) : null,
      testDataMarker?.createdViaTestCredentials ? 1 : 0,
      testDataMarker?.createdViaTestCredentials ? testDataMarker.testDataExpiresAt : null,
    ]
  );
}

async function markChallengeUsed(connection, passkeyChallengeId) {
  await connection.execute(
    `UPDATE PasskeyChallenges
     SET status = 'used', used_at = NOW()
     WHERE passkey_challenge_id = ?
       AND status = 'active'`,
    [passkeyChallengeId]
  );
}

async function listPasskeysForUser({ tenantId, appId, tenantRoleId, userRole = "tenant_user", userId, status = "active" }) {
  const [rows] = await pool.execute(
    `SELECT *
     FROM UserPasskeys
     WHERE (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = ?
       AND user_id = ?
       AND status = ?
     ORDER BY created_at DESC, passkey_id DESC`,
    [tenantId || null, appId || null, tenantRoleId || null, userRole, userId, status]
  );

  return rows.map(serializePasskey);
}

async function listCredentialRowsForUser({ tenantId, appId, tenantRoleId, userRole = "tenant_user", userId, rpID = null }) {
  const [rows] = await pool.execute(
    `SELECT *
     FROM UserPasskeys
     WHERE (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = ?
       AND user_id = ?
       AND status = 'active'
       AND (? IS NULL OR rp_id = ?)
     ORDER BY created_at ASC, passkey_id ASC`,
    [tenantId || null, appId || null, tenantRoleId || null, userRole, userId, rpID, rpID]
  );

  return rows;
}

function makeCredentialDescriptors(passkeys) {
  return passkeys.map((passkey) => ({
    id: passkey.credential_id,
    transports: parseTransports(passkey.transports_json),
  }));
}

function getCredentialPublicKeyBuffer(row) {
  try {
    return Buffer.from(String(row.credential_public_key || ""), "base64url");
  } catch (error) {
    throw createPasskeyError("Stored passkey credential is invalid.", 500, "PASSKEY_CREDENTIAL_INVALID");
  }
}

function makeDefaultPasskeyName(response, fallback = "Passkey") {
  const transports = response?.response?.transports;
  if (Array.isArray(transports) && transports.length) {
    const firstTransport = String(transports[0] || "").trim();
    if (firstTransport) {
      return `${fallback} (${firstTransport})`;
    }
  }

  return fallback;
}

async function createPasskeyRegistrationOptions({
  req,
  application,
  tenantId,
  appId,
  tenantRoleId,
  tenantRoleCode = null,
  user,
  platform = "web",
  testDataMarker = null,
}) {
  const context = await resolvePasskeyRpContext({ req, appId, application });
  const existingPasskeys = await listCredentialRowsForUser({
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
    rpID: context.rpID,
  });

  const options = await generateRegistrationOptions({
    rpName: context.rpName,
    rpID: context.rpID,
    userID: Buffer.from(String(user.publicUserId || user.public_user_id || user.id)),
    userName: user.email,
    userDisplayName: user.name || user.email,
    timeout: PASSKEY_TIMEOUT_MS,
    attestationType: "none",
    excludeCredentials: makeCredentialDescriptors(existingPasskeys),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
  });

  await createChallenge({
    challenge: options.challenge,
    purpose: "passkey_register",
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
    email: user.email,
    platform,
    rpID: context.rpID,
    origin: context.origin,
    req,
    meta: { tenantRoleCode },
    testDataMarker,
  });

  return {
    options,
    rpId: context.rpID,
    origin: context.origin,
  };
}

async function verifyPasskeyRegistration({
  req,
  application,
  tenantId,
  appId,
  tenantRoleId,
  tenantRoleCode = null,
  user,
  response,
  name = null,
  testDataMarker = null,
}) {
  const clientData = readResponseChallenge(response);
  const challengeRecord = await findActiveChallenge({
    challenge: clientData.challenge,
    purpose: "passkey_register",
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
  });

  if (!challengeRecord) {
    throw createPasskeyError("Passkey registration challenge is invalid or expired.", 401, "PASSKEY_CHALLENGE_INVALID");
  }

  const sources = await getApplicationPasskeySources(appId);
  assertOriginAllowed(clientData.origin, sources.registry);

  let verification = null;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: clientData.challenge,
      expectedOrigin: clientData.origin.origin,
      expectedRPID: challengeRecord.rp_id,
      requireUserVerification: true,
    });
  } catch (error) {
    throw createPasskeyError("Passkey registration could not be verified.", 401, "PASSKEY_REGISTRATION_FAILED");
  }

  if (!verification.verified || !verification.registrationInfo?.credential) {
    throw createPasskeyError("Passkey registration could not be verified.", 401, "PASSKEY_REGISTRATION_FAILED");
  }

  const { credential, credentialDeviceType, credentialBackedUp, aaguid } = verification.registrationInfo;
  const transports = credential.transports || response?.response?.transports || [];
  const publicPasskeyId = generatePublicPasskeyId();
  const passkeyName = String(name || "").trim().slice(0, 120) || makeDefaultPasskeyName(response);
  const publicKey = Buffer.from(credential.publicKey).toString("base64url");
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();
    await markChallengeUsed(conn, challengeRecord.passkey_challenge_id);

    const [result] = await conn.execute(
      `INSERT INTO UserPasskeys
        (public_passkey_id, tenant_id, app_id, tenant_role_id, user_role, user_id, credential_id,
         credential_public_key, counter, rp_id, origin, transports_json, device_type, backed_up,
         aaguid, name, status, created_via_test_credentials, test_data_expires_at)
       VALUES (?, ?, ?, ?, 'tenant_user', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        publicPasskeyId,
        tenantId || null,
        appId || null,
        tenantRoleId || null,
        user.id,
        credential.id,
        publicKey,
        Number(credential.counter || 0),
        challengeRecord.rp_id,
        clientData.origin.origin,
        JSON.stringify(transports),
        credentialDeviceType || null,
        credentialBackedUp ? 1 : 0,
        aaguid || null,
        passkeyName,
        testDataMarker?.createdViaTestCredentials ? 1 : 0,
        testDataMarker?.createdViaTestCredentials ? testDataMarker.testDataExpiresAt : null,
      ]
    );

    await conn.execute(
      `INSERT INTO UserIdentities
        (tenant_id, user_role, user_id, provider, identifier, provider_subject, provider_email,
         provider_email_verified, provider_metadata_json, is_verified, linked_at)
       VALUES (?, 'tenant_user', ?, 'passkey', ?, ?, ?, 1, ?, 1, NOW())
       ON DUPLICATE KEY UPDATE
         tenant_id = VALUES(tenant_id),
         user_id = VALUES(user_id),
         provider_email = VALUES(provider_email),
         provider_email_verified = VALUES(provider_email_verified),
         provider_metadata_json = VALUES(provider_metadata_json),
         is_verified = 1,
         linked_at = COALESCE(linked_at, NOW())`,
      [
        tenantId || null,
        user.id,
        credential.id,
        credential.id,
        user.email,
        JSON.stringify({
          publicPasskeyId,
          rpId: challengeRecord.rp_id,
          origin: clientData.origin.origin,
          tenantRoleCode,
        }),
      ]
    );

    await conn.commit();

    const [rows] = await pool.execute(
      `SELECT *
       FROM UserPasskeys
       WHERE passkey_id = ?
       LIMIT 1`,
      [result.insertId]
    );

    return serializePasskey(rows[0]);
  } catch (error) {
    await conn.rollback();
    if (error?.code === "ER_DUP_ENTRY") {
      throw createPasskeyError("This passkey is already registered.", 409, "PASSKEY_ALREADY_REGISTERED");
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function createPasskeyAuthenticationOptions({
  req,
  application,
  tenantId,
  appId,
  tenantRoleId,
  tenantRoleCode = null,
  user,
  platform = "web",
  testDataMarker = null,
}) {
  const context = await resolvePasskeyRpContext({ req, appId, application });
  const passkeys = await listCredentialRowsForUser({
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
    rpID: context.rpID,
  });

  if (!passkeys.length) {
    throw createPasskeyError("No active passkey is registered for this account on this origin.", 404, "PASSKEY_NOT_FOUND");
  }

  const options = await generateAuthenticationOptions({
    rpID: context.rpID,
    timeout: PASSKEY_TIMEOUT_MS,
    userVerification: "required",
    allowCredentials: makeCredentialDescriptors(passkeys),
  });

  await createChallenge({
    challenge: options.challenge,
    purpose: "passkey_login",
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
    email: user.email,
    platform,
    rpID: context.rpID,
    origin: context.origin,
    req,
    meta: { tenantRoleCode },
    testDataMarker,
  });

  return {
    options,
    rpId: context.rpID,
    origin: context.origin,
  };
}

async function verifyPasskeyAuthentication({
  req,
  appId,
  tenantId,
  tenantRoleId,
  user,
  response,
}) {
  const clientData = readResponseChallenge(response);
  const challengeRecord = await findActiveChallenge({
    challenge: clientData.challenge,
    purpose: "passkey_login",
    tenantId,
    appId,
    tenantRoleId,
    userRole: "tenant_user",
    userId: user.id,
  });

  if (!challengeRecord) {
    throw createPasskeyError("Passkey login challenge is invalid or expired.", 401, "PASSKEY_CHALLENGE_INVALID");
  }

  const sources = await getApplicationPasskeySources(appId);
  assertOriginAllowed(clientData.origin, sources.registry);

  const [passkeyRows] = await pool.execute(
    `SELECT *
     FROM UserPasskeys
     WHERE credential_id = ?
       AND (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = 'tenant_user'
       AND user_id = ?
       AND status = 'active'
     LIMIT 1`,
    [response?.id || response?.rawId || null, tenantId || null, appId || null, tenantRoleId || null, user.id]
  );
  const passkey = passkeyRows[0] || null;

  if (!passkey) {
    throw createPasskeyError("Passkey credential is not registered for this account.", 401, "PASSKEY_CREDENTIAL_NOT_FOUND");
  }

  let verification = null;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: clientData.challenge,
      expectedOrigin: clientData.origin.origin,
      expectedRPID: challengeRecord.rp_id,
      credential: {
        id: passkey.credential_id,
        publicKey: getCredentialPublicKeyBuffer(passkey),
        counter: Number(passkey.counter || 0),
        transports: parseTransports(passkey.transports_json),
      },
      requireUserVerification: true,
    });
  } catch (error) {
    throw createPasskeyError("Passkey login could not be verified.", 401, "PASSKEY_AUTHENTICATION_FAILED");
  }

  if (!verification.verified) {
    throw createPasskeyError("Passkey login could not be verified.", 401, "PASSKEY_AUTHENTICATION_FAILED");
  }

  const newCounter = Number(verification.authenticationInfo?.newCounter || passkey.counter || 0);
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();
    await markChallengeUsed(conn, challengeRecord.passkey_challenge_id);
    await conn.execute(
      `UPDATE UserPasskeys
       SET counter = ?, last_used_at = NOW(), updated_at = CURRENT_TIMESTAMP
       WHERE passkey_id = ?`,
      [newCounter, passkey.passkey_id]
    );
    await conn.execute(
      `UPDATE UserIdentities
       SET last_login_at = NOW()
       WHERE user_role = 'tenant_user'
         AND user_id = ?
         AND provider = 'passkey'
         AND identifier = ?`,
      [user.id, passkey.credential_id]
    );
    await conn.commit();

    return serializePasskey({
      ...passkey,
      counter: newCounter,
      last_used_at: new Date(),
    });
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function renamePasskey({ tenantId, appId, tenantRoleId, userId, publicPasskeyId, name }) {
  const normalizedPublicPasskeyId = normalizePublicPasskeyId(publicPasskeyId);
  const normalizedName = String(name || "").trim().slice(0, 120);

  if (!normalizedPublicPasskeyId) {
    throw createPasskeyError("Valid passkey ID is required.", 400, "PASSKEY_ID_INVALID");
  }

  if (!normalizedName) {
    throw createPasskeyError("Passkey name is required.", 400, "PASSKEY_NAME_REQUIRED");
  }

  await pool.execute(
    `UPDATE UserPasskeys
     SET name = ?, updated_at = CURRENT_TIMESTAMP
     WHERE public_passkey_id = ?
       AND (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = 'tenant_user'
       AND user_id = ?
       AND status = 'active'`,
    [normalizedName, normalizedPublicPasskeyId, tenantId || null, appId || null, tenantRoleId || null, userId]
  );

  const [rows] = await pool.execute(
    `SELECT *
     FROM UserPasskeys
     WHERE public_passkey_id = ?
       AND user_role = 'tenant_user'
       AND user_id = ?
     LIMIT 1`,
    [normalizedPublicPasskeyId, userId]
  );

  if (!rows[0] || rows[0].status !== "active") {
    throw createPasskeyError("Passkey not found.", 404, "PASSKEY_NOT_FOUND");
  }

  return serializePasskey(rows[0]);
}

async function revokePasskey({ tenantId, appId, tenantRoleId, userId, publicPasskeyId }) {
  const normalizedPublicPasskeyId = normalizePublicPasskeyId(publicPasskeyId);

  if (!normalizedPublicPasskeyId) {
    throw createPasskeyError("Valid passkey ID is required.", 400, "PASSKEY_ID_INVALID");
  }

  const [rows] = await pool.execute(
    `SELECT *
     FROM UserPasskeys
     WHERE public_passkey_id = ?
       AND (tenant_id <=> ?)
       AND (app_id <=> ?)
       AND (tenant_role_id <=> ?)
       AND user_role = 'tenant_user'
       AND user_id = ?
     LIMIT 1`,
    [normalizedPublicPasskeyId, tenantId || null, appId || null, tenantRoleId || null, userId]
  );
  const passkey = rows[0] || null;

  if (!passkey || passkey.status !== "active") {
    throw createPasskeyError("Passkey not found.", 404, "PASSKEY_NOT_FOUND");
  }

  await pool.execute(
    `UPDATE UserPasskeys
     SET status = 'revoked', revoked_at = NOW(), updated_at = CURRENT_TIMESTAMP
     WHERE passkey_id = ?`,
    [passkey.passkey_id]
  );

  await pool.execute(
    `DELETE FROM UserIdentities
     WHERE user_role = 'tenant_user'
       AND user_id = ?
       AND provider = 'passkey'
       AND identifier = ?`,
    [userId, passkey.credential_id]
  );

  return serializePasskey({
    ...passkey,
    status: "revoked",
    revoked_at: new Date(),
  });
}

module.exports = {
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  listPasskeysForUser,
  renamePasskey,
  revokePasskey,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
};
