const nodemailer = require("nodemailer");
const defaultTransporter = require("../nodemailer");
const { resolveApplicationBaseUrl } = require("./authService");
const { recordOperationalEvent } = require("./operationsService");
const {
  TEMPLATE_FIELD_BY_KEY,
  getApplicationEmailConfig,
  renderEmailTemplatePreview,
} = require("./emailConfigService");
const { decryptSecret } = require("../utils/credentialCrypto");

function recordEmailFailure(source, error, appId = null) {
  recordOperationalEvent("email_failure", {
    appId,
    source,
    reason: error?.code || error?.message || "email_send_failed",
  });
}

function getFrontendBaseUrl() {
  return process.env.APP_URL || process.env.FRONTEND_URL || process.env.PUBLIC_APP_URL || "http://localhost:5173";
}

async function resolveAuthBaseUrl({ tenantId = null, appId = null } = {}) {
  const configuredBaseUrl = await resolveApplicationBaseUrl({ tenantId, appId });
  return configuredBaseUrl || getFrontendBaseUrl();
}

function resolveMailDefaults(config) {
  return {
    fromName: config?.from_name || process.env.EMAIL_FROM_NAME || "Nexera",
    fromEmail:
      config?.outgoing_email ||
      config?.from_email ||
      process.env.EMAIL_USER ||
      process.env.SMTP_USER ||
      config?.smtp_username ||
      "no-reply@example.invalid",
  };
}

function getConfiguredTemplateHtml(config, templateKey) {
  const fieldName = TEMPLATE_FIELD_BY_KEY[templateKey] || TEMPLATE_FIELD_BY_KEY.signup;
  return config?.[fieldName] || null;
}

function getActiveEmailConfig(config) {
  return config?.status === "active" ? config : null;
}

function getEmailDeliverySource(config) {
  if (!config) {
    return "nexera_default";
  }

  if (config.status === "disabled") {
    return "nexera_default_disabled_custom";
  }

  return "custom";
}

async function getEmailDeliveryContext(appId) {
  const storedConfig = await getApplicationEmailConfig(appId);
  return {
    config: getActiveEmailConfig(storedConfig),
    deliverySource: getEmailDeliverySource(storedConfig),
  };
}

function createEmailDeliveryError(error, deliverySource) {
  const isDefaultDelivery = String(deliverySource || "").startsWith("nexera_default");
  const wrapped = new Error(
    isDefaultDelivery
      ? "Default Nexera email delivery failed. Check Nexera SMTP environment settings or try again after the default mail service is restored."
      : "Custom email delivery failed. Check this application's outgoing email settings or disable the custom config to use Nexera default delivery."
  );
  wrapped.statusCode = 502;
  wrapped.code = "EMAIL_DELIVERY_FAILED";
  wrapped.deliverySource = deliverySource;
  wrapped.cause = error;
  return wrapped;
}

function renderTransactionalEmailContent(
  config,
  { templateKey = "signup", fallbackHtml, fallbackText, pushedValue, previewContext = {} }
) {
  const templateHtml = getConfiguredTemplateHtml(config, templateKey);

  if (templateHtml) {
    const preview = renderEmailTemplatePreview({
      templateHtml,
      previewContext: {
        pushed_value: pushedValue,
        ...previewContext,
      },
    });

    return {
      html: preview.renderedHtml || fallbackHtml,
      text: preview.renderedText || fallbackText,
    };
  }

  return {
    html: fallbackHtml,
    text: fallbackText,
  };
}

function resolveDefaultSmtpSettings() {
  const host = process.env.EMAIL_HOST || process.env.SMTP_HOST || "127.0.0.1";
  const port = Number(process.env.EMAIL_PORT || process.env.SMTP_PORT || 587);
  const encryption = String(process.env.EMAIL_ENCRYPTION || process.env.SMTP_ENCRYPTION || "").toLowerCase();

  return {
    host,
    port,
    secure: encryption === "ssl" || port === 465,
    requireTLS: encryption === "starttls" && port !== 465,
    ignoreTLS: encryption === "none",
  };
}

