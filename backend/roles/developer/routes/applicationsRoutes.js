const express = require("express");
const { body } = require("express-validator");
const validate = require("../../../middleware/validate");
const pool = require("../../../config/db");
const { revokeAllForApplication } = require("../../../services/refreshTokenService");
const { recordAuditLog } = require("../../../services/authService");
const { emitRevocationEvent } = require("../../../services/revocationService");
const {
  ensureApplicationApiCredentials,
  getApplicationTestingApiCredentialSummary,
  normalizeApplicationCredentialEnvironment,
  verifyApplicationApiCredentialSecret,
} = require("../../../services/applicationProvisioningService");
const { ensureApplicationPaymentReady } = require("../../../services/billingService");

const router = express.Router();

const DEFAULT_WEB_SESSION_TIMEOUT_HOURS = Number(process.env.AUTH_DEFAULT_WEB_SESSION_HOURS || 10);
const DEFAULT_MOBILE_SESSION_TIMEOUT_MONTHS = Number(process.env.AUTH_DEFAULT_MOBILE_SESSION_MONTHS || 6);
const AUTH_MODES = ["central_session", "local_jwt", "hybrid"];
const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = Number(process.env.AUTH_DEFAULT_ACCESS_TOKEN_TTL_SECONDS || 900);
const DEFAULT_ID_TOKEN_TTL_SECONDS = Number(process.env.AUTH_DEFAULT_ID_TOKEN_TTL_SECONDS || 900);
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = Number(process.env.AUTH_DEFAULT_REFRESH_TOKEN_TTL_SECONDS || 2592000);
const ACCESS_TOKEN_TTL_LIMITS = { min: 300, max: 3600 };
const ID_TOKEN_TTL_LIMITS = { min: 300, max: 3600 };
const REFRESH_TOKEN_TTL_LIMITS = { min: 3600, max: 31536000 };
const APPLICATION_ENVIRONMENTS = ["development", "staging", "production"];

function normalizeBaseUrlCandidate(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim().toLowerCase();
  if (!raw) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.search) {
      return null;
    }
    if (parsed.pathname && parsed.pathname !== "/") {
      return null;
    }
    return parsed.origin;
  } catch (error) {
    return null;
  }
}

function normalizeSupportFlags({ supportsWeb, supportsMobile, appType } = {}) {
  const normalizedAppType = String(appType || "").trim().toLowerCase();
  const parsedSupportsWeb = typeof supportsWeb === "boolean" ? supportsWeb : null;
  const parsedSupportsMobile = typeof supportsMobile === "boolean" ? supportsMobile : null;

  if (parsedSupportsWeb !== null || parsedSupportsMobile !== null) {
    return {
      supportsWeb: parsedSupportsWeb !== null ? parsedSupportsWeb : true,
      supportsMobile: parsedSupportsMobile !== null ? parsedSupportsMobile : false,
    };
  }

  if (normalizedAppType === "mobile") {
    return { supportsWeb: false, supportsMobile: true };
  }

  if (normalizedAppType === "backend_api" || normalizedAppType === "machine_to_machine") {
    return { supportsWeb: false, supportsMobile: false };
  }

  return { supportsWeb: true, supportsMobile: false };
}

function deriveAppTypeFromSupportFlags({ supportsWeb, supportsMobile, fallback = "web_spa" } = {}) {
  if (supportsMobile && !supportsWeb) {
    return "mobile";
  }

  if (!supportsWeb && !supportsMobile) {
    return "backend_api";
  }

  return fallback;
}

function normalizeBoolean(value, fallback) {
  if (value === undefined || value === null) {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off"].includes(normalized)) return false;
  }

  return fallback;
}

function normalizeAuthMode(value, fallback = "central_session") {
  const normalized = String(value || "").trim().toLowerCase();
  return AUTH_MODES.includes(normalized) ? normalized : fallback;
}

function normalizeApplicationEnvironment(value, fallback = "production") {
  const normalized = String(value || "").trim().toLowerCase();
  return APPLICATION_ENVIRONMENTS.includes(normalized) ? normalized : fallback;
}

function modeDefaults(authMode) {
  const normalizedAuthMode = normalizeAuthMode(authMode);

  if (normalizedAuthMode === "local_jwt") {
    return {
      allowCentralValidation: false,
      issueJwtAccessTokens: true,
      issueIdTokens: false,
      allowRevocationFeed: true,
    };
  }

  if (normalizedAuthMode === "hybrid") {
    return {
      allowCentralValidation: true,
      issueJwtAccessTokens: true,
      issueIdTokens: false,
      allowRevocationFeed: true,
    };
  }

  return {
    allowCentralValidation: true,
    issueJwtAccessTokens: false,
    issueIdTokens: false,
    allowRevocationFeed: false,
  };
}

function serializeActivationCredentials(credentials, fallbackClientId = null) {
  const liveApiKeyId = credentials?.apiKeyId || fallbackClientId || null;
  const liveApiKeySecret = credentials?.apiKeySecret || null;
  const testApiKeyId = credentials?.testApiKeyId || null;
  const testApiKeySecret = credentials?.testApiKeySecret || null;

  return {
    apiKeyId: liveApiKeyId,
    apiKeySecret: liveApiKeySecret,
    testApiKeyId,
    testApiKeySecret,
    apiCredentials: {
      live: {
        apiKeyId: liveApiKeyId,
        apiKeySecret: liveApiKeySecret,
      },
      test: {
        apiKeyId: testApiKeyId,
        apiKeySecret: testApiKeySecret,
      },
    },
  };
}

function parseTimeoutValue(value, { label, min, max, fallback }) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    const error = new Error(`${label} must be between ${min} and ${max}.`);
    error.statusCode = 400;
    throw error;
  }

  return parsed;
}

