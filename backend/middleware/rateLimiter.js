const crypto = require("crypto");
const rateLimit = require("express-rate-limit");

function parsePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePositiveEnv(keys, fallback) {
  const envKeys = Array.isArray(keys) ? keys : [keys];
  for (const key of envKeys) {
    const parsed = parsePositiveInteger(process.env[key], null);
    if (parsed) {
      return parsed;
    }
  }
  return fallback;
}

function normalizeSecret(value) {
  return String(value || "").trim();
}

function secretsMatch(candidate, expected) {
  const normalizedCandidate = normalizeSecret(candidate);
  const normalizedExpected = normalizeSecret(expected);
  if (!normalizedCandidate || !normalizedExpected) return false;

  const candidateBuffer = Buffer.from(normalizedCandidate);
  const expectedBuffer = Buffer.from(normalizedExpected);
  return candidateBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(candidateBuffer, expectedBuffer);
}

function fullTestRunId(req) {
  return String(req.get("x-nexera-full-test-run") || "")
    .trim()
    .replace(/[^a-zA-Z0-9_.:-]/g, "")
    .slice(0, 128);
}

function isTrustedFullTestRequest(req) {
  const expectedSecret = normalizeSecret(process.env.RATE_LIMIT_FULL_TEST_SECRET);
  if (!expectedSecret) return false;

  const userAgent = String(req.get("user-agent") || "").toLowerCase();
  if (!userAgent.includes("vendora-auth-full-test")) return false;
  if (!fullTestRunId(req)) return false;

  return secretsMatch(req.get("x-nexera-full-test-secret"), expectedSecret);
}

function normalizeRateLimitKeyPart(value) {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 256);

  return normalized || "none";
}

function hashedRateLimitKey(namespace, parts = []) {
  const secret = normalizeSecret(process.env.RATE_LIMIT_KEY_SECRET || process.env.JWT_SECRET || "nexera-rate-limit");
  const key = [namespace, ...parts].map(normalizeRateLimitKeyPart).join("|");
  return crypto.createHmac("sha256", secret).update(key).digest("base64url");
}

function bodyValue(req, names) {
  const body = req.body || {};
  for (const name of names) {
    if (body[name] !== undefined && body[name] !== null) {
      return body[name];
    }
  }
  return null;
}

function queryValue(req, names) {
  const query = req.query || {};
  for (const name of names) {
    if (query[name] !== undefined && query[name] !== null) {
      return query[name];
    }
  }
  return null;
}

function headerValue(req, names) {
  if (typeof req.get !== "function") {
    return null;
  }

  for (const name of names) {
    const value = req.get(name);
    if (value !== undefined && value !== null && String(value).trim()) {
      return value;
    }
  }
  return null;
}

function readEmail(req) {
  return bodyValue(req, ["email", "newEmail", "new_email", "currentEmail", "current_email"]);
}

function readNewEmail(req) {
  return bodyValue(req, ["newEmail", "new_email", "email"]);
}

function readClientId(req) {
  return bodyValue(req, ["clientId", "client_id", "appClientId", "app_client_id"]);
}

function readRoleIdentifier(req) {
  return bodyValue(req, [
    "publicRoleId",
    "public_role_id",
    "roleId",
    "role_id",
    "roleCode",
    "role_code",
  ]);
}

function readRole(req) {
  return bodyValue(req, ["role", "userRole", "user_role"]) || req.auth?.role || null;
}

function readResetToken(req) {
  return bodyValue(req, ["token", "resetToken", "reset_token"]);
}

function readApiKeyId(req) {
  return (
    headerValue(req, ["x-api-key-id", "x-nexera-api-key-id"]) ||
    queryValue(req, ["apiKeyId", "api_key_id", "clientId", "client_id"]) ||
    bodyValue(req, ["apiKeyId", "api_key_id", "clientId", "client_id"])
  );
}

