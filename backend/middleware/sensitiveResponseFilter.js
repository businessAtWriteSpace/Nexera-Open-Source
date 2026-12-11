const { sanitizeResponsePayload } = require("../utils/sensitiveResponseSanitizer");

function sensitiveResponseFilter(req, res, next) {
  const originalJson = res.json.bind(res);

  res.json = (payload) => originalJson(sanitizeResponsePayload(payload));

  return next();
}

module.exports = sensitiveResponseFilter;