function parseTokenTtlSeconds(value, { label, min, max, fallback }) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    const error = new Error(`${label} must be between ${min} and ${max} seconds.`);
    error.statusCode = 400;
    throw error;
  }

  return parsed;
}

function resolveValidationConfig(body = {}, existingRow = null) {
  const modeChanged = body.authMode !== undefined;
  const authMode = normalizeAuthMode(
    modeChanged ? body.authMode : existingRow?.auth_mode,
    existingRow?.auth_mode || "central_session"
  );
  const defaults = modeDefaults(authMode);
  const currentOrDefault = (columnName, defaultValue) => {
    if (modeChanged) {
      return defaultValue;
    }

    if (existingRow && existingRow[columnName] !== undefined && existingRow[columnName] !== null) {
      return Boolean(Number(existingRow[columnName]));
    }

    return defaultValue;
  };

  const config = {
    authMode,
    allowCentralValidation: normalizeBoolean(
      body.allowCentralValidation,
      currentOrDefault("allow_central_validation", defaults.allowCentralValidation)
    ),
    issueJwtAccessTokens: normalizeBoolean(
      body.issueJwtAccessTokens,
      currentOrDefault("issue_jwt_access_tokens", defaults.issueJwtAccessTokens)
    ),
    issueIdTokens: normalizeBoolean(
      body.issueIdTokens,
      currentOrDefault("issue_id_tokens", defaults.issueIdTokens)
    ),
    allowRevocationFeed: normalizeBoolean(
      body.allowRevocationFeed,
      currentOrDefault("allow_revocation_feed", defaults.allowRevocationFeed)
    ),
    accessTokenTtlSeconds: parseTokenTtlSeconds(body.accessTokenTtlSeconds, {
      label: "Access token TTL",
      min: ACCESS_TOKEN_TTL_LIMITS.min,
      max: ACCESS_TOKEN_TTL_LIMITS.max,
      fallback: Number(existingRow?.access_token_ttl_seconds || DEFAULT_ACCESS_TOKEN_TTL_SECONDS),
    }),
    idTokenTtlSeconds: parseTokenTtlSeconds(body.idTokenTtlSeconds, {
      label: "ID token TTL",
      min: ID_TOKEN_TTL_LIMITS.min,
      max: ID_TOKEN_TTL_LIMITS.max,
      fallback: Number(existingRow?.id_token_ttl_seconds || DEFAULT_ID_TOKEN_TTL_SECONDS),
    }),
    refreshTokenTtlSeconds: parseTokenTtlSeconds(body.refreshTokenTtlSeconds, {
      label: "Refresh token TTL",
      min: REFRESH_TOKEN_TTL_LIMITS.min,
      max: REFRESH_TOKEN_TTL_LIMITS.max,
      fallback: Number(existingRow?.refresh_token_ttl_seconds || DEFAULT_REFRESH_TOKEN_TTL_SECONDS),
    }),
  };

  if (config.authMode === "central_session") {
    config.allowCentralValidation = true;
    config.issueJwtAccessTokens = false;
    config.allowRevocationFeed = false;
  }

  if (config.authMode === "hybrid") {
    config.allowCentralValidation = true;
    config.issueJwtAccessTokens = true;
  }

  if (config.authMode === "local_jwt") {
    config.issueJwtAccessTokens = true;
  }

  return config;
}

function hasValidationPayload(body = {}) {
  return [
    "authMode",
    "allowCentralValidation",
    "issueJwtAccessTokens",
    "issueIdTokens",
    "allowRevocationFeed",
    "accessTokenTtlSeconds",
    "idTokenTtlSeconds",
    "refreshTokenTtlSeconds",
  ].some((key) => body[key] !== undefined);
}

function resolveApplicationSupportFlags(existingRow, body = {}) {
  if (body.appType === undefined && body.supportsWeb === undefined && body.supportsMobile === undefined) {
    return null;
  }

  return normalizeSupportFlags({
    supportsWeb:
      body.supportsWeb !== undefined
        ? normalizeBoolean(body.supportsWeb, Boolean(existingRow?.supports_web))
        : undefined,
    supportsMobile:
      body.supportsMobile !== undefined
        ? normalizeBoolean(body.supportsMobile, Boolean(existingRow?.supports_mobile))
        : undefined,
    appType: body.appType !== undefined ? body.appType : existingRow?.app_type,
  });
}

