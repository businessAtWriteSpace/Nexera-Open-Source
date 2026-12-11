const express = require("express");
const { body } = require("express-validator");
const pool = require("../../../config/db");
const validate = require("../../../middleware/validate");
const { recordAuditLog } = require("../../../services/authService");
const {
  TEMPLATE_FIELD_BY_KEY,
  getApplicationEmailConfig,
  getTemplateFieldName,
  migrateLegacyTemplateHtml,
  normalizeNullableString,
  normalizeSendMode,
  normalizeSmtpEncryption,
  parseJsonSafely,
  renderEmailTemplatePreview,
  saveApplicationEmailConfig,
  saveApplicationEmailTemplate,
  serializeApplicationEmailConfig,
} = require("../../../services/emailConfigService");

const router = express.Router({ mergeParams: true });
const TEMPLATE_KEYS = Object.keys(TEMPLATE_FIELD_BY_KEY);
const TEMPLATE_BODY_FIELD_BY_KEY = {
  signup: "templateHtmlSignup",
  login: "templateHtmlLogin",
  forgot_password: "templateHtmlForgotPassword",
  email_verification: "templateHtmlEmailVerification",
  email_change_otp: "templateHtmlEmailChangeOtp",
};

function normalizeAppId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizePreviewContext(value) {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === "object") {
    return value;
  }

  if (typeof value === "string") {
    return parseJsonSafely(value);
  }

  return null;
}

function serializeTemplateDraft(config) {
  if (!config) {
    return null;
  }

  return {
    templateHtmlSignup: config.template_html_signup || null,
    templateHtmlLogin: config.template_html_login || null,
    templateHtmlForgotPassword: config.template_html_forgot_password || null,
    templateHtmlEmailVerification: config.template_html_email_verification || null,
    templateHtmlEmailChangeOtp: config.template_html_email_change_otp || null,
    templateHtml: config.template_html_signup || null,
  };
}

function getTemplateBodyFieldName(templateKey) {
  return TEMPLATE_BODY_FIELD_BY_KEY[templateKey] || TEMPLATE_BODY_FIELD_BY_KEY.signup;
}

