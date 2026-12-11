const pool = require("../config/db");
const { decryptSecret, encryptSecret } = require("../utils/credentialCrypto");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");

const DEFAULT_SEND_MODE = "normal_email";
const TEMPLATE_FIELD_BY_KEY = {
  signup: "template_html_signup",
  login: "template_html_login",
  forgot_password: "template_html_forgot_password",
  email_verification: "template_html_email_verification",
  email_change_otp: "template_html_email_change_otp",
};
const TEMPLATE_KEYS = Object.keys(TEMPLATE_FIELD_BY_KEY);
const SENSITIVE_PREVIEW_KEY_PATTERN = /(password|secret|credential|smtp|incomingpassword|outgoingpassword)/i;

function normalizeSendMode(value, fallback = DEFAULT_SEND_MODE) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["normal_email", "generic_email"].includes(normalized)) {
    return "normal_email";
  }

  if (normalized === "smtp") {
    return "smtp";
  }

  return fallback;
}

function toPublicSendMode(value) {
  return value === "normal_email" ? "generic_email" : value;
}

function normalizeSmtpEncryption(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["ssl", "starttls", "none"].includes(normalized)) {
    return normalized;
  }

  return "starttls";
}

function normalizeNullableString(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const normalized = String(value).trim();
  return normalized || null;
}

function parseJsonSafely(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "object") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function getValueByPath(source, path) {
  if (!path) {
    return "";
  }

  return String(path)
    .split(".")
    .reduce((current, segment) => (current && current[segment] !== undefined ? current[segment] : ""), source ?? "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizePreviewContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return Object.entries(value).reduce((clean, [key, entryValue]) => {
    if (SENSITIVE_PREVIEW_KEY_PATTERN.test(String(key))) {
      clean[key] = "";
      return clean;
    }

    clean[key] =
      entryValue && typeof entryValue === "object" && !Array.isArray(entryValue)
        ? sanitizePreviewContext(entryValue)
        : entryValue;
    return clean;
  }, {});
}

function migrateLegacyTemplateHtml(value) {
  if (typeof value !== "string") {
    return value;
  }

  return value.replace(/\{\{\{?\s*message_body\s*\}?\}\}/gi, "{pushed_value}");
}

function renderStringTemplate(template, context) {
  if (typeof template !== "string") {
    return template;
  }

  return template
    .replace(/\{pushed_value\}/g, (_, __) => escapeHtml(getValueByPath(context, "pushed_value")))
    .replace(/\{\{\{\s*([\w.-]+)\s*\}\}\}/g, (_, key) => String(getValueByPath(context, key) ?? ""))
    .replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => escapeHtml(getValueByPath(context, key)));
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePreviewContext(value) {
  const parsed = parseJsonSafely(value);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return sanitizePreviewContext(parsed);
  }

  return {};
}

function templateIncludesPushedValue(template) {
  return typeof template === "string" && template.includes("{pushed_value}");
}

function normalizeTemplateHtml(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const normalized = migrateLegacyTemplateHtml(String(value)).trim();
  return normalized || null;
}

function getTemplateFieldName(templateKey) {
  return TEMPLATE_FIELD_BY_KEY[templateKey] || TEMPLATE_FIELD_BY_KEY.signup;
}

function serializeTemplateFields(row) {
  return {
    templateHtmlSignup: row.template_html_signup,
    templateHtmlLogin: row.template_html_login,
    templateHtmlForgotPassword: row.template_html_forgot_password,
    templateHtmlEmailVerification: row.template_html_email_verification,
    templateHtmlEmailChangeOtp: row.template_html_email_change_otp,
    templateHtml: row.template_html_signup,
  };
}

