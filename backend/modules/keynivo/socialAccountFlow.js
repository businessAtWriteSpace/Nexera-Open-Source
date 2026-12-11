const { createHash, createHmac, createPrivateKey, randomBytes } = require("node:crypto");
const { PUBLIC_API_PREFIX } = require("../../config/constants");
const { buildSocialAuthorizationUrl, exchangeSocialAuthorizationCode } = require("../../services/socialAuthService");
const { KeynivoAccountError, normalizeEmail, transaction } = require("./accountService");
const { hasDeletionFence, purgeExpiredDeletionFences, socialFlowLifetimeMinutes } = require("./deletionFence");

const providerNames = ["google", "apple"];
const opaqueTokenPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const challengePattern = /^[0-9a-f]{64}$/;
const asciiControls = /[\s\u0000-\u001f\u007f]/u;

function validToken(value) {
  return typeof value === "string" && value.length === 43 && opaqueTokenPattern.test(value);
}

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function providerSettings(env, scope = "TEST") {
  const value = (key) => (env[`KEYNIVO_${scope}_${key}`] || "").trim();
  const configuredOrigin = value("SOCIAL_ORIGIN");
  let origin;
  try {
    const url = new URL(configuredOrigin);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return {};
    origin = url.origin;
    if (scope === "PROD" && configuredOrigin !== origin && configuredOrigin !== `${origin}/`) return {};
  } catch {
    return {};
  }
  const googleClientId = value("GOOGLE_CLIENT_ID");
  const googleSecret = value("GOOGLE_CLIENT_SECRET");
  const appleClientId = value("APPLE_CLIENT_ID");
  const teamId = value("APPLE_TEAM_ID");
  const keyId = value("APPLE_KEY_ID");
  const privateKey = value("APPLE_PRIVATE_KEY").replace(/\\n/g, "\n");
  const configs = {};
  if (googleClientId && googleSecret) {
    configs.google = { clientId: googleClientId, clientSecret: googleSecret };
  }
  if (appleClientId && /^[A-Z0-9]{10}$/.test(teamId) && /^[A-Z0-9]{10}$/.test(keyId) && privateKey) {
    try {
      if (createPrivateKey(privateKey).asymmetricKeyDetails?.namedCurve === "prime256v1") {
        configs.apple = { clientId: appleClientId, teamId, keyId, privateKey };
      }
    } catch { /* The provider stays disabled until its private key is configured. */ }
  }
  for (const [provider, config] of Object.entries(configs)) {
    config.callbackUrl = origin + PUBLIC_API_PREFIX + "/keynivo/account/social/" + provider + "/callback";
  }
  return configs;
}

function providerIdentity(identity, provider) {
  const subject = identity?.providerSubject;
  if (identity?.provider !== provider || typeof subject !== "string" || subject.length < 1 ||
      subject.length > 255 || asciiControls.test(subject)) {
    throw new Error("Keynivo received an invalid provider subject.");
  }
  let email = null;
  if (identity.providerEmailVerified === true) {
    try {
      email = normalizeEmail(identity.providerEmail);
    } catch { /* A stable linked identity can still log in if email is unavailable. */ }
  }
  const name = typeof identity.name === "string" ? identity.name.replace(/[\p{Cc}\p{Cs}]/gu, "").trim() : "";
  const displayName = name ? [...name].slice(0, 120).join("") : email?.split("@", 1)[0] || null;
  return { subject, email, displayName };
}

