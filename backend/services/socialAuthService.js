const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const { decryptSecret } = require("../utils/credentialCrypto");
const { generatePublicTenantUserId } = require("../utils/publicIds");

const SUPPORTED_SOCIAL_PROVIDERS = new Set(["google", "facebook", "apple"]);
const DEFAULT_STATE_TTL_SECONDS = Number(process.env.SOCIAL_OAUTH_STATE_TTL_SECONDS || 600);
const DEFAULT_FETCH_TIMEOUT_MS = Number(process.env.SOCIAL_OAUTH_FETCH_TIMEOUT_MS || 10000);
const DEFAULT_FACEBOOK_GRAPH_VERSION = process.env.FACEBOOK_GRAPH_API_VERSION || "v25.0";

const DEFAULT_SCOPES = {
  google: ["openid", "email", "profile"],
  facebook: ["email", "public_profile"],
  apple: ["name", "email"],
};

const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const GOOGLE_CERTS_ENDPOINT = "https://www.googleapis.com/oauth2/v3/certs";
const APPLE_AUTHORIZATION_ENDPOINT = "https://appleid.apple.com/auth/authorize";
const APPLE_TOKEN_ENDPOINT = "https://appleid.apple.com/auth/token";
const APPLE_KEYS_ENDPOINT = "https://appleid.apple.com/auth/keys";

