const { recordOperationalEvent } = require("../services/operationsService");

function operationsMetrics(req, res, next) {
  res.on("finish", () => {
    const path = req.originalUrl || req.url || "";

    if (path.includes("/tokens/refresh") && res.statusCode >= 400) {
      recordOperationalEvent("refresh_failure", {
        method: req.method,
        path,
        statusCode: res.statusCode,
      });
    }

    if (path.includes("/sessions/login") && res.statusCode >= 400) {
      recordOperationalEvent("login_failure", {
        method: req.method,
        path,
        statusCode: res.statusCode,
      });
    }

    if (path.includes("/otp/verify") && res.statusCode >= 400) {
      recordOperationalEvent("otp_failure", {
        method: req.method,
        path,
        statusCode: res.statusCode,
      });
    }

    if (res.locals?.operationalErrorRecorded) {
      return;
    }

    if (res.statusCode >= 500) {
      recordOperationalEvent("api_error", {
        method: req.method,
        path,
        statusCode: res.statusCode,
      });
    }
  });

  return next();
}

module.exports = operationsMetrics;
