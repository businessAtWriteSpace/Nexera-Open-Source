const bcrypt = require("bcryptjs");
const pool = require("../config/db");
const { safeParseJson, touchApplicationApiKeyUsage } = require("../services/apiKeyService");
const { touchSandboxApplicationApiKeyUsage } = require("../services/sandboxApiKeyService");

const INTEGRATION_SCOPE_WILDCARDS = new Set(["*", "integration:*"]);

async function closeCredentialPools() {
  return undefined;
}

function parseBasicAuth(req) {
  const authorization = req.get("authorization") || "";
  const [scheme, encoded] = authorization.split(" ");

  if (!scheme || !encoded) {
    return {};
  }

  try {
    const normalizedScheme = scheme.toLowerCase();
    const decoded =
      normalizedScheme === "basic"
        ? Buffer.from(encoded, "base64").toString("utf8")
        : normalizedScheme === "nexeraapikey"
          ? encoded
          : "";

    if (!decoded) {
      return {};
    }

    const separatorIndex = decoded.indexOf(":");
    if (separatorIndex === -1) {
      return {};
    }

    return {
      id: decoded.slice(0, separatorIndex),
      secret: decoded.slice(separatorIndex + 1),
    };
  } catch (error) {
    return {};
  }
}

function normalizePermissionScopes(value) {
  const parsed = safeParseJson(value);
  if (!Array.isArray(parsed)) {
    return null;
  }

  return parsed
    .map((scope) => String(scope || "").trim())
    .filter(Boolean);
}

function normalizeHostname(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\[(::1)\]$/, "$1")
    .replace(/\.$/, "");
}

function normalizeOriginValue(value) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(String(value).trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }

    return {
      origin: parsed.origin.toLowerCase(),
      protocol: parsed.protocol,
      hostname: normalizeHostname(parsed.hostname),
      port: parsed.port,
    };
  } catch (error) {
    return null;
  }
}

function normalizeBaseUrlOrigin(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim();
  if (!raw) {
    return null;
  }

  return normalizeOriginValue(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
}

function normalizeRegisteredDomain(value) {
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

    return normalizeHostname(parsed.hostname);
  } catch (error) {
    return null;
  }
}

function getRequestSourceOrigin(req) {
  const originHeader = req.get("origin");
  if (originHeader) {
    const normalizedOrigin = normalizeOriginValue(originHeader);
    return normalizedOrigin
      ? { present: true, source: "origin", ...normalizedOrigin }
      : { present: true, source: "origin", invalid: true };
  }

  const refererHeader = req.get("referer") || req.get("referrer");
  if (refererHeader) {
    const normalizedReferer = normalizeOriginValue(refererHeader);
    return normalizedReferer
      ? { present: true, source: "referer", ...normalizedReferer }
      : { present: true, source: "referer", invalid: true };
  }

  return { present: false };
}

function hostMatchesRegisteredDomain(hostname, registeredDomain) {
  const normalizedHost = normalizeHostname(hostname);
  const normalizedDomain = normalizeHostname(registeredDomain);
  if (!normalizedHost || !normalizedDomain) {
    return false;
  }

  if (normalizedDomain.startsWith("*.")) {
    const suffix = normalizedDomain.slice(1);
    return normalizedHost.endsWith(suffix) && normalizedHost !== normalizedDomain.slice(2);
  }

  return normalizedHost === normalizedDomain;
}

function addRegisteredOrigin(registry, value) {
  const normalized = normalizeBaseUrlOrigin(value);
  if (!normalized) {
    return;
  }

  registry.origins.add(normalized.origin);
}

function addRegisteredDomain(registry, value) {
  const domain = normalizeRegisteredDomain(value);
  if (domain) {
    registry.domains.add(domain);
  }
}

function collectApplicationOriginJson(registry, value) {
  const parsed = safeParseJson(value);
  if (!Array.isArray(parsed)) {
    return;
  }

  for (const item of parsed) {
    const originValue = typeof item === "string"
      ? item
      : item?.origin || item?.allowed_origin || item?.allowedOrigin || null;
    addRegisteredOrigin(registry, originValue);
  }
}

async function getRegisteredApplicationSources(connection, apiKeyRow) {
  const registry = {
    origins: new Set(),
    domains: new Set(),
  };

  addRegisteredOrigin(registry, apiKeyRow?.primary_base_url);
  collectApplicationOriginJson(registry, apiKeyRow?.allowed_origins_json);

  const [originRows] = await connection.execute(
    `SELECT allowed_origin
     FROM ApplicationAllowedOrigins
     WHERE app_id = ?
       AND status = 'active'`,
    [apiKeyRow.app_id]
  );

  for (const row of originRows) {
    addRegisteredOrigin(registry, row.allowed_origin);
  }

  const [domainRows] = await connection.execute(
    `SELECT domain
     FROM ApplicationDomains
     WHERE app_id = ?
       AND status = 'active'`,
    [apiKeyRow.app_id]
  );

  for (const row of domainRows) {
    addRegisteredDomain(registry, row.domain);
  }

  return registry;
}