function normalizeEnvValue(value) {
  return String(value || "").trim().replace(/^['"]|['"]$/g, "").trim();
}

function firstEnv(keys) {
  for (const key of keys) {
    const value = normalizeEnvValue(process.env[key]);
    if (value) {
      return value;
    }
  }

  return "";
}

function normalizeProvider(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return SUPPORTED_SOCIAL_PROVIDERS.has(normalized) ? normalized : null;
}

function parseJsonSafely(value) {
  if (!value) {
    return null;
  }

  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function parseScopes(value, provider) {
  const parsed = parseJsonSafely(value);
  if (Array.isArray(parsed)) {
    const scopes = parsed.map((scope) => String(scope || "").trim()).filter(Boolean);
    return scopes.length ? scopes : DEFAULT_SCOPES[provider];
  }

  if (typeof value === "string" && value.trim()) {
    const scopes = value.split(/[,\s]+/).map((scope) => scope.trim()).filter(Boolean);
    return scopes.length ? scopes : DEFAULT_SCOPES[provider];
  }

  return DEFAULT_SCOPES[provider];
}

function providerDisplayName(provider) {
  if (provider === "google") {
    return "Google";
  }

  if (provider === "apple") {
    return "Apple";
  }

  return "Meta/Facebook";
}

function providerLoginName(provider) {
  return `${providerDisplayName(provider)} sign-in`;
}

function normalizeRedirectUriCandidate(value) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(String(value).trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash) {
      return null;
    }
    return parsed.toString();
  } catch (error) {
    return null;
  }
}

async function isRedirectUriAllowed({ appId, redirectUri }) {
  const normalizedRedirectUri = normalizeRedirectUriCandidate(redirectUri);
  if (!appId || !normalizedRedirectUri) {
    return false;
  }

  const [rows] = await pool.execute(
    `SELECT redirect_uri_id
     FROM ApplicationRedirectUris
     WHERE app_id = ?
       AND redirect_uri = ?
       AND status = 'active'
     LIMIT 1`,
    [appId, normalizedRedirectUri]
  );

  return rows.length > 0;
}

function getStateSecret() {
  return (
    normalizeEnvValue(process.env.SOCIAL_OAUTH_STATE_SECRET) ||
    normalizeEnvValue(process.env.OAUTH_STATE_SECRET) ||
    normalizeEnvValue(process.env.JWT_SECRET) ||
    "nexera-social-oauth-state"
  );
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signStatePayload(encodedPayload) {
  return crypto.createHmac("sha256", getStateSecret()).update(encodedPayload).digest("base64url");
}

function createSocialStateToken(payload, { ttlSeconds = DEFAULT_STATE_TTL_SECONDS } = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const statePayload = {
    ...payload,
    nonce: payload.nonce || crypto.randomBytes(16).toString("base64url"),
    csrf: crypto.randomBytes(16).toString("base64url"),
    iat: nowSeconds,
    exp: nowSeconds + Math.max(60, Number(ttlSeconds) || DEFAULT_STATE_TTL_SECONDS),
  };
  const encodedPayload = base64UrlJson(statePayload);
  const signature = signStatePayload(encodedPayload);

  return {
    token: `${encodedPayload}.${signature}`,
    payload: statePayload,
  };
}

function timingSafeEqualString(left, right) {
  const leftBuffer = Buffer.from(String(left || ""), "utf8");
  const rightBuffer = Buffer.from(String(right || ""), "utf8");
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function verifySocialStateToken(token, { provider = null } = {}) {
  const [encodedPayload, signature] = String(token || "").split(".");
  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = signStatePayload(encodedPayload);
  if (!timingSafeEqualString(signature, expectedSignature)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object") {
      return null;
    }

    if (provider && payload.provider !== provider) {
      return null;
    }

    if (Number(payload.exp || 0) <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    return payload;
  } catch (error) {
    return null;
  }
}

async function getApplicationSocialProviderConfig({ provider, appId }) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider || !appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT application_social_provider_id, tenant_id, app_id, provider, client_id, client_secret_encrypted,
            apple_team_id, apple_key_id, apple_private_key_encrypted, scopes_json, status
     FROM ApplicationSocialProviders
     WHERE app_id = ?
       AND provider = ?
       AND status = 'active'
     LIMIT 1`,
    [appId, normalizedProvider]
  );

  const row = rows[0] || null;
  if (!row) {
    return null;
  }

  const clientSecret = decryptSecret(row.client_secret_encrypted);
  const applePrivateKey = decryptSecret(row.apple_private_key_encrypted);
  if (normalizedProvider === "apple") {
    if (!row.client_id || !row.apple_team_id || !row.apple_key_id || !applePrivateKey) {
      return null;
    }

    return {
      clientId: String(row.client_id).trim(),
      teamId: String(row.apple_team_id).trim(),
      keyId: String(row.apple_key_id).trim(),
      privateKey: applePrivateKey,
      scopes: DEFAULT_SCOPES[normalizedProvider],
      source: "application",
      applicationSocialProviderId: row.application_social_provider_id,
    };
  }

  if (!row.client_id || !clientSecret) {
    return null;
  }

  return {
    clientId: String(row.client_id).trim(),
    clientSecret,
    scopes: DEFAULT_SCOPES[normalizedProvider],
    source: "application",
    applicationSocialProviderId: row.application_social_provider_id,
  };
}

async function resolveSocialProviderConfig({ provider, appId }) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider) {
    return null;
  }

  const applicationConfig = await getApplicationSocialProviderConfig({
    provider: normalizedProvider,
    appId,
  });
  if (applicationConfig) {
    return applicationConfig;
  }

  return null;
}

function buildSocialAuthorizationUrl({ provider, config, state, nonce, callbackUrl }) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider || !config?.clientId || !state || !callbackUrl) {
    return null;
  }

  if (normalizedProvider === "google") {
    const target = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
    target.searchParams.set("client_id", config.clientId);
    target.searchParams.set("redirect_uri", callbackUrl);
    target.searchParams.set("response_type", "code");
    target.searchParams.set("scope", DEFAULT_SCOPES.google.join(" "));
    target.searchParams.set("state", state);
    target.searchParams.set("nonce", nonce);
    target.searchParams.set("access_type", "online");
    target.searchParams.set("include_granted_scopes", "true");
    target.searchParams.set("prompt", "select_account");
    return target.toString();
  }

  if (normalizedProvider === "apple") {
    const target = new URL(APPLE_AUTHORIZATION_ENDPOINT);
    target.searchParams.set("client_id", config.clientId);
    target.searchParams.set("redirect_uri", callbackUrl);
    target.searchParams.set("response_type", "code");
    target.searchParams.set("response_mode", "query");
    target.searchParams.set("scope", DEFAULT_SCOPES.apple.join(" "));
    target.searchParams.set("state", state);
    target.searchParams.set("nonce", nonce);
    return target.toString();
  }

  const target = new URL(`https://www.facebook.com/${DEFAULT_FACEBOOK_GRAPH_VERSION}/dialog/oauth`);
  target.searchParams.set("client_id", config.clientId);
  target.searchParams.set("redirect_uri", callbackUrl);
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", DEFAULT_SCOPES.facebook.join(","));
  target.searchParams.set("state", state);
  return target.toString();
}

async function fetchJson(url, options = {}) {
  if (typeof fetch !== "function") {
    const error = new Error("The runtime Fetch API is required for social OAuth.");
    error.statusCode = 500;
    throw error;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    const parsed = text ? parseJsonSafely(text) : {};

    if (!response.ok) {
      const error = new Error(parsed?.error_description || parsed?.error?.message || parsed?.error || "Social provider request failed.");
      error.statusCode = response.status;
      error.providerResponse = parsed;
      throw error;
    }

    return parsed || {};
  } finally {
    clearTimeout(timeout);
  }
}

let googleCertCache = {
  expiresAt: 0,
  keys: [],
};

let appleJwksCache = {
  expiresAt: 0,
  keys: [],
};

function parseMaxAge(cacheControl) {
  const match = String(cacheControl || "").match(/max-age=(\d+)/i);
  return match ? Number(match[1]) : 3600;
}

async function getGoogleJwks() {
  if (googleCertCache.keys.length && googleCertCache.expiresAt > Date.now()) {
    return googleCertCache.keys;
  }

  const response = await fetch(GOOGLE_CERTS_ENDPOINT, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  const parsed = await response.json();
  if (!response.ok) {
    throw new Error("Unable to fetch Google signing certificates.");
  }

  googleCertCache = {
    keys: parsed.keys || [],
    expiresAt: Date.now() + parseMaxAge(response.headers.get("cache-control")) * 1000,
  };

  return googleCertCache.keys;
}

async function getAppleJwks() {
  if (appleJwksCache.keys.length && appleJwksCache.expiresAt > Date.now()) {
    return appleJwksCache.keys;
  }

  const response = await fetch(APPLE_KEYS_ENDPOINT, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  const parsed = await response.json();
  if (!response.ok) {
    throw new Error("Unable to fetch Apple signing keys.");
  }

  appleJwksCache = {
    keys: parsed.keys || [],
    expiresAt: Date.now() + parseMaxAge(response.headers.get("cache-control")) * 1000,
  };

  return appleJwksCache.keys;
}

function jwkToPem(jwk) {
  const keyObject = crypto.createPublicKey({
    key: jwk,
    format: "jwk",
  });

  return keyObject.export({
    format: "pem",
    type: "spki",
  });
}

function normalizeApplePrivateKey(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }

  return raw.replace(/\\n/g, "\n");
}

function buildAppleClientSecret(config = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const privateKey = normalizeApplePrivateKey(config.privateKey);

  return jwt.sign(
    {
      iss: config.teamId,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
      aud: "https://appleid.apple.com",
      sub: config.clientId,
    },
    privateKey,
    {
      algorithm: "ES256",
      keyid: config.keyId,
    }
  );
}

async function verifyGoogleIdToken({ idToken, clientId, nonce, strictIdToken }) {
  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded?.header?.kid;
  if (!kid) {
    throw new Error("Google ID token is missing a key ID.");
  }

  const keys = await getGoogleJwks();
  const key = keys.find((entry) => entry.kid === kid);
  if (!key) {
    throw new Error("Google signing key was not found.");
  }
  const certificate = key.x5c?.[0];
  const pem = certificate
    ? `-----BEGIN CERTIFICATE-----\n${certificate.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`
    : jwkToPem(key);
  const payload = jwt.verify(idToken, pem, {
    algorithms: ["RS256"],
    audience: clientId,
    issuer: ["https://accounts.google.com", "accounts.google.com"],
  });

  if (nonce && payload.nonce !== nonce) {
    throw new Error("Google ID token nonce mismatch.");
  }
  if (strictIdToken && (!nonce || !Number.isFinite(payload.exp) ||
      (Array.isArray(payload.aud) || payload.azp !== undefined) && payload.azp !== clientId)) {
    throw new Error("Google ID token claims are invalid.");
  }

  return payload;
}

async function verifyAppleIdToken({ idToken, clientId, nonce, strictIdToken }) {
  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded?.header?.kid;
  if (!kid) {
    throw new Error("Apple ID token is missing a key ID.");
  }

  const keys = await getAppleJwks();
  const key = keys.find((entry) => entry.kid === kid);
  if (!key) {
    throw new Error("Apple signing key was not found.");
  }

  const payload = jwt.verify(idToken, jwkToPem(key), {
    algorithms: ["RS256"],
    audience: clientId,
    issuer: "https://appleid.apple.com",
  });

  if (strictIdToken && (!nonce || !Number.isFinite(payload.exp) || payload.nonce !== nonce)) {
    throw new Error("Apple ID token claims are invalid.");
  }
  if (nonce && payload.nonce && payload.nonce !== nonce) {
    throw new Error("Apple ID token nonce mismatch.");
  }

  return payload;
}

function normalizeProviderEmail(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized && normalized.includes("@") ? normalized : null;
}

async function exchangeGoogleAuthorizationCode({ code, config, callbackUrl, nonce, codeVerifier, strictIdToken }) {
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: callbackUrl,
  });

  if (codeVerifier) body.set("code_verifier", codeVerifier);
  const tokenResponse = await fetchJson(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    ...(strictIdToken ? { redirect: "error" } : {}),
    body,
  });
  const idToken = tokenResponse.id_token;
  if (!idToken) {
    throw new Error("Google did not return an ID token.");
  }

  const claims = await verifyGoogleIdToken({
    idToken,
    clientId: config.clientId,
    nonce,
    strictIdToken,
  });
  let userinfo = null;
  if (tokenResponse.access_token && !strictIdToken) {
    try {
      userinfo = await fetchJson(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
      });
    } catch (error) {
      userinfo = null;
    }
  }

  return {
    provider: "google",
    providerSubject: String(claims.sub || ""),
    email: normalizeProviderEmail(claims.email || userinfo?.email),
    providerEmail: normalizeProviderEmail(claims.email || userinfo?.email),
    providerEmailVerified: claims.email_verified === true || claims.email_verified === "true",
    name: claims.name || userinfo?.name || null,
    picture: claims.picture || userinfo?.picture || null,
    metadata: {
      issuer: claims.iss || null,
      hostedDomain: claims.hd || null,
      name: claims.name || userinfo?.name || null,
      picture: claims.picture || userinfo?.picture || null,
      locale: claims.locale || userinfo?.locale || null,
    },
  };
}

