const express = require("express");
const pool = require("../../../config/db");
const {
  VERIFICATION_GUIDE_CACHE_SECONDS,
  getVerificationGuide,
  setOidcCacheHeaders,
} = require("../../../services/oauthService");

const router = express.Router({ mergeParams: true });

function parseAppId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

router.get("/", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    if (!appId) {
      return res.status(400).json({ error: "Application id is invalid." });
    }

    const [rows] = await pool.execute(
      `SELECT app_id, tenant_id, name, client_id, auth_mode, issue_jwt_access_tokens,
              issue_id_tokens, access_token_ttl_seconds, id_token_ttl_seconds,
              refresh_token_ttl_seconds, status, setup_status, service_status
       FROM Applications
       WHERE app_id = ? AND tenant_id = ?
       LIMIT 1`,
      [appId, req.auth.tenantId]
    );

    const application = rows[0] || null;
    if (!application) {
      return res.status(404).json({ error: "Application not found." });
    }

    setOidcCacheHeaders(res, VERIFICATION_GUIDE_CACHE_SECONDS);
    return res.json({
      success: true,
      data: getVerificationGuide(req, application),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