function readAuthSubject(req) {
  const auth = req.auth || {};
  return [
    auth.role,
    auth.tenantId || auth.tenant_id,
    auth.appId || auth.app_id,
    auth.userId || auth.user_id,
    auth.tenantRoleId || auth.tenant_role_id,
    auth.publicSessionId || auth.public_session_id || auth.sessionId || auth.session_id,
  ];
}

function createTargetLimiter({
  namespace,
  maxEnv,
  defaultMax,
  keyParts,
  message = "Too many requests for this target. Please wait before trying again.",
}) {
  return rateLimit({
    windowMs: parsePositiveEnv(["RATE_LIMIT_TARGET_WINDOW_MS"], 15 * 60 * 1000),
    limit: parsePositiveEnv([maxEnv], defaultMax),
    keyGenerator: (req) => hashedRateLimitKey(namespace, keyParts(req)),
    skip: isTrustedFullTestRequest,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: message },
  });
}

const fullTestLimiter = rateLimit({
  windowMs: parsePositiveInteger(process.env.RATE_LIMIT_FULL_TEST_WINDOW_MS, 15 * 60 * 1000),
  limit: parsePositiveInteger(process.env.RATE_LIMIT_FULL_TEST_MAX, 2000),
  keyGenerator: (req) => fullTestRunId(req),
  skip: (req) => !isTrustedFullTestRequest(req),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many full-test requests. Please try again later." },
});

const globalLimiter = rateLimit({
  windowMs: parsePositiveInteger(process.env.RATE_LIMIT_GLOBAL_WINDOW_MS, 15 * 60 * 1000),
  limit: parsePositiveInteger(process.env.RATE_LIMIT_GLOBAL_MAX, 500),
  skip: isTrustedFullTestRequest,
  standardHeaders: true,
  legacyHeaders: false,
});

const authLimiter = rateLimit({
  windowMs: parsePositiveInteger(process.env.RATE_LIMIT_AUTH_WINDOW_MS, 15 * 60 * 1000),
  limit: parsePositiveInteger(process.env.RATE_LIMIT_AUTH_MAX, 120),
  skip: isTrustedFullTestRequest,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Please try again later." },
});

const apiKeyLimiter = rateLimit({
  windowMs: parsePositiveInteger(process.env.RATE_LIMIT_API_KEY_WINDOW_MS, 60 * 1000),
  limit: parsePositiveInteger(process.env.RATE_LIMIT_API_KEY_MAX, 300),
  skip: isTrustedFullTestRequest,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many API key requests. Please try again later." },
});

const loginPasswordTargetLimiter = createTargetLimiter({
  namespace: "login_password",
  maxEnv: "RATE_LIMIT_TARGET_LOGIN_PASSWORD_MAX",
  defaultMax: parsePositiveEnv(["RATE_LIMIT_TARGET_VERIFY_MAX"], 20),
  keyParts: (req) => [readRole(req), readEmail(req)],
  message: "Too many login attempts for this account. Please wait before trying again.",
});

const tenantLoginPasswordTargetLimiter = createTargetLimiter({
  namespace: "tenant_login_password",
  maxEnv: "RATE_LIMIT_TARGET_LOGIN_PASSWORD_MAX",
  defaultMax: parsePositiveEnv(["RATE_LIMIT_TARGET_VERIFY_MAX"], 20),
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many login attempts for this account. Please wait before trying again.",
});

const developerSignupTargetLimiter = createTargetLimiter({
  namespace: "developer_signup",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [readEmail(req)],
  message: "Too many signup requests for this email. Please wait before trying again.",
});

const tenantSignupTargetLimiter = createTargetLimiter({
  namespace: "tenant_signup",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many signup requests for this account. Please wait before trying again.",
});

const signupVerificationTargetLimiter = createTargetLimiter({
  namespace: "signup_verification",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many verification attempts for this account. Please wait before trying again.",
});

const loginOtpRequestTargetLimiter = createTargetLimiter({
  namespace: "login_otp_request",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [readRole(req), readEmail(req)],
  message: "Too many OTP requests for this account. Please wait before trying again.",
});