async function exchangeFacebookAuthorizationCode({ code, config, callbackUrl }) {
  const tokenUrl = new URL(`https://graph.facebook.com/${DEFAULT_FACEBOOK_GRAPH_VERSION}/oauth/access_token`);
  tokenUrl.searchParams.set("client_id", config.clientId);
  tokenUrl.searchParams.set("client_secret", config.clientSecret);
  tokenUrl.searchParams.set("redirect_uri", callbackUrl);
  tokenUrl.searchParams.set("code", code);

  const tokenResponse = await fetchJson(tokenUrl.toString());
  const accessToken = tokenResponse.access_token;
  if (!accessToken) {
    throw new Error("Facebook did not return an access token.");
  }

  const debugUrl = new URL(`https://graph.facebook.com/${DEFAULT_FACEBOOK_GRAPH_VERSION}/debug_token`);
  debugUrl.searchParams.set("input_token", accessToken);
  debugUrl.searchParams.set("access_token", `${config.clientId}|${config.clientSecret}`);
  const debugResponse = await fetchJson(debugUrl.toString());
  const debugData = debugResponse.data || {};
  if (!debugData.is_valid || String(debugData.app_id || "") !== String(config.clientId)) {
    throw new Error("Facebook access token validation failed.");
  }

  const profileUrl = new URL(`https://graph.facebook.com/${DEFAULT_FACEBOOK_GRAPH_VERSION}/me`);
  profileUrl.searchParams.set("fields", "id,name,email,picture");
  profileUrl.searchParams.set("access_token", accessToken);
  const profile = await fetchJson(profileUrl.toString());

  if (debugData.user_id && profile.id && String(debugData.user_id) !== String(profile.id)) {
    throw new Error("Facebook token user mismatch.");
  }

  return {
    provider: "facebook",
    providerSubject: String(profile.id || debugData.user_id || ""),
    email: normalizeProviderEmail(profile.email),
    providerEmail: normalizeProviderEmail(profile.email),
    providerEmailVerified: false,
    name: profile.name || null,
    picture: profile.picture?.data?.url || null,
    metadata: {
      appId: debugData.app_id || null,
      name: profile.name || null,
      picture: profile.picture?.data?.url || null,
    },
  };
}