function createKeynivoSocialFlow({
  withConnection,
  secret,
  providers,
  completeSocialFlow,
  exchange = exchangeSocialAuthorizationCode,
}) {
  function configFor(provider) {
    if (!providerNames.includes(provider) || !providers[provider]) {
      throw new KeynivoAccountError(503, "social_provider_unavailable", "This sign-in provider is unavailable.");
    }
    return providers[provider];
  }

  function derivedValue(context, provider, flowId) {
    return createHmac("sha256", secret).update(`keynivo:social:${context}:${provider}:${flowId}`).digest("base64url");
  }

  async function availableMethods() {
    const methods = Object.fromEntries(providerNames.map((provider) => [provider, Boolean(providers[provider])]));
    if (Object.values(methods).some(Boolean)) {
      await withConnection(async (connection) => {
        await connection.execute(`
          SELECT flow_hash, code_challenge, provider, intent, status, provider_subject, provider_email, display_name, expires_at
          FROM KeynivoSocialFlows LIMIT 0`);
        await connection.execute("SELECT identity_hash, deleted_at FROM KeynivoDeletionFences LIMIT 0");
      });
    }
    return methods;
  }

  async function start(provider, { mode, codeChallenge }, { selectAccount = false } = {}) {
    const config = configFor(provider);
    if (!["login", "signup"].includes(mode) || typeof codeChallenge !== "string" ||
        codeChallenge.length !== 64 || !challengePattern.test(codeChallenge)) {
      throw new KeynivoAccountError(400, "social_request_invalid", "Start sign-in again from Keynivo.");
    }

    const flowId = randomBytes(32).toString("base64url");
    const nonce = derivedValue("nonce", provider, flowId);
    const target = new URL(buildSocialAuthorizationUrl({
      provider, config, state: flowId, nonce, callbackUrl: config.callbackUrl,
    }));
    if (provider === "apple") target.searchParams.set("response_mode", "form_post");
    if (provider === "google") {
      const verifier = derivedValue("pkce", provider, flowId);
      target.searchParams.set("code_challenge", digest(verifier).toString("base64url"));
      target.searchParams.set("code_challenge_method", "S256");
      if (selectAccount) target.searchParams.set("prompt", "select_account");
    }

    await withConnection(async (connection) => {
      await connection.execute("DELETE FROM KeynivoSocialFlows WHERE expires_at <= UTC_TIMESTAMP(3) LIMIT 100");
      await purgeExpiredDeletionFences(connection);
      await connection.execute(`
        INSERT INTO KeynivoSocialFlows (flow_hash, code_challenge, provider, intent, expires_at)
        VALUES (?, ?, ?, ?, TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)))`,
      [digest(flowId), Buffer.from(codeChallenge, "hex"), provider, mode, socialFlowLifetimeMinutes]);
    });
    return { flowId, authorizationUrl: target.toString() };
  }

  async function callback(provider, input) {
    const config = configFor(provider);
    const { state, code, error } = input;
    const denied = typeof error === "string" && /^[a-z_]{3,60}$/.test(error);
    if (!validToken(state) || (denied ? code !== undefined
      : error !== undefined || typeof code !== "string" || !code || code.length > 2048 || asciiControls.test(code))) {
      return false;
    }
    const flowHash = digest(state);
    const [claim] = await withConnection((connection) => connection.execute(`
      UPDATE KeynivoSocialFlows SET status = 'processing'
      WHERE flow_hash = ? AND provider = ? AND status = 'pending' AND expires_at > UTC_TIMESTAMP(3)`,
    [flowHash, provider]));
    if (claim.affectedRows !== 1) return false;

    let identity = null;
    if (!denied) {
      try {
        identity = providerIdentity(await exchange({
          provider,
          code,
          config,
          nonce: derivedValue("nonce", provider, state),
          redirectUri: config.callbackUrl,
          codeVerifier: provider === "google" ? derivedValue("pkce", provider, state) : undefined,
          strictIdToken: true,
        }), provider);
      } catch { /* Provider errors can contain private data and stay out of responses and logs. */ }
    }
    const [result] = await withConnection((connection) => transaction(connection, async () => {
      if (identity && await hasDeletionFence(connection, secret, flowHash, {
        provider, provider_subject: identity.subject, provider_email: identity.email,
      })) identity = null;
      return connection.execute(`
        UPDATE KeynivoSocialFlows SET status = ?, provider_subject = ?, provider_email = ?, display_name = ?
        WHERE flow_hash = ? AND provider = ? AND status = 'processing' AND expires_at > UTC_TIMESTAMP(3)`,
      [identity ? "ready" : "failed", identity?.subject ?? null, identity?.email ?? null,
        identity?.displayName ?? null, flowHash, provider]);
    }));
    return Boolean(identity) && result.affectedRows === 1;
  }

  async function complete(provider, { flowId, verifier }) {
    configFor(provider);
    if (!validToken(flowId) || !validToken(verifier)) {
      throw new KeynivoAccountError(400, "social_flow_invalid", "This sign-in attempt is invalid or expired. Try again.");
    }
    return completeSocialFlow(provider, digest(flowId), digest(verifier));
  }

  return { availableMethods, start, callback, complete };
}

module.exports = { createKeynivoSocialFlow, providerSettings };
