const express = require("express");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");
const {
  DEFAULT_SCOPES,
  SUPPORTED_SOCIAL_PROVIDERS,
  normalizeProvider,
} = require("../../../services/socialAuthService");
const { decryptSecret, encryptSecret } = require("../../../utils/credentialCrypto");

const router = express.Router({ mergeParams: true });

function parseAppId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeString(value) {
  const normalized = String(value || "").trim();
  return normalized || null;
}

function readField(source, keys) {
  for (const key of keys) {
    if (source?.[key] !== undefined && source?.[key] !== null) {
      return source[key];
    }
  }

  return null;
}

function normalizeProviderPayload(provider, value) {
  const normalizedProvider = normalizeProvider(provider);
  if (!normalizedProvider || !value || typeof value !== "object") {
    return null;
  }

  const scopes = DEFAULT_SCOPES[normalizedProvider];

  if (normalizedProvider === "apple") {
    return {
      provider: normalizedProvider,
      clientId: normalizeString(readField(value, ["clientId", "client_id", "serviceId", "service_id"])),
      teamId: normalizeString(readField(value, ["teamId", "team_id", "appleTeamId", "apple_team_id"])),
      keyId: normalizeString(readField(value, ["keyId", "key_id", "appleKeyId", "apple_key_id"])),
      privateKey: normalizeString(readField(value, ["privateKey", "private_key", "applePrivateKey", "apple_private_key"])),
      scopes,
    };
  }

  return {
    provider: normalizedProvider,
    clientId: normalizeString(readField(value, ["clientId", "client_id", "appId", "app_id"])),
    clientSecret: normalizeString(readField(value, ["clientSecret", "client_secret", "appSecret", "app_secret"])),
    scopes,
  };
}

function getProviderInputs(body = {}) {
  const source = body.providers && typeof body.providers === "object" ? body.providers : body;
  const entries = [];

  for (const provider of SUPPORTED_SOCIAL_PROVIDERS) {
    const payload = normalizeProviderPayload(provider, source[provider]);
    if (payload) {
      entries.push(payload);
    }
  }

  return entries;
}

async function getOwnedApplication(appId, tenantId) {
  if (!appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status, setup_status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

function serializeProvider(row) {
  const provider = normalizeProvider(row.provider);
  const clientSecret = decryptSecret(row.client_secret_encrypted);
  const applePrivateKey = decryptSecret(row.apple_private_key_encrypted);

  return {
    id: row.application_social_provider_id,
    provider,
    configured: Boolean(
      provider === "apple"
        ? row.client_id && row.apple_team_id && row.apple_key_id && applePrivateKey
        : row.client_id && clientSecret
    ),
    clientId: row.client_id || null,
    hasClientSecret: Boolean(clientSecret),
    teamId: row.apple_team_id || null,
    keyId: row.apple_key_id || null,
    hasPrivateKey: Boolean(applePrivateKey),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listSocialProviders(appId) {
  const [rows] = await pool.execute(
    `SELECT application_social_provider_id, provider, client_id, client_secret_encrypted,
            apple_team_id, apple_key_id, apple_private_key_encrypted,
            created_at, updated_at
     FROM ApplicationSocialProviders
     WHERE app_id = ?
       AND status = 'active'
     ORDER BY FIELD(provider, 'google', 'facebook', 'apple')`,
    [appId]
  );

  return rows.map(serializeProvider);
}

async function saveProviderConfigs({ appId, tenantId, configs }) {
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    for (const config of configs) {
      await conn.execute(
        `INSERT INTO ApplicationSocialProviders
          (tenant_id, app_id, provider, client_id, client_secret_encrypted,
           apple_team_id, apple_key_id, apple_private_key_encrypted, scopes_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
         ON DUPLICATE KEY UPDATE
           tenant_id = VALUES(tenant_id),
           client_id = VALUES(client_id),
           client_secret_encrypted = VALUES(client_secret_encrypted),
           apple_team_id = VALUES(apple_team_id),
           apple_key_id = VALUES(apple_key_id),
           apple_private_key_encrypted = VALUES(apple_private_key_encrypted),
           scopes_json = VALUES(scopes_json),
           status = 'active',
           updated_at = CURRENT_TIMESTAMP`,
        [
          tenantId,
          appId,
          config.provider,
          config.clientId,
          config.provider === "apple" ? null : encryptSecret(config.clientSecret),
          config.provider === "apple" ? config.teamId : null,
          config.provider === "apple" ? config.keyId : null,
          config.provider === "apple" ? encryptSecret(config.privateKey) : null,
          JSON.stringify(config.scopes || DEFAULT_SCOPES[config.provider]),
        ]
      );
    }

    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

router.get("/", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    return res.json({
      application: app,
      providers: await listSocialProviders(appId),
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const configs = getProviderInputs(req.body);
    if (!configs.length) {
      return res.status(400).json({ error: "Enter at least one social provider credential set to save." });
    }

    await saveProviderConfigs({
      appId,
      tenantId: req.auth.tenantId,
      configs,
    });

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.social_provider_credentials_saved",
      meta: {
        providers: configs.map((config) => config.provider),
        verification: "client_callback_flow_required",
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(200).json({
      message: "Social login credentials saved. Verify them with a real login from the client callback domain.",
      saved: true,
      providers: await listSocialProviders(appId),
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:provider", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const provider = normalizeProvider(req.params.provider);
    if (!provider) {
      return res.status(400).json({ error: "Unsupported social provider." });
    }

    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const [result] = await pool.execute(
      `DELETE FROM ApplicationSocialProviders
       WHERE app_id = ?
         AND tenant_id = ?
         AND provider = ?`,
      [appId, req.auth.tenantId, provider]
    );

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.social_provider_credentials_deleted",
      meta: {
        provider,
        removed: Number(result.affectedRows || 0) > 0,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: `${provider === "facebook" ? "Facebook/Meta" : provider === "apple" ? "Apple" : "Google"} credentials deleted.`,
      removed: Number(result.affectedRows || 0) > 0,
      providers: await listSocialProviders(appId),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