async function getOwnedApplication(appId, tenantId) {
  if (!appId || !tenantId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

async function getScopedApplication(req) {
  const appId = normalizeAppId(req.params.appId || req.auth.appId);
  const tenantId = normalizeAppId(req.auth.tenantId);

  if (!appId || !tenantId) {
    return null;
  }

  return getOwnedApplication(appId, tenantId);
}

async function getScopedEmailConfig(req) {
  const app = await getScopedApplication(req);
  if (!app) {
    return null;
  }

  return getApplicationEmailConfig(app.app_id);
}

router.get("/", async (req, res, next) => {
  try {
    const config = await getScopedEmailConfig(req);

    res.json({
      emailConfig: serializeApplicationEmailConfig(config),
    });
  } catch (error) {
    next(error);
  }
});

router.put(
  "/",
  validate([
    body("sendMode").optional().isIn(["normal_email", "generic_email", "smtp"]).withMessage("Invalid send mode."),
    body("fromName").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("From name must be valid."),
    body("fromEmail").optional({ values: "falsy" }).isEmail().withMessage("From email must be valid."),
    body("emailId").optional({ values: "falsy" }).isEmail().withMessage("Email ID must be valid."),
    body("emailPassword").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 255 }).withMessage("Email password must be valid."),
    body("incomingEmail").optional({ values: "falsy" }).isEmail().withMessage("Incoming email must be valid."),
    body("replyToEmail").optional({ values: "falsy" }).isEmail().withMessage("Reply-to email must be valid."),
    body("incomingHost").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Incoming host must be valid."),
    body("incomingPort").optional({ values: "falsy" }).isInt({ min: 1, max: 65535 }).withMessage("Incoming port must be valid."),
    body("incomingPassword").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 255 }).withMessage("Incoming password must be valid."),
    body("outgoingEmail").optional({ values: "falsy" }).isEmail().withMessage("Outgoing email must be valid."),
    body("outgoingHost").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Outgoing host must be valid."),
    body("outgoingPort").optional({ values: "falsy" }).isInt({ min: 1, max: 65535 }).withMessage("Outgoing port must be valid."),
    body("outgoingUsername").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Outgoing username must be valid."),
    body("outgoingPassword").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 255 }).withMessage("Outgoing password must be valid."),
    body("smtpHost").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("SMTP host must be valid."),
    body("smtpPort").optional({ values: "falsy" }).isInt({ min: 1, max: 65535 }).withMessage("SMTP port must be valid."),
    body("smtpUsername").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("SMTP username must be valid."),
    body("smtpPassword").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 255 }).withMessage("SMTP password must be valid."),
    body("smtpEncryption")
      .optional({ values: "falsy" })
      .isIn(["ssl", "starttls", "none"])
      .withMessage("SMTP encryption must be ssl, starttls, or none."),
    body("status").optional().isIn(["active", "disabled"]).withMessage("Invalid status."),
  ]),
  async (req, res, next) => {
    try {
      const app = await getScopedApplication(req);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const existing = await getApplicationEmailConfig(app.app_id);
      const sendMode = req.body.sendMode
        ? normalizeSendMode(req.body.sendMode)
        : normalizeSendMode(existing?.send_mode || "normal_email");
      const emailId = normalizeNullableString(req.body.emailId || req.body.fromEmail || existing?.from_email);
      const emailPassword = normalizeNullableString(req.body.emailPassword);
      const outgoingHost = normalizeNullableString(req.body.outgoingHost || req.body.smtpHost || existing?.smtp_host);
      const outgoingPort = Number(req.body.outgoingPort || req.body.smtpPort || existing?.smtp_port);
      const outgoingPassword = normalizeNullableString(req.body.outgoingPassword || req.body.smtpPassword);

      if (sendMode === "normal_email") {
        if (!emailId) {
          return res.status(400).json({ error: "Email ID is required for generic email mode." });
        }

        if (!emailPassword && !(existing?.send_mode === "normal_email" && existing?.smtp_password_encrypted)) {
          return res.status(400).json({ error: "Email password is required for generic email mode." });
        }
      }

      if (sendMode === "smtp") {
        if (!emailId) {
          return res.status(400).json({ error: "Email ID is required for SMTP mode." });
        }

        if (!outgoingHost || !Number.isInteger(outgoingPort) || outgoingPort <= 0) {
          return res.status(400).json({ error: "Outgoing host and port are required for SMTP mode." });
        }

        if (!outgoingPassword && !(existing?.send_mode === "smtp" && existing?.smtp_password_encrypted)) {
          return res.status(400).json({ error: "Outgoing password is required for SMTP mode." });
        }
      }

      const saved = await saveApplicationEmailConfig({
        appId: app.app_id,
        tenantId: app.tenant_id,
        sendMode,
        fromName: req.body.fromName,
        fromEmail: req.body.fromEmail,
        emailId: req.body.emailId,
        emailPassword: req.body.emailPassword,
        incomingEmail: req.body.incomingEmail,
        replyToEmail: req.body.replyToEmail,
        incomingHost: req.body.incomingHost,
        incomingPort: req.body.incomingPort,
        incomingPassword: req.body.incomingPassword,
        outgoingHost: req.body.outgoingHost,
        outgoingPort: req.body.outgoingPort,
        outgoingEmail: req.body.outgoingEmail,
        outgoingUsername: req.body.outgoingUsername,
        outgoingPassword: req.body.outgoingPassword,
        smtpHost: req.body.smtpHost,
        smtpPort: req.body.smtpPort,
        smtpUsername: req.body.smtpUsername,
        smtpPassword: req.body.smtpPassword,
        smtpEncryption: normalizeSmtpEncryption(req.body.smtpEncryption || "starttls"),
        status: req.body.status,
      });

      await pool.execute(
        `UPDATE Applications
         SET email_setup_status = 'configured'
         WHERE app_id = ? AND tenant_id = ?`,
        [app.app_id, app.tenant_id]
      );

      await recordAuditLog({
        tenantId: app.tenant_id,
        appId: app.app_id,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.email_config_updated",
        meta: {
          appId: app.app_id,
          sendMode,
          emailId: req.body.emailId || req.body.fromEmail || null,
          smtpConfigured: sendMode === "smtp",
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({
        message: "Email configuration saved successfully.",
        emailConfig: saved,
      });
    } catch (error) {
      next(error);
    }
  }
);

router.delete("/", async (req, res, next) => {
  try {
    const app = await getScopedApplication(req);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    await pool.execute(
      `DELETE FROM TenantEmailConfigs
       WHERE app_id = ?`,
      [app.app_id]
    );

    await pool.execute(
      `UPDATE Applications
       SET email_setup_status = 'skipped'
       WHERE app_id = ? AND tenant_id = ?`,
      [app.app_id, app.tenant_id]
    );

    await recordAuditLog({
      tenantId: app.tenant_id,
      appId: app.app_id,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.email_setup_skipped",
      meta: {
        appId: app.app_id,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "Custom email setup skipped successfully.",
      skipped: true,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/template", async (req, res, next) => {
  try {
    const config = await getScopedEmailConfig(req);

    res.json({
      template: serializeTemplateDraft(config),
    });
  } catch (error) {
    next(error);
  }
});

router.put(
  "/template",
  validate([
    body("templateHtmlSignup").optional({ values: "falsy" }).isString().withMessage("Signup template HTML must be a string."),
    body("templateHtmlLogin").optional({ values: "falsy" }).isString().withMessage("Login template HTML must be a string."),
    body("templateHtmlForgotPassword")
      .optional({ values: "falsy" })
      .isString()
      .withMessage("Forgot password template HTML must be a string."),
    body("templateHtmlEmailVerification")
      .optional({ values: "falsy" })
      .isString()
      .withMessage("Email verification template HTML must be a string."),
    body("templateHtmlEmailChangeOtp")
      .optional({ values: "falsy" })
      .isString()
      .withMessage("Email change OTP template HTML must be a string."),
    body("templateHtml").optional({ values: "falsy" }).isString().withMessage("Template HTML must be a string."),
  ]),
  async (req, res, next) => {
    try {
      const app = await getScopedApplication(req);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const saved = await saveApplicationEmailTemplate({
        appId: app.app_id,
        tenantId: app.tenant_id,
        templateHtmlSignup: req.body.templateHtmlSignup ?? req.body.templateHtml,
        templateHtmlLogin: req.body.templateHtmlLogin,
        templateHtmlForgotPassword: req.body.templateHtmlForgotPassword,
        templateHtmlEmailVerification: req.body.templateHtmlEmailVerification,
        templateHtmlEmailChangeOtp: req.body.templateHtmlEmailChangeOtp,
      });

      await recordAuditLog({
        tenantId: app.tenant_id,
        appId: app.app_id,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.email_template_updated",
        meta: {
          appId: app.app_id,
          templateKeys: TEMPLATE_KEYS.filter((key) => Boolean(normalizeNullableString(req.body[getTemplateBodyFieldName(key)]))),
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({
        message: "Email template saved successfully.",
        template: saved,
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/template/preview",
  validate([
    body("templateKey")
      .optional({ values: "falsy" })
      .isIn(TEMPLATE_KEYS)
      .withMessage("Template key must be valid."),
    body("templateHtml").optional({ values: "falsy" }).isString().withMessage("Template HTML must be a string."),
    body("previewContext").optional({ values: "falsy" }).custom((value) => {
      if (value === null || value === undefined || value === "") {
        return true;
      }

      if (typeof value === "object") {
        return true;
      }

      JSON.parse(value);
      return true;
    }),
  ]),
  async (req, res, next) => {
    try {
      const config = await getScopedEmailConfig(req);
      const templateKey = TEMPLATE_KEYS.includes(String(req.body.templateKey || "").trim())
        ? String(req.body.templateKey).trim()
        : "signup";
      const templateHtml =
        normalizeNullableString(migrateLegacyTemplateHtml(req.body.templateHtml)) ||
        (config ? normalizeNullableString(config[getTemplateFieldName(templateKey)]) : null);
      const previewContext =
        normalizePreviewContext(req.body.previewContext) ||
        {
          appName: "Nexera",
          nameOfUser: "there",
          developerName: "there",
          accountName: "there",
          email: "preview@example.com",
          code: "123456",
          otpCode: "123456",
          verificationCode: "123456",
          resetUrl: "https://app.example.com/reset-password?token=sample-reset-token",
          verificationUrl:
            templateKey === "email_verification" ? "https://app.example.com/verify-email?token=sample-verification-token" : "",
          pushed_value: "123456",
        };

      if (!templateHtml) {
        return res.status(400).json({ error: "HTML template content is required for preview." });
      }

      if (!String(migrateLegacyTemplateHtml(templateHtml)).includes("{pushed_value}")) {
        return res.status(400).json({ error: "HTML template content must include {pushed_value}." });
      }

      const rendered = renderEmailTemplatePreview({
        templateHtml,
        previewContext,
      });

      res.json({
        message: "Template preview rendered successfully.",
        preview: rendered,
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