function serializeApplicationEmailConfig(row) {
  if (!row) {
    return null;
  }

  const publicSendMode = toPublicSendMode(row.send_mode);

  return {
    tenantEmailConfigId: row.tenant_email_config_id,
    appId: row.app_id,
    tenantId: row.tenant_id,
    sendMode: publicSendMode,
    fromName: row.from_name,
    fromEmail: row.from_email,
    emailId: row.from_email,
    incomingEmail: row.incoming_email,
    emailPasswordConfigured: Boolean(row.smtp_password_encrypted),
    replyToEmail: row.reply_to_email,
    incomingHost: row.incoming_host,
    incomingPort: row.incoming_port,
    incomingPasswordConfigured: Boolean(row.incoming_password_encrypted),
    outgoingEmail: row.outgoing_email,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpUsername: row.smtp_username,
    smtpPasswordConfigured: Boolean(row.smtp_password_encrypted),
    smtpEncryption: row.smtp_encryption,
    outgoingHost: row.smtp_host,
    outgoingPort: row.smtp_port,
    outgoingUsername: row.smtp_username,
    outgoingPasswordConfigured: Boolean(row.smtp_password_encrypted),
    outgoingEncryption: row.smtp_encryption,
    ...serializeTemplateFields(row),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getApplicationEmailConfig(appId) {
  if (!appId) {
    return null;
  }

  let rows;
  try {
    [rows] = await pool.execute(
      `SELECT tec.tenant_email_config_id, tec.app_id, tec.tenant_id, tec.send_mode, tec.from_name, tec.from_email,
              tec.incoming_email, tec.reply_to_email, tec.incoming_host, tec.incoming_port, tec.incoming_password_encrypted,
              tec.outgoing_email, tec.smtp_host, tec.smtp_port, tec.smtp_username, tec.smtp_password_encrypted,
              tec.smtp_encryption, tec.template_html_signup, tec.template_html_login,
              tec.template_html_forgot_password, tec.template_html_email_verification,
              tec.template_html_email_change_otp,
              tec.status, tec.created_at, tec.updated_at
       FROM TenantEmailConfigs tec
       WHERE app_id = ?
       LIMIT 1`,
      [appId]
    );
  } catch (error) {
    if (isSandboxDatabase() && error?.code === "ER_NO_SUCH_TABLE") {
      return null;
    }

    throw error;
  }

  return rows[0] || null;
}

async function saveApplicationEmailConfig({
  appId,
  tenantId = null,
  sendMode = DEFAULT_SEND_MODE,
  fromName = null,
  fromEmail = null,
  emailId = null,
  emailPassword = null,
  incomingEmail = null,
  replyToEmail = null,
  incomingHost = null,
  incomingPort = null,
  incomingPassword = null,
  outgoingHost = null,
  outgoingPort = null,
  outgoingEmail = null,
  outgoingUsername = null,
  outgoingPassword = null,
  smtpHost = null,
  smtpPort = null,
  smtpUsername = null,
  smtpPassword = null,
  smtpEncryption = "starttls",
  status = "active",
}) {
  const existing = await getApplicationEmailConfig(appId);
  const normalizedSendMode = normalizeSendMode(sendMode);
  const normalizedStatus = ["active", "disabled"].includes(String(status || "").trim().toLowerCase())
    ? String(status).trim().toLowerCase()
    : "active";
  const normalizedFromName = normalizeNullableString(fromName);
  const normalizedFromEmail = normalizeNullableString(emailId ?? fromEmail ?? existing?.from_email);
  const normalizedIncomingEmail = normalizeNullableString(incomingEmail ?? existing?.incoming_email ?? normalizedFromEmail);
  const normalizedOutgoingEmail = normalizeNullableString(outgoingEmail ?? existing?.outgoing_email ?? normalizedFromEmail);
  const normalizedGenericPassword = normalizeNullableString(emailPassword);
  const normalizedReplyToEmail = normalizeNullableString(replyToEmail);
  const normalizedIncomingPassword = normalizeNullableString(incomingPassword);
  const normalizedOutgoingPassword = normalizeNullableString(outgoingPassword ?? smtpPassword);

  let normalizedIncomingHost = null;
  let normalizedIncomingPort = null;
  let normalizedIncomingPasswordEncrypted = null;
  let normalizedSmtpHost = null;
  let normalizedSmtpPort = null;
  let normalizedSmtpUsername = null;
  let encryptedPassword = null;
  let normalizedSmtpEncryption = null;

  if (normalizedSendMode === "normal_email") {
    if (!normalizedFromEmail) {
      throw new Error("Email ID is required for generic email mode.");
    }

    if (normalizedGenericPassword) {
      encryptedPassword = encryptSecret(normalizedGenericPassword);
    } else if (existing?.send_mode === "normal_email" && existing?.smtp_password_encrypted) {
      encryptedPassword = existing.smtp_password_encrypted;
    } else {
      throw new Error("Email password is required for generic email mode.");
    }
  } else if (normalizedSendMode === "smtp") {
    normalizedIncomingHost = normalizeNullableString(incomingHost ?? existing?.incoming_host);
    normalizedIncomingPort = Number(incomingPort ?? existing?.incoming_port);
    normalizedSmtpHost = normalizeNullableString(outgoingHost ?? smtpHost ?? existing?.smtp_host);
    normalizedSmtpPort = Number(outgoingPort ?? smtpPort ?? existing?.smtp_port);
    normalizedSmtpUsername = normalizeNullableString(
      outgoingUsername ?? smtpUsername ?? existing?.smtp_username ?? normalizedOutgoingEmail ?? normalizedFromEmail
    );
    normalizedSmtpEncryption = normalizeSmtpEncryption(smtpEncryption ?? existing?.smtp_encryption);
    normalizedIncomingPasswordEncrypted = null;

    if (!normalizedFromEmail) {
      throw new Error("Email ID is required for SMTP mode.");
    }

    if (!normalizedSmtpHost || !Number.isInteger(normalizedSmtpPort) || normalizedSmtpPort <= 0) {
      throw new Error("Outgoing host and port are required for SMTP mode.");
    }

    if (normalizedIncomingPassword) {
      normalizedIncomingPasswordEncrypted = encryptSecret(normalizedIncomingPassword);
    } else if (existing?.send_mode === "smtp" && existing?.incoming_password_encrypted) {
      normalizedIncomingPasswordEncrypted = existing.incoming_password_encrypted;
    }

    if (!normalizedSmtpUsername) {
      throw new Error("Outgoing username is required for SMTP mode.");
    }

    if (normalizedOutgoingPassword) {
      encryptedPassword = encryptSecret(normalizedOutgoingPassword);
    } else if (existing?.send_mode === "smtp" && existing?.smtp_password_encrypted) {
      encryptedPassword = existing.smtp_password_encrypted;
    } else {
      throw new Error("Outgoing password is required for SMTP mode.");
    }
  } else {
    throw new Error("Invalid email send mode.");
  }

  if (existing) {
    const updateValues = [
      normalizedSendMode,
      appId,
      tenantId,
      normalizedFromName,
      normalizedFromEmail,
      normalizedIncomingEmail,
      normalizedOutgoingEmail,
      normalizedReplyToEmail,
      normalizedIncomingHost,
      Number.isInteger(normalizedIncomingPort) && normalizedIncomingPort > 0 ? normalizedIncomingPort : null,
      normalizedIncomingPasswordEncrypted,
      normalizedSmtpHost,
      Number.isInteger(normalizedSmtpPort) && normalizedSmtpPort > 0 ? normalizedSmtpPort : null,
      normalizedSmtpUsername,
      encryptedPassword,
      normalizedSmtpEncryption,
      normalizedStatus,
      appId,
    ];

    await pool.execute(
      `UPDATE TenantEmailConfigs
       SET send_mode = ?,
           app_id = ?,
           tenant_id = ?,
           from_name = ?,
           from_email = ?,
           incoming_email = ?,
           outgoing_email = ?,
           reply_to_email = ?,
           incoming_host = ?,
           incoming_port = ?,
           incoming_password_encrypted = ?,
           smtp_host = ?,
           smtp_port = ?,
           smtp_username = ?,
           smtp_password_encrypted = ?,
           smtp_encryption = ?,
           status = ?
       WHERE app_id = ?`,
      updateValues
    );
  } else {
    const insertValues = [
      appId,
      tenantId,
      normalizedSendMode,
      normalizedFromName,
      normalizedFromEmail,
      normalizedIncomingEmail,
      normalizedOutgoingEmail,
      normalizedReplyToEmail,
      normalizedIncomingHost,
      Number.isInteger(normalizedIncomingPort) && normalizedIncomingPort > 0 ? normalizedIncomingPort : null,
      normalizedIncomingPasswordEncrypted,
      normalizedSmtpHost,
      Number.isInteger(normalizedSmtpPort) && normalizedSmtpPort > 0 ? normalizedSmtpPort : null,
      normalizedSmtpUsername,
      encryptedPassword,
      normalizedSmtpEncryption,
      normalizedStatus,
    ];

    await pool.execute(
      `INSERT INTO TenantEmailConfigs
        (app_id, tenant_id, send_mode, from_name, from_email, incoming_email, outgoing_email, reply_to_email,
         incoming_host, incoming_port, incoming_password_encrypted, smtp_host, smtp_port, smtp_username,
         smtp_password_encrypted, smtp_encryption, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      insertValues
    );
  }

  return serializeApplicationEmailConfig({
    tenant_email_config_id: existing?.tenant_email_config_id || null,
    app_id: appId,
    tenant_id: tenantId,
    send_mode: normalizedSendMode,
    from_name: normalizedFromName,
    from_email: normalizedFromEmail,
    incoming_email: normalizedIncomingEmail,
    outgoing_email: normalizedOutgoingEmail,
    reply_to_email: normalizedReplyToEmail,
    incoming_host: normalizedIncomingHost,
    incoming_port: Number.isInteger(normalizedIncomingPort) && normalizedIncomingPort > 0 ? normalizedIncomingPort : null,
    incoming_password_encrypted: normalizedIncomingPasswordEncrypted,
    smtp_host: normalizedSmtpHost,
    smtp_port: normalizedSmtpPort,
    smtp_username: normalizedSmtpUsername,
    smtp_password_encrypted: encryptedPassword,
    smtp_encryption: normalizedSmtpEncryption,
    template_html_signup: existing?.template_html_signup || null,
    template_html_login: existing?.template_html_login || null,
    template_html_forgot_password: existing?.template_html_forgot_password || null,
    template_html_email_verification: existing?.template_html_email_verification || null,
    template_html_email_change_otp: existing?.template_html_email_change_otp || null,
    status: normalizedStatus,
    created_at: existing?.created_at || new Date(),
    updated_at: new Date(),
  });
}

async function saveApplicationEmailTemplate({
  appId,
  tenantId = null,
  templateHtmlSignup = null,
  templateHtmlLogin = null,
  templateHtmlForgotPassword = null,
  templateHtmlEmailVerification = null,
  templateHtmlEmailChangeOtp = null,
  templateHtml = null,
}) {
  const existing = await getApplicationEmailConfig(appId);
  const normalizedTemplates = {
    template_html_signup: normalizeTemplateHtml(templateHtmlSignup ?? templateHtml ?? existing?.template_html_signup),
    template_html_login: normalizeTemplateHtml(templateHtmlLogin ?? existing?.template_html_login),
    template_html_forgot_password: normalizeTemplateHtml(
      templateHtmlForgotPassword ?? existing?.template_html_forgot_password
    ),
    template_html_email_verification: normalizeTemplateHtml(
      templateHtmlEmailVerification ?? existing?.template_html_email_verification
    ),
    template_html_email_change_otp: normalizeTemplateHtml(
      templateHtmlEmailChangeOtp ?? existing?.template_html_email_change_otp
    ),
  };

  for (const fieldName of TEMPLATE_KEYS.map(getTemplateFieldName)) {
    const templateValue = normalizedTemplates[fieldName];
    if (templateValue && !templateIncludesPushedValue(templateValue)) {
      throw new Error("HTML templates must include {pushed_value}.");
    }
  }

  if (existing) {
    await pool.execute(
      `UPDATE TenantEmailConfigs
       SET template_html_signup = ?,
           template_html_login = ?,
           template_html_forgot_password = ?,
           template_html_email_verification = ?,
           template_html_email_change_otp = ?
       WHERE app_id = ?`,
      [
        normalizedTemplates.template_html_signup,
        normalizedTemplates.template_html_login,
        normalizedTemplates.template_html_forgot_password,
        normalizedTemplates.template_html_email_verification,
        normalizedTemplates.template_html_email_change_otp,
        appId,
      ]
    );
  } else {
    await pool.execute(
      `INSERT INTO TenantEmailConfigs
        (app_id, tenant_id, template_html_signup, template_html_login, template_html_forgot_password, template_html_email_verification, template_html_email_change_otp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        appId,
        tenantId,
        normalizedTemplates.template_html_signup,
        normalizedTemplates.template_html_login,
        normalizedTemplates.template_html_forgot_password,
        normalizedTemplates.template_html_email_verification,
        normalizedTemplates.template_html_email_change_otp,
      ]
    );
  }

  return serializeApplicationEmailConfig({
    tenant_email_config_id: existing?.tenant_email_config_id || null,
    app_id: appId,
    tenant_id: tenantId,
    send_mode: existing?.send_mode || DEFAULT_SEND_MODE,
    from_name: existing?.from_name || null,
    from_email: existing?.from_email || null,
    reply_to_email: existing?.reply_to_email || null,
    incoming_host: existing?.incoming_host || null,
    incoming_port: existing?.incoming_port || null,
    incoming_password_encrypted: existing?.incoming_password_encrypted || null,
    smtp_host: existing?.smtp_host || null,
    smtp_port: existing?.smtp_port || null,
    smtp_username: existing?.smtp_username || null,
    smtp_password_encrypted: existing?.smtp_password_encrypted || null,
    smtp_encryption: existing?.smtp_encryption || null,
    template_html_signup: normalizedTemplates.template_html_signup,
    template_html_login: normalizedTemplates.template_html_login,
    template_html_forgot_password: normalizedTemplates.template_html_forgot_password,
    template_html_email_verification: normalizedTemplates.template_html_email_verification,
    template_html_email_change_otp: normalizedTemplates.template_html_email_change_otp,
    status: existing?.status || "active",
    created_at: existing?.created_at || new Date(),
    updated_at: new Date(),
  });
}

function renderEmailTemplatePreview({ templateHtml, previewContext }) {
  const context = normalizePreviewContext(previewContext);
  const normalizedTemplateHtml = migrateLegacyTemplateHtml(String(templateHtml || ""));

  if (!normalizedTemplateHtml.trim()) {
    throw new Error("HTML template content is required for preview.");
  }

  const renderedHtml = renderStringTemplate(normalizedTemplateHtml, context);
  return {
    renderedHtml,
    renderedText: stripHtml(renderedHtml),
  };
}

module.exports = {
  DEFAULT_SEND_MODE,
  TEMPLATE_FIELD_BY_KEY,
  getApplicationEmailConfig,
  getTenantEmailConfig: getApplicationEmailConfig,
  getTemplateFieldName,
  migrateLegacyTemplateHtml,
  normalizeSendMode,
  toPublicSendMode,
  normalizeSmtpEncryption,
  normalizeNullableString,
  parseJsonSafely,
  renderEmailTemplatePreview,
  saveApplicationEmailConfig,
  saveTenantEmailConfig: saveApplicationEmailConfig,
  saveApplicationEmailTemplate,
  saveTenantEmailTemplate: saveApplicationEmailTemplate,
  serializeApplicationEmailConfig,
  serializeTenantEmailConfig: serializeApplicationEmailConfig,
};
