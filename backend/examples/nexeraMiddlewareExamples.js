async function requireNexeraCentralSession(req, res, next, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const baseUrl = options.baseUrl || process.env.NEXERA_BASE_URL;
  const apiKeyId = options.apiKeyId || process.env.NEXERA_API_KEY_ID;
  const apiKeySecret = options.apiKeySecret || process.env.NEXERA_API_KEY_SECRET;

  try {
    const response = await fetchImpl(`${baseUrl}/public/api/v1/integration/sessions/validate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Nexera-API-Key-ID": apiKeyId,
        "X-Nexera-API-Key-Secret": apiKeySecret,
      },
      body: JSON.stringify({
        session_id: req.headers["x-nexera-session-id"],
        tenant_id: options.tenantId || process.env.NEXERA_TENANT_ID,
        app_id: options.appId || process.env.NEXERA_APP_ID,
        required_role_codes: options.requiredRoleCodes || [],
        include_user: true,
        include_claims: true,
      }),
    });

    if (!response.ok) {
      return res.status(401).json({ error: "nexera_validation_failed" });
    }

    const result = await response.json();
    if (!result.active) {
      return res.status(401).json({ error: result.reason || "inactive_session" });
    }

    req.nexera = result;
    return next();
  } catch (error) {
    return res.status(503).json({ error: "nexera_validation_unavailable" });
  }
}

function createLocalJwtVerifier({ jwt, jwksClient, issuer, audience, jwksUrl }) {
  const expectedAudience = audience;
  const jwks = jwksClient({ jwksUri: jwksUrl });

  function getKey(header, callback) {
    jwks.getSigningKey(header.kid, (error, key) => {
      callback(error, key?.getPublicKey());
    });
  }

  return function verifyLocalNexeraJwt(req, res, next) {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!expectedAudience) {
      return res.status(500).json({ error: "nexera_audience_not_configured" });
    }

    jwt.verify(token, getKey, { algorithms: ["RS256"], issuer, audience: expectedAudience }, (error, payload) => {
      if (error || payload?.token_type !== "access_token") {
        return res.status(401).json({ error: "invalid_token" });
      }

      if (!payload.tenant_id || !payload.app_id || !payload.role_code || !payload.session_id || !payload.jti) {
        return res.status(401).json({ error: "missing_required_claims" });
      }

      req.nexera = payload;
      return next();
    });
  };
}

function createHybridNexeraMiddleware({ verifyLocalNexeraJwt, fetchImpl = fetch, baseUrl, apiKeyId, apiKeySecret }) {
  return function requireHybridNexera(req, res, next) {
    return verifyLocalNexeraJwt(req, res, async () => {
      if (!req.routeNeedsSensitiveCheck) {
        return next();
      }

      try {
        const response = await fetchImpl(`${baseUrl}/public/api/v1/integration/revocations/check`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Nexera-API-Key-ID": apiKeyId,
            "X-Nexera-API-Key-Secret": apiKeySecret,
          },
          body: JSON.stringify({
            session_id: req.nexera.session_id,
            sub: req.nexera.sub,
            jti: req.nexera.jti,
            iat: req.nexera.iat,
          }),
        });

        if (!response.ok) {
          return res.status(401).json({ error: "nexera_revocation_check_failed" });
        }

        const result = await response.json();
        if (result.revoked) {
          return res.status(401).json({ error: result.reason || "revoked_token" });
        }

        return next();
      } catch (error) {
        return res.status(503).json({ error: "nexera_revocation_check_unavailable" });
      }
    });
  };
}

module.exports = {
  createHybridNexeraMiddleware,
  createLocalJwtVerifier,
  requireNexeraCentralSession,
};