const tenantLoginOtpRequestTargetLimiter = createTargetLimiter({
  namespace: "tenant_login_otp_request",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many OTP requests for this account. Please wait before trying again.",
});

const loginOtpVerifyTargetLimiter = createTargetLimiter({
  namespace: "login_otp_verify",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => [readRole(req), readEmail(req)],
  message: "Too many OTP verification attempts for this account. Please wait before trying again.",
});

const tenantLoginOtpVerifyTargetLimiter = createTargetLimiter({
  namespace: "tenant_login_otp_verify",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many OTP verification attempts for this account. Please wait before trying again.",
});

const passwordResetTargetLimiter = createTargetLimiter({
  namespace: "password_reset_request",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [readClientId(req), readRoleIdentifier(req), readEmail(req)],
  message: "Too many password reset requests for this account. Please wait before trying again.",
});

const passwordResetVerifyTargetLimiter = createTargetLimiter({
  namespace: "password_reset_verify",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => [readResetToken(req)],
  message: "Too many password reset attempts for this token. Please wait before trying again.",
});

const emailChangeTargetLimiter = createTargetLimiter({
  namespace: "email_change_request",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => [...readAuthSubject(req), readNewEmail(req)],
  message: "Too many email change requests. Please wait before trying again.",
});

const emailChangeVerifyTargetLimiter = createTargetLimiter({
  namespace: "email_change_verify",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => [...readAuthSubject(req), readEmail(req)],
  message: "Too many email change verification attempts. Please wait before trying again.",
});

const accountDeletionOtpTargetLimiter = createTargetLimiter({
  namespace: "account_deletion_otp_request",
  maxEnv: "RATE_LIMIT_TARGET_REQUEST_MAX",
  defaultMax: 5,
  keyParts: (req) => readAuthSubject(req),
  message: "Too many account deletion OTP requests. Please wait before trying again.",
});

const accountDeletionVerifyTargetLimiter = createTargetLimiter({
  namespace: "account_deletion_otp_verify",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => readAuthSubject(req),
  message: "Too many account deletion verification attempts. Please wait before trying again.",
});

const passwordChangeTargetLimiter = createTargetLimiter({
  namespace: "password_change",
  maxEnv: "RATE_LIMIT_TARGET_VERIFY_MAX",
  defaultMax: 20,
  keyParts: (req) => readAuthSubject(req),
  message: "Too many password change attempts. Please wait before trying again.",
});

const apiKeyTargetLimiter = createTargetLimiter({
  namespace: "api_key_target",
  maxEnv: "RATE_LIMIT_API_KEY_TARGET_MAX",
  defaultMax: parsePositiveEnv(["RATE_LIMIT_API_KEY_MAX"], 300),
  keyParts: (req) => [readApiKeyId(req)],
  message: "Too many API key requests for this credential. Please try again later.",
});

module.exports = {
  apiKeyLimiter,
  apiKeyTargetLimiter,
  fullTestLimiter,
  globalLimiter,
  authLimiter,
  accountDeletionOtpTargetLimiter,
  accountDeletionVerifyTargetLimiter,
  developerSignupTargetLimiter,
  emailChangeTargetLimiter,
  emailChangeVerifyTargetLimiter,
  hashedRateLimitKey,
  isTrustedFullTestRequest,
  loginOtpRequestTargetLimiter,
  loginOtpVerifyTargetLimiter,
  loginPasswordTargetLimiter,
  parsePositiveInteger,
  parsePositiveEnv,
  passwordChangeTargetLimiter,
  passwordResetTargetLimiter,
  passwordResetVerifyTargetLimiter,
  signupVerificationTargetLimiter,
  tenantLoginOtpRequestTargetLimiter,
  tenantLoginOtpVerifyTargetLimiter,
  tenantLoginPasswordTargetLimiter,
  tenantSignupTargetLimiter,
  normalizeRateLimitKeyPart,
};
