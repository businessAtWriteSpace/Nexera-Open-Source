const test = require("node:test");
const assert = require("node:assert/strict");
const {
  assertProductionSecurityConfig,
  hasStrongSecret,
  isPlaceholderSecret,
  isSecureProductionOrigin,
  validateProductionSecurityConfig,
} = require("../utils/securityConfig");
const {
  DEFAULT_PUBLIC_BASE_URL,
  buildPublicUrl,
  normalizePublicBaseUrl,
} = require("../utils/publicBaseUrl");

function createProductionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    APP_ENV: "production",
    JWT_SECRET: "jwt-secret-value-with-more-than-32-characters",
    SIGNING_KEY_ENCRYPTION_SECRET: "signing-secret-value-with-more-than-32-chars",
    EMAIL_CREDENTIALS_KEY: "email-credential-key-with-more-than-32-chars",
    DB_PASSWORD: "database-password-value",
    FRONTEND_URL: "https://nexera.example.com",
    APP_URL: "https://nexera.example.com",
    PUBLIC_APP_URL: "https://nexera.example.com",
    JWT_ISSUER: "https://nexera.example.com",
    CORS_ALLOWED_ORIGINS: "https://nexera.example.com,https://www.nexera.example.com",
    LOGIN_OTP_TOKEN_PEPPER: "login-otp-pepper-value-with-more-than-32",
    PASSWORD_RESET_TOKEN_PEPPER: "password-reset-pepper-value-with-more-than-32",
    VERIFICATION_TOKEN_PEPPER: "verification-pepper-value-with-more-than-32",
    EMAIL_CHANGE_TOKEN_PEPPER: "email-change-pepper-value-with-more-than-32",
    ...overrides,
  };
}

test("non-production runtime does not reject placeholder example values", () => {
  const result = validateProductionSecurityConfig({
    NODE_ENV: "development",
    JWT_SECRET: "replace-with-strong-secret",
    FRONTEND_URL: "http://localhost:5173",
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test("production runtime rejects placeholder or short core secrets", () => {
  const result = validateProductionSecurityConfig(
    createProductionEnv({
      JWT_SECRET: "replace-with-strong-secret",
      SIGNING_KEY_ENCRYPTION_SECRET: "short",
    })
  );

  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("JWT_SECRET")));
  assert.ok(result.errors.some((message) => message.includes("SIGNING_KEY_ENCRYPTION_SECRET")));
});

test("production runtime only accepts HTTPS non-local origins", () => {
  assert.equal(isSecureProductionOrigin("https://nexera.example.com"), true);
  assert.equal(isSecureProductionOrigin("http://nexera.example.com"), false);
  assert.equal(isSecureProductionOrigin("https://localhost:5173"), false);

  const result = validateProductionSecurityConfig(
    createProductionEnv({
      FRONTEND_URL: "http://localhost:5173",
      CORS_ALLOWED_ORIGINS: "https://nexera.example.com,http://localhost:5005",
    })
  );

  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes("FRONTEND_URL")));
  assert.ok(result.errors.some((message) => message.includes("CORS_ALLOWED_ORIGINS")));
});

test("production runtime accepts strong secrets and HTTPS origins", () => {
  assert.equal(isPlaceholderSecret("nexera-signing-key"), true);
  assert.equal(hasStrongSecret("strong-secret-value-with-more-than-32-characters"), true);
  assert.doesNotThrow(() => assertProductionSecurityConfig(createProductionEnv()));
});

test("public verification URLs use the operator's configured hostname", () => {
  const originalIssuer = process.env.JWT_ISSUER;
  const originalPublicUrl = process.env.PUBLIC_APP_URL;
  const originalAppUrl = process.env.APP_URL;

  try {
    process.env.JWT_ISSUER = "nexera.example.invalid";
    delete process.env.PUBLIC_APP_URL;
    delete process.env.APP_URL;

    assert.equal(normalizePublicBaseUrl(), DEFAULT_PUBLIC_BASE_URL);
    assert.equal(normalizePublicBaseUrl("nexera.example.invalid"), "https://nexera.example.invalid");
    assert.equal(buildPublicUrl("/public/api/v1/.well-known/jwks.json"), "https://nexera.example.invalid/public/api/v1/.well-known/jwks.json");
  } finally {
    if (originalIssuer === undefined) {
      delete process.env.JWT_ISSUER;
    } else {
      process.env.JWT_ISSUER = originalIssuer;
    }

    if (originalPublicUrl === undefined) {
      delete process.env.PUBLIC_APP_URL;
    } else {
      process.env.PUBLIC_APP_URL = originalPublicUrl;
    }

    if (originalAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = originalAppUrl;
    }
  }
});
