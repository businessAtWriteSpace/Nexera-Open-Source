const express = require("express");
const pool = require("../config/db");
const { COOKIE_NAMES, CSRF_HEADER_NAME, PUBLIC_API_PREFIX } = require("../config/constants");
const apiKeyAuth = require("../middleware/apiKeyAuth");
const { requireApiKeyScope } = require("../middleware/apiKeyAuth");
const { listTenantRoles } = require("../services/tenantAccessService");
const {
  authorizeRequest,
  getApplicationStatus,
  getSessionStatus,
  getUserStatus,
  validateSessionForIntegration,
  validateTokenForIntegration,
} = require("../services/centralValidationService");
const {
  checkRevocation,
  listRevocationEvents,
} = require("../services/revocationService");
const { resolveAudience, resolveIssuer } = require("../services/tokenService");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const { resolvePublicBaseUrl } = require("../utils/publicBaseUrl");
const { createTestDataContextToken } = require("../services/testDataContextService");

const router = express.Router();
const AUTH_API_PREFIX = PUBLIC_API_PREFIX;
const SOCIAL_PROVIDERS = ["google", "facebook", "apple"];

function toBoolean(value) {
  return value === true || value === 1 || value === "1";
}

function formatSessionTimeout(value, unit) {
  if (!value || !unit) {
    return null;
  }

  return {
    value: Number(value),
    unit,
  };
}

function derivePlatform(application) {
  const supportsWeb = toBoolean(application.supports_web);
  const supportsMobile = toBoolean(application.supports_mobile);
  if (supportsWeb && supportsMobile) {
    return "both";
  }
  if (supportsMobile) {
    return "mobile";
  }
  if (supportsWeb) {
    return "web";
  }
  return "backend_api";
}

function getAuthBaseUrl() {
  const publicBaseUrl = resolvePublicBaseUrl().replace(/\/+$/, "");
  return publicBaseUrl.endsWith(AUTH_API_PREFIX) ? publicBaseUrl : `${publicBaseUrl}${AUTH_API_PREFIX}`;
}

function buildAuthUrl(pathSuffix) {
  const normalizedPath = String(pathSuffix || "").startsWith("/") ? String(pathSuffix || "") : `/${pathSuffix || ""}`;
  return `${getAuthBaseUrl()}${normalizedPath}`;
}

function getClientAuthBaseUrl(application) {
  const fallback = "https://example.com";
  const rawValue = String(application?.primary_base_url || fallback).trim();
  const candidate = /^https?:\/\//i.test(rawValue) ? rawValue : `https://${rawValue}`;

  try {
    const parsed = new URL(candidate);
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    const publicBaseUrl = `${parsed.origin}${normalizedPath && normalizedPath !== "/" ? normalizedPath : ""}`;
    return publicBaseUrl.endsWith(AUTH_API_PREFIX) ? publicBaseUrl : `${publicBaseUrl}${AUTH_API_PREFIX}`;
  } catch (error) {
    return `${fallback}${AUTH_API_PREFIX}`;
  }
}

function buildClientAuthUrl(application, pathSuffix) {
  const normalizedPath = String(pathSuffix || "").startsWith("/") ? String(pathSuffix || "") : `/${pathSuffix || ""}`;
  return `${getClientAuthBaseUrl(application)}${normalizedPath}`;
}

function isTestCredential(apiKey) {
  const environment = String(apiKey?.environment || "").trim().toLowerCase();
  const apiKeyId = String(apiKey?.apiKeyId || "").trim().toLowerCase();
  const credentialSource = String(apiKey?.credentialSource || "").trim().toLowerCase();
  return (
    environment === "development" ||
    environment === "staging" ||
    apiKeyId.startsWith("nexera_test_") ||
    credentialSource.includes("sandbox")
  );
}

function buildEnvironmentGuard(apiKey, application) {
  const runtimeDatabaseMode = isSandboxDatabase() ? "sandbox" : "production";
  const testCredential = isTestCredential(apiKey);
  return {
    runtimeDatabaseMode,
    applicationEnvironment: application?.environment || null,
    credentialEnvironment: apiKey?.environment || null,
    credentialSource: apiKey?.credentialSource || null,
    testCredential,
    productionCredential: !testCredential,
    productionTrafficAllowed:
      runtimeDatabaseMode === "production" &&
      !testCredential &&
      String(application?.environment || "").toLowerCase() === "production",
  };
}

function buildTestDataContext(apiKey) {
  const context = createTestDataContextToken(apiKey);
  if (!context) {
    return {
      enabled: false,
      retentionDays: null,
      headerName: null,
      bodyField: null,
      token: null,
    };
  }

  return {
    enabled: true,
    retentionDays: context.retentionDays,
    headerName: context.headerName,
    bodyField: context.bodyField,
    expiresInSeconds: context.expiresInSeconds,
    token: context.token,
  };
}

