import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, CircleAlert, Eye, Loader2, Mail, Save, Settings2, Sparkles, Terminal } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import developerApplicationsService, { normalizeApplication } from "../../services/developerApplicationsService";
import Button from "../../components/ui/Button";

const PREVIEW_MODES = [
  {
    key: "signup_otp",
    templateKey: "signup",
    label: "Signup OTP",
    description: "Show the template as a signup verification email.",
    pushedValue: "482910",
    code: "482910",
  },
  {
    key: "login_otp",
    templateKey: "login",
    label: "Login OTP",
    description: "Preview a one-time login code email.",
    pushedValue: "940271",
    code: "940271",
  },
  {
    key: "forgot_password",
    templateKey: "forgot_password",
    label: "Forgot Password",
    description: "Preview a password reset message.",
    pushedValue: "https://app.example.com/reset-password?token=sample-reset-token",
    code: "RESET",
  },
  {
    key: "email_verification",
    templateKey: "email_verification",
    label: "Email Verification",
    description: "Preview an email verification message.",
    pushedValue: "https://app.example.com/verify-email?token=sample-verification-token",
    code: "VERIFY",
  },
  {
    key: "email_change_otp",
    templateKey: "email_change_otp",
    label: "Email Change OTP",
    description: "Preview the email change verification code message.",
    pushedValue: "734912",
    code: "734912",
  },
];

