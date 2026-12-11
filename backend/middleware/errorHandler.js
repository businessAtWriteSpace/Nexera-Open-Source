const { recordOperationalEvent } = require("../services/operationsService");

function sanitizeErrorText(value) {
  return String(value || "")
    .replace(/-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?-----END (?:[A-Z0-9 ]*PRIVATE KEY)-----/g, "[redacted-private-key]")
    .replace(/\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b/g, "[redacted-jwt]")
    .replace(/\b(nx|nexera)_(live|test)_[a-zA-Z0-9_-]+\b/g, "[redacted-api-key]");
}

function logRequestError(error, req) {
  const statusCode = Number(error?.statusCode || error?.status || 500);
  const payload = {
    statusCode,
    method: req?.method,
    path: req?.originalUrl || req?.url,
    message: sanitizeErrorText(error?.message || "Request failed."),
  };

  if (process.env.NODE_ENV !== "production" && error?.stack) {
    payload.stack = sanitizeErrorText(error.stack);
  }

  console.error("Request error:", payload);
}

function errorHandler(error, req, res, next) {
  logRequestError(error, req);
  res.locals = res.locals || {};
  res.locals.operationalErrorRecorded = true;

  if (res.headersSent) {
    return next(error);
  }

  const statusCode = Number(error?.statusCode || error?.status || 500);
  if (statusCode >= 500) {
    recordOperationalEvent("api_error", {
      method: req?.method,
      path: req?.originalUrl || req?.url,
      statusCode,
      reason: error?.code || error?.message,
    });
  }

  if (
    String(error?.code || "").startsWith("ER_") ||
    ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST"].includes(error?.code)
  ) {
    recordOperationalEvent("db_error", {
      method: req?.method,
      path: req?.originalUrl || req?.url,
      reason: error.code,
    });
  }

  const message = statusCode >= 500 ? "Internal server error." : error?.message || "Request failed.";

  return res.status(statusCode).json({
    error: message,
  });
}

module.exports = errorHandler;
module.exports.sanitizeErrorText = sanitizeErrorText;