async function exchangeAppleAuthorizationCode({ code, config, callbackUrl, nonce, strictIdToken }) {
  const clientSecret = buildAppleClientSecret(config);
  const tokenResponse = await fetchJson(APPLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    ...(strictIdToken ? { redirect: "error" } : {}),
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: callbackUrl,
    }),
  });
  const idToken = tokenResponse.id_token;
  if (!idToken) {
    throw new Error("Apple did not return an ID token.");
  }

  const claims = await verifyAppleIdToken({
    idToken,
    clientId: config.clientId,
    nonce,
    strictIdToken,
  });
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";

  return {
    provider: "apple",
    providerSubject: String(claims.sub || ""),
    email: normalizeProviderEmail(claims.email),
    providerEmail: normalizeProviderEmail(claims.email),
    providerEmailVerified: emailVerified,
    name: null,
    picture: null,
    metadata: {
      issuer: claims.iss || null,
      emailPrivateRelay: claims.is_private_email === true || claims.is_private_email === "true",
      realUserStatus: claims.real_user_status || null,
    },
  };
}

async function exchangeSocialAuthorizationCode({
  provider, code, config, nonce, redirectUri = null, codeVerifier, strictIdToken = false,
}) {
  const normalizedProvider = normalizeProvider(provider);
  const callbackUrl = normalizeRedirectUriCandidate(redirectUri);

  if (!callbackUrl) {
    throw socialError(400, "redirect_uri_required", "A valid client-domain social provider callback URI is required.");
  }

  if (normalizedProvider === "google") {
    return exchangeGoogleAuthorizationCode({ code, config, callbackUrl, nonce, codeVerifier, strictIdToken });
  }

  if (normalizedProvider === "apple") {
    return exchangeAppleAuthorizationCode({ code, config, callbackUrl, nonce, strictIdToken });
  }

  return exchangeFacebookAuthorizationCode({ code, config, callbackUrl });
}