function resolveTransport(config) {
  const defaultSmtp = resolveDefaultSmtpSettings();
  const smtpMode = config?.send_mode === "smtp";
  const genericMode = config?.send_mode === "normal_email" || config?.send_mode === "generic_email";
  const senderEmail = config?.outgoing_email || config?.from_email || process.env.EMAIL_USER || process.env.SMTP_USER || config?.smtp_username;
  const genericPassword = decryptSecret(config?.smtp_password_encrypted) || process.env.EMAIL_PASS || process.env.SMTP_PASSWORD;
  const outgoingPassword = decryptSecret(config?.smtp_password_encrypted) || process.env.SMTP_PASSWORD || process.env.EMAIL_PASS;
  const outgoingHost = config?.smtp_host || process.env.SMTP_HOST;
  const outgoingPort = Number(config?.smtp_port || process.env.SMTP_PORT || defaultSmtp.port);
  const outgoingUser = config?.smtp_username || config?.outgoing_email || senderEmail || process.env.SMTP_USER;
  const outgoingEncryption = config?.smtp_encryption || process.env.SMTP_ENCRYPTION || "starttls";
  const outgoingSecure = outgoingEncryption === "ssl" || outgoingPort === 465;

  if (smtpMode && outgoingHost && outgoingUser && outgoingPassword) {
    return nodemailer.createTransport({
      host: outgoingHost,
      port: outgoingPort,
      secure: outgoingSecure,
      auth: {
        user: outgoingUser,
        pass: outgoingPassword,
      },
      requireTLS: outgoingEncryption === "starttls" && !outgoingSecure,
      ignoreTLS: outgoingEncryption === "none",
    });
  }

  if (genericMode && senderEmail && genericPassword) {
    return nodemailer.createTransport({
      ...defaultSmtp,
      auth: {
        user: senderEmail,
        pass: genericPassword,
      },
    });
  }

  return defaultTransporter;
}

function getTransportSummary(config) {
  const defaultSmtp = resolveDefaultSmtpSettings();
  const mode = config?.send_mode || "normal_email";
  const smtpHost = config?.smtp_host || process.env.SMTP_HOST || process.env.EMAIL_HOST || defaultSmtp.host;
  const smtpPort = Number(config?.smtp_port || process.env.SMTP_PORT || process.env.EMAIL_PORT || defaultSmtp.port);
  const smtpUser = config?.smtp_username || config?.outgoing_email || config?.from_email || process.env.SMTP_USER || process.env.EMAIL_USER || null;
  const smtpPassword = decryptSecret(config?.smtp_password_encrypted) || process.env.SMTP_PASSWORD || process.env.EMAIL_PASS || null;

  return {
    configured: Boolean(smtpHost && smtpUser && smtpPassword),
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465 || String(config?.smtp_encryption || process.env.SMTP_ENCRYPTION || process.env.EMAIL_ENCRYPTION || "").toLowerCase() === "ssl",
    user: smtpUser,
    mode: mode === "normal_email" ? "generic_email" : mode,
  };
}