function sourceMatchesRegisteredSources(sourceOrigin, registry) {
  if (!sourceOrigin?.origin || sourceOrigin.invalid) {
    return false;
  }

  if (registry.origins.has(sourceOrigin.origin)) {
    return true;
  }

  if (sourceOrigin.protocol !== "https:" || sourceOrigin.port) {
    return false;
  }

  for (const registeredDomain of registry.domains) {
    if (hostMatchesRegisteredDomain(sourceOrigin.hostname, registeredDomain)) {
      return true;
    }
  }

  return false;
}

async function evaluateApiKeyRequestSource({ req, apiKeyRow, credentialConnection }) {
  const requestSource = getRequestSourceOrigin(req);
  if (!requestSource.present) {
    return { allowed: true, reason: "request_source_not_browser" };
  }

  if (requestSource.invalid) {
    return {
      allowed: false,
      reason: "api_key_origin_invalid",
      error: "API key request origin is invalid.",
    };
  }

  const testKey = isTestApiKeyRow(apiKeyRow);

  if (testKey) {
    return { allowed: true, reason: "test_api_key_origin_allowed" };
  }

  const registeredSources = await getRegisteredApplicationSources(credentialConnection, apiKeyRow);
  if (!sourceMatchesRegisteredSources(requestSource, registeredSources)) {
    return {
      allowed: false,
      reason: "api_key_origin_denied",
      error: "API key is not allowed from this request origin.",
    };
  }

  return { allowed: true, reason: "api_key_origin_allowed" };
}

function hasApiKeyScope(apiKey, requiredScope) {
  if (!apiKey) {
    return false;
  }

  if (!requiredScope) {
    return true;
  }

  if (apiKey?.credentialSource === "application_primary_credentials") {
    return true;
  }

  const scopes = Array.isArray(apiKey?.permissionScopes) ? apiKey.permissionScopes : null;
  if (!scopes || scopes.length === 0) {
    return true;
  }

  return scopes.some((scope) => scope === requiredScope || INTEGRATION_SCOPE_WILDCARDS.has(scope));
}

function requireApiKeyScope(requiredScope) {
  return (req, res, next) => {
    if (hasApiKeyScope(req.apiKey, requiredScope)) {
      return next();
    }

    return res.status(403).json({
      error: "API key scope is not allowed for this endpoint.",
      reason_code: "api_key_scope_denied",
      required_scope: requiredScope,
    });
  };
}

function isTestApiKeyRow(apiKeyRow) {
  const environment = String(apiKeyRow?.environment || "").trim().toLowerCase();
  const apiKeyId = String(apiKeyRow?.api_key_id || "").trim().toLowerCase();

  return environment === "development" ||
    environment === "staging" ||
    environment === "test" ||
    apiKeyId.startsWith("nexera_test_");
}

async function findApplicationApiKey(connection, apiKeyId) {
  const [rows] = await connection.execute(
    `SELECT ak.api_key_record_id, ak.api_key_id, ak.tenant_id, ak.app_id, ak.name,
            ak.api_key_secret_hash, ak.status, ak.environment,
            ak.permission_scope_json,
            a.primary_base_url, a.allowed_origins_json,
            a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status,
            a.service_stop_reason AS app_service_stop_reason
     FROM ApplicationApiKeys ak
     INNER JOIN Applications a ON a.app_id = ak.app_id
     WHERE ak.api_key_id = ?
     LIMIT 1`,
    [apiKeyId]
  );

  return rows[0] || null;
}

async function findSandboxApplicationApiKey(connection, apiKeyId) {
  const [rows] = await connection.execute(
    `SELECT sak.sandbox_api_key_id AS api_key_record_id,
            sak.sandbox_api_key_id,
            sak.api_key_id,
            sak.tenant_id,
            sak.app_id,
            'Testing API key' AS name,
            sak.api_key_secret_hash,
            sak.status,
            'staging' AS environment,
            sak.permission_scope_json,
            a.primary_base_url, a.allowed_origins_json,
            a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status,
            a.service_stop_reason AS app_service_stop_reason
     FROM SandboxApplicationApiKeys sak
     INNER JOIN Applications a ON a.app_id = sak.app_id AND a.tenant_id = sak.tenant_id
     WHERE sak.api_key_id = ?
     LIMIT 1`,
    [apiKeyId]
  );

  return rows[0] || null;
}

