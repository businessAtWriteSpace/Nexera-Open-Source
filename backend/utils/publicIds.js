const crypto = require("crypto");

const TENANT_USER_PUBLIC_ID_PREFIX = "nexera_user_";
const TENANT_USER_PUBLIC_ID_PATTERN = /^nexera_user_[0-9a-f]{32}$/;
const PUBLIC_CLIENT_ID_PREFIX = "nexera_client_";
const PUBLIC_CLIENT_ID_PATTERN = /^nexera_client_[0-9a-f]{32}$/;
const PUBLIC_SESSION_ID_PREFIX = "nexera_session_";
const PUBLIC_SESSION_ID_PATTERN = /^nexera_session_[0-9a-f]{32}$/;
const PUBLIC_ROLE_ID_PREFIX = "nexera_role_";
const PUBLIC_ROLE_ID_PATTERN = /^nexera_role_[0-9a-f]{32}$/;
const PUBLIC_DEVELOPER_ID_PREFIX = "nexera_developer_";
const PUBLIC_DEVELOPER_ID_PATTERN = /^nexera_developer_[0-9a-f]{32}$/;
const PUBLIC_PASSKEY_ID_PREFIX = "nexera_passkey_";
const PUBLIC_PASSKEY_ID_PATTERN = /^nexera_passkey_[0-9a-f]{32}$/;
const PUBLIC_TOTP_FACTOR_ID_PREFIX = "nexera_totp_";
const PUBLIC_TOTP_FACTOR_ID_PATTERN = /^nexera_totp_[0-9a-f]{32}$/;

function generatePublicTenantUserId() {
  return `${TENANT_USER_PUBLIC_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicTenantUserId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return TENANT_USER_PUBLIC_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicClientId() {
  return `${PUBLIC_CLIENT_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicClientId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_CLIENT_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicSessionId() {
  return `${PUBLIC_SESSION_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicSessionId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_SESSION_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicRoleId() {
  return `${PUBLIC_ROLE_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicRoleId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_ROLE_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicDeveloperId() {
  return `${PUBLIC_DEVELOPER_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicDeveloperId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_DEVELOPER_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicPasskeyId() {
  return `${PUBLIC_PASSKEY_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicPasskeyId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_PASSKEY_ID_PATTERN.test(normalized) ? normalized : null;
}

function generatePublicTotpFactorId() {
  return `${PUBLIC_TOTP_FACTOR_ID_PREFIX}${crypto.randomUUID().replace(/-/g, "")}`;
}

function normalizePublicTotpFactorId(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return PUBLIC_TOTP_FACTOR_ID_PATTERN.test(normalized) ? normalized : null;
}

module.exports = {
  TENANT_USER_PUBLIC_ID_PREFIX,
  generatePublicTenantUserId,
  PUBLIC_CLIENT_ID_PREFIX,
  generatePublicClientId,
  normalizePublicTenantUserId,
  normalizePublicClientId,
  PUBLIC_SESSION_ID_PREFIX,
  generatePublicSessionId,
  normalizePublicSessionId,
  PUBLIC_ROLE_ID_PREFIX,
  generatePublicRoleId,
  normalizePublicRoleId,
  PUBLIC_DEVELOPER_ID_PREFIX,
  generatePublicDeveloperId,
  normalizePublicDeveloperId,
  PUBLIC_PASSKEY_ID_PREFIX,
  generatePublicPasskeyId,
  normalizePublicPasskeyId,
  PUBLIC_TOTP_FACTOR_ID_PREFIX,
  generatePublicTotpFactorId,
  normalizePublicTotpFactorId,
};