async function buildApplicationSetupProgress(appId, tenantId) {
  const [applicationRows] = await pool.execute(
    `SELECT primary_base_url, email_setup_status, client_id, client_secret_hash, api_credentials_generated_at,
            status, setup_status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  const [roleRows] = await pool.execute(
    `SELECT COUNT(*) AS role_count
     FROM TenantRoles
     WHERE tenant_id = ? AND app_id = ? AND status = 'active'`,
    [tenantId, appId]
  );

  const [emailRows] = await pool.execute(
    `SELECT COUNT(*) AS email_config_count
     FROM TenantEmailConfigs
     WHERE app_id = ? AND status = 'active'`,
    [appId]
  );

  const roleCount = Number(roleRows?.[0]?.role_count || 0);
  const application = applicationRows?.[0] || null;
  const hasBaseUrl = Boolean(normalizeBaseUrlCandidate(application?.primary_base_url || null));
  const emailSetupStatus = String(application?.email_setup_status || "required").toLowerCase();
  const appStatus = String(application?.status || "active").toLowerCase();
  const setupStatus = String(application?.setup_status || "draft").toLowerCase();
  const canUseActivation = appStatus === "active" && setupStatus !== "disabled";
  const hasEmailConfig = emailSetupStatus === "skipped" || emailSetupStatus === "configured" || Number(emailRows?.[0]?.email_config_count || 0) > 0;
  const hasApiCredentials = Boolean(
    application?.client_id &&
    application?.client_secret_hash &&
    application?.api_credentials_generated_at
  );

  return {
    hasRoles: roleCount > 0,
    roleCount,
    hasBaseUrl,
    hasEmailConfig,
    emailSetupStatus,
    hasApiCredentials,
    readyForActivation: canUseActivation && hasBaseUrl && roleCount > 0 && hasEmailConfig,
  };
}

async function ensureNoCrossTenantBaseUrlCollision({ tenantId, appId, baseUrl }) {
  const [applicationRows] = await pool.execute(
    `SELECT app_id, tenant_id, primary_base_url
     FROM Applications
     WHERE primary_base_url IS NOT NULL`,
    []
  );

  for (const row of applicationRows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    const existingBaseUrl = normalizeBaseUrlCandidate(row.primary_base_url);
    if (existingBaseUrl && existingBaseUrl === baseUrl) {
      return {
        conflict: true,
        source: "Applications.primary_base_url",
      };
    }
  }

  const [domainRows] = await pool.execute(
    `SELECT d.domain, a.app_id, a.tenant_id
     FROM ApplicationDomains d
     INNER JOIN Applications a ON a.app_id = d.app_id
     WHERE d.status = 'active'`,
    []
  );

  for (const row of domainRows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    try {
      const domainUrl = `https://${String(row.domain).trim().toLowerCase()}`;
      if (normalizeBaseUrlCandidate(domainUrl) === baseUrl) {
        return {
          conflict: true,
          source: "ApplicationDomains.domain",
        };
      }
    } catch (error) {
      // ignore invalid stored domains and continue
    }
  }

  return { conflict: false };
}

async function validatePrimaryBaseUrl(value, { req }) {
  const normalized = normalizeBaseUrlCandidate(value);
  if (!normalized) {
    throw new Error("Primary base URL must be a valid http or https origin.");
  }

  const collision = await ensureNoCrossTenantBaseUrlCollision({
    tenantId: req.auth.tenantId,
    appId: req.params.appId || null,
    baseUrl: normalized,
  });

  if (collision.conflict) {
    throw new Error("Primary base URL is already used by another tenant.");
  }

  return true;
}

