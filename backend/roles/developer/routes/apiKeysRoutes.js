const express = require("express");
const { body } = require("express-validator");
const validate = require("../../../middleware/validate");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");
const {
  createApplicationApiKey,
  getApplicationApiKey,
  listApplicationApiKeys,
  revokeApplicationApiKey,
  rotateApplicationApiKeySecret,
  safeParseJson,
  verifyApplicationApiKeySecret,
} = require("../../../services/apiKeyService");

const router = express.Router({ mergeParams: true });

function parseAppId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function getOwnedApplication(appId, tenantId) {
  if (!appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status, setup_status, environment
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

function serializeApiKey(row) {
  return {
    apiKeyRecordId: row.api_key_record_id,
    apiKeyId: row.api_key_id,
    name: row.name,
    status: row.status,
    environment: row.environment,
    permissionScopes: safeParseJson(row.permission_scope_json),
    lastUsedAt: row.last_used_at,
    rotatedAt: row.rotated_at,
    createdAt: row.created_at,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const apiKeys = await listApplicationApiKeys({
      tenantId: req.auth.tenantId,
      appId,
    });

    res.json({
      application: app,
      apiKeys: apiKeys.map(serializeApiKey),
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/",
  validate([
    body("name").isString().trim().isLength({ min: 2, max: 255 }).withMessage("API key name is required."),
    body("environment")
      .optional()
      .isIn(["production"])
      .withMessage("Scoped API keys are production-only. Use the testing credential for sandbox calls."),
    body("permissionScopes")
      .optional()
      .custom((value) => {
        if (value === null || value === undefined) {
          return true;
        }

        if (typeof value === "string") {
          JSON.parse(value);
          return true;
        }

        if (Array.isArray(value)) {
          return true;
        }

        throw new Error("Permission scopes must be an array or JSON string.");
      }),
  ]),
  async (req, res, next) => {
    try {
      const appId = parseAppId(req.params.appId);
      const app = await getOwnedApplication(appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      if (app.status !== "active" || app.setup_status !== "active") {
        return res.status(409).json({ error: "API keys can only be created for fully active applications." });
      }

      const permissionScopes =
        req.body.permissionScopes === undefined
          ? null
          : typeof req.body.permissionScopes === "string"
            ? JSON.parse(req.body.permissionScopes)
            : req.body.permissionScopes;

      const created = await createApplicationApiKey({
        tenantId: req.auth.tenantId,
        appId,
        name: req.body.name.trim(),
        environment: "production",
        permissionScopeJson: permissionScopes,
      });

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.api_key_created",
        meta: {
          apiKeyId: created.apiKeyId,
          name: req.body.name.trim(),
          environment: created.environment,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.status(201).json({
        message: "API key created successfully.",
        apiKey: {
          apiKeyId: created.apiKeyId,
          name: req.body.name.trim(),
          environment: created.environment,
          status: "active",
          permissionScopes: created.permissionScopeJson,
        },
        apiKeySecret: created.apiKeySecret,
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post("/:apiKeyId/rotate", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    if (app.status !== "active" || app.setup_status !== "active") {
      return res.status(409).json({ error: "API keys can only be rotated for fully active applications." });
    }

    const existing = await getApplicationApiKey({
      tenantId: req.auth.tenantId,
      appId,
      apiKeyId: req.params.apiKeyId,
    });

    if (!existing) {
      return res.status(404).json({ error: "API key not found." });
    }

    if (existing.status !== "active") {
      return res.status(409).json({ error: "Only active API keys can be rotated." });
    }

    const rotated = await rotateApplicationApiKeySecret({
      tenantId: req.auth.tenantId,
      appId,
      apiKeyId: req.params.apiKeyId,
    });

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.api_key_rotated",
      meta: {
        apiKeyId: req.params.apiKeyId,
        name: existing.name,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "API key rotated successfully.",
      apiKey: {
        apiKeyId: req.params.apiKeyId,
        name: existing.name,
        environment: existing.environment,
        status: "active",
        permissionScopes: safeParseJson(existing.permission_scope_json),
        rotatedAt: rotated.rotatedAt,
      },
      apiKeySecret: rotated.apiKeySecret,
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/:apiKeyId/verify",
  validate([
    body("apiKeySecret").isString().trim().notEmpty().withMessage("API key secret is required."),
  ]),
  async (req, res, next) => {
    try {
      const appId = parseAppId(req.params.appId);
      const app = await getOwnedApplication(appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      if (app.status !== "active" || app.setup_status !== "active") {
        return res.status(409).json({ error: "API keys can only be verified for fully active applications." });
      }

      const existing = await getApplicationApiKey({
        tenantId: req.auth.tenantId,
        appId,
        apiKeyId: req.params.apiKeyId,
      });

      if (!existing) {
        return res.status(404).json({ error: "API key not found." });
      }

      if (existing.status !== "active") {
        return res.status(409).json({ error: "Only active scoped API keys can be verified." });
      }

      const verification = await verifyApplicationApiKeySecret({
        tenantId: req.auth.tenantId,
        appId,
        apiKeyId: req.params.apiKeyId,
        apiKeySecret: req.body.apiKeySecret,
      });

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.api_key_verified",
        meta: {
          apiKeyId: req.params.apiKeyId,
          name: existing.name,
          valid: Boolean(verification.valid),
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: verification.valid ? "Scoped API key secret verified." : "Scoped API key secret does not match.",
        apiKeyId: verification.apiKeyId,
        valid: Boolean(verification.valid),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.delete("/:apiKeyId", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const existing = await getApplicationApiKey({
      tenantId: req.auth.tenantId,
      appId,
      apiKeyId: req.params.apiKeyId,
    });

    if (!existing) {
      return res.status(404).json({ error: "API key not found." });
    }

    if (existing.status === "revoked") {
      return res.json({
        message: "API key already revoked.",
      });
    }

    await revokeApplicationApiKey({
      tenantId: req.auth.tenantId,
      appId,
      apiKeyId: req.params.apiKeyId,
    });

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.api_key_revoked",
      meta: {
        apiKeyId: req.params.apiKeyId,
        name: existing.name,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "API key revoked successfully.",
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