function buildCsrfConfig() {
  return {
    enabled: true,
    endpointPath: "/security/csrf",
    endpointUrl: buildAuthUrl("/security/csrf"),
    cookieName: COOKIE_NAMES.csrf,
    headerName: CSRF_HEADER_NAME,
    alsoAcceptedHeaderName: "X-XSRF-Token",
    requiredFor: "browser_cookie_state_changing_requests",
    skippedFor: ["bearer_authorization_requests", "mobile_platform_requests", "api_key_integration_requests"],
  };
}

function buildAuthClientConfig(apiKey, application, audience) {
  const testCredential = isTestCredential(apiKey);
  const clientId = application?.client_id || null;
  const resolvedAudience = audience || clientId;

  return {
    clientId,
    client_id: clientId,
    audience: resolvedAudience,
    browserClientId: clientId,
    browser_client_id: clientId,
    jwtAudience: resolvedAudience,
    jwt_audience: resolvedAudience,
    credentialEnvironment: apiKey?.environment || null,
    credential_environment: apiKey?.environment || null,
    credentialSource: apiKey?.credentialSource || null,
    credential_source: apiKey?.credentialSource || null,
    credentialClientId: apiKey?.apiKeyId || null,
    credential_client_id: apiKey?.apiKeyId || null,
    testCredential,
    test_credential: testCredential,
    resolvedFrom: testCredential ? "test_api_key_credentials" : "production_api_key_credentials",
    resolved_from: testCredential ? "test_api_key_credentials" : "production_api_key_credentials",
  };
}

function isSocialProviderConfigured(provider, row) {
  if (!row || row.status !== "active" || !row.client_id) {
    return false;
  }

  if (provider === "apple") {
    return Boolean(row.apple_team_id && row.apple_key_id && row.apple_private_key_encrypted);
  }

  return Boolean(row.client_secret_encrypted);
}