router.get("/", async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT a.app_id, a.name, a.app_type, a.client_type, a.primary_base_url, a.status, a.setup_status,
              a.email_setup_status, a.environment, a.service_status, a.service_stop_reason, a.service_stopped_at,
              tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason,
              a.supports_web, a.supports_mobile, a.client_id, a.client_secret_hash, a.api_credentials_generated_at,
              a.auth_mode, a.allow_central_validation, a.issue_jwt_access_tokens, a.issue_id_tokens, a.allow_revocation_feed,
              a.access_token_ttl_seconds, a.id_token_ttl_seconds, a.refresh_token_ttl_seconds,
              a.web_session_timeout_hours, a.mobile_session_timeout_months, a.require_email_verification, a.created_at
       FROM Applications a
       LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = a.tenant_id
       WHERE a.tenant_id = ?
       ORDER BY a.created_at ASC`,
      [req.auth.tenantId]
    );

    const applications = await Promise.all(
      rows.map(async (row) => {
        const testCredential = await getApplicationTestingApiCredentialSummary({
          appId: row.app_id,
          tenantId: req.auth.tenantId,
        });

        return {
          ...row,
          testApiKeyId: testCredential.apiKeyId,
          apiCredentials: {
            live: {
              apiKeyId: row.client_id || null,
              apiKeySecret: null,
            },
            test: {
              apiKeyId: testCredential.apiKeyId,
              apiKeySecret: null,
            },
          },
          setupProgress: await buildApplicationSetupProgress(row.app_id, req.auth.tenantId),
        };
      })
    );

    res.json({ applications });
  } catch (error) {
    next(error);
  }
});

router.get("/:appId", async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT a.app_id, a.name, a.app_type, a.client_type, a.primary_base_url, a.status, a.setup_status,
              a.email_setup_status, a.environment, a.service_status, a.service_stop_reason, a.service_stopped_at,
              tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason,
              a.supports_web, a.supports_mobile, a.client_id, a.client_secret_hash, a.client_secret_encrypted,
              a.api_credentials_generated_at, a.auth_mode, a.allow_central_validation, a.issue_jwt_access_tokens,
              a.issue_id_tokens, a.allow_revocation_feed, a.access_token_ttl_seconds, a.id_token_ttl_seconds,
              a.refresh_token_ttl_seconds, a.web_session_timeout_hours, a.mobile_session_timeout_months,
              a.require_email_verification, a.created_at, a.updated_at
       FROM Applications a
       LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = a.tenant_id
       WHERE a.tenant_id = ? AND a.app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: "Application not found." });
    }

    const application = rows[0];
    const setupProgress = await buildApplicationSetupProgress(application.app_id, req.auth.tenantId);
    const testCredential = await getApplicationTestingApiCredentialSummary({
      appId: application.app_id,
      tenantId: req.auth.tenantId,
    });

    res.json({
      application: {
        ...application,
        testApiKeyId: testCredential.apiKeyId,
        apiCredentials: {
          live: {
            apiKeyId: application.client_id || null,
            apiKeySecret: null,
          },
          test: {
            apiKeyId: testCredential.apiKeyId,
            apiKeySecret: null,
          },
        },
        setupProgress,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/",
  validate([
    body("name").isString().trim().isLength({ min: 2, max: 255 }).withMessage("App name is required."),
    body("appType")
      .optional()
      .isIn(["web_spa", "traditional_web", "mobile", "backend_api", "machine_to_machine"])
      .withMessage("Invalid app type."),
    body("clientType").optional().isIn(["public", "confidential"]).withMessage("Invalid client type."),
    body("environment").optional().isIn(APPLICATION_ENVIRONMENTS).withMessage("Invalid application environment."),
    body("primaryBaseUrl").optional({ values: "falsy" }).custom(validatePrimaryBaseUrl),
    body("supportsWeb").optional().isBoolean().withMessage("Supports web must be true or false."),
    body("supportsMobile").optional().isBoolean().withMessage("Supports mobile must be true or false."),
    body("authMode").optional().isIn(AUTH_MODES).withMessage("Invalid validation mode."),
    body("allowCentralValidation").optional().isBoolean().withMessage("Central validation must be true or false."),
    body("issueJwtAccessTokens").optional().isBoolean().withMessage("JWT access tokens must be true or false."),
    body("issueIdTokens").optional().isBoolean().withMessage("ID tokens must be true or false."),
    body("allowRevocationFeed").optional().isBoolean().withMessage("Revocation feed must be true or false."),
    body("accessTokenTtlSeconds")
      .optional()
      .isInt(ACCESS_TOKEN_TTL_LIMITS)
      .withMessage(`Access token TTL must be between ${ACCESS_TOKEN_TTL_LIMITS.min} and ${ACCESS_TOKEN_TTL_LIMITS.max} seconds.`),
    body("idTokenTtlSeconds")
      .optional()
      .isInt(ID_TOKEN_TTL_LIMITS)
      .withMessage(`ID token TTL must be between ${ID_TOKEN_TTL_LIMITS.min} and ${ID_TOKEN_TTL_LIMITS.max} seconds.`),
    body("refreshTokenTtlSeconds")
      .optional()
      .isInt(REFRESH_TOKEN_TTL_LIMITS)
      .withMessage(`Refresh token TTL must be between ${REFRESH_TOKEN_TTL_LIMITS.min} and ${REFRESH_TOKEN_TTL_LIMITS.max} seconds.`),
    body("emailSetupStatus").optional().isIn(["required", "skipped", "configured"]).withMessage("Invalid email setup status."),
    body("setupStatus")
      .optional()
      .isIn(["draft", "configuring", "active", "disabled"])
      .withMessage("Invalid setup status."),
    body("requireEmailVerification")
      .optional()
      .isBoolean()
      .withMessage("Require email verification must be true or false."),
  ]),
  async (req, res, next) => {
    let conn = null;
    try {
      conn = await pool.getConnection();
      const {
        name,
        appType = "web_spa",
        clientType = "public",
        environment = "production",
        primaryBaseUrl = null,
        webSessionTimeoutHours = DEFAULT_WEB_SESSION_TIMEOUT_HOURS,
        mobileSessionTimeoutMonths = DEFAULT_MOBILE_SESSION_TIMEOUT_MONTHS,
        requireEmailVerification = true,
        supportsWeb,
        supportsMobile,
        emailSetupStatus = "required",
        setupStatus = "draft",
      } = req.body;

      const normalizedPrimaryBaseUrl = normalizeBaseUrlCandidate(primaryBaseUrl);
      const normalizedEnvironment = normalizeApplicationEnvironment(environment, "production");
      const normalizedSupportFlags = normalizeSupportFlags({
        supportsWeb: supportsWeb !== undefined ? normalizeBoolean(supportsWeb, true) : undefined,
        supportsMobile: supportsMobile !== undefined ? normalizeBoolean(supportsMobile, false) : undefined,
        appType,
      });
      const normalizedSetupStatus = ["draft", "configuring", "active", "disabled"].includes(String(setupStatus || "").trim().toLowerCase())
        ? String(setupStatus).trim().toLowerCase()
        : "draft";
      if (normalizedSetupStatus === "active") {
        return res.status(400).json({ error: "Use the activation route to activate an application." });
      }
      const normalizedEmailSetupStatus = ["required", "skipped", "configured"].includes(String(emailSetupStatus || "").trim().toLowerCase())
        ? String(emailSetupStatus).trim().toLowerCase()
        : "required";
      const normalizedAppType = deriveAppTypeFromSupportFlags({
        supportsWeb: normalizedSupportFlags.supportsWeb,
        supportsMobile: normalizedSupportFlags.supportsMobile,
        fallback: appType,
      });
      const validationConfig = resolveValidationConfig(req.body);
      const normalizedWebSessionTimeoutHours = normalizedSupportFlags.supportsWeb
        ? parseTimeoutValue(webSessionTimeoutHours, {
            label: "Web session timeout",
            min: 1,
            max: 8760,
            fallback: DEFAULT_WEB_SESSION_TIMEOUT_HOURS,
          })
        : DEFAULT_WEB_SESSION_TIMEOUT_HOURS;
      const normalizedMobileSessionTimeoutMonths = normalizedSupportFlags.supportsMobile
        ? parseTimeoutValue(mobileSessionTimeoutMonths, {
            label: "Mobile session timeout",
            min: 1,
            max: 60,
            fallback: DEFAULT_MOBILE_SESSION_TIMEOUT_MONTHS,
          })
        : DEFAULT_MOBILE_SESSION_TIMEOUT_MONTHS;

      await conn.beginTransaction();

      const [result] = await conn.execute(
        `INSERT INTO Applications
          (tenant_id, name, app_type, client_type, primary_base_url, supports_web, supports_mobile, email_setup_status, setup_status,
           environment, auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
           access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds,
           web_session_timeout_hours, mobile_session_timeout_months, require_email_verification, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [
          req.auth.tenantId,
          name.trim(),
          normalizedAppType,
          clientType,
          normalizedPrimaryBaseUrl,
          normalizedSupportFlags.supportsWeb ? 1 : 0,
          normalizedSupportFlags.supportsMobile ? 1 : 0,
          normalizedEmailSetupStatus,
          normalizedSetupStatus,
          normalizedEnvironment,
          validationConfig.authMode,
          validationConfig.allowCentralValidation ? 1 : 0,
          validationConfig.issueJwtAccessTokens ? 1 : 0,
          validationConfig.issueIdTokens ? 1 : 0,
          validationConfig.allowRevocationFeed ? 1 : 0,
          validationConfig.accessTokenTtlSeconds,
          validationConfig.idTokenTtlSeconds,
          validationConfig.refreshTokenTtlSeconds,
          normalizedWebSessionTimeoutHours,
          normalizedMobileSessionTimeoutMonths,
          normalizeBoolean(requireEmailVerification, true),
        ]
      );

      await conn.commit();

      res.status(201).json({
        message: "Application created successfully.",
        application: {
          appId: result.insertId,
          name: name.trim(),
          appType: normalizedAppType,
          clientType,
          environment: normalizedEnvironment,
          primaryBaseUrl: normalizedPrimaryBaseUrl,
          supportsWeb: normalizedSupportFlags.supportsWeb,
          supportsMobile: normalizedSupportFlags.supportsMobile,
          emailSetupStatus: normalizedEmailSetupStatus,
          setupStatus: normalizedSetupStatus,
          authMode: validationConfig.authMode,
          allowCentralValidation: validationConfig.allowCentralValidation,
          issueJwtAccessTokens: validationConfig.issueJwtAccessTokens,
          issueIdTokens: validationConfig.issueIdTokens,
          allowRevocationFeed: validationConfig.allowRevocationFeed,
          accessTokenTtlSeconds: validationConfig.accessTokenTtlSeconds,
          idTokenTtlSeconds: validationConfig.idTokenTtlSeconds,
          refreshTokenTtlSeconds: validationConfig.refreshTokenTtlSeconds,
          webSessionTimeoutHours: normalizedWebSessionTimeoutHours,
          mobileSessionTimeoutMonths: normalizedMobileSessionTimeoutMonths,
          requireEmailVerification: normalizeBoolean(requireEmailVerification, true),
          setupProgress: {
            hasRoles: false,
            roleCount: 0,
            hasBaseUrl: Boolean(normalizedPrimaryBaseUrl),
            hasEmailConfig: normalizedEmailSetupStatus !== "required",
            hasApiCredentials: false,
            readyForActivation: false,
          },
        },
      });
    } catch (error) {
      try {
        if (conn) {
          await conn.rollback();
        }
      } catch (rollbackError) {
        // ignore rollback failures
      }
      next(error);
    } finally {
      if (conn) {
        conn.release();
      }
    }
  }
);