async function findApplicationPrimaryCredential(connection, apiKeyId) {
  const [rows] = await connection.execute(
    `SELECT NULL AS api_key_record_id, a.client_id AS api_key_id, a.tenant_id, a.app_id,
            CONCAT(a.name, ' primary API key') AS name,
            a.client_secret_hash AS api_key_secret_hash, 'active' AS status, a.environment,
            NULL AS permission_scope_json,
            a.primary_base_url, a.allowed_origins_json,
            a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status,
            a.service_stop_reason AS app_service_stop_reason
     FROM Applications a
     WHERE a.client_id = ?
     LIMIT 1`,
    [apiKeyId]
  );

  return rows[0] || null;
}

async function getActiveDatabaseApplicationState({ tenantId, appId }) {
  const [rows] = await pool.execute(
    `SELECT status, setup_status, service_status, service_stop_reason
     FROM Applications
     WHERE tenant_id = ?
       AND app_id = ?
     LIMIT 1`,
    [tenantId, appId]
  );

  return rows[0] || null;
}

async function authenticateApiKey(req, res, next) {
  try {
    const basicAuth = parseBasicAuth(req);
    const apiKeyId =
      req.get("x-api-key-id") ||
      req.get("x-nexera-api-key-id") ||
      req.get("x-api-key") ||
      req.body?.client_id ||
      req.body?.clientId ||
      basicAuth.id ||
      null;
    const apiKeySecret =
      req.get("x-api-key-secret") ||
      req.get("x-nexera-api-key-secret") ||
      req.body?.client_secret ||
      req.body?.clientSecret ||
      basicAuth.secret ||
      null;

    if (!apiKeyId || !apiKeySecret) {
      return res.status(401).json({ error: "API key credentials are required." });
    }

    const credentialConnection = pool;
    const requestedTestCredential = String(apiKeyId || "").trim().toLowerCase().startsWith("nexera_test_");
    let apiKeyRow = requestedTestCredential
      ? await findSandboxApplicationApiKey(credentialConnection, apiKeyId)
      : await findApplicationApiKey(credentialConnection, apiKeyId);

    if (!apiKeyRow && !requestedTestCredential) {
      apiKeyRow = await findApplicationPrimaryCredential(pool, apiKeyId);
    }

    if (!apiKeyRow || apiKeyRow.status !== "active") {
      return res.status(401).json({ error: "Invalid API key credentials." });
    }

    if (!apiKeyRow.api_key_secret_hash) {
      return res.status(401).json({ error: "Invalid API key credentials." });
    }

    const testCredential = isTestApiKeyRow(apiKeyRow);

    if (apiKeyRow.app_status !== "active" || apiKeyRow.app_setup_status !== "active") {
      return res.status(403).json({ error: "This application is disabled." });
    }

    if (apiKeyRow.app_service_status === "stopped") {
      return res.status(402).json({ error: "This application is temporarily suspended for billing." });
    }

    if (requestedTestCredential && !testCredential) {
      return res.status(401).json({ error: "Invalid API key credentials." });
    }

    const isValidSecret = await bcrypt.compare(apiKeySecret, apiKeyRow.api_key_secret_hash);
    if (!isValidSecret) {
      return res.status(401).json({ error: "Invalid API key credentials." });
    }

    const sourceDecision = await evaluateApiKeyRequestSource({
      req,
      apiKeyRow,
      credentialConnection,
    });
    if (!sourceDecision.allowed) {
      return res.status(403).json({
        error: sourceDecision.error,
        reason_code: sourceDecision.reason,
      });
    }

    if (apiKeyRow.api_key_record_id && !testCredential) {
      await touchApplicationApiKeyUsage({
        apiKeyId: apiKeyRow.api_key_id,
        usedAt: new Date(),
      });
    } else if (apiKeyRow.api_key_record_id && testCredential) {
      await touchSandboxApplicationApiKeyUsage({
        connection: credentialConnection,
        apiKeyId: apiKeyRow.api_key_id,
        usedAt: new Date(),
      });
    }

    req.apiKey = {
      apiKeyRecordId: testCredential ? null : apiKeyRow.api_key_record_id,
      apiKeyId: apiKeyRow.api_key_id,
      credentialSource: testCredential
        ? "sandbox_application_api_key"
        : apiKeyRow.api_key_record_id
          ? "application_api_key"
          : "application_primary_credentials",
      tenantId: apiKeyRow.tenant_id,
      appId: apiKeyRow.app_id,
      name: apiKeyRow.name,
      environment: apiKeyRow.environment,
      testCredential,
      permissionScopes: apiKeyRow.api_key_record_id ? normalizePermissionScopes(apiKeyRow.permission_scope_json) : ["*"],
    };

    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = authenticateApiKey;
module.exports.closeCredentialPools = closeCredentialPools;
module.exports.hasApiKeyScope = hasApiKeyScope;
module.exports.requireApiKeyScope = requireApiKeyScope;