function shouldAutoLinkExistingEmail(provider, identity) {
  if (provider === "google" || provider === "apple") {
    return false;
  }

  return ["true", "1", "yes", "on"].includes(
    String(process.env.FACEBOOK_AUTO_LINK_EMAIL || process.env.SOCIAL_FACEBOOK_AUTO_LINK_EMAIL || "").trim().toLowerCase()
  );
}

function shouldMarkTenantEmailVerified(provider, identity) {
  return Boolean(identity.providerEmailVerified) || (provider === "facebook" && Boolean(identity.email));
}

function createProviderMetadata(identity, configSource) {
  return JSON.stringify({
    ...(identity.metadata || {}),
    provider: identity.provider,
    configSource: configSource || null,
    linkedAt: new Date().toISOString(),
  });
}

async function findTenantUserBySocialIdentity({ provider, providerSubject }) {
  const [rows] = await pool.execute(
    `SELECT
       ui.identity_id,
       ui.provider,
       ui.provider_subject,
       ui.provider_email,
       ui.provider_email_verified,
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       u.name,
       u.email,
       u.account_status,
       u.email_verified,
       u.failed_login_attempts,
       u.last_failed_login_at,
       u.locked_until,
       r.public_role_id,
       r.role_code,
       r.role_name,
       r.status AS role_status,
       a.status AS app_status,
       a.setup_status AS app_setup_status,
       a.service_status AS app_service_status,
       a.service_stop_reason AS app_service_stop_reason
     FROM UserIdentities ui
     INNER JOIN TenantUsers u
       ON u.tenant_user_id = ui.user_id
      AND ui.user_role = 'tenant_user'
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     LEFT JOIN Applications a ON a.app_id = u.app_id
     WHERE ui.provider = ?
       AND ui.provider_subject = ?
     LIMIT 1`,
    [provider, providerSubject]
  );

  return rows[0] || null;
}

