const PLACEHOLDER_SECRET_VALUES = new Set([
  "change-me",
  "changeme",
  "password",
  "replace-with-32-byte-base64-key",
  "replace-with-32-byte-base64-or-hex-secret",
  "replace-with-db-password",
  "replace-with-email-password",
  "replace-with-razorpay-live-secret",
  "replace-with-razorpay-test-secret",
  "replace-with-smtp-password",
  "replace-with-strong-secret",
  "secret",
  "your-db-password",
  "your-secret",
  "your-secret-here",
]);

const BUILT_IN_FALLBACK_SECRETS = new Set([
  "nexera-email-change",
  "nexera-email-credentials",
  "nexera-login-otp",
  "nexera-password-reset",
  "nexera-signing-key",
  "nexera-signup-verification",
  "nexera-verification",
]);

const SECRET_PLACEHOLDER_PATTERNS = [
  /^replace[-_\s]?with/i,
  /^your[-_\s]/i,
  /change[-_\s]?me/i,
  /placeholder/i,
  /example/i,
];

function normalizeEnvValue(value) {
  const normalized = String(value || "").trim();
  return normalized.replace(/^['"]|['"]$/g, "").trim();
}

function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || env.APP_ENV === "production";
}

function isPlaceholderSecret(value) {
  const normalized = normalizeEnvValue(value);
  if (!normalized) {
    return true;
  }

  const lowercase = normalized.toLowerCase();
  return (
    PLACEHOLDER_SECRET_VALUES.has(lowercase) ||
    BUILT_IN_FALLBACK_SECRETS.has(lowercase) ||
    SECRET_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(normalized))
  );
}

function hasStrongSecret(value, minimumLength = 32) {
  const normalized = normalizeEnvValue(value);
  return normalized.length >= minimumLength && !isPlaceholderSecret(normalized);
}

function normalizeOriginCandidate(value) {
  const trimmed = normalizeEnvValue(value);
  if (!trimmed) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }

    return parsed.origin;
  } catch (error) {
    return null;
  }
}

function splitOriginList(value) {
  return String(value || "")
    .split(",")
    .map((origin) => normalizeOriginCandidate(origin))
    .filter(Boolean);
}

function isLocalHostname(hostname) {
  const normalized = String(hostname || "").trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized.endsWith(".localhost")
  );
}

function isSecureProductionOrigin(origin) {
  const normalized = normalizeOriginCandidate(origin);
  if (!normalized) {
    return false;
  }

  try {
    const parsed = new URL(normalized);
    return parsed.protocol === "https:" && !isLocalHostname(parsed.hostname);
  } catch (error) {
    return false;
  }
}

function validateProductionSecurityConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  if (!isProductionRuntime(env)) {
    return { ok: true, errors, warnings };
  }

  const requiredStrongSecrets = [
    ["JWT_SECRET", 32],
    ["SIGNING_KEY_ENCRYPTION_SECRET", 32],
    ["EMAIL_CREDENTIALS_KEY", 32],
    ["DB_PASSWORD", 12],
  ];

  for (const [key, minimumLength] of requiredStrongSecrets) {
    if (!hasStrongSecret(env[key], minimumLength)) {
      errors.push(`${key} must be configured with a non-placeholder secret.`);
    }
  }

  const optionalSecrets = [
    "EMAIL_PASS",
    "SMTP_PASSWORD",
    "RAZORPAY_KEY_SECRET",
    "SOCIAL_OAUTH_STATE_SECRET",
    "OAUTH_STATE_SECRET",
    "LOGIN_OTP_TOKEN_PEPPER",
    "PASSWORD_RESET_TOKEN_PEPPER",
    "VERIFICATION_TOKEN_PEPPER",
    "EMAIL_CHANGE_TOKEN_PEPPER",
  ];

  for (const key of optionalSecrets) {
    if (normalizeEnvValue(env[key]) && isPlaceholderSecret(env[key])) {
      errors.push(`${key} must not use a placeholder value in production.`);
    }
  }

  const originKeys = ["FRONTEND_URL", "APP_URL", "PUBLIC_APP_URL", "JWT_ISSUER"];
  for (const key of originKeys) {
    const value = normalizeEnvValue(env[key]);
    if (value && !isSecureProductionOrigin(value)) {
      errors.push(`${key} must be an HTTPS production origin.`);
    }
  }

  for (const origin of splitOriginList(env.CORS_ALLOWED_ORIGINS)) {
    if (!isSecureProductionOrigin(origin)) {
      errors.push("CORS_ALLOWED_ORIGINS must contain only HTTPS production origins.");
      break;
    }
  }

  const pepperKeys = [
    "LOGIN_OTP_TOKEN_PEPPER",
    "PASSWORD_RESET_TOKEN_PEPPER",
    "VERIFICATION_TOKEN_PEPPER",
    "EMAIL_CHANGE_TOKEN_PEPPER",
  ];

  for (const key of pepperKeys) {
    if (!normalizeEnvValue(env[key])) {
      warnings.push(`${key} is not set; JWT_SECRET will be used as the token hash pepper.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

function assertProductionSecurityConfig(env = process.env) {
  const result = validateProductionSecurityConfig(env);
  if (!result.ok) {
    throw new Error(`Production security configuration is invalid: ${result.errors.join(" ")}`);
  }

  return result;
}

module.exports = {
  BUILT_IN_FALLBACK_SECRETS,
  PLACEHOLDER_SECRET_VALUES,
  assertProductionSecurityConfig,
  hasStrongSecret,
  isLocalHostname,
  isPlaceholderSecret,
  isProductionRuntime,
  isSecureProductionOrigin,
  normalizeEnvValue,
  normalizeOriginCandidate,
  splitOriginList,
  validateProductionSecurityConfig,
};
