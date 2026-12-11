const crypto = require("crypto");

const TEST_ENVIRONMENTS = new Set(["development", "staging", "test", "testing", "sandbox"]);

function normalizeCredentialEnvironment(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return TEST_ENVIRONMENTS.has(normalized) ? "test" : "live";
}

function randomCredentialSegment(length = 11) {
  let value = "";

  while (value.length < length) {
    value += crypto
      .randomBytes(8)
      .toString("base64url")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  return value.slice(0, length);
}

function generateApiKeyId(environment = "production") {
  const environmentLabel = normalizeCredentialEnvironment(environment);
  return `nexera_${environmentLabel}_${randomCredentialSegment()}`;
}

function generateApiKeySecret(environment = "production") {
  const environmentLabel = normalizeCredentialEnvironment(environment);
  return `sk_${environmentLabel}_${crypto.randomBytes(32).toString("base64url")}`;
}

function isLegacyApiKeyId(value) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    return true;
  }

  if (normalized.startsWith("app_")) {
    return true;
  }

  if (normalized.startsWith("key_")) {
    return true;
  }

  return normalized.startsWith("nexera_") &&
    !normalized.startsWith("nexera_live_") &&
    !normalized.startsWith("nexera_test_");
}

module.exports = {
  generateApiKeyId,
  generateApiKeySecret,
  isLegacyApiKeyId,
  normalizeCredentialEnvironment,
};
