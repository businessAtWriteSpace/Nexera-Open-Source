const crypto = require("crypto");
const { COOKIE_NAMES, CSRF_HEADER_NAME } = require("../config/constants");

const DEFAULT_CSRF_TTL_SECONDS = 2 * 60 * 60;
const CSRF_VERSION = "v1";

function getCsrfTtlSeconds() {
  const configured = Number(process.env.CSRF_TOKEN_TTL_SECONDS);
  return Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : DEFAULT_CSRF_TTL_SECONDS;
}

function getCsrfSecret() {
  return (
    process.env.CSRF_TOKEN_SECRET ||
    process.env.JWT_SECRET ||
    process.env.SIGNING_KEY_ENCRYPTION_SECRET ||
    "nexera-csrf-token-development-secret"
  );
}

function signTokenParts(parts) {
  return crypto
    .createHmac("sha256", getCsrfSecret())
    .update(parts.join("."))
    .digest("base64url");
}

function createCsrfToken(now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const nonce = crypto.randomBytes(32).toString("base64url");
  const tokenParts = [CSRF_VERSION, String(issuedAt), nonce];
  return [...tokenParts, signTokenParts(tokenParts)].join(".");
}

function timingSafeEqualString(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function verifyCsrfToken(token, options = {}) {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "missing" };
  }

  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== CSRF_VERSION) {
    return { valid: false, reason: "malformed" };
  }

  const issuedAt = Number(parts[1]);
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
    return { valid: false, reason: "malformed" };
  }

  const nowSeconds = Math.floor((options.now || Date.now()) / 1000);
  const maxAgeSeconds = options.maxAgeSeconds || getCsrfTtlSeconds();
  if (nowSeconds - issuedAt > maxAgeSeconds) {
    return { valid: false, reason: "expired" };
  }

  const expectedSignature = signTokenParts(parts.slice(0, 3));
  if (!timingSafeEqualString(parts[3], expectedSignature)) {
    return { valid: false, reason: "signature" };
  }

  return { valid: true, issuedAt };
}

function buildCsrfCookieOptions(maxAge = getCsrfTtlSeconds() * 1000) {
  const isProd = process.env.NODE_ENV === "production";

  return {
    httpOnly: false,
    secure: isProd,
    sameSite: isProd ? "None" : "Lax",
    path: "/",
    maxAge,
  };
}

function setCsrfCookie(res, token = createCsrfToken(), options = {}) {
  const maxAge = options.maxAge || getCsrfTtlSeconds() * 1000;
  res.cookie(COOKIE_NAMES.csrf, token, buildCsrfCookieOptions(maxAge));
  return token;
}

function clearCsrfCookie(res) {
  res.clearCookie(COOKIE_NAMES.csrf, buildCsrfCookieOptions(0));
}

function getCsrfRequestToken(req) {
  return (
    req.get?.(CSRF_HEADER_NAME) ||
    req.get?.("X-XSRF-Token") ||
    req.headers?.["x-csrf-token"] ||
    req.headers?.["x-xsrf-token"] ||
    null
  );
}

function validateCsrfRequest(req) {
  const cookieToken = req.cookies?.[COOKIE_NAMES.csrf];
  const headerToken = getCsrfRequestToken(req);

  if (!cookieToken || !headerToken) {
    return { valid: false, code: "csrf_required" };
  }

  if (!timingSafeEqualString(cookieToken, headerToken)) {
    return { valid: false, code: "csrf_invalid" };
  }

  const verification = verifyCsrfToken(headerToken);
  if (!verification.valid) {
    return { valid: false, code: "csrf_invalid", reason: verification.reason };
  }

  return { valid: true };
}

module.exports = {
  CSRF_HEADER_NAME,
  createCsrfToken,
  verifyCsrfToken,
  getCsrfTtlSeconds,
  buildCsrfCookieOptions,
  setCsrfCookie,
  clearCsrfCookie,
  getCsrfRequestToken,
  validateCsrfRequest,
};