router.post("/:appId/activate", async (req, res, next) => {
  try {
    const [existingRows] = await pool.execute(
      `SELECT app_id, tenant_id, name, primary_base_url, status, setup_status, email_setup_status, client_id, client_secret_hash, client_secret_encrypted
       FROM Applications
       WHERE tenant_id = ? AND app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    if (!existingRows.length) {
      return res.status(404).json({ error: "Application not found." });
    }

    const application = existingRows[0];
    if (application.status === "disabled" || application.setup_status === "disabled") {
      return res.status(409).json({ error: "Disabled applications cannot be activated." });
    }

    const setupProgress = await buildApplicationSetupProgress(application.app_id, req.auth.tenantId);

    if (!setupProgress.hasRoles) {
      return res.status(400).json({ error: "Add at least one role before activation." });
    }

    if (!setupProgress.hasBaseUrl) {
      return res.status(400).json({ error: "Add a valid trusted domain or base URL before activation." });
    }

    if (!setupProgress.hasEmailConfig) {
      return res.status(400).json({ error: "Finish the email setup before generating credentials." });
    }

    const paymentState = await ensureApplicationPaymentReady({
      appId: req.params.appId,
      tenantId: req.auth.tenantId,
    });

    const credentials = await ensureApplicationApiCredentials({
      appId: req.params.appId,
      tenantId: req.auth.tenantId,
    });

    const [rows] = await pool.execute(
      `SELECT app_id, name, app_type, client_type, primary_base_url, status, setup_status, email_setup_status,
              environment, supports_web, supports_mobile, client_id, client_secret_hash, client_secret_encrypted, api_credentials_generated_at,
              auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
              access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds,
              web_session_timeout_hours, mobile_session_timeout_months, require_email_verification, created_at, updated_at
       FROM Applications
       WHERE tenant_id = ? AND app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: req.params.appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.application_activated",
      meta: {
        appId: req.params.appId,
        apiKeyId: credentials?.apiKeyId || null,
        generatedCredentials: Boolean(credentials?.apiKeySecret),
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    const serializedCredentials = serializeActivationCredentials(credentials, rows[0]?.client_id);

    return res.json({
      message: "Application activated successfully.",
      application: {
        ...rows[0],
        apiKeySecret: serializedCredentials.apiKeySecret,
        testApiKeyId: serializedCredentials.testApiKeyId,
        testApiKeySecret: serializedCredentials.testApiKeySecret,
        setupProgress: await buildApplicationSetupProgress(rows[0].app_id, req.auth.tenantId),
        paymentState,
      },
      ...serializedCredentials,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:appId/api-credentials/rotate", async (req, res, next) => {
  try {
    const credentialEnvironment = normalizeApplicationCredentialEnvironment(
      req.body?.environment || req.body?.targetEnvironment
    );
    const [existingRows] = await pool.execute(
      `SELECT app_id, tenant_id, name, primary_base_url, status, setup_status, email_setup_status, client_id, client_secret_hash, client_secret_encrypted
       FROM Applications
       WHERE tenant_id = ? AND app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    if (!existingRows.length) {
      return res.status(404).json({ error: "Application not found." });
    }

    const application = existingRows[0];
    if (application.status !== "active" || application.setup_status !== "active") {
      return res.status(409).json({ error: "API credentials can only be regenerated for active applications." });
    }

    const setupProgress = await buildApplicationSetupProgress(application.app_id, req.auth.tenantId);

    if (!setupProgress.hasRoles) {
      return res.status(400).json({ error: "Add at least one role before regenerating credentials." });
    }

    if (!setupProgress.hasBaseUrl) {
      return res.status(400).json({ error: "Add a valid trusted domain or base URL before regenerating credentials." });
    }

    if (!setupProgress.hasEmailConfig) {
      return res.status(400).json({ error: "Finish the email setup before regenerating credentials." });
    }

    const credentials = await ensureApplicationApiCredentials({
      appId: req.params.appId,
      tenantId: req.auth.tenantId,
      forceRefreshProduction: credentialEnvironment === "production",
      forceRefreshTest: credentialEnvironment === "test",
    });

    const [rows] = await pool.execute(
      `SELECT app_id, name, app_type, client_type, primary_base_url, status, setup_status, email_setup_status,
              environment, supports_web, supports_mobile, client_id, client_secret_hash, client_secret_encrypted, api_credentials_generated_at,
              auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
              access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds,
              web_session_timeout_hours, mobile_session_timeout_months, require_email_verification, created_at, updated_at
       FROM Applications
       WHERE tenant_id = ? AND app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: req.params.appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.application_credentials_rotated",
      meta: {
        appId: req.params.appId,
        environment: credentialEnvironment,
        apiKeyId: credentialEnvironment === "production"
          ? credentials?.apiKeyId || null
          : credentials?.testApiKeyId || null,
        generatedCredentials: credentialEnvironment === "production"
          ? Boolean(credentials?.apiKeySecret)
          : Boolean(credentials?.testApiKeySecret),
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    const serializedCredentials = serializeActivationCredentials(credentials, rows[0]?.client_id);

    return res.json({
      message: `${credentialEnvironment === "production" ? "Production" : "Testing"} API key secret regenerated successfully.`,
      rotatedEnvironment: credentialEnvironment,
      application: {
        ...rows[0],
        apiKeySecret: serializedCredentials.apiKeySecret,
        testApiKeyId: serializedCredentials.testApiKeyId,
        testApiKeySecret: serializedCredentials.testApiKeySecret,
        setupProgress: await buildApplicationSetupProgress(rows[0].app_id, req.auth.tenantId),
      },
      ...serializedCredentials,
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/:appId/api-credentials/verify",
  validate([
    body("environment").optional().isString().trim().notEmpty().withMessage("Credential environment is required."),
    body("apiKeySecret").isString().trim().notEmpty().withMessage("API key secret is required."),
  ]),
  async (req, res, next) => {
    try {
      const credentialEnvironment = normalizeApplicationCredentialEnvironment(
        req.body?.environment || req.body?.targetEnvironment
      );
      const [existingRows] = await pool.execute(
        `SELECT app_id, tenant_id, status, setup_status
         FROM Applications
         WHERE tenant_id = ? AND app_id = ?
         LIMIT 1`,
        [req.auth.tenantId, req.params.appId]
      );

      if (!existingRows.length) {
        return res.status(404).json({ error: "Application not found." });
      }

      const application = existingRows[0];
      if (application.status !== "active" || application.setup_status !== "active") {
        return res.status(409).json({ error: "API credentials can only be verified for active applications." });
      }

      const verification = await verifyApplicationApiCredentialSecret({
        appId: req.params.appId,
        tenantId: req.auth.tenantId,
        environment: credentialEnvironment,
        apiKeySecret: req.body.apiKeySecret,
      });

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.application_credentials_verified",
        meta: {
          appId: req.params.appId,
          environment: credentialEnvironment,
          apiKeyId: verification.apiKeyId || null,
          valid: Boolean(verification.valid),
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: verification.valid ? "API key secret verified." : "API key secret does not match.",
        environment: credentialEnvironment,
        apiKeyId: verification.apiKeyId,
        valid: Boolean(verification.valid),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.put(
  "/:appId",
  validate([
    body("name").optional().isString().trim().isLength({ min: 2, max: 255 }).withMessage("App name is required."),
    body("appType")
      .optional()
      .isIn(["web_spa", "traditional_web", "mobile", "backend_api", "machine_to_machine"])
      .withMessage("Invalid app type."),
    body("clientType").optional().isIn(["public", "confidential"]).withMessage("Invalid client type."),
    body("environment").optional().isIn(APPLICATION_ENVIRONMENTS).withMessage("Invalid application environment."),
    body("primaryBaseUrl").optional({ values: "falsy" }).custom(validatePrimaryBaseUrl),
    body("status").optional().isIn(["active", "disabled"]).withMessage("Invalid application status."),
    body("emailSetupStatus").optional().isIn(["required", "skipped", "configured"]).withMessage("Invalid email setup status."),
    body("setupStatus")
      .optional()
      .isIn(["draft", "configuring", "active", "disabled"])
      .withMessage("Invalid setup status."),
    body("supportsWeb").optional().isBoolean().withMessage("Supports web must be true or false."),
    body("supportsMobile").optional().isBoolean().withMessage("Supports mobile must be true or false."),
    body("authMode").optional().isIn(AUTH_MODES).withMessage("Invalid validation mode."),
    body("allowCentralValidation").optional().isBoolean().withMessage("Central validation must be true or false."),
    body("issueJwtAccessTokens").optional().isBoolean().withMessage("JWT access tokens must be true or false."),
    body("issueIdTokens").optional().isBoolean().withMessage("ID tokens must be true or false."),
    body("allowRevocationFeed").optional().isBoolean().withMessage("Revocation feed must be true or false."),
    body("accessTokenTtlSeconds")
      .optional()
      .isInt(ACCESS_TOKEN_TTL_LIMITS)
      .withMessage(`Access token TTL must be between ${ACCESS_TOKEN_TTL_LIMITS.min} and ${ACCESS_TOKEN_TTL_LIMITS.max} seconds.`),
    body("idTokenTtlSeconds")
      .optional()
      .isInt(ID_TOKEN_TTL_LIMITS)
      .withMessage(`ID token TTL must be between ${ID_TOKEN_TTL_LIMITS.min} and ${ID_TOKEN_TTL_LIMITS.max} seconds.`),
    body("refreshTokenTtlSeconds")
      .optional()
      .isInt(REFRESH_TOKEN_TTL_LIMITS)
      .withMessage(`Refresh token TTL must be between ${REFRESH_TOKEN_TTL_LIMITS.min} and ${REFRESH_TOKEN_TTL_LIMITS.max} seconds.`),
    body("requireEmailVerification")
      .optional()
      .isBoolean()
      .withMessage("Require email verification must be true or false."),
  ]),
  async (req, res, next) => {
    try {
      const [existingRows] = await pool.execute(
        `SELECT app_id, name, app_type, status, setup_status, supports_web, supports_mobile, email_setup_status,
                environment, auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
                access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds
         FROM Applications
         WHERE tenant_id = ? AND app_id = ?
         LIMIT 1`,
        [req.auth.tenantId, req.params.appId]
      );

      if (!existingRows.length) {
        return res.status(404).json({ error: "Application not found." });
      }

      if (
        req.body.setupStatus !== undefined &&
        String(req.body.setupStatus || "").trim().toLowerCase() === "active" &&
        existingRows[0].setup_status !== "active"
      ) {
        return res.status(409).json({ error: "Use the activation route to activate an application." });
      }

      const updates = [];
      const values = [];
      let ignoredTimeoutFieldProvided = false;

      const fieldMap = {
        name: "name",
        clientType: "client_type",
        environment: "environment",
        primaryBaseUrl: "primary_base_url",
        status: "status",
        emailSetupStatus: "email_setup_status",
        setupStatus: "setup_status",
        requireEmailVerification: "require_email_verification",
      };

      for (const [requestKey, columnName] of Object.entries(fieldMap)) {
        if (req.body[requestKey] === undefined) {
          continue;
        }

        let value;
        if (requestKey === "environment") {
          value = normalizeApplicationEnvironment(req.body[requestKey], existingRows[0].environment || "production");
        } else if (requestKey === "name" || requestKey === "status" || requestKey === "setupStatus" || requestKey === "clientType" || requestKey === "emailSetupStatus") {
          value = req.body[requestKey]?.trim?.() || req.body[requestKey];
        } else if (requestKey === "primaryBaseUrl") {
          value = normalizeBaseUrlCandidate(req.body[requestKey]);
        } else if (requestKey === "requireEmailVerification") {
          value = normalizeBoolean(req.body[requestKey], true);
        }

        updates.push(`\`${columnName}\` = ?`);
        values.push(value);
      }

      const supportFlags = resolveApplicationSupportFlags(existingRows[0], req.body);
      const activeSupportFlags =
        supportFlags || {
          supportsWeb: Boolean(existingRows[0].supports_web),
          supportsMobile: Boolean(existingRows[0].supports_mobile),
        };

      if (supportFlags) {
        const normalizedAppType = deriveAppTypeFromSupportFlags({
          supportsWeb: activeSupportFlags.supportsWeb,
          supportsMobile: activeSupportFlags.supportsMobile,
          fallback: String(req.body.appType || existingRows[0].app_type || "web_spa").trim().toLowerCase() || "web_spa",
        });

        updates.push("`app_type` = ?");
        values.push(normalizedAppType);
        updates.push("`supports_web` = ?");
        values.push(activeSupportFlags.supportsWeb ? 1 : 0);
        updates.push("`supports_mobile` = ?");
        values.push(activeSupportFlags.supportsMobile ? 1 : 0);
      }

      if (hasValidationPayload(req.body)) {
        const validationConfig = resolveValidationConfig(req.body, existingRows[0]);
        updates.push("`auth_mode` = ?");
        values.push(validationConfig.authMode);
        updates.push("`allow_central_validation` = ?");
        values.push(validationConfig.allowCentralValidation ? 1 : 0);
        updates.push("`issue_jwt_access_tokens` = ?");
        values.push(validationConfig.issueJwtAccessTokens ? 1 : 0);
        updates.push("`issue_id_tokens` = ?");
        values.push(validationConfig.issueIdTokens ? 1 : 0);
        updates.push("`allow_revocation_feed` = ?");
        values.push(validationConfig.allowRevocationFeed ? 1 : 0);
        updates.push("`access_token_ttl_seconds` = ?");
        values.push(validationConfig.accessTokenTtlSeconds);
        updates.push("`id_token_ttl_seconds` = ?");
        values.push(validationConfig.idTokenTtlSeconds);
        updates.push("`refresh_token_ttl_seconds` = ?");
        values.push(validationConfig.refreshTokenTtlSeconds);
      }

      if (activeSupportFlags.supportsWeb) {
        if (req.body.webSessionTimeoutHours !== undefined) {
          updates.push("`web_session_timeout_hours` = ?");
          values.push(
            parseTimeoutValue(req.body.webSessionTimeoutHours, {
              label: "Web session timeout",
              min: 1,
              max: 8760,
              fallback: DEFAULT_WEB_SESSION_TIMEOUT_HOURS,
            })
          );
        }
      } else if (req.body.webSessionTimeoutHours !== undefined) {
        ignoredTimeoutFieldProvided = true;
      }

      if (activeSupportFlags.supportsMobile) {
        if (req.body.mobileSessionTimeoutMonths !== undefined) {
          updates.push("`mobile_session_timeout_months` = ?");
          values.push(
            parseTimeoutValue(req.body.mobileSessionTimeoutMonths, {
              label: "Mobile session timeout",
              min: 1,
              max: 60,
              fallback: DEFAULT_MOBILE_SESSION_TIMEOUT_MONTHS,
            })
          );
        }
      } else if (req.body.mobileSessionTimeoutMonths !== undefined) {
        ignoredTimeoutFieldProvided = true;
      }

      if (!updates.length) {
        if (ignoredTimeoutFieldProvided) {
          const [rows] = await pool.execute(
            `SELECT app_id, name, app_type, client_type, primary_base_url, status, setup_status, email_setup_status,
                    environment, supports_web, supports_mobile, client_id, client_secret_hash, client_secret_encrypted, api_credentials_generated_at,
                    auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
                    access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds,
                    web_session_timeout_hours, mobile_session_timeout_months, require_email_verification, created_at, updated_at
             FROM Applications
             WHERE tenant_id = ? AND app_id = ?
             LIMIT 1`,
            [req.auth.tenantId, req.params.appId]
          );

          return res.json({
            message: "Application updated successfully.",
            application: {
              ...rows[0],
            },
          });
        }

        return res.status(400).json({ error: "No application fields provided to update." });
      }

      values.push(req.auth.tenantId, req.params.appId);

      await pool.execute(
        `UPDATE Applications
         SET ${updates.join(", ")}
         WHERE tenant_id = ? AND app_id = ?`,
        values
      );

      const nextStatus =
        req.body.status === undefined
          ? existingRows[0].status
          : String(req.body.status || "").trim().toLowerCase();
      const nextSetupStatus =
        req.body.setupStatus === undefined
          ? existingRows[0].setup_status
          : String(req.body.setupStatus || "").trim().toLowerCase();

      const applicationBecameInactive =
        (existingRows[0].status === "active" && nextStatus !== "active") ||
        (existingRows[0].setup_status === "active" && nextSetupStatus !== "active");

      if (nextStatus !== "active" || nextSetupStatus !== "active") {
        await revokeAllForApplication(req.params.appId, {
          reasonCode: "app_disabled",
          reasonDetail: "application_status_or_setup_inactive",
          meta: {
            previousStatus: existingRows[0].status,
            previousSetupStatus: existingRows[0].setup_status,
            nextStatus,
            nextSetupStatus,
          },
        });

        if (applicationBecameInactive) {
          await emitRevocationEvent({
            tenantId: req.auth.tenantId,
            appId: req.params.appId,
            eventType: "app_disabled",
            reasonCode: "app_disabled",
            reasonDetail: "application_status_or_setup_inactive",
            meta: {
              appName: existingRows[0].name,
              previousStatus: existingRows[0].status,
              previousSetupStatus: existingRows[0].setup_status,
              nextStatus,
              nextSetupStatus,
            },
          });
        }
      }

      const [rows] = await pool.execute(
        `SELECT app_id, name, app_type, client_type, primary_base_url, status, setup_status, email_setup_status,
                environment, supports_web, supports_mobile, client_id, client_secret_hash, client_secret_encrypted, api_credentials_generated_at,
                auth_mode, allow_central_validation, issue_jwt_access_tokens, issue_id_tokens, allow_revocation_feed,
                access_token_ttl_seconds, id_token_ttl_seconds, refresh_token_ttl_seconds,
                web_session_timeout_hours, mobile_session_timeout_months, require_email_verification, created_at, updated_at
         FROM Applications
         WHERE tenant_id = ? AND app_id = ?
         LIMIT 1`,
        [req.auth.tenantId, req.params.appId]
      );

      res.json({
        message: "Application updated successfully.",
        application: {
          ...rows[0],
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

router.delete("/:appId", async (req, res, next) => {
  try {
    const [existingRows] = await pool.execute(
      `SELECT app_id, name, status
       FROM Applications
       WHERE tenant_id = ? AND app_id = ?
       LIMIT 1`,
      [req.auth.tenantId, req.params.appId]
    );

    if (!existingRows.length) {
      return res.status(404).json({ error: "Application not found." });
    }

    await revokeAllForApplication(req.params.appId, {
      reasonCode: "app_archived",
      reasonDetail: "application_deleted",
      meta: { appName: existingRows[0].name },
    });

    await emitRevocationEvent({
      tenantId: req.auth.tenantId,
      appId: req.params.appId,
      eventType: "app_archived",
      reasonCode: "app_archived",
      reasonDetail: "application_deleted",
      meta: {
        appId: req.params.appId,
        appName: existingRows[0].name,
      },
    });

    await pool.execute(
      `DELETE FROM Applications
       WHERE tenant_id = ? AND app_id = ?`,
      [req.auth.tenantId, req.params.appId]
    );

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: null,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.application_deleted",
      meta: { appId: req.params.appId, appName: existingRows[0].name },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "Application deleted successfully.",
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