async function findTenantUserByEmailForSocial({ tenantId, appId, tenantRoleId, email }) {
  const [rows] = await pool.execute(
    `SELECT
       u.tenant_user_id,
       u.public_user_id,
       u.tenant_id,
       u.app_id,
       u.tenant_role_id,
       u.name,
       u.email,
       u.password_hash,
       u.account_status,
       u.email_verified,
       u.failed_login_attempts,
       u.last_failed_login_at,
       u.locked_until,
       r.public_role_id,
       r.role_code,
       r.role_name,
       r.status AS role_status,
       a.status AS app_status,
       a.setup_status AS app_setup_status,
       a.service_status AS app_service_status,
       a.service_stop_reason AS app_service_stop_reason
     FROM TenantUsers u
     INNER JOIN TenantRoles r ON r.tenant_role_id = u.tenant_role_id
     LEFT JOIN Applications a ON a.app_id = u.app_id
     WHERE u.tenant_id = ?
       AND u.app_id = ?
       AND u.tenant_role_id = ?
       AND u.email = ?
     LIMIT 1`,
    [tenantId, appId, tenantRoleId, email]
  );

  return rows[0] || null;
}

async function findSocialIdentityForTenantUser({ userId, provider }) {
  const [rows] = await pool.execute(
    `SELECT
       identity_id,
       tenant_id,
       user_role,
       user_id,
       provider,
       identifier,
       provider_subject,
       provider_email,
       provider_email_verified,
       provider_metadata_json,
       is_verified,
       linked_at,
       last_login_at
     FROM UserIdentities
     WHERE user_role = 'tenant_user'
       AND user_id = ?
       AND provider = ?
     LIMIT 1`,
    [userId, provider]
  );

  return rows[0] || null;
}

async function insertSocialIdentity(connection, { tenantId, userId, provider, identity, configSource }) {
  await connection.execute(
    `INSERT INTO UserIdentities
      (tenant_id, user_role, user_id, provider, identifier, provider_subject, provider_email,
       provider_email_verified, provider_metadata_json, is_verified, linked_at, last_login_at)
     VALUES (?, 'tenant_user', ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      tenantId,
      userId,
      provider,
      identity.providerSubject,
      identity.providerSubject,
      null,
      0,
      createProviderMetadata(identity, configSource),
      shouldMarkTenantEmailVerified(provider, identity) ? 1 : 0,
    ]
  );
}

async function touchSocialIdentity({ identityId, identity, configSource }) {
  await pool.execute(
    `UPDATE UserIdentities
     SET provider_email = ?,
         provider_email_verified = ?,
         provider_metadata_json = ?,
         is_verified = ?,
         last_login_at = NOW()
     WHERE identity_id = ?`,
    [
      null,
      0,
      createProviderMetadata(identity, configSource),
      shouldMarkTenantEmailVerified(identity.provider, identity) ? 1 : 0,
      identityId,
    ]
  );
}

function socialError(status, code, message) {
  return {
    status,
    body: {
      error: message,
      reason_code: code,
    },
  };
}

async function createSocialTenantUser({ tenantId, appId, role, identity, provider, configSource }) {
  if (!identity.email) {
    return {
      error: socialError(409, "provider_email_required", `${providerDisplayName(provider)} did not return an email address.`),
    };
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    let publicUserId = null;
    let userResult = null;
    for (let attempt = 0; attempt < 5 && !userResult; attempt += 1) {
      publicUserId = generatePublicTenantUserId();
      try {
        [userResult] = await conn.execute(
          `INSERT INTO TenantUsers
            (public_user_id, tenant_id, app_id, tenant_role_id, name, email, password_hash, account_status, email_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
          [
            publicUserId,
            tenantId,
            appId,
            role.tenant_role_id,
            identity.name || identity.email,
            identity.email,
            null,
            shouldMarkTenantEmailVerified(provider, identity) ? 1 : 0,
          ]
        );
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY" || !String(error?.message || "").includes("uniq_tenant_user_public_id")) {
          throw error;
        }
      }
    }

    if (!userResult) {
      throw new Error("Unable to generate a unique tenant user subject.");
    }

    await insertSocialIdentity(conn, {
      tenantId,
      userId: userResult.insertId,
      provider,
      identity,
      configSource,
    });

    await conn.commit();

    return {
      tenantUser: {
        tenant_user_id: userResult.insertId,
        public_user_id: publicUserId,
        tenant_id: tenantId,
        app_id: appId,
        tenant_role_id: role.tenant_role_id,
        public_role_id: role.public_role_id,
        name: identity.name || identity.email,
        email: identity.email,
        account_status: "active",
        email_verified: shouldMarkTenantEmailVerified(provider, identity) ? 1 : 0,
        role_code: role.role_code,
        role_name: role.role_name,
        role_status: role.status,
        app_status: "active",
        app_setup_status: "active",
        app_service_status: "active",
      },
      created: true,
      linked: true,
    };
  } catch (error) {
    await conn.rollback();

    if (error?.code === "ER_DUP_ENTRY") {
      return {
        error: socialError(
          409,
          "social_identity_conflict",
          "An account already exists with this email."
        ),
      };
    }

    throw error;
  } finally {
    conn.release();
  }
}

