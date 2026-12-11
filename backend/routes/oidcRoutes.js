const express = require("express");
const {
  DISCOVERY_CACHE_SECONDS,
  JWKS_CACHE_SECONDS,
  getApplicationByClient,
  getPublicJwks,
  serializeDiscovery,
  setOidcCacheHeaders,
} = require("../services/oauthService");

const router = express.Router();

router.get("/.well-known/openid-configuration", (req, res) => {
  setOidcCacheHeaders(res, DISCOVERY_CACHE_SECONDS);
  return res.json(serializeDiscovery(req));
});

router.get("/clients/:clientId/.well-known/openid-configuration", async (req, res, next) => {
  try {
    const application = await getApplicationByClient({ clientId: req.params.clientId });
    if (!application) {
      return res.status(404).json({ error: "Application not found." });
    }

    setOidcCacheHeaders(res, DISCOVERY_CACHE_SECONDS);
    return res.json(serializeDiscovery(req, application));
  } catch (error) {
    return next(error);
  }
});

router.get("/.well-known/jwks.json", async (req, res, next) => {
  try {
    setOidcCacheHeaders(res, JWKS_CACHE_SECONDS);
    return res.json(await getPublicJwks());
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