function createSampleTemplateHtml({ title, heading, intro, closing, valueLabel = "Your code", ctaLabel = "" }) {
  const valueBlock = ctaLabel
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:18px 0 0;">
                    <tr>
                      <td align="center" style="border-radius:999px;background:#1ea672;">
                        <a href="{pushed_value}" style="display:inline-block;padding:14px 24px;border-radius:999px;background:#1ea672;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">
                          ${ctaLabel}
                        </a>
                      </td>
                    </tr>
                  </table>
                  <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#60776d;word-break:break-all;">
                    If the button does not open, paste this link into your browser: {pushed_value}
                  </p>`
    : `<div style="margin-top:8px;font-size:32px;letter-spacing:.18em;font-weight:800;color:#102017;">
                    {pushed_value}
                  </div>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{{appName}} ${title}</title>
  </head>
  <body style="margin:0;padding:0;background:#f4f7f5;font-family:Arial,Helvetica,sans-serif;color:#102017;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background:#ffffff;border:1px solid #d6e2db;border-radius:20px;overflow:hidden;">
            <tr>
              <td style="padding:28px 28px 18px;">
                <div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#5b7064;font-weight:700;">
                  {{appName}}
                </div>
                <h1 style="margin:10px 0 0;font-size:28px;line-height:1.2;color:#102017;">
                  ${heading}
                </h1>
                <p style="margin:14px 0 0;font-size:15px;line-height:1.7;color:#4a5f55;">
                  ${intro}
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 28px 16px;">
                <div style="border:1px solid #cfe0d6;border-radius:18px;padding:20px;background:#f8fbf9;">
                  <div style="font-size:13px;color:#60776d;">${valueLabel}</div>
                  ${valueBlock}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 28px 28px;">
                <p style="margin:0;font-size:14px;line-height:1.7;color:#4a5f55;">
                  ${closing}
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

const TEMPLATE_DEFINITIONS = [
  {
    key: "signup",
    label: "Signup",
    description: "Welcome and verification email for new developers.",
    field: "templateHtmlSignup",
    sampleHtml: createSampleTemplateHtml({
      title: "signup verification",
      heading: "Verify your signup",
      intro: "Hi {{nameOfUser}}, enter the code below to finish creating your Nexera account.",
      closing: "If you did not request this signup, you can safely ignore this email.",
    }),
  },
  {
    key: "login",
    label: "Login",
    description: "One-time sign-in code for returning developers.",
    field: "templateHtmlLogin",
    sampleHtml: createSampleTemplateHtml({
      title: "login code",
      heading: "Sign in with your code",
      intro: "Hi {{nameOfUser}}, use the code below to complete your login.",
      closing: "If you did not try to sign in, you can safely ignore this email.",
    }),
  },
  {
    key: "forgot_password",
    label: "Forgot Password",
    description: "Password reset email for account recovery.",
    field: "templateHtmlForgotPassword",
    sampleHtml: createSampleTemplateHtml({
      title: "password reset",
      heading: "Reset your password",
      intro: "Hi {{nameOfUser}}, use the button below to continue resetting your password.",
      valueLabel: "Password reset link",
      ctaLabel: "Reset password",
      closing: "If you did not request a reset, you can safely ignore this email.",
    }),
  },
  {
    key: "email_verification",
    label: "Email Verification",
    description: "Email confirmation for profile and address verification.",
    field: "templateHtmlEmailVerification",
    sampleHtml: createSampleTemplateHtml({
      title: "email verification",
      heading: "Verify your email",
      intro: "Hi {{nameOfUser}}, confirm your email address with the button below.",
      valueLabel: "Email verification link",
      ctaLabel: "Verify email",
      closing: "If you did not request verification, you can safely ignore this email.",
    }),
  },
  {
    key: "email_change_otp",
    label: "Email Change OTP",
    description: "Verification code email for updating the account email address.",
    field: "templateHtmlEmailChangeOtp",
    sampleHtml: createSampleTemplateHtml({
      title: "email change otp",
      heading: "Confirm your email change",
      intro: "Hi {{nameOfUser}}, use the code below to confirm your new email address: {{newEmail}}.",
      valueLabel: "Email change code",
      closing: "If you did not request this change, you can safely ignore this email.",
    }),
  },
];

function createSampleTemplateDraft() {
  return TEMPLATE_DEFINITIONS.reduce((draft, template) => {
    draft[template.field] = template.sampleHtml;
    return draft;
  }, {});
}

function normalizeTemplateDraft(template) {
  if (!template) {
    return createSampleTemplateDraft();
  }

  return TEMPLATE_DEFINITIONS.reduce((draft, templateDefinition) => {
    draft[templateDefinition.field] =
      migrateLegacyTemplateHtml(template?.[templateDefinition.field]) || templateDefinition.sampleHtml;
    return draft;
  }, {});
}

function migrateLegacyTemplateHtml(value) {
  return String(value || "").replace(/\{\{\{?\s*message_body\s*\}?\}\}/gi, "{pushed_value}");
}

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function Field({ label, error, children, hint }) {
  return (
    <label className="nexera-form-field">
      <span>{label}</span>
      {children}
      {hint ? <small className="text-[var(--text-muted)]">{hint}</small> : null}
      {error ? <small>{error}</small> : null}
    </label>
  );
}

function getPreviewContext(mode, applicationName) {
  const selected = PREVIEW_MODES.find((item) => item.key === mode) || PREVIEW_MODES[0];
  const resetUrl = selected.templateKey === "forgot_password"
    ? selected.pushedValue
    : "https://app.example.com/reset-password?token=sample-reset-token";
  const verificationUrl = selected.templateKey === "email_verification"
    ? selected.pushedValue
    : "https://app.example.com/verify-email?token=sample-verification-token";

  return {
    appName: applicationName || "Nexera",
    nameOfUser: "John Doe",
    developerName: "Developer",
    accountName: "Developer",
    email: "preview@example.com",
    newEmail: "new.email@example.com",
    code: selected.code,
    otpCode: selected.code,
    verificationCode: selected.code,
    resetUrl,
    verificationUrl,
    pushed_value: selected.pushedValue,
    flowName: selected.label,
  };
}

function createEmptyConfigDraft() {
  return {
    sendMode: "normal_email",
    fromName: "",
    fromEmail: "",
    emailPassword: "",
    incomingEmail: "",
    replyToEmail: "",
    incomingHost: "",
    incomingPort: "",
    incomingPassword: "",
    outgoingEmail: "",
    outgoingHost: "",
    outgoingPort: "",
    outgoingUsername: "",
    outgoingPassword: "",
    smtpEncryption: "starttls",
    status: "active",
  };
}

export function DeveloperEmailConfigContent({ appId, onComplete }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [application, setApplication] = useState(null);
  const [emailConfig, setEmailConfig] = useState(null);
  const [editing, setEditing] = useState(false);
  const [configDraft, setConfigDraft] = useState(createEmptyConfigDraft());
  const [templateDraft, setTemplateDraft] = useState(createSampleTemplateDraft());
  const [configSnapshot, setConfigSnapshot] = useState(createEmptyConfigDraft());
  const [templateSnapshot, setTemplateSnapshot] = useState(createSampleTemplateDraft());
  const [configDirty, setConfigDirty] = useState(false);
  const [templateDirty, setTemplateDirty] = useState(false);
  const [previewMode, setPreviewMode] = useState(PREVIEW_MODES[0].key);
  const [previewState, setPreviewState] = useState({
    loading: false,
    error: "",
    renderedHtml: "",
    renderedText: "",
  });
  const [savingConfig, setSavingConfig] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function loadData() {
      setLoading(true);
      setError("");

      try {
        const [appResponse, configResponse, templateResponse] = await Promise.all([
          developerApplicationsService.getApplication(appId),
          developerApplicationsService.getEmailConfig(appId),
          developerApplicationsService.getEmailTemplate(appId),
        ]);

        if (!mounted) return;

        const loadedApplication = normalizeApplication(appResponse.application);
        setApplication(loadedApplication);
        setEmailConfig(configResponse.emailConfig);

        if (configResponse.emailConfig) {
          const config = configResponse.emailConfig;
          const normalizedConfigDraft = {
            sendMode: config.sendMode || "normal_email",
            fromName: config.fromName || "",
            fromEmail: config.fromEmail || "",
            emailPassword: "",
            incomingEmail: config.incomingEmail || "",
            replyToEmail: config.replyToEmail || "",
            incomingHost: config.incomingHost || "",
            incomingPort: config.incomingPort || "",
            incomingPassword: "",
            outgoingEmail: config.outgoingEmail || "",
            outgoingHost: config.outgoingHost || "",
            outgoingPort: config.outgoingPort || "",
            outgoingUsername: config.outgoingUsername || "",
            outgoingPassword: "",
            smtpEncryption: config.smtpEncryption || "starttls",
            status: config.status || "active",
          };
          setEditing(true);
          setConfigDraft(normalizedConfigDraft);
          setConfigSnapshot(normalizedConfigDraft);
          setConfigDirty(false);
        } else {
          const emptyConfig = createEmptyConfigDraft();
          setEditing(false);
          setConfigDraft(emptyConfig);
          setConfigSnapshot(emptyConfig);
          setConfigDirty(false);
        }

        const normalizedTemplateDraft = normalizeTemplateDraft(templateResponse.template);
        setTemplateDraft(normalizedTemplateDraft);
        setTemplateSnapshot(normalizedTemplateDraft);
        setTemplateDirty(false);
      } catch (requestError) {
        if (!mounted) return;
        setError(requestError.response?.data?.error || "Unable to load the email configuration page.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadData();

    return () => {
      mounted = false;
    };
  }, [appId]);

  const previewContext = useMemo(() => getPreviewContext(previewMode, application?.name), [previewMode, application?.name]);
  const currentPreviewMode = PREVIEW_MODES.find((item) => item.key === previewMode) || PREVIEW_MODES[0];
  const currentTemplateDefinition =
    TEMPLATE_DEFINITIONS.find((item) => item.key === currentPreviewMode.templateKey) || TEMPLATE_DEFINITIONS[0];
  const selectedTemplateHtml = templateDraft[currentTemplateDefinition.field] || "";
  const previewTemplateHtml = migrateLegacyTemplateHtml(selectedTemplateHtml);
  const hasConfig = Boolean(emailConfig);
  const customEmailActive = emailConfig?.status === "active";
  const sendMode = configDraft.sendMode || emailConfig?.sendMode || "normal_email";
  const isSmtp = sendMode === "smtp";

  useEffect(() => {
    let mounted = true;
    const timeout = window.setTimeout(async () => {
      setPreviewState((current) => ({ ...current, loading: true, error: "" }));

      if (!previewTemplateHtml.includes("{pushed_value}")) {
        setPreviewState({
          loading: false,
          error: "HTML templates must include {pushed_value}.",
          renderedHtml: "",
          renderedText: "",
        });
        return;
      }

      try {
        const response = await developerApplicationsService.previewEmailTemplate(appId, {
          templateKey: currentTemplateDefinition.key,
          templateHtml: previewTemplateHtml,
          previewContext,
        });

        if (!mounted) {
          return;
        }

        setPreviewState({
          loading: false,
          error: "",
          renderedHtml: response.preview?.renderedHtml || "",
          renderedText: response.preview?.renderedText || "",
        });
      } catch (requestError) {
        if (!mounted) {
          return;
        }
        setPreviewState({
          loading: false,
          error: requestError.response?.data?.error || "Unable to render preview.",
          renderedHtml: "",
          renderedText: "",
        });
      }
    }, 450);

    return () => {
      mounted = false;
      window.clearTimeout(timeout);
    };
  }, [appId, currentTemplateDefinition.key, previewContext, previewTemplateHtml]);

  function updateConfigDraft(key, value) {
    setConfigDirty(true);
    setConfigDraft((current) => ({
      ...current,
      [key]: value,
    }));
  }

  function updateTemplateDraft(key, value) {
    setTemplateDirty(true);
    setTemplateDraft((current) => ({
      ...current,
      [key]: value,
    }));
  }

  function resetEmailSetup() {
    setError("");
    setSaveMessage("");
    setConfigDraft(configSnapshot);
    setTemplateDraft(templateSnapshot);
    setConfigDirty(false);
    setTemplateDirty(false);
  }

  async function saveEmailSetup() {
    setSavingConfig(true);
    setSavingTemplate(true);
    setError("");
    setSaveMessage("");

    try {
      if (editing || configDirty) {
        const configSaved = await saveConfig();
        if (!configSaved) {
          return;
        }
      }

      const templateSaved = await saveTemplate();
      if (!templateSaved) {
        return;
      }
      setSaveMessage("Email setup saved.");
    } finally {
      setSavingConfig(false);
      setSavingTemplate(false);
    }
  }

  async function saveConfig() {
    setSavingConfig(true);
    setError("");
    setSaveMessage("");

    try {
      const payload = {
        sendMode: configDraft.sendMode,
        fromName: configDraft.fromName,
        fromEmail: configDraft.fromEmail,
        emailId: configDraft.fromEmail,
        emailPassword: configDraft.emailPassword,
        incomingEmail: configDraft.incomingEmail,
        replyToEmail: configDraft.replyToEmail,
        incomingHost: configDraft.incomingHost,
        incomingPort: configDraft.incomingPort ? Number(configDraft.incomingPort) : undefined,
        incomingPassword: configDraft.incomingPassword,
        outgoingEmail: configDraft.outgoingEmail,
        outgoingHost: configDraft.outgoingHost,
        outgoingPort: configDraft.outgoingPort ? Number(configDraft.outgoingPort) : undefined,
        outgoingUsername: configDraft.outgoingUsername,
        outgoingPassword: configDraft.outgoingPassword,
        smtpHost: configDraft.outgoingHost,
        smtpPort: configDraft.outgoingPort ? Number(configDraft.outgoingPort) : undefined,
        smtpUsername: configDraft.outgoingUsername,
        smtpPassword: configDraft.outgoingPassword,
        smtpEncryption: configDraft.smtpEncryption,
        status: configDraft.status,
      };

      const response = await developerApplicationsService.saveEmailConfig(appId, payload);
      const refreshedApplication = await developerApplicationsService.getApplication(appId);
      const normalizedApplication = normalizeApplication(refreshedApplication.application);
      setApplication(normalizedApplication);
      setEmailConfig(response.emailConfig);
      setEditing(true);
      setConfigDraft((current) => ({
        ...current,
        emailPassword: "",
        incomingPassword: "",
        outgoingPassword: "",
      }));
      setConfigSnapshot((current) => ({
        ...current,
        emailPassword: "",
        incomingPassword: "",
        outgoingPassword: "",
      }));
      setConfigDirty(false);
      setSaveMessage("Email configuration saved.");
      if (onComplete) {
        onComplete({
          application: normalizedApplication,
          emailConfig: response.emailConfig,
        });
      }
      return true;
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to save the email configuration.");
      return false;
    } finally {
      setSavingConfig(false);
    }
  }

  async function skipConfig() {
    setSavingConfig(true);
    setError("");
    setSaveMessage("");

    try {
      const response = await developerApplicationsService.skipEmailConfig(appId);
      const refreshedApplication = await developerApplicationsService.getApplication(appId);
      const normalizedApplication = normalizeApplication(refreshedApplication.application);
      setApplication(normalizedApplication);
      setEmailConfig(null);
      setEditing(false);
      setSaveMessage(response.message || "Custom email setup skipped.");
      if (onComplete) {
        onComplete({
          application: normalizedApplication,
          emailConfig: null,
        });
      }
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to skip the email configuration.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function saveTemplate() {
    const invalidTemplate = TEMPLATE_DEFINITIONS.find((template) => {
      const html = migrateLegacyTemplateHtml(templateDraft[template.field]);
      return !html.includes("{pushed_value}");
    });

    if (invalidTemplate) {
      setError(`${invalidTemplate.label} template must include {pushed_value}.`);
      return false;
    }

    setSavingTemplate(true);
    setError("");
    setSaveMessage("");

    try {
      const response = await developerApplicationsService.saveEmailTemplate(appId, {
        templateHtmlSignup: migrateLegacyTemplateHtml(templateDraft.templateHtmlSignup),
        templateHtmlLogin: migrateLegacyTemplateHtml(templateDraft.templateHtmlLogin),
        templateHtmlForgotPassword: migrateLegacyTemplateHtml(templateDraft.templateHtmlForgotPassword),
        templateHtmlEmailVerification: migrateLegacyTemplateHtml(templateDraft.templateHtmlEmailVerification),
        templateHtmlEmailChangeOtp: migrateLegacyTemplateHtml(templateDraft.templateHtmlEmailChangeOtp),
      });

      if (response.template) {
        const normalizedSavedTemplate = normalizeTemplateDraft(response.template);
        setTemplateDraft(normalizedSavedTemplate);
        setTemplateSnapshot(normalizedSavedTemplate);
        setTemplateDirty(false);
      }

      setSaveMessage("Email template saved.");
      return true;
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to save the template.");
      return false;
    } finally {
      setSavingTemplate(false);
    }
  }

  return (
    <>
        {error ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {saveMessage ? (
          <div className="auth-error-banner" style={{ borderColor: "rgba(30,166,114,0.28)", background: "rgba(30,166,114,0.12)", color: "var(--text-primary)" }}>
            <Sparkles size={16} />
            <span>{saveMessage}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="nexera-wizard-panel">
            <div className="nexera-loading-panel">
              <Loader2 className="animate-spin" size={18} />
              Loading email settings...
            </div>
          </div>
        ) : null}

        {application ? (
          <div className="nexera-wizard-stack">
            <div className="nexera-dashboard-hero nexera-console-hero">
              <div>
                <span className="section-kicker">Step 3</span>
                <h2 className="nexera-dashboard-title">Email setup</h2>
                <p className="nexera-dashboard-copy">
                  Configure the mail service, then edit five prefilled auth HTML templates without starting from a
                  blank screen.
                </p>
              </div>

              <div className="nexera-console-hero-actions">
                <Badge tone={customEmailActive ? "success" : "neutral"}>
                  {customEmailActive ? "Configured" : "Default service"}
                </Badge>
                <Button variant="ghost" onClick={skipConfig} disabled={savingConfig || savingTemplate || loading}>
                  Skip email setup
                </Button>
                <Button variant="ghost" onClick={resetEmailSetup} disabled={savingConfig || savingTemplate || loading}>
                  Reset
                </Button>
                <Button onClick={saveEmailSetup} disabled={savingConfig || savingTemplate || loading}>
                  {savingConfig || savingTemplate ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                  Save email setup
                </Button>
              </div>
            </div>

            <div className="nexera-email-stack">
              <section className="nexera-wizard-panel">
                <div className="nexera-panel-header">
                  <div>
                    <span className="section-kicker">Status</span>
                    <h2>{customEmailActive ? "Custom email is active" : "Using Nexera default email service"}</h2>
                  </div>
                  <Badge tone={customEmailActive ? "success" : "neutral"}>
                    {customEmailActive ? "Configured" : "Default service"}
                  </Badge>
                </div>

                {hasConfig ? (
                  <div className="nexera-summary-grid">
                    <div className="nexera-summary-card">
                      <span>Send mode</span>
                      <strong>{emailConfig.sendMode || "generic_email"}</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>From email</span>
                      <strong>{emailConfig.fromEmail || "Not set"}</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Template type</span>
                      <strong>5 reusable templates</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Status</span>
                      <strong>{emailConfig.status === "disabled" ? "Fallback to default" : "Active"}</strong>
                    </div>
                    <div className="nexera-summary-card">
                      <span>Secrets</span>
                      <strong>Masked</strong>
                    </div>
                  </div>
                ) : (
                  <div className="nexera-inline-placeholder nexera-icon-callout">
                    <Mail size={32} />
                    <span>
                      No custom email config is saved yet, so Nexera will use the default email service for auth mail
                      until you choose to configure one.
                    </span>
                  </div>
                )}

                <div className="nexera-panel-actions">
                  <Button variant={editing ? "ghost" : "primary"} onClick={() => setEditing((current) => !current)}>
                    <Settings2 size={16} />
                    {editing ? "Hide Configure" : "Configure custom email"}
                  </Button>
                </div>
              </section>

              {editing ? (
                <section className="nexera-wizard-panel">
                  <div className="nexera-panel-header">
                    <div>
                      <span className="section-kicker">Connection</span>
                      <h2>Mail service settings</h2>
                    </div>
                    <Badge tone="info">{isSmtp ? "SMTP" : "Normal email"}</Badge>
                  </div>

                  <div className="nexera-radio-grid">
                    <button
                      type="button"
                      className={`nexera-role-card ${sendMode === "normal_email" ? "role-card-active" : ""}`}
                      onClick={() => updateConfigDraft("sendMode", "normal_email")}
                    >
                      <Mail size={18} />
                      <strong>Normal email</strong>
                      <p>Use a sender email and password, while keeping the rest of the configuration simple.</p>
                    </button>
                    <button
                      type="button"
                      className={`nexera-role-card ${sendMode === "smtp" ? "role-card-active" : ""}`}
                      onClick={() => updateConfigDraft("sendMode", "smtp")}
                    >
                      <Terminal size={18} />
                      <strong>SMTP</strong>
                      <p>Configure outgoing SMTP sending values with optional reference fields. Nexera does not read mailboxes.</p>
                    </button>
                  </div>

                  <div className="nexera-form-grid">
                    <Field label="From name">
                      <input
                        className="nexera-input"
                        value={configDraft.fromName}
                        onChange={(event) => updateConfigDraft("fromName", event.target.value)}
                      />
                    </Field>
                    <Field label="From email">
                      <input
                        className="nexera-input"
                        type="email"
                        value={configDraft.fromEmail}
                        onChange={(event) => updateConfigDraft("fromEmail", event.target.value)}
                      />
                    </Field>
                  </div>

                  <div className="nexera-form-grid">
                    <Field label="Sender password">
                      <input
                        className="nexera-input"
                        type="password"
                        placeholder={hasConfig ? "Configured" : "Enter password"}
                        value={configDraft.emailPassword}
                        onChange={(event) => updateConfigDraft("emailPassword", event.target.value)}
                      />
                    </Field>
                    <Field label="Status">
                      <select
                        className="nexera-input"
                        value={configDraft.status}
                        onChange={(event) => updateConfigDraft("status", event.target.value)}
                      >
                        <option value="active">Active</option>
                        <option value="disabled">Disabled</option>
                      </select>
                    </Field>
                  </div>

                  {isSmtp ? (
                    <div className="nexera-role-list">
                      <div className="nexera-form-grid">
                        <Field label="Incoming email (optional)">
                          <input
                            className="nexera-input"
                            type="email"
                            value={configDraft.incomingEmail}
                            onChange={(event) => updateConfigDraft("incomingEmail", event.target.value)}
                          />
                        </Field>
                        <Field label="Incoming server (optional)">
                          <input
                            className="nexera-input"
                            value={configDraft.incomingHost}
                            onChange={(event) => updateConfigDraft("incomingHost", event.target.value)}
                          />
                        </Field>
                      </div>

                      <div className="nexera-form-grid">
                        <Field label="Incoming port (optional)">
                          <input
                            className="nexera-input"
                            type="number"
                            min="1"
                            max="65535"
                            value={configDraft.incomingPort}
                            onChange={(event) => updateConfigDraft("incomingPort", event.target.value)}
                          />
                        </Field>
                        <Field label="Incoming password (optional)">
                          <input
                            className="nexera-input"
                            type="password"
                            placeholder={hasConfig ? "Configured" : "Enter password"}
                            value={configDraft.incomingPassword}
                            onChange={(event) => updateConfigDraft("incomingPassword", event.target.value)}
                          />
                        </Field>
                      </div>

                      <div className="nexera-form-grid">
                        <Field label="Outgoing email">
                          <input
                            className="nexera-input"
                            type="email"
                            value={configDraft.outgoingEmail}
                            onChange={(event) => updateConfigDraft("outgoingEmail", event.target.value)}
                          />
                        </Field>
                        <Field label="Outgoing server">
                          <input
                            className="nexera-input"
                            value={configDraft.outgoingHost}
                            onChange={(event) => updateConfigDraft("outgoingHost", event.target.value)}
                          />
                        </Field>
                      </div>

                      <div className="nexera-form-grid">
                        <Field label="Outgoing port">
                          <input
                            className="nexera-input"
                            type="number"
                            min="1"
                            max="65535"
                            value={configDraft.outgoingPort}
                            onChange={(event) => updateConfigDraft("outgoingPort", event.target.value)}
                          />
                        </Field>
                        <Field label="Outgoing password">
                          <input
                            className="nexera-input"
                            type="password"
                            placeholder={hasConfig ? "Configured" : "Enter password"}
                            value={configDraft.outgoingPassword}
                            onChange={(event) => updateConfigDraft("outgoingPassword", event.target.value)}
                          />
                        </Field>
                      </div>

                      <div className="nexera-form-grid">
                        <Field label="Outgoing username">
                          <input
                            className="nexera-input"
                            value={configDraft.outgoingUsername}
                            onChange={(event) => updateConfigDraft("outgoingUsername", event.target.value)}
                          />
                        </Field>
                        <Field label="SMTP encryption">
                          <select
                            className="nexera-input"
                            value={configDraft.smtpEncryption}
                            onChange={(event) => updateConfigDraft("smtpEncryption", event.target.value)}
                          >
                            <option value="starttls">StartTLS</option>
                            <option value="ssl">SSL</option>
                            <option value="none">None</option>
                          </select>
                        </Field>
                      </div>
                    </div>
                  ) : null}

                  <div className="nexera-panel-actions">
                    <span className="nexera-inline-note">
                      Saved secrets are masked here and only sent to the backend when you type a replacement. Disabled
                      custom configs fall back to Nexera default transactional email delivery.
                    </span>
                  </div>
                </section>
              ) : null}

              <section className="nexera-wizard-panel nexera-email-template-panel">
                <Button
                  className="nexera-email-template-save"
                  onClick={saveTemplate}
                  disabled={savingConfig || savingTemplate || loading}
                >
                  {savingTemplate ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                  Save template
                </Button>
                <div className="nexera-panel-header nexera-email-template-header">
                  <div className="nexera-email-template-heading">
                    <div>
                      <span className="section-kicker">Template</span>
                      <h2>HTML templates and live preview</h2>
                      <p className="text-[var(--text-muted)]" style={{ marginTop: 8 }}>
                        Switch between the five auth templates below, edit the selected one, and preview it with the
                        flow mode you want to check. Legacy {"{{message_body}}"} placeholders are saved as {"{pushed_value}"}.
                      </p>
                    </div>
                  </div>
                  <div className="nexera-email-template-heading nexera-email-template-preview-heading">
                    <span className="section-kicker">Live preview</span>
                    <h2>{currentPreviewMode.label}</h2>
                  </div>
                </div>

                <div className="nexera-email-template-grid">
                  <div className="nexera-email-editor-panel">
                    <div className="nexera-email-code-frame">
                      <textarea
                        className="nexera-input nexera-code-area nexera-email-code-area"
                        rows={24}
                        value={selectedTemplateHtml}
                        onChange={(event) => updateTemplateDraft(currentTemplateDefinition.field, event.target.value)}
                      />
                    </div>

                  </div>

                  <div className="nexera-email-preview-panel">
                    <div className="nexera-preview-shell">
                      {previewState.loading ? (
                        <div className="nexera-loading-panel nexera-preview-state">
                          <Loader2 className="animate-spin" size={16} />
                          Updating preview...
                        </div>
                      ) : previewState.error ? (
                        <div className="nexera-inline-placeholder is-warning nexera-preview-state">
                          <CircleAlert size={16} />
                          <span>{previewState.error}</span>
                        </div>
                      ) : (
                        <iframe
                          key={`${currentTemplateDefinition.key}:${previewMode}`}
                          title="Email preview"
                          className="nexera-preview-iframe"
                          srcDoc={
                            previewState.renderedHtml ||
                              "<div style='font-family:sans-serif;padding:24px;color:#111'>Preview will appear here.</div>"
                          }
                        />
                      )}
                    </div>
                  </div>
                </div>

                <div className="nexera-preview-mode-row">
                  {PREVIEW_MODES.map((mode) => (
                    <button
                      key={mode.key}
                      type="button"
                      className={`nexera-role-card nexera-preview-mode-card ${previewMode === mode.key ? "role-card-active" : ""}`}
                      onClick={() => setPreviewMode(mode.key)}
                    >
                      <Eye size={18} />
                      <strong>{mode.label}</strong>
                      <p>{mode.description}</p>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </div>
        ) : null}
    </>
  );
}

export default function DeveloperEmailConfigPage() {
  const { user, logout } = useAuth();
  const { appId } = useParams();

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          <Link to="/developer" className="nexera-back-link">
            <ArrowLeft size={16} />
            Applications
          </Link>
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">Developer Console</span>
          <h1 className="nexera-dashboard-title">Email Config</h1>
          <p className="nexera-dashboard-copy">
            Configure the application mail mode, keep saved secrets masked, and edit the reusable template with a
            live preview for every auth flow.
          </p>
        </div>

        <DeveloperEmailConfigContent appId={appId} />
      </section>
    </ConsoleLayout>
  );
}