async function linkSocialIdentityToTenantUser({ tenantUser, identity, provider, configSource }) {
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    await insertSocialIdentity(conn, {
      tenantId: tenantUser.tenant_id,
      userId: tenantUser.tenant_user_id,
      provider,
      identity,
      configSource,
    });

    if (shouldMarkTenantEmailVerified(provider, identity)) {
      await conn.execute(
        `UPDATE TenantUsers
         SET email_verified = 1
         WHERE tenant_user_id = ?`,
        [tenantUser.tenant_user_id]
      );
      tenantUser.email_verified = 1;
    }

    await conn.commit();

    return {
      tenantUser,
      linked: true,
      created: false,
    };
  } catch (error) {
    await conn.rollback();

    if (error?.code === "ER_DUP_ENTRY") {
      return {
        error: socialError(
          409,
          "social_identity_conflict",
          "This social account is already linked to another account."
        ),
      };
    }

    throw error;
  } finally {
    conn.release();
  }
}

async function resolveTenantUserForSocialIdentity({
  tenantId,
  appId,
  role,
  provider,
  identity,
  configSource = null,
}) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider || !identity?.providerSubject) {
    return {
      error: socialError(400, "provider_callback_invalid", "The social provider response is missing an account subject."),
    };
  }

  const existingIdentityUser = await findTenantUserBySocialIdentity({
    provider: normalizedProvider,
    providerSubject: identity.providerSubject,
  });

  if (existingIdentityUser) {
    if (
      Number(existingIdentityUser.tenant_id) !== Number(tenantId) ||
      Number(existingIdentityUser.app_id) !== Number(appId) ||
      Number(existingIdentityUser.tenant_role_id) !== Number(role.tenant_role_id)
    ) {
      return {
        error: socialError(
          409,
          "social_identity_scope_mismatch",
          "This social account is already linked to another application or role."
        ),
      };
    }

    await touchSocialIdentity({
      identityId: existingIdentityUser.identity_id,
      identity: { ...identity, provider: normalizedProvider },
      configSource,
    });

    return {
      tenantUser: existingIdentityUser,
      linked: true,
      created: false,
    };
  }

  if (!identity.email) {
    return {
      error: socialError(409, "provider_email_required", `${providerDisplayName(normalizedProvider)} did not return an email address.`),
    };
  }

  const existingEmailUser = await findTenantUserByEmailForSocial({
    tenantId,
    appId,
    tenantRoleId: role.tenant_role_id,
    email: identity.email,
  });

  if (existingEmailUser) {
    if (!shouldAutoLinkExistingEmail(normalizedProvider, identity)) {
      return {
        error: socialError(
          409,
          "social_account_link_required",
          `An account already exists with this email. Sign in with your password first, then link ${providerLoginName(normalizedProvider)} from your account settings.`
        ),
      };
    }

    return linkSocialIdentityToTenantUser({
      tenantUser: existingEmailUser,
      identity: { ...identity, provider: normalizedProvider },
      provider: normalizedProvider,
      configSource,
    });
  }

  return createSocialTenantUser({
    tenantId,
    appId,
    role,
    identity: { ...identity, provider: normalizedProvider },
    provider: normalizedProvider,
    configSource,
  });
}

