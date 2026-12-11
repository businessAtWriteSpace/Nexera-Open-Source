const express = require("express");
const apiKeyAuth = require("../middleware/apiKeyAuth");
const { requireApiKeyScope } = require("../middleware/apiKeyAuth");
const { introspectToken } = require("../services/centralValidationService");
const {
  exchangeToken,
  getPublicJwks,
  getSigningKeyStatus,
  getUserinfo,
  handleAuthorize,
  revokeOAuthToken,
  setOidcCacheHeaders,
  JWKS_CACHE_SECONDS,
} = require("../services/oauthService");

const router = express.Router();

router.get("/authorize", async (req, res, next) => {
  try {
    return await handleAuthorize(req, res);
  } catch (error) {
    return next(error);
  }
});

router.post("/token", async (req, res, next) => {
  try {
    const result = await exchangeToken(req);
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
});

router.get("/userinfo", async (req, res, next) => {
  try {
    const result = await getUserinfo(req);
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
});

router.post("/revoke", async (req, res, next) => {
  try {
    const result = await revokeOAuthToken(req);
    return res.status(result.status).json(result.body);
  } catch (error) {
    return next(error);
  }
});

router.get("/jwks", async (req, res, next) => {
  try {
    setOidcCacheHeaders(res, JWKS_CACHE_SECONDS);
    return res.json(await getPublicJwks());
  } catch (error) {
    return next(error);
  }
});

router.get("/signing-keys/status", async (req, res, next) => {
  try {
    setOidcCacheHeaders(res, JWKS_CACHE_SECONDS);
    return res.json({
      success: true,
      data: await getSigningKeyStatus(),
    });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/introspect",
  apiKeyAuth,
  requireApiKeyScope("tokens:introspect"),
  async (req, res, next) => {
    try {
      const result = await introspectToken({ req, apiKey: req.apiKey });
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  }
);

module.exports = router;