async function getApplicationSetupConfig(apiKey) {
  const [applicationRows] = await pool.execute(
    `SELECT app_id, tenant_id, client_id, name, app_type, client_type, primary_base_url,
            status, setup_status, service_status, service_stop_reason, environment,
            supports_web, supports_mobile, email_setup_status, auth_mode,
            allow_central_validation, issue_jwt_access_tokens, issue_id_tokens,
            allow_revocation_feed, access_token_ttl_seconds, id_token_ttl_seconds,
            refresh_token_ttl_seconds, web_session_timeout_hours, mobile_session_timeout_months,
            require_email_verification
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [apiKey.appId, apiKey.tenantId]
  );

  if (!applicationRows.length) {
    const error = new Error("Application not found.");
    error.statusCode = 404;
    throw error;
  }

  const application = applicationRows[0];
  const issuer = resolveIssuer(application);
  const audience = resolveAudience(application);
  const authClient = buildAuthClientConfig(apiKey, application, audience);
  const roles = await listTenantRoles({ tenantId: apiKey.tenantId, appId: apiKey.appId });
  const [socialRows] = await pool.execute(
    `SELECT provider, client_id, client_secret_encrypted, apple_team_id, apple_key_id,
            apple_private_key_encrypted, status
     FROM ApplicationSocialProviders
     WHERE app_id = ?
       AND tenant_id = ?`,
    [apiKey.appId, apiKey.tenantId]
  );
  const socialProviderByName = new Map(socialRows.map((row) => [row.provider, row]));

  return {
    authClient,
    application: {
      clientId: application.client_id,
      audience,
      authClient,
      name: application.name,
      environment: application.environment,
      appType: application.app_type,
      clientType: application.client_type,
      platform: derivePlatform(application),
      supportsWeb: toBoolean(application.supports_web),
      supportsMobile: toBoolean(application.supports_mobile),
      primaryBaseUrl: application.primary_base_url,
      status: application.status,
      setupStatus: application.setup_status,
      serviceStatus: application.service_status,
      serviceStopReason: application.service_stop_reason,
      emailSetupStatus: application.email_setup_status,
      authMode: application.auth_mode,
      allowCentralValidation: toBoolean(application.allow_central_validation),
      issueJwtAccessTokens: toBoolean(application.issue_jwt_access_tokens),
      issueIdTokens: toBoolean(application.issue_id_tokens),
      allowRevocationFeed: toBoolean(application.allow_revocation_feed),
      accessTokenTtlSeconds: Number(application.access_token_ttl_seconds),
      idTokenTtlSeconds: Number(application.id_token_ttl_seconds),
      refreshTokenTtlSeconds: Number(application.refresh_token_ttl_seconds),
      webSessionTimeout: formatSessionTimeout(application.web_session_timeout_hours, "hours"),
      mobileSessionTimeout: formatSessionTimeout(application.mobile_session_timeout_months, "months"),
      requireEmailVerification: toBoolean(application.require_email_verification),
    },
    roles: roles.map((role) => ({
      publicRoleId: role.public_role_id,
      roleName: role.role_name,
      status: role.status,
      requireSignupOtp: toBoolean(role.require_signup_otp),
      totpMfaPolicy: role.totp_mfa_policy || "optional",
      webSessionTimeout: formatSessionTimeout(role.web_session_timeout_value, role.web_session_timeout_unit),
      mobileSessionTimeout: formatSessionTimeout(role.mobile_session_timeout_value, role.mobile_session_timeout_unit),
    })),
    socialProviders: SOCIAL_PROVIDERS.map((provider) => {
      const row = socialProviderByName.get(provider) || null;
      const startPath = `/sessions/social/${provider}/start`;
      const callbackPath = `/sessions/social/${provider}/callback`;
      const completePath = `/sessions/social/${provider}/complete`;
      const linkCompletePath = `/users/me/social/${provider}/complete`;
      return {
        provider,
        configured: isSocialProviderConfigured(provider, row),
        status: row?.status || "not_configured",
        startPath,
        callbackPath,
        startUrl: buildClientAuthUrl(application, startPath),
        callbackUrl: buildClientAuthUrl(application, callbackPath),
        completePath,
        completeUrl: buildAuthUrl(completePath),
        linkCompletePath,
        linkCompleteUrl: buildAuthUrl(linkCompletePath),
      };
    }),
    integration: {
      authBaseUrl: getAuthBaseUrl(),
      issuer,
      audience,
      authClient,
      csrf: buildCsrfConfig(),
      localJwt: {
        issuer,
        audience,
        jwksPath: "/.well-known/jwks.json",
        jwksUrl: buildAuthUrl("/.well-known/jwks.json"),
        algorithms: ["RS256"],
        requiredTokenType: "access_token",
      },
      paths: {
        setupConfig: "/integration/application/config",
        apiKeyValidate: "/integration/api-key/validate",
        applicationStatus: "/integration/application/status",
        sessionValidate: "/integration/sessions/validate",
        tokenValidate: "/integration/tokens/validate",
        revocationFeed: "/integration/revocations",
        revocationCheck: "/integration/revocations/check",
        oidcDiscovery: "/.well-known/openid-configuration",
        jwks: "/.well-known/jwks.json",
        csrf: "/security/csrf",
        mfaTotpLoginVerify: "/sessions/mfa/totp/verify",
        mfaTotpEnrollmentOptions: "/sessions/mfa/totp/enrollment/options",
        mfaTotpEnrollmentVerify: "/sessions/mfa/totp/enrollment/verify",
        userTotpStatus: "/users/me/mfa/totp",
        userTotpEnrollmentOptions: "/users/me/mfa/totp/enrollment/options",
        userTotpEnrollmentVerify: "/users/me/mfa/totp/enrollment/verify",
        userTotpRecoveryCodesRotate: "/users/me/mfa/totp/recovery-codes/rotate",
        userTotpDisable: "/users/me/mfa/totp",
      },
      mfa: {
        totp: {
          publicOnly: true,
          dashboardLoginSupported: false,
          algorithm: "SHA1",
          digits: 6,
          periodSeconds: 30,
          policies: ["off", "optional", "required"],
          paths: {
            loginVerify: "/sessions/mfa/totp/verify",
            loginEnrollmentOptions: "/sessions/mfa/totp/enrollment/options",
            loginEnrollmentVerify: "/sessions/mfa/totp/enrollment/verify",
            userStatus: "/users/me/mfa/totp",
            userEnrollmentOptions: "/users/me/mfa/totp/enrollment/options",
            userEnrollmentVerify: "/users/me/mfa/totp/enrollment/verify",
            recoveryCodesRotate: "/users/me/mfa/totp/recovery-codes/rotate",
            disable: "/users/me/mfa/totp",
          },
        },
      },
    },
    security: {
      csrf: buildCsrfConfig(),
      environmentGuard: buildEnvironmentGuard(apiKey, application),
      testDataContext: buildTestDataContext(apiKey),
    },
    apiKey: {
      apiKeyId: apiKey.apiKeyId,
      credentialSource: apiKey.credentialSource,
      name: apiKey.name,
      environment: apiKey.environment,
      scopes: apiKey.permissionScopes,
    },
  };
}

router.get("/api-key/validate", apiKeyAuth, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT app_id, tenant_id, client_id, name, app_type, client_type, primary_base_url,
              status, setup_status, service_status, service_stop_reason, environment
       FROM Applications
       WHERE app_id = ? AND tenant_id = ?
       LIMIT 1`,
      [req.apiKey.appId, req.apiKey.tenantId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: "Application not found." });
    }

    const application = rows[0];
    const audience = resolveAudience(application);
    const authClient = buildAuthClientConfig(req.apiKey, application, audience);

    return res.json({
      valid: true,
      apiKey: {
        apiKeyId: req.apiKey.apiKeyId,
        credentialSource: req.apiKey.credentialSource,
        name: req.apiKey.name,
        environment: req.apiKey.environment,
        scopes: req.apiKey.permissionScopes,
      },
      authClient,
      application: {
        clientId: application.client_id,
        audience,
        authClient,
        name: application.name,
        appType: application.app_type,
        clientType: application.client_type,
        primaryBaseUrl: application.primary_base_url,
        status: application.status,
        setupStatus: application.setup_status,
        serviceStatus: application.service_status,
        serviceStopReason: application.service_stop_reason,
        environment: application.environment,
      },
      security: {
        authClient,
        environmentGuard: buildEnvironmentGuard(req.apiKey, application),
        testDataContext: buildTestDataContext(req.apiKey),
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/sessions/validate",
  apiKeyAuth,
  requireApiKeyScope("sessions:validate"),
  async (req, res, next) => {
    try {
      const result = await validateSessionForIntegration({ req, apiKey: req.apiKey });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.post(
  "/tokens/validate",
  apiKeyAuth,
  requireApiKeyScope("tokens:validate"),
  async (req, res, next) => {
    try {
      const result = await validateTokenForIntegration({ req, apiKey: req.apiKey });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.get(
  "/sessions/:sessionId/status",
  apiKeyAuth,
  requireApiKeyScope("sessions:validate"),
  async (req, res, next) => {
    try {
      const result = await getSessionStatus({
        req,
        apiKey: req.apiKey,
        sessionId: req.params.sessionId,
      });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.get(
  "/users/:sub/status",
  apiKeyAuth,
  requireApiKeyScope("users:status"),
  async (req, res, next) => {
    try {
      const result = await getUserStatus({
        req,
        apiKey: req.apiKey,
        sub: req.params.sub,
        roleCode: null,
        publicRoleId: req.query.public_role_id || req.query.publicRoleId || null,
      });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.post(
  "/authorize",
  apiKeyAuth,
  requireApiKeyScope("authorize"),
  async (req, res, next) => {
    try {
      const result = await authorizeRequest({ req, apiKey: req.apiKey });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.get("/health", apiKeyAuth, async (req, res, next) => {
  try {
    const application = await getApplicationStatus({ req, apiKey: req.apiKey, appId: req.apiKey.appId });
    return res.json({
      success: true,
      data: {
        status: application.active ? "ok" : "degraded",
        validation_service: "available",
        active: application.active,
        reason: application.reason,
        cache_ttl_seconds: application.cache_ttl_seconds,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.get(
  "/application/status",
  apiKeyAuth,
  requireApiKeyScope("apps:status"),
  async (req, res, next) => {
    try {
      const result = await getApplicationStatus({
        req,
        apiKey: req.apiKey,
        appId: req.apiKey.appId,
      });
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.get(
  "/application/config",
  apiKeyAuth,
  requireApiKeyScope("apps:status"),
  async (req, res, next) => {
    try {
      const result = await getApplicationSetupConfig(req.apiKey);
      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.get(
  "/revocations",
  apiKeyAuth,
  requireApiKeyScope("revocations:read"),
  async (req, res, next) => {
    try {
      const result = await listRevocationEvents({
        tenantId: req.apiKey.tenantId,
        appId: req.apiKey.appId,
        cursor: req.query.cursor || null,
        since: req.query.since || null,
        limit: req.query.limit || 100,
      });

      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

router.post(
  "/revocations/check",
  apiKeyAuth,
  requireApiKeyScope("revocations:read"),
  async (req, res, next) => {
    try {
      const result = await checkRevocation({
        tenantId: req.apiKey.tenantId,
        appId: req.apiKey.appId,
        sessionId: req.body?.publicSessionId || req.body?.public_session_id || null,
        publicRoleId: req.body?.public_role_id || req.body?.publicRoleId || null,
        sub: req.body?.public_user_id || req.body?.publicUserId || req.body?.sub || req.body?.subject || null,
        jti: req.body?.jti || null,
        iat: req.body?.iat || req.body?.issued_at || req.body?.issuedAt || null,
      });

      return res.json({ success: true, data: result });
    } catch (error) {
      return next(error);
    }
  }
);

module.exports = router;
