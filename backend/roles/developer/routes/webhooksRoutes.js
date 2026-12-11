const express = require("express");
const { body } = require("express-validator");
const validate = require("../../../middleware/validate");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");
const {
  createApplicationWebhook,
  deleteApplicationWebhook,
  disableApplicationWebhook,
  getApplicationWebhook,
  getWebhookDelivery,
  listApplicationWebhooks,
  listWebhookDeliveries,
  redeliverWebhookDelivery,
  rotateApplicationWebhookSecret,
  serializeWebhook,
  testApplicationWebhook,
  updateApplicationWebhook,
} = require("../../../services/authEventService");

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
    `SELECT app_id, tenant_id, name, status, setup_status
     FROM Applications
     WHERE app_id = ?
       AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

async function requireOwnedApplication(req, res) {
  const appId = parseAppId(req.params.appId);
  const application = await getOwnedApplication(appId, req.auth.tenantId);
  if (!application) {
    res.status(404).json({ error: "Application not found." });
    return null;
  }

  return application;
}

function webhookValidation() {
  return validate([
    body("name").optional().isString().trim().isLength({ min: 1, max: 255 }).withMessage("Webhook name is too long."),
    body("url").isString().trim().isLength({ min: 8, max: 512 }).withMessage("Webhook URL is required."),
    body("eventTypes")
      .optional()
      .custom((value) => {
        if (Array.isArray(value) || typeof value === "string") {
          return true;
        }
        throw new Error("Webhook event types must be an array or JSON string.");
      }),
  ]);
}

function webhookPatchValidation() {
  return validate([
    body("name").optional().isString().trim().isLength({ min: 1, max: 255 }).withMessage("Webhook name is too long."),
    body("url").optional().isString().trim().isLength({ min: 8, max: 512 }).withMessage("Webhook URL is invalid."),
    body("eventTypes")
      .optional()
      .custom((value) => {
        if (Array.isArray(value) || typeof value === "string") {
          return true;
        }
        throw new Error("Webhook event types must be an array or JSON string.");
      }),
    body("status").optional().isIn(["active", "disabled"]).withMessage("Webhook status must be active or disabled."),
  ]);
}

router.get("/deliveries", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const deliveries = await listWebhookDeliveries({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.query.webhookId || req.query.webhook_id || null,
      limit: req.query.limit || 50,
    });

    return res.json({ application, deliveries });
  } catch (error) {
    return next(error);
  }
});

router.get("/deliveries/:deliveryId", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const delivery = await getWebhookDelivery({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      deliveryId: req.params.deliveryId,
    });

    if (!delivery) {
      return res.status(404).json({ error: "Webhook delivery not found." });
    }

    return res.json({ application, delivery });
  } catch (error) {
    return next(error);
  }
});

router.post("/deliveries/:deliveryId/redeliver", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const delivery = await redeliverWebhookDelivery({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      deliveryId: req.params.deliveryId,
    });

    if (!delivery) {
      return res.status(404).json({ error: "Webhook delivery not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_delivery_redelivered",
      meta: { deliveryId: delivery.deliveryId },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ application, delivery });
  } catch (error) {
    return next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const webhooks = await listApplicationWebhooks({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
    });

    return res.json({ application, webhooks });
  } catch (error) {
    return next(error);
  }
});

router.post("/", webhookValidation(), async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const result = await createApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      name: req.body.name,
      url: req.body.url,
      eventTypes: req.body.eventTypes || req.body.event_types,
    });

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_created",
      meta: { webhookId: result.webhook.webhookId, eventTypes: result.webhook.eventTypes },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(201).json({
      application,
      webhook: result.webhook,
      secret: result.secret,
      message: "Store this webhook secret now. Nexera will not show it again unless you rotate it.",
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/:webhookId", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const webhook = await getApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
    });

    if (!webhook) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    return res.json({ application, webhook: serializeWebhook(webhook) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:webhookId", webhookPatchValidation(), async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const webhook = await updateApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
      name: req.body.name,
      url: req.body.url,
      eventTypes: req.body.eventTypes || req.body.event_types,
      status: req.body.status,
    });

    if (!webhook) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_updated",
      meta: { webhookId: webhook.webhookId, status: webhook.status, eventTypes: webhook.eventTypes },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ application, webhook });
  } catch (error) {
    return next(error);
  }
});

router.post("/:webhookId/disable", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const webhook = await disableApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
    });

    if (!webhook) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_disabled",
      meta: { webhookId: webhook.webhookId },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ application, webhook });
  } catch (error) {
    return next(error);
  }
});

router.delete("/:webhookId", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const webhook = await deleteApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
    });

    if (!webhook) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_deleted",
      meta: { webhookId: webhook.webhookId },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ application, webhook, deleted: true });
  } catch (error) {
    return next(error);
  }
});

router.post("/:webhookId/rotate-secret", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const result = await rotateApplicationWebhookSecret({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
    });

    if (!result) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_secret_rotated",
      meta: { webhookId: result.webhook.webhookId },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      application,
      webhook: result.webhook,
      secret: result.secret,
      message: "Store this webhook secret now. Nexera will not show it again unless you rotate it.",
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/:webhookId/test", async (req, res, next) => {
  try {
    const application = await requireOwnedApplication(req, res);
    if (!application) return undefined;

    const event = await testApplicationWebhook({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      webhookId: req.params.webhookId,
    });

    if (!event) {
      return res.status(404).json({ error: "Webhook not found." });
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId: application.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.webhook_test_sent",
      meta: { webhookId: req.params.webhookId, eventId: event.publicEventId },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ application, eventId: event.publicEventId, queued: true });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
