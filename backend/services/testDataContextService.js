const jwt = require("jsonwebtoken");

const TEST_DATA_CONTEXT_HEADER = "X-Nexera-Test-Context";
const TEST_DATA_CONTEXT_BODY_FIELD = "testContext";
const TEST_DATA_CONTEXT_TYPE = "nexera_test_data_context";
const DEFAULT_CONTEXT_TOKEN_SECONDS = 12 * 60 * 60;
const DEFAULT_TEST_DATA_RETENTION_DAYS = 7;

function normalizeInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getTestDataRetentionDays(env = process.env) {
  return normalizeInteger(env.TEST_DATA_RETENTION_DAYS, DEFAULT_TEST_DATA_RETENTION_DAYS);
}

function getTestContextTokenSeconds(env = process.env) {
  return normalizeInteger(env.TEST_DATA_CONTEXT_TOKEN_SECONDS, DEFAULT_CONTEXT_TOKEN_SECONDS);
}

function getJwtSecret() {
  return String(process.env.JWT_SECRET || "").trim();
}

function getTestDataExpiresAt(now = new Date()) {
  return new Date(now.getTime() + getTestDataRetentionDays() * 24 * 60 * 60 * 1000);
}

function asDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getRowTestDataExpiresAt(row, now = new Date()) {
  if (!row || !Number(row.created_via_test_credentials || row.createdViaTestCredentials || 0)) {
    return null;
  }

  return asDate(row.test_data_expires_at || row.testDataExpiresAt) ||
    new Date((asDate(row.created_at || row.createdAt) || now).getTime() + getTestDataRetentionDays() * 24 * 60 * 60 * 1000);
}

function capTestDataMarkerToUser(marker, user) {
  if (!marker?.createdViaTestCredentials) {
    return marker;
  }

  const userExpiresAt = getRowTestDataExpiresAt(user);
  const markerExpiresAt = asDate(marker.testDataExpiresAt);
  if (!userExpiresAt || !markerExpiresAt || userExpiresAt.getTime() >= markerExpiresAt.getTime()) {
    return marker;
  }

  return {
    ...marker,
    testDataExpiresAt: userExpiresAt,
  };
}

function isTestCredential(apiKey = {}) {
  const environment = String(apiKey.environment || "").trim().toLowerCase();
  const apiKeyId = String(apiKey.apiKeyId || apiKey.api_key_id || "").trim().toLowerCase();
  const credentialSource = String(apiKey.credentialSource || "").trim().toLowerCase();

  return Boolean(
    apiKey.testCredential ||
      environment === "development" ||
      environment === "staging" ||
      environment === "test" ||
      apiKeyId.startsWith("nexera_test_") ||
      credentialSource.includes("sandbox")
  );
}

function createTestDataContextToken(apiKey = {}) {
  if (!isTestCredential(apiKey)) {
    return null;
  }

  const secret = getJwtSecret();
  if (!secret) {
    return null;
  }

  const expiresInSeconds = getTestContextTokenSeconds();
  const payload = {
    typ: TEST_DATA_CONTEXT_TYPE,
    tenant_id: Number(apiKey.tenantId || apiKey.tenant_id || 0) || null,
    app_id: Number(apiKey.appId || apiKey.app_id || 0) || null,
    api_key_id: String(apiKey.apiKeyId || apiKey.api_key_id || "").trim() || null,
    credential_environment: "test",
  };

  return {
    token: jwt.sign(payload, secret, { expiresIn: expiresInSeconds }),
    expiresInSeconds,
    retentionDays: getTestDataRetentionDays(),
    headerName: TEST_DATA_CONTEXT_HEADER,
    bodyField: TEST_DATA_CONTEXT_BODY_FIELD,
  };
}

function readTestDataContextToken(req) {
  return String(
    req?.get?.(TEST_DATA_CONTEXT_HEADER) ||
      req?.get?.(TEST_DATA_CONTEXT_HEADER.toLowerCase()) ||
      req?.body?.[TEST_DATA_CONTEXT_BODY_FIELD] ||
      req?.body?.test_context ||
      ""
  ).trim();
}

function resolveTestDataContext(req, { tenantId = null, appId = null } = {}) {
  const token = readTestDataContextToken(req);
  const secret = getJwtSecret();

  if (!token || !secret) {
    return null;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (error) {
    return null;
  }

  if (decoded?.typ !== TEST_DATA_CONTEXT_TYPE) {
    return null;
  }

  const tokenTenantId = Number(decoded.tenant_id || 0) || null;
  const tokenAppId = Number(decoded.app_id || 0) || null;

  if (tenantId && tokenTenantId && Number(tenantId) !== tokenTenantId) {
    return null;
  }

  if (appId && tokenAppId && Number(appId) !== tokenAppId) {
    return null;
  }

  return {
    testCredential: true,
    tenantId: tokenTenantId,
    appId: tokenAppId,
    apiKeyId: decoded.api_key_id || null,
    retentionDays: getTestDataRetentionDays(),
  };
}

function getRequestTestDataMarker(req, scope = {}) {
  const context = req?.nexeraTestDataContext || resolveTestDataContext(req, scope);

  if (req && context) {
    req.nexeraTestDataContext = context;
  }

  if (!context) {
    return {
      createdViaTestCredentials: false,
      testDataExpiresAt: null,
      context: null,
    };
  }

  return {
    createdViaTestCredentials: true,
    testDataExpiresAt: getTestDataExpiresAt(),
    context,
  };
}

module.exports = {
  DEFAULT_TEST_DATA_RETENTION_DAYS,
  TEST_DATA_CONTEXT_BODY_FIELD,
  TEST_DATA_CONTEXT_HEADER,
  capTestDataMarkerToUser,
  createTestDataContextToken,
  getRowTestDataExpiresAt,
  getRequestTestDataMarker,
  getTestDataExpiresAt,
  getTestDataRetentionDays,
  isTestCredential,
  resolveTestDataContext,
};