async function linkSocialIdentityForTenantUser({
  tenantUser,
  provider,
  identity,
  configSource = null,
}) {
  const normalizedProvider = normalizeProvider(provider);
  if (!tenantUser?.tenant_user_id || !normalizedProvider || !identity?.providerSubject) {
    return {
      error: socialError(400, "provider_callback_invalid", "The social provider response is missing an account subject."),
    };
  }

  if (!identity.email) {
    return {
      error: socialError(409, "provider_email_required", `${providerDisplayName(normalizedProvider)} did not return an email address.`),
    };
  }

  const existingIdentityUser = await findTenantUserBySocialIdentity({
    provider: normalizedProvider,
    providerSubject: identity.providerSubject,
  });

  if (existingIdentityUser && Number(existingIdentityUser.tenant_user_id) !== Number(tenantUser.tenant_user_id)) {
    return {
      error: socialError(409, "social_identity_conflict", "An account already exists with this email."),
    };
  }

  const currentLinkedIdentity = await findSocialIdentityForTenantUser({
    userId: tenantUser.tenant_user_id,
    provider: normalizedProvider,
  });

  if (currentLinkedIdentity) {
    if (currentLinkedIdentity.provider_subject !== identity.providerSubject) {
      return {
        error: socialError(
          409,
          "social_identity_already_linked",
          `A ${providerDisplayName(normalizedProvider)} account is already linked to this user. Unlink it first before linking another one.`
        ),
      };
    }

    await touchSocialIdentity({
      identityId: currentLinkedIdentity.identity_id,
      identity: { ...identity, provider: normalizedProvider },
      configSource,
    });

    return {
      tenantUser,
      linked: true,
      alreadyLinked: true,
      created: false,
    };
  }

  return linkSocialIdentityToTenantUser({
    tenantUser,
    identity: { ...identity, provider: normalizedProvider },
    provider: normalizedProvider,
    configSource,
  });
}

async function unlinkSocialIdentityForTenantUser({ userId, provider }) {
  const normalizedProvider = normalizeProvider(provider);
  if (!userId || !normalizedProvider) {
    return { removed: false };
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [identityRows] = await conn.execute(
      `SELECT identity_id
       FROM UserIdentities
       WHERE user_role = 'tenant_user'
         AND user_id = ?
         AND provider = ?
       LIMIT 1`,
      [userId, normalizedProvider]
    );

    if (!identityRows.length) {
      await conn.rollback();
      return { removed: false };
    }

    await conn.execute(
      `DELETE FROM UserIdentities
       WHERE user_role = 'tenant_user'
         AND user_id = ?
         AND provider = ?`,
      [userId, normalizedProvider]
    );

    await conn.execute(
      `DELETE FROM SocialIdentityLinkingTransactions
       WHERE user_role = 'tenant_user'
         AND user_id = ?
         AND provider = ?`,
      [userId, normalizedProvider]
    );

    await conn.commit();
    return { removed: true };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

function buildSocialResultRedirect({ redirectUri, provider, status, clientState = null, payload = null, error = null, errorDescription = null }) {
  const target = new URL(redirectUri);
  target.searchParams.set("social_login", status);
  target.searchParams.set("provider", provider);

  if (clientState) {
    target.searchParams.set("state", clientState);
  }

  if (status === "success" && payload) {
    target.searchParams.set("public_session_id", payload.public_session_id || payload.publicSessionId || "");
    target.searchParams.set("auth_mode", payload.auth_mode || payload.authMode || "");
  }

  if (status === "error") {
    target.searchParams.set("error", error || "social_login_failed");
    if (errorDescription) {
      target.searchParams.set("error_description", errorDescription);
    }
  }

  return target.toString();
}

module.exports = {
  DEFAULT_FACEBOOK_GRAPH_VERSION,
  DEFAULT_SCOPES,
  SUPPORTED_SOCIAL_PROVIDERS,
  buildSocialAuthorizationUrl,
  buildSocialResultRedirect,
  createSocialStateToken,
  exchangeSocialAuthorizationCode,
  findSocialIdentityForTenantUser,
  isRedirectUriAllowed,
  linkSocialIdentityForTenantUser,
  normalizeProvider,
  normalizeRedirectUriCandidate,
  resolveSocialProviderConfig,
  resolveTenantUserForSocialIdentity,
  unlinkSocialIdentityForTenantUser,
  verifySocialStateToken,
};
