const { COOKIE_NAMES, CSRF_HEADER_NAME } = require("../config/constants");
const {
  getCsrfTtlSeconds,
  setCsrfCookie,
  validateCsrfRequest,
} = require("../utils/csrf");

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isStateChangingMethod(method) {
  return STATE_CHANGING_METHODS.has(String(method || "").toUpperCase());
}

function hasBearerAuthorization(req) {
  const header = req.get?.("authorization") || req.headers?.authorization || "";
  return /^Bearer\s+/i.test(header);
}

function isMobileRequest(req) {
  const platform = req.body?.platform || req.query?.platform;
  return String(platform || "").toLowerCase() === "mobile";
}

function hasAuthCookies(req) {
  return Boolean(req.cookies?.[COOKIE_NAMES.access] || req.cookies?.[COOKIE_NAMES.refresh]);
}

function shouldRequireCsrf(req, options = {}) {
  if (!isStateChangingMethod(req.method)) {
    return false;
  }

  if (options.skipBearerAuthorization !== false && hasBearerAuthorization(req)) {
    return false;
  }

  if (options.skipMobilePlatform !== false && isMobileRequest(req)) {
    return false;
  }

  if (options.requireOnlyForCookieAuth && !hasAuthCookies(req)) {
    return false;
  }

  return true;
}

function sendCsrfError(res, code) {
  const isRequired = code === "csrf_required";
  return res.status(403).json({
    success: false,
    error: isRequired ? "CSRF token required." : "CSRF token invalid.",
    code,
  });
}

function requireCsrfToken(options = {}) {
  return (req, res, next) => {
    if (!shouldRequireCsrf(req, options)) {
      return next();
    }

    const validation = validateCsrfRequest(req);
    if (!validation.valid) {
      return sendCsrfError(res, validation.code);
    }

    return next();
  };
}

function issueCsrfToken(req, res) {
  const csrfToken = setCsrfCookie(res);
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    data: {
      csrfToken,
      csrf_token: csrfToken,
      headerName: CSRF_HEADER_NAME,
      header_name: CSRF_HEADER_NAME,
      cookieName: COOKIE_NAMES.csrf,
      cookie_name: COOKIE_NAMES.csrf,
      expiresInSeconds: getCsrfTtlSeconds(),
      expires_in_seconds: getCsrfTtlSeconds(),
      requiredFor: "state_changing_cookie_requests",
      required_for: "state_changing_cookie_requests",
    },
  });
}

module.exports = {
  requireCsrfToken,
  issueCsrfToken,
  shouldRequireCsrf,
  isStateChangingMethod,
};