async function verifyConfiguredTransport(config = null) {
  const transport = resolveTransport(config);
  if (!transport) {
    return {
      configured: false,
      verified: false,
      summary: getTransportSummary(config),
    };
  }

  try {
    await transport.verify();
    return {
      configured: true,
      verified: true,
      summary: getTransportSummary(config),
    };
  } catch (error) {
    return {
      configured: true,
      verified: false,
      error: error.message,
      summary: getTransportSummary(config),
    };
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildInternalActionEmailHtml({
  appName = "Nexera",
  title = "Your login code",
  accountName = "there",
  intro,
  valueLabel = "Login code",
  value,
  valueSize = "34px",
  valueLetterSpacing = "0.24em",
  valueWordBreak = false,
  description = "This code expires soon and can only be used once.",
  actionUrl,
  actionLabel = "Open login page",
  helperText = "If the button does not open, paste the code into the login form on the Nexera page.",
  footerLinkLabel = "Open login page",
}) {
  const safeAppName = escapeHtml(appName);
  const safeTitle = escapeHtml(title);
  const safeIntro = escapeHtml(
    intro || `Hi ${accountName}, use this one-time login code to sign in without entering your password.`
  );
  const safeValueLabel = escapeHtml(valueLabel);
  const safeValue = escapeHtml(value);
  const safeValueSize = escapeHtml(valueSize);
  const safeValueLetterSpacing = escapeHtml(valueLetterSpacing);
  const safeDescription = escapeHtml(description);
  const safeUrl = escapeHtml(actionUrl || getFrontendBaseUrl());
  const safeActionLabel = escapeHtml(actionLabel);
  const safeHelperText = escapeHtml(helperText);
  const safeFooterLinkLabel = escapeHtml(footerLinkLabel);
  const valueBreakStyle = valueWordBreak ? "word-break:break-all;" : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;padding:0;background:#050709;color:#f3f7f5;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#050709;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:680px;background:#050709;border:1px solid rgba(255,255,255,0.08);border-radius:28px;overflow:hidden;">
            <tr>
              <td style="padding:0;background:#050709;">
                <div style="height:5px;background:linear-gradient(90deg,#0b1714 0%,#1ea672 45%,#28bb82 100%);"></div>
              </td>
            </tr>
            <tr>
              <td style="padding:40px 40px 26px;background:#050709;">
                <div style="display:inline-block;padding:8px 14px;border-radius:999px;border:1px solid rgba(30,166,114,0.32);background:rgba(30,166,114,0.08);color:#1ea672;font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;">
                  ${safeAppName}
                </div>
                <h1 style="margin:20px 0 0;font-size:36px;line-height:1.05;letter-spacing:-0.04em;color:#f3f7f5;">
                  ${safeTitle}
                </h1>
                <p style="margin:16px 0 0;font-size:16px;line-height:1.8;color:#a8b6b0;">
                  ${safeIntro}
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 24px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#0a1010;border:1px solid rgba(255,255,255,0.08);border-radius:24px;">
                  <tr>
                    <td style="padding:28px 28px 16px;">
                      <p style="margin:0;font-size:12px;letter-spacing:0.2em;text-transform:uppercase;color:#1ea672;font-weight:700;">
                        ${safeValueLabel}
                      </p>
                      <div style="margin-top:14px;padding:18px 20px;border-radius:18px;background:#050709;border:1px solid rgba(255,255,255,0.08);text-align:center;${valueBreakStyle}">
                        <span style="display:inline-block;font-size:${safeValueSize};letter-spacing:${safeValueLetterSpacing};font-weight:800;color:#f3f7f5;">
                          ${safeValue}
                        </span>
                      </div>
                      <p style="margin:18px 0 0;font-size:14px;line-height:1.7;color:#a8b6b0;">
                        ${safeDescription}
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:0 40px 34px;background:#050709;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="border-radius:999px;background:#1ea672;">
                      <a href="${safeUrl}" style="display:inline-block;padding:14px 26px;font-size:14px;font-weight:700;letter-spacing:0.02em;color:#ffffff;text-decoration:none;border-radius:999px;background:#1ea672;">
                        ${safeActionLabel}
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#7d8d86;">
                  ${safeHelperText}
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 40px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
                  <tr>
                    <td>
                      <p style="margin:0;font-size:12px;line-height:1.7;color:#7d8d86;">
                        ${safeAppName} support team
                      </p>
                    </td>
                    <td align="right">
                      <a href="${safeUrl}" style="font-size:12px;color:#1ea672;text-decoration:none;">${safeFooterLinkLabel}</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildVerificationEmailHtml({
  appName = "Nexera",
  developerName = "there",
  verificationCode,
  verificationUrl,
}) {
  const safeAppName = escapeHtml(appName);
  const safeDeveloperName = escapeHtml(developerName);
  const safeCode = escapeHtml(verificationCode);
  const safeUrl = verificationUrl ? escapeHtml(verificationUrl) : "";
  const actionBlock = safeUrl
    ? `
            <tr>
              <td align="center" style="padding:0 40px 34px;background:#050709;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="border-radius:999px;background:#1ea672;">
                      <a href="${safeUrl}" style="display:inline-block;padding:14px 26px;font-size:14px;font-weight:700;letter-spacing:0.02em;color:#ffffff;text-decoration:none;border-radius:999px;background:#1ea672;">
                        Verify email
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#7d8d86;">
                  You can also paste the code manually into the signup page if the button does not open.
                </p>
              </td>
            </tr>`
    : "";
  const footerLink = safeUrl
    ? `<td align="right">
                      <a href="${safeUrl}" style="font-size:12px;color:#1ea672;text-decoration:none;">Open signup page</a>
                    </td>`
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>Verify your email</title>
  </head>
  <body style="margin:0;padding:0;background:#050709;color:#f3f7f5;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#050709;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:680px;background:#050709;border:1px solid rgba(255,255,255,0.08);border-radius:28px;overflow:hidden;">
            <tr>
              <td style="padding:0;background:#050709;">
                <div style="height:5px;background:linear-gradient(90deg,#0b1714 0%,#1ea672 45%,#28bb82 100%);"></div>
              </td>
            </tr>
            <tr>
              <td style="padding:40px 40px 26px;background:#050709;">
                <div style="display:inline-block;padding:8px 14px;border-radius:999px;border:1px solid rgba(30,166,114,0.32);background:rgba(30,166,114,0.08);color:#1ea672;font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;">
                  ${safeAppName}
                </div>
                <h1 style="margin:20px 0 0;font-size:36px;line-height:1.05;letter-spacing:-0.04em;color:#f3f7f5;">
                  Verify your email address
                </h1>
                <p style="margin:16px 0 0;font-size:16px;line-height:1.8;color:#a8b6b0;">
                  Hi ${safeDeveloperName}, use the verification code below to activate your account and continue into Nexera.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 24px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#0a1010;border:1px solid rgba(255,255,255,0.08);border-radius:24px;">
                  <tr>
                    <td style="padding:28px 28px 16px;">
                      <p style="margin:0;font-size:12px;letter-spacing:0.2em;text-transform:uppercase;color:#1ea672;font-weight:700;">
                        Verification code
                      </p>
                      <div style="margin-top:14px;padding:18px 20px;border-radius:18px;background:#050709;border:1px solid rgba(255,255,255,0.08);text-align:center;">
                        <span style="display:inline-block;font-size:34px;letter-spacing:0.24em;font-weight:800;color:#f3f7f5;">
                          ${safeCode}
                        </span>
                      </div>
                      <p style="margin:18px 0 0;font-size:14px;line-height:1.7;color:#a8b6b0;">
                        This code expires soon. If you did not request this email, you can safely ignore it.
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            ${actionBlock}
            <tr>
              <td style="padding:0 40px 40px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
                  <tr>
                    <td>
                      <p style="margin:0;font-size:12px;line-height:1.7;color:#7d8d86;">
                        ${safeAppName} support team
                      </p>
                    </td>
                    ${footerLink}
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildVerificationEmailText({
  appName = "Nexera",
  developerName = "there",
  verificationCode,
  verificationUrl,
}) {
  const lines = [
    `${appName} verification`,
    `Hi ${developerName},`,
    `Your verification code is: ${verificationCode}`,
    `If you did not request this email, you can ignore it.`,
  ];

  if (verificationUrl) {
    lines.splice(3, 0, `Open this link to continue signup and verify your email: ${verificationUrl}`);
  }

  return lines.join("\n\n");
}

function buildPasswordResetEmailHtml({
  appName = "Nexera",
  accountName = "there",
  resetToken,
  resetUrl,
}) {
  const safeAppName = escapeHtml(appName);
  const safeAccountName = escapeHtml(accountName);
  const safeToken = escapeHtml(resetToken);
  const safeUrl = escapeHtml(resetUrl);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>Reset your password</title>
  </head>
  <body style="margin:0;padding:0;background:#050709;color:#f3f7f5;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#050709;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:680px;background:#050709;border:1px solid rgba(255,255,255,0.08);border-radius:28px;overflow:hidden;">
            <tr>
              <td style="padding:0;background:#050709;">
                <div style="height:5px;background:linear-gradient(90deg,#0b1714 0%,#1ea672 45%,#28bb82 100%);"></div>
              </td>
            </tr>
            <tr>
              <td style="padding:40px 40px 26px;background:#050709;">
                <div style="display:inline-block;padding:8px 14px;border-radius:999px;border:1px solid rgba(30,166,114,0.32);background:rgba(30,166,114,0.08);color:#1ea672;font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;">
                  ${safeAppName}
                </div>
                <h1 style="margin:20px 0 0;font-size:36px;line-height:1.05;letter-spacing:-0.04em;color:#f3f7f5;">
                  Reset your password
                </h1>
                <p style="margin:16px 0 0;font-size:16px;line-height:1.8;color:#a8b6b0;">
                  Hi ${safeAccountName}, we received a request to reset the password for your Nexera account.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 24px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#0a1010;border:1px solid rgba(255,255,255,0.08);border-radius:24px;">
                  <tr>
                    <td style="padding:28px 28px 16px;">
                      <p style="margin:0;font-size:12px;letter-spacing:0.2em;text-transform:uppercase;color:#1ea672;font-weight:700;">
                        Reset token
                      </p>
                      <div style="margin-top:14px;padding:18px 20px;border-radius:18px;background:#050709;border:1px solid rgba(255,255,255,0.08);text-align:center;word-break:break-all;">
                        <span style="display:inline-block;font-size:15px;line-height:1.6;font-weight:700;color:#f3f7f5;">
                          ${safeToken}
                        </span>
                      </div>
                      <p style="margin:18px 0 0;font-size:14px;line-height:1.7;color:#a8b6b0;">
                        This link expires soon. If you did not request a reset, you can safely ignore this email.
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:0 40px 34px;background:#050709;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="border-radius:999px;background:#1ea672;">
                      <a href="${safeUrl}" style="display:inline-block;padding:14px 26px;font-size:14px;font-weight:700;letter-spacing:0.02em;color:#ffffff;text-decoration:none;border-radius:999px;background:#1ea672;">
                        Reset password
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#7d8d86;">
                  If the button does not open, paste the link into your browser or open the reset page manually.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 40px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
                  <tr>
                    <td>
                      <p style="margin:0;font-size:12px;line-height:1.7;color:#7d8d86;">
                        ${safeAppName} support team
                      </p>
                    </td>
                    <td align="right">
                      <a href="${safeUrl}" style="font-size:12px;color:#1ea672;text-decoration:none;">Open reset page</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildPasswordResetEmailText({
  appName = "Nexera",
  accountName = "there",
  resetToken,
  resetUrl,
}) {
  return [
    `${appName} password reset`,
    `Hi ${accountName},`,
    `We received a request to reset the password for your account.`,
    `Open this link to continue: ${resetUrl}`,
    `Reset token: ${resetToken}`,
    `If you did not request this email, you can ignore it.`,
  ].join("\n\n");
}

function buildEmailChangeEmailHtml({
  appName = "Nexera",
  developerName = "there",
  newEmail,
  verificationCode,
  verificationUrl,
}) {
  const safeAppName = escapeHtml(appName);
  const safeDeveloperName = escapeHtml(developerName);
  const safeNewEmail = escapeHtml(newEmail);
  const safeCode = escapeHtml(verificationCode);
  const safeUrl = escapeHtml(verificationUrl);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>Confirm your new email</title>
  </head>
  <body style="margin:0;padding:0;background:#050709;color:#f3f7f5;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#050709;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:680px;background:#050709;border:1px solid rgba(255,255,255,0.08);border-radius:28px;overflow:hidden;">
            <tr>
              <td style="padding:0;background:#050709;">
                <div style="height:5px;background:linear-gradient(90deg,#0b1714 0%,#1ea672 45%,#28bb82 100%);"></div>
              </td>
            </tr>
            <tr>
              <td style="padding:40px 40px 26px;background:#050709;">
                <div style="display:inline-block;padding:8px 14px;border-radius:999px;border:1px solid rgba(30,166,114,0.32);background:rgba(30,166,114,0.08);color:#1ea672;font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;">
                  ${safeAppName}
                </div>
                <h1 style="margin:20px 0 0;font-size:36px;line-height:1.05;letter-spacing:-0.04em;color:#f3f7f5;">
                  Confirm your email change
                </h1>
                <p style="margin:16px 0 0;font-size:16px;line-height:1.8;color:#a8b6b0;">
                  Hi ${safeDeveloperName}, we received a request to update your account email to ${safeNewEmail}.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 24px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#0a1010;border:1px solid rgba(255,255,255,0.08);border-radius:24px;">
                  <tr>
                    <td style="padding:28px 28px 16px;">
                      <p style="margin:0;font-size:12px;letter-spacing:0.2em;text-transform:uppercase;color:#1ea672;font-weight:700;">
                        Verification code
                      </p>
                      <div style="margin-top:14px;padding:18px 20px;border-radius:18px;background:#050709;border:1px solid rgba(255,255,255,0.08);text-align:center;">
                        <span style="display:inline-block;font-size:34px;letter-spacing:0.24em;font-weight:800;color:#f3f7f5;">
                          ${safeCode}
                        </span>
                      </div>
                      <p style="margin:18px 0 0;font-size:14px;line-height:1.7;color:#a8b6b0;">
                        This code expires soon. If you did not request this change, you can safely ignore this email.
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:0 40px 34px;background:#050709;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="border-radius:999px;background:#1ea672;">
                      <a href="${safeUrl}" style="display:inline-block;padding:14px 26px;font-size:14px;font-weight:700;letter-spacing:0.02em;color:#ffffff;text-decoration:none;border-radius:999px;background:#1ea672;">
                        Confirm email change
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 40px;background:#050709;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid rgba(255,255,255,0.08);padding-top:20px;">
                  <tr>
                    <td>
                      <p style="margin:0;font-size:12px;line-height:1.7;color:#7d8d86;">
                        ${safeAppName} support team
                      </p>
                    </td>
                    <td align="right">
                      <a href="${safeUrl}" style="font-size:12px;color:#1ea672;text-decoration:none;">Open profile page</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function buildEmailChangeEmailText({
  appName = "Nexera",
  developerName = "there",
  newEmail,
  verificationCode,
  verificationUrl,
}) {
  return [
    `${appName} email change`,
    `Hi ${developerName},`,
    `We received a request to update your account email to ${newEmail}.`,
    `Your verification code is: ${verificationCode}`,
    `Open this link to confirm the change: ${verificationUrl}`,
    `If you did not request this change, you can ignore this email.`,
  ].join("\n\n");
}

function buildLoginOtpEmailHtml({
  appName = "Nexera",
  accountName = "there",
  otpCode,
  loginUrl,
}) {
  return buildInternalActionEmailHtml({
    appName,
    accountName,
    title: "Your login code",
    valueLabel: "Login code",
    value: otpCode,
    actionUrl: loginUrl,
    actionLabel: "Open login page",
    footerLinkLabel: "Open login page",
  });
}

function buildLoginOtpEmailText({
  appName = "Nexera",
  accountName = "there",
  otpCode,
  loginUrl,
}) {
  return [
    `${appName} login code`,
    `Hi ${accountName},`,
    `Your one-time login code is: ${otpCode}`,
    `Open this link to go back to login: ${loginUrl}`,
    `This code expires soon and can only be used once.`,
  ].join("\n\n");
}

async function sendVerificationEmail({
  appId = null,
  appName = "Nexera",
  developerName = "there",
  toEmail,
  verificationCode,
  verificationPath = null,
  verificationUrl = null,
  includeVerificationLink = true,
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = includeVerificationLink ? await resolveAuthBaseUrl({ appId }) : null;
  const signupUrl = includeVerificationLink
    ? verificationUrl ||
      (verificationPath
        ? `${baseUrl}${verificationPath.startsWith("/") ? verificationPath : `/${verificationPath}`}`
        : `${baseUrl}/signup/verify?email=${encodeURIComponent(toEmail)}`)
    : null;
  const fallbackHtml = buildVerificationEmailHtml({
    appName,
    developerName,
    verificationCode,
    verificationUrl: signupUrl,
  });
  const fallbackText = buildVerificationEmailText({
    appName,
    developerName,
    verificationCode,
    verificationUrl: signupUrl,
  });
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "signup",
    fallbackHtml,
    fallbackText,
    pushedValue: verificationCode,
    previewContext: {
      appName,
      nameOfUser: developerName,
      developerName,
      verificationCode,
      verificationUrl: signupUrl || "",
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `Verify your ${appName} account`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("verification_email", error, appId);
    console.error("Failed to send verification email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    verificationUrl: signupUrl,
  };
}

async function sendPasswordResetEmail({
  appId = null,
  appName = "Nexera",
  accountName = "there",
  toEmail,
  resetToken,
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = await resolveAuthBaseUrl({ appId });
  const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(resetToken)}&email=${encodeURIComponent(toEmail)}`;
  const fallbackHtml = buildPasswordResetEmailHtml({
    appName,
    accountName,
    resetToken,
    resetUrl,
  });
  const fallbackText = buildPasswordResetEmailText({
    appName,
    accountName,
    resetToken,
    resetUrl,
  });
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "forgot_password",
    fallbackHtml,
    fallbackText,
    pushedValue: resetUrl,
    previewContext: {
      appName,
      nameOfUser: accountName,
      accountName,
      resetToken,
      resetUrl,
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `Reset your ${appName} password`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("password_reset_email", error, appId);
    console.error("Failed to send password reset email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    resetUrl,
  };
}

async function sendEmailChangeVerificationEmail({
  appId = null,
  appName = "Nexera",
  developerName = "there",
  toEmail,
  verificationCode,
  verificationUrl = null,
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = await resolveAuthBaseUrl({ appId });
  const resolvedVerificationUrl =
    verificationUrl || `${baseUrl}/developer/profile?step=confirm-email&email=${encodeURIComponent(toEmail)}`;
  const fallbackHtml = buildEmailChangeEmailHtml({
    appName,
    developerName,
    newEmail: toEmail,
    verificationCode,
    verificationUrl: resolvedVerificationUrl,
  });
  const fallbackText = buildEmailChangeEmailText({
    appName,
    developerName,
    newEmail: toEmail,
    verificationCode,
    verificationUrl: resolvedVerificationUrl,
  });
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "email_change_otp",
    fallbackHtml,
    fallbackText,
    pushedValue: verificationCode,
    previewContext: {
      appName,
      nameOfUser: developerName,
      developerName,
      newEmail: toEmail,
      verificationCode,
      verificationUrl: resolvedVerificationUrl,
      pushed_value: verificationCode,
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `Confirm your ${appName} email change`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("email_change_verification_email", error, appId);
    console.error("Failed to send email change verification email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    verificationUrl: resolvedVerificationUrl,
  };
}

async function sendEmailChangeNoticeEmail({
  appId = null,
  appName = "Nexera",
  developerName = "there",
  toEmail,
  newEmail,
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = await resolveAuthBaseUrl({ appId });
  const profileUrl = `${baseUrl}/developer/profile?step=confirm-email`;
  const fallbackHtml = buildInternalActionEmailHtml({
    appName,
    accountName: developerName,
    title: "Email change requested",
    intro: `Hi ${developerName}, we received a request to change the email on your account.`,
    valueLabel: "New email",
    value: newEmail,
    valueSize: "18px",
    valueLetterSpacing: "0",
    valueWordBreak: true,
    description: "The verification code has been sent to this email. If you did not request this change, you can safely ignore this message.",
    actionUrl: profileUrl,
    actionLabel: "Open profile page",
    helperText: "If the button does not open, return to your Nexera profile settings to finish the email change.",
    footerLinkLabel: "Open profile page",
  });
  const fallbackText = [
    `${appName} email change requested`,
    `Hi ${developerName},`,
    `We received a request to change the email on your account.`,
    `The verification code has been sent to ${newEmail}.`,
    `If you did not request this change, you can ignore this message.`,
  ].join("\n\n");
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "email_verification",
    fallbackHtml,
    fallbackText,
    pushedValue: newEmail,
    previewContext: {
      appName,
      nameOfUser: developerName,
      developerName,
      newEmail,
      verificationCode: "",
      verificationUrl: "",
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `Email change requested for your ${appName} account`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("email_change_notice_email", error, appId);
    console.error("Failed to send email change notice email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    profileUrl,
  };
}

async function sendLoginOtpEmail({
  appId = null,
  appName = "Nexera",
  accountName = "there",
  toEmail,
  otpCode,
  loginPath = "/login",
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = await resolveAuthBaseUrl({ appId });
  const loginUrl = `${baseUrl}${loginPath}`;
  const fallbackHtml = buildLoginOtpEmailHtml({
    appName,
    accountName,
    otpCode,
    loginUrl,
  });
  const fallbackText = buildLoginOtpEmailText({
    appName,
    accountName,
    otpCode,
    loginUrl,
  });
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "login",
    fallbackHtml,
    fallbackText,
    pushedValue: otpCode,
    previewContext: {
      appName,
      nameOfUser: accountName,
      accountName,
      otpCode,
      loginUrl,
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `${appName} login code`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("login_otp_email", error, appId);
    console.error("Failed to send login OTP email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    loginUrl,
  };
}

async function sendAccountDeletionOtpEmail({
  appId = null,
  appName = "Nexera",
  developerName = "there",
  toEmail,
  verificationCode,
  verificationUrl = null,
}) {
  const { config, deliverySource } = await getEmailDeliveryContext(appId);
  const defaults = resolveMailDefaults(config);
  const baseUrl = await resolveAuthBaseUrl({ appId });
  const resolvedVerificationUrl =
    verificationUrl || `${baseUrl}/developer/profile?step=delete-account&email=${encodeURIComponent(toEmail)}`;
  const fallbackHtml = buildInternalActionEmailHtml({
    appName,
    accountName: developerName,
    title: "Confirm account deletion",
    intro: `Hi ${developerName}, use this one-time code to confirm the deletion of your Nexera account.`,
    valueLabel: "Deletion code",
    value: verificationCode,
    description: "This code expires soon and can only be used once. If you did not request this action, you can safely ignore this email.",
    actionUrl: resolvedVerificationUrl,
    actionLabel: "Open delete account page",
    helperText: "If the button does not open, paste the code into the delete-account confirmation screen.",
    footerLinkLabel: "Open delete account page",
  });
  const fallbackText = [
    `${appName} account deletion confirmation`,
    `Hi ${developerName},`,
    `Use this one-time code to confirm the deletion of your Nexera account: ${verificationCode}`,
    `Open this link to continue: ${resolvedVerificationUrl}`,
    `If you did not request this action, you can ignore this email.`,
  ].join("\n\n");
  const { html, text } = renderTransactionalEmailContent(config, {
    templateKey: "login",
    fallbackHtml,
    fallbackText,
    pushedValue: verificationCode,
    previewContext: {
      appName,
      nameOfUser: developerName,
      developerName,
      otpCode: verificationCode,
      loginUrl: resolvedVerificationUrl,
    },
  });

  const transport = resolveTransport(config);
  const senderEmail = defaults.fromEmail;

  try {
    await transport.sendMail({
      from: `"${defaults.fromName}" <${senderEmail}>`,
      to: toEmail,
      replyTo: config?.reply_to_email || undefined,
      subject: `Confirm deletion of your ${appName} account`,
      text,
      html,
    });
  } catch (error) {
    recordEmailFailure("account_deletion_otp_email", error, appId);
    console.error("Failed to send account deletion OTP email:", error);
    throw createEmailDeliveryError(error, deliverySource);
  }

  return {
    sent: true,
    deliverySource,
    html,
    text,
    verificationUrl: resolvedVerificationUrl,
  };
}

module.exports = {
  buildVerificationEmailHtml,
  buildPasswordResetEmailHtml,
  buildEmailChangeEmailHtml,
  buildLoginOtpEmailHtml,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendEmailChangeVerificationEmail,
  sendEmailChangeNoticeEmail,
  sendLoginOtpEmail,
  sendAccountDeletionOtpEmail,
  getTransportSummary,
  verifyConfiguredTransport,
};
