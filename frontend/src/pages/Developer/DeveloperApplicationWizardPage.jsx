import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  CircleAlert,
  Check,
  Download,
  Globe,
  KeyRound,
  Loader2,
  Network,
  Plus,
  Copy,
  Save,
  ShieldCheck,
  Smartphone,
  RefreshCw,
  Trash2,
  Webhook,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import developerApplicationsService, {
  AUTH_MODE_LABELS,
  ROLE_TIMEOUT_LIMITS,
  buildRoleUpdatePayload,
  normalizeApplication,
  normalizeRole,
} from "../../services/developerApplicationsService";
import Button from "../../components/ui/Button";
import { DeveloperEmailConfigContent } from "./DeveloperEmailConfigPage";
import { API_BASE_URL } from "../../services/apiClient";

const PLATFORM_OPTIONS = [
  {
    id: "web",
    label: "Web",
    description: "Browser-based apps, server-rendered sites, or SPAs.",
    appType: "web_spa",
    supportsWeb: true,
    supportsMobile: false,
    icon: Globe,
  },
  {
    id: "mobile",
    label: "Mobile",
    description: "iOS and Android client applications.",
    appType: "mobile",
    supportsWeb: false,
    supportsMobile: true,
    icon: Smartphone,
  },
  {
    id: "both",
    label: "Both",
    description: "A shared backend that serves web and mobile together.",
    appType: "web_spa",
    supportsWeb: true,
    supportsMobile: true,
    icon: Webhook,
  },
];

const VALIDATION_MODE_OPTIONS = [
  {
    id: "central_session",
    label: AUTH_MODE_LABELS.central_session,
    description: "Nexera validates protected requests against the live session state.",
    icon: ShieldCheck,
  },
  {
    id: "local_jwt",
    label: AUTH_MODE_LABELS.local_jwt,
    description: "Your backend verifies short-lived RS256 JWTs using Nexera JWKS.",
    icon: KeyRound,
  },
  {
    id: "hybrid",
    label: AUTH_MODE_LABELS.hybrid,
    description: "Use local JWT verification with central checks for sensitive actions.",
    icon: Network,
  },
];

const APPLICATION_ENVIRONMENT_OPTIONS = [
  { id: "production", label: "Production" },
  { id: "staging", label: "Staging" },
  { id: "development", label: "Development" },
];

const TOKEN_TTL_LIMITS = {
  accessMinutes: { min: 5, max: 60 },
  idMinutes: { min: 5, max: 60 },
  refreshDays: { min: 1, max: 365 },
};

const API_KEY_SCOPE_OPTIONS = [
  { id: "sessions:validate", label: "Central session validation" },
  { id: "tokens:validate", label: "Central token validation" },
  { id: "tokens:introspect", label: "OAuth introspection" },
  { id: "revocations:read", label: "Revocation feed" },
  { id: "apps:status", label: "Application status" },
  { id: "users:status", label: "User status" },
];

const DEFAULT_API_KEY_SCOPES = [
  "sessions:validate",
  "tokens:validate",
  "tokens:introspect",
  "revocations:read",
];

const SOCIAL_PROVIDER_OPTIONS = [
  {
    id: "google",
    label: "Google",
    fields: [
      { key: "clientId", label: "Google Client ID", placeholder: "000000000000-example.apps.googleusercontent.com" },
      { key: "clientSecret", label: "Google Client Secret", placeholder: "GOCSPX-..." },
    ],
    guidance: [
      "Create a Web OAuth client in Google Cloud.",
      "Add the client-domain callback URL as an authorized redirect URI.",
      "Use only OpenID, email, and profile permissions.",
      "Paste the Client ID and Client Secret here.",
    ],
  },
  {
    id: "facebook",
    label: "Facebook/Meta",
    fields: [
      { key: "clientId", label: "Meta App ID", placeholder: "123456789012345" },
      { key: "clientSecret", label: "Meta App Secret", placeholder: "App secret" },
    ],
    guidance: [
      "Create a Meta app and enable Facebook Login.",
      "Add the client-domain callback URL as a valid OAuth redirect URI.",
      "Request only email and public_profile permissions.",
      "Paste the App ID and App Secret here.",
    ],
  },
  {
    id: "apple",
    label: "Apple",
    fields: [
      { key: "clientId", label: "Apple Services ID", placeholder: "com.example.app.web" },
      { key: "teamId", label: "Apple Team ID", placeholder: "ABCDE12345" },
      { key: "keyId", label: "Apple Key ID", placeholder: "A1B2C3D4E5" },
      { key: "privateKey", label: "Apple private key", placeholder: "-----BEGIN PRIVATE KEY-----" },
    ],
    guidance: [
      "Enable Sign in with Apple and create a Services ID.",
      "Register the client-domain callback URL as the return URL.",
      "Create a Sign in with Apple key, then paste the Team ID, Key ID, and .p8 private key.",
      "Use only name and email; Nexera stores Apple's stable subject for future logins.",
    ],
  },
];

const STEP_TITLES = [
  "Basic details",
  "Roles",
  "Email setup optional",
  "Social logins",
  "Activate and API keys",
];

const SECRET_VISIBLE_MS = 5 * 60 * 1000;

const STEP_SLUGS = ["basic", "roles", "email", "social", "credentials"];

function createSecretVerificationEntry() {
  return {
    value: "",
    loading: false,
    result: null,
    error: "",
  };
}

function createSecretVerificationState() {
  return {
    production: createSecretVerificationEntry(),
    test: createSecretVerificationEntry(),
  };
}

function createSocialProviderDrafts(providers = []) {
  const providerMap = Object.fromEntries((providers || []).map((provider) => [provider.provider, provider]));

  return Object.fromEntries(
    SOCIAL_PROVIDER_OPTIONS.map((option) => {
      const saved = providerMap[option.id] || {};
      return [
        option.id,
        {
          clientId: saved.clientId || "",
          clientSecret: "",
          teamId: saved.teamId || "",
          keyId: saved.keyId || "",
          privateKey: "",
        },
      ];
    })
  );
}

function providerDraftHasEnteredCredentials(providerId, draft = {}) {
  if (providerId === "apple") {
    return Boolean(
      String(draft.clientId || "").trim() &&
        String(draft.teamId || "").trim() &&
        String(draft.keyId || "").trim() &&
        String(draft.privateKey || "").trim()
    );
  }

  return Boolean(String(draft.clientId || "").trim() && String(draft.clientSecret || "").trim());
}

function providerDraftHasAnyInput(option, draft = {}) {
  return option.fields.some((field) => String(draft[field.key] || "").trim());
}

function buildSocialProviderPayload(drafts = {}) {
  const providers = {};

  for (const option of SOCIAL_PROVIDER_OPTIONS) {
    const draft = drafts[option.id] || {};
    if (!providerDraftHasEnteredCredentials(option.id, draft)) {
      continue;
    }

    providers[option.id] = {
      clientId: String(draft.clientId || "").trim(),
    };

    if (option.id === "apple") {
      providers[option.id].teamId = String(draft.teamId || "").trim();
      providers[option.id].keyId = String(draft.keyId || "").trim();
      providers[option.id].privateKey = String(draft.privateKey || "").trim();
    } else {
      providers[option.id].clientSecret = String(draft.clientSecret || "").trim();
    }
  }

  return providers;
}

function buildSocialCallbackUrl(provider, application = null) {
  const baseUrl = String(application?.primaryBaseUrl || "https://example.com").replace(/\/+$/, "");
  const path = `/public/api/v1/sessions/social/${provider}/callback`;
  return baseUrl ? `${baseUrl}${path}` : path;
}

function buildBackendDownloadUrl(pathValue) {
  const baseUrl = String(API_BASE_URL || "").replace(/\/+$/, "");
  return baseUrl ? `${baseUrl}${pathValue}` : pathValue;
}

const NEXERA_SETUP_GUIDE_DOWNLOAD_URL = buildBackendDownloadUrl("/public/api/v1/docs/nexera-setup.md");

function formatSocialCheckTime(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function getSocialCredentialInsight({ option, draft, savedProvider }) {
  if (savedProvider?.configured) {
    const savedAt = formatSocialCheckTime(savedProvider.updatedAt || savedProvider.createdAt);
    return {
      tone: "success",
      title: savedAt ? `Credentials saved on ${savedAt}` : "Credentials saved",
      detail:
        "Nexera stores these credentials encrypted and verifies the real provider exchange only during the client-domain social login flow.",
    };
  }

  const complete = providerDraftHasEnteredCredentials(option.id, draft);
  const started = providerDraftHasAnyInput(option, draft);

  if (complete) {
    return {
      tone: "warning",
      title: "Ready to save",
      detail: "The fields look complete. Save them here, then verify with a real login from the registered client callback domain.",
    };
  }

  if (started) {
    return {
      tone: "warning",
      title: "Incomplete credentials",
      detail:
        "This provider will not be saved until every required field is filled.",
    };
  }

  return {
    tone: "neutral",
    title: "Not configured",
    detail:
      "This optional provider is skipped until credentials are saved.",
  };
}

function getStepNumberFromSlug(value) {
  const index = STEP_SLUGS.indexOf(String(value || "").trim().toLowerCase());
  return index >= 0 ? index + 1 : null;
}

function getStepSlug(number) {
  return STEP_SLUGS[Math.max(0, Math.min(STEP_SLUGS.length - 1, Number(number || 1) - 1))];
}

function normalizePrimaryBaseUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }

  if (/^https?:\/\//i.test(raw)) {
    return raw;
  }

  return `https://${raw}`;
}

function normalizeAuthMode(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return VALIDATION_MODE_OPTIONS.some((option) => option.id === normalized) ? normalized : "central_session";
}

function normalizeApplicationEnvironment(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return APPLICATION_ENVIRONMENT_OPTIONS.some((option) => option.id === normalized) ? normalized : "production";
}

function validationDefaultsForMode(authMode) {
  const normalizedMode = normalizeAuthMode(authMode);

  if (normalizedMode === "local_jwt" || normalizedMode === "hybrid") {
    return {
      issueIdTokens: false,
      allowRevocationFeed: true,
    };
  }

  return {
    issueIdTokens: false,
    allowRevocationFeed: false,
  };
}

function secondsToMinutes(value, fallbackMinutes = 15) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? String(Math.round(parsed / 60)) : String(fallbackMinutes);
}

function secondsToDays(value, fallbackDays = 30) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? String(Math.round(parsed / 86400)) : String(fallbackDays);
}

function buildValidationDraft(application = null) {
  const authMode = normalizeAuthMode(application?.authMode);
  const defaults = validationDefaultsForMode(authMode);
  const usesLocalTokens = authMode === "local_jwt" || authMode === "hybrid";

  return {
    authMode,
    issueIdTokens: Boolean(application?.issueIdTokens ?? defaults.issueIdTokens),
    allowRevocationFeed: usesLocalTokens && Boolean(application?.allowRevocationFeed ?? defaults.allowRevocationFeed),
    accessTokenTtlMinutes: secondsToMinutes(application?.accessTokenTtlSeconds, 15),
    idTokenTtlMinutes: secondsToMinutes(application?.idTokenTtlSeconds, 15),
    refreshTokenTtlDays: secondsToDays(application?.refreshTokenTtlSeconds, 30),
  };
}

function parseIntegerField(label, value, { min, max }) {
  const rawValue = String(value ?? "").trim();
  if (!/^\d+$/.test(rawValue)) {
    throw new Error(`${label} must be a whole number.`);
  }

  const parsed = Number(rawValue);
  if (parsed < min || parsed > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }

  return parsed;
}

function buildValidationPayload(draft) {
  const authMode = normalizeAuthMode(draft?.authMode);
  const usesLocalTokens = authMode === "local_jwt" || authMode === "hybrid";
  const accessTokenTtlMinutes = usesLocalTokens
    ? parseIntegerField("Access token TTL", draft?.accessTokenTtlMinutes, TOKEN_TTL_LIMITS.accessMinutes)
    : 15;
  const idTokenTtlMinutes = draft?.issueIdTokens
    ? parseIntegerField("ID token TTL", draft?.idTokenTtlMinutes, TOKEN_TTL_LIMITS.idMinutes)
    : 15;
  const refreshTokenTtlDays = parseIntegerField("Refresh token TTL", draft?.refreshTokenTtlDays, TOKEN_TTL_LIMITS.refreshDays);

  return {
    authMode,
    allowCentralValidation: authMode === "central_session" || authMode === "hybrid",
    issueJwtAccessTokens: usesLocalTokens,
    issueIdTokens: Boolean(draft?.issueIdTokens),
    allowRevocationFeed: usesLocalTokens && Boolean(draft?.allowRevocationFeed),
    accessTokenTtlSeconds: accessTokenTtlMinutes * 60,
    idTokenTtlSeconds: idTokenTtlMinutes * 60,
    refreshTokenTtlSeconds: refreshTokenTtlDays * 86400,
  };
}

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function getPlatformPillLabel(platform) {
  return platform?.id === "both" ? "Web + Mobile" : platform?.label;
}

function StepPill({ number, title, active, complete, onClick }) {
  return (
    <button type="button" className={`nexera-step-pill ${active ? "is-active" : ""} ${complete ? "is-complete" : ""}`} onClick={onClick}>
      <span>{number}</span>
      <strong>{title}</strong>
    </button>
  );
}

function LabeledInput({ label, error, className = "", ...props }) {
  return (
    <label className={`nexera-form-field ${className}`.trim()}>
      <span>{label}</span>
      <input className="nexera-input" {...props} />
      {error ? <small>{error}</small> : null}
    </label>
  );
}

function LabeledSelect({ label, className = "", children, ...props }) {
  return (
    <label className={`nexera-form-field ${className}`.trim()}>
      <span>{label}</span>
      <select className="nexera-input" {...props}>
        {children}
      </select>
    </label>
  );
}

function LabeledTextarea({ label, error, className = "", ...props }) {
  return (
    <label className={`nexera-form-field ${className}`.trim()}>
      <span>{label}</span>
      <textarea className="nexera-input nexera-textarea" {...props} />
      {error ? <small>{error}</small> : null}
    </label>
  );
}

function SecretVerificationBar({ label, placeholder, state, onChange, onSubmit }) {
  const resultClass = state.result === "match" ? "is-match" : state.result === "mismatch" ? "is-mismatch" : "";
  const resultText = state.result === "match"
    ? `${label} secret verified`
    : state.result === "mismatch"
      ? `${label} secret does not match`
      : "";

  return (
    <form className="nexera-secret-verify-form" onSubmit={onSubmit}>
      <div className="nexera-secret-verify-bar">
        <input
          className="nexera-input"
          type="password"
          value={state.value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={`${label} secret to verify`}
          autoComplete="off"
        />
        <Button type="submit" variant="ghost" className="nexera-secret-copy-button" disabled={state.loading}>
          {state.loading ? <Loader2 className="animate-spin" size={16} /> : <ShieldCheck size={16} />}
          Verify
        </Button>
      </div>
      {state.error || resultText ? (
        <span className={`nexera-secret-verify-status ${state.error ? "is-error" : resultClass}`.trim()}>
          {state.error || resultText}
        </span>
      ) : null}
    </form>
  );
}

function LabeledToggle({ label, checked, onChange, description, className = "", splitHeader = false, disabled = false }) {
  if (splitHeader) {
    return (
      <div className={`nexera-split-toggle ${className}`.trim()}>
        <span className="nexera-split-toggle-header">{label}</span>
        <label className={`nexera-toggle nexera-split-toggle-card ${checked ? "is-checked" : ""} ${disabled ? "is-disabled" : ""}`.trim()}>
          <input type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
          <span>{description ? <small>{description}</small> : null}</span>
        </label>
      </div>
    );
  }

  return (
    <label className={`nexera-toggle ${checked ? "is-checked" : ""} ${disabled ? "is-disabled" : ""} ${className}`.trim()}>
      <input type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
      <span>
        <strong>{label}</strong>
        {description ? <small>{description}</small> : null}
      </span>
    </label>
  );
}

function PlatformCard({ option, active, onSelect }) {
  const Icon = option.icon;

  return (
    <button type="button" className={`nexera-platform-card ${active ? "is-selected" : ""}`} onClick={onSelect}>
      <div className="nexera-platform-icon">
        <Icon size={20} />
      </div>
      <strong>{option.label}</strong>
      <p>{option.description}</p>
    </button>
  );
}

function SocialProviderEditor({ option, application, draft, savedProvider, busy, deleting, onChange, onDelete }) {
  const configured = Boolean(savedProvider?.configured);
  const resultTone = configured ? "success" : "neutral";
  const resultLabel = configured ? "Credentials saved" : "Not configured";
  const callbackUrl = buildSocialCallbackUrl(option.id, application);
  const insight = getSocialCredentialInsight({ option, draft, savedProvider });

  return (
    <article className="nexera-social-provider-card">
      <div className="nexera-panel-header">
        <div className="nexera-social-provider-title">
          <div>
            <span className="section-kicker">{option.label}</span>
          </div>
        </div>
        <Badge tone={resultTone}>{resultLabel}</Badge>
      </div>

      <div className="nexera-form-grid">
        {option.fields.map((field) =>
          field.key === "privateKey" ? (
            <LabeledTextarea
              key={field.key}
              label={field.label}
              value={draft[field.key] || ""}
              onChange={(event) => onChange(option.id, field.key, event.target.value)}
              placeholder={savedProvider?.hasPrivateKey ? "Saved. Paste a new key to replace it." : field.placeholder}
              rows={5}
              autoComplete="off"
            />
          ) : (
            <LabeledInput
              key={field.key}
              label={field.label}
              type={field.key.toLowerCase().includes("secret") ? "password" : "text"}
              value={draft[field.key] || ""}
              onChange={(event) => onChange(option.id, field.key, event.target.value)}
              placeholder={savedProvider?.hasClientSecret && field.key === "clientSecret" ? "Saved. Enter a new secret to replace it." : field.placeholder}
              autoComplete="off"
            />
          )
        )}
      </div>

      <div className="nexera-social-provider-guidance">
        <span>Provider setup</span>
        <code>{callbackUrl}</code>
        <ul>
          {option.guidance.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>

      <div className={`nexera-social-check-note is-${insight.tone}`}>
        <strong>{insight.title}</strong>
        <p>{insight.detail}</p>
      </div>

      <div className="nexera-social-provider-footer">
        <span>
          {configured
            ? `Using ${savedProvider.clientId || "saved client ID"}`
            : `Enter ${option.label} credentials to save.`}
        </span>
        {configured ? (
          <Button type="button" variant="ghost" onClick={() => onDelete(option.id)} disabled={busy || deleting}>
            {deleting ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
            Delete credentials
          </Button>
        ) : null}
      </div>

    </article>
  );
}

function RoleEditor({ role, draft, dirty, onChange, onSave, onDelete, saving, deleting, supportsWeb, supportsMobile }) {
  const timeoutPanelCount = Number(Boolean(supportsWeb)) + Number(Boolean(supportsMobile));
  const singleTimeoutLayout = timeoutPanelCount === 1;

  const webTimeoutMax = ROLE_TIMEOUT_LIMITS[draft.webSessionTimeoutUnit] || ROLE_TIMEOUT_LIMITS.hours;
  const mobileTimeoutMax = ROLE_TIMEOUT_LIMITS[draft.mobileSessionTimeoutUnit] || ROLE_TIMEOUT_LIMITS.months;

  return (
    <article className="nexera-role-editor">
      <div className="nexera-role-editor-header">
        <div>
          <div className="nexera-role-title-row">
            <h3>{draft.roleName || role.roleName}</h3>
            <Badge tone={dirty ? "warning" : "success"}>{dirty ? "Unsaved" : "Synced"}</Badge>
          </div>
          <p>
            Status: <strong>{role.status}</strong>
          </p>
          <p>
            Public role ID: <strong>{role.publicRoleId || "Not issued yet"}</strong>
          </p>
        </div>
      </div>

      <div className="nexera-role-editor-grid">
        <div className="nexera-role-editor-grid-two">
          <LabeledInput
            label="Role name"
            value={draft.roleName}
            onChange={(event) => onChange(role.tenantRoleId, "roleName", event.target.value)}
          />
          <LabeledSelect
            label="Status"
            value={draft.status}
            onChange={(event) => onChange(role.tenantRoleId, "status", event.target.value)}
          >
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </LabeledSelect>
          <LabeledSelect
            label="Authenticator 2FA"
            value={draft.totpMfaPolicy || "optional"}
            onChange={(event) => onChange(role.tenantRoleId, "totpMfaPolicy", event.target.value)}
          >
            <option value="optional">Optional</option>
            <option value="required">Required</option>
            <option value="off">Off</option>
          </LabeledSelect>
        </div>

        <div className={`nexera-role-editor-timeout-layout ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
          <div className={`nexera-role-editor-timeouts ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
            {supportsWeb ? (
              <div className="nexera-time-grid">
                <LabeledInput
                  label="Web timeout"
                  type="number"
                  step="1"
                  min="1"
                  max={webTimeoutMax}
                  value={draft.webSessionTimeoutValue}
                  onChange={(event) => onChange(role.tenantRoleId, "webSessionTimeoutValue", event.target.value)}
                />
                <LabeledSelect
                  label="Unit"
                  value={draft.webSessionTimeoutUnit}
                  onChange={(event) => onChange(role.tenantRoleId, "webSessionTimeoutUnit", event.target.value)}
                >
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                  <option value="months">Months</option>
                </LabeledSelect>
              </div>
            ) : null}

            {supportsMobile ? (
              <div className="nexera-time-grid">
                <LabeledInput
                  label="Mobile timeout"
                  type="number"
                  step="1"
                  min="1"
                  max={mobileTimeoutMax}
                  value={draft.mobileSessionTimeoutValue}
                  onChange={(event) => onChange(role.tenantRoleId, "mobileSessionTimeoutValue", event.target.value)}
                />
                <LabeledSelect
                  label="Unit"
                  value={draft.mobileSessionTimeoutUnit}
                  onChange={(event) => onChange(role.tenantRoleId, "mobileSessionTimeoutUnit", event.target.value)}
                >
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                  <option value="months">Months</option>
                </LabeledSelect>
              </div>
            ) : null}
          </div>

          <div className={`nexera-role-editor-toggle-slot ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
            <LabeledToggle
              label="Require signup OTP"
              checked={draft.requireSignupOtp}
              description="If enabled, the final tenant user row is created only after OTP verification."
              splitHeader
              onChange={(event) => onChange(role.tenantRoleId, "requireSignupOtp", event.target.checked)}
            />
          </div>
        </div>

      </div>

      <div className="nexera-role-editor-actions">
        <Button
          variant="danger"
          onClick={() => onDelete(role.tenantRoleId)}
          disabled={saving || deleting}
        >
          {deleting ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
          Delete role
        </Button>
        <Button variant="ghost" onClick={() => onSave(role.tenantRoleId)} disabled={!dirty || saving || deleting}>
          {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
          Save role
        </Button>
      </div>
    </article>
  );
}

function isRoleDraftDirty(role, draft) {
  if (!role || !draft) {
    return false;
  }

  return (
    String(draft.roleName || "").trim() !== String(role.roleName || "").trim() ||
    String(draft.status || "active") !== String(role.status || "active") ||
    String(draft.webSessionTimeoutValue || "") !== String(role.webSessionTimeoutValue ?? "") ||
    String(draft.webSessionTimeoutUnit || "hours") !== String(role.webSessionTimeoutUnit || "hours") ||
    String(draft.mobileSessionTimeoutValue || "") !== String(role.mobileSessionTimeoutValue ?? "") ||
    String(draft.mobileSessionTimeoutUnit || "months") !== String(role.mobileSessionTimeoutUnit || "months") ||
    Boolean(draft.requireSignupOtp) !== Boolean(role.requireSignupOtp) ||
    String(draft.totpMfaPolicy || "optional") !== String(role.totpMfaPolicy || "optional")
  );
}

export default function DeveloperApplicationWizardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const appIdFromQuery = searchParams.get("appId");
  const stepFromQuery = getStepNumberFromSlug(searchParams.get("step"));

  const [loading, setLoading] = useState(Boolean(appIdFromQuery));
  const [loadingError, setLoadingError] = useState("");
  const [application, setApplication] = useState(null);
  const [applicationsBusy, setApplicationsBusy] = useState(false);
  const [platformId, setPlatformId] = useState("web");
  const [appBasics, setAppBasics] = useState({
    name: "",
    primaryBaseUrl: "",
    environment: "production",
  });
  const [appValidation, setAppValidation] = useState(buildValidationDraft());
  const [initialAppBasics, setInitialAppBasics] = useState({
    name: "",
    primaryBaseUrl: "",
    environment: "production",
  });
  const [initialAppValidation, setInitialAppValidation] = useState(buildValidationDraft());
  const [initialPlatformId, setInitialPlatformId] = useState("web");
  const [appBasicsError, setAppBasicsError] = useState("");
  const [stepError, setStepError] = useState("");
  const [activeStep, setActiveStep] = useState(stepFromQuery || (appIdFromQuery ? 2 : 1));
  const [roles, setRoles] = useState([]);
  const [roleDrafts, setRoleDrafts] = useState({});
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleError, setNewRoleError] = useState("");
  const [savingRoleIds, setSavingRoleIds] = useState({});
  const [deletingRoleIds, setDeletingRoleIds] = useState({});
  const [activationResult, setActivationResult] = useState(null);
  const [secretPanelState, setSecretPanelState] = useState({
    visible: false,
    copied: false,
  });
  const [credentialsBusy, setCredentialsBusy] = useState(false);
  const [socialProviders, setSocialProviders] = useState([]);
  const [socialDrafts, setSocialDrafts] = useState(() => createSocialProviderDrafts());
  const [socialBusy, setSocialBusy] = useState(false);
  const [socialDeletingProvider, setSocialDeletingProvider] = useState("");
  const [socialMessage, setSocialMessage] = useState("");
  const [secretVerificationState, setSecretVerificationState] = useState(createSecretVerificationState);
  const [integrationState, setIntegrationState] = useState({
    loading: false,
    error: "",
    guide: null,
    signingKeyStatus: null,
    apiKeys: [],
  });
  const [newApiKeyDraft, setNewApiKeyDraft] = useState({
    name: "Validation service key",
    environment: "production",
    permissionScopes: DEFAULT_API_KEY_SCOPES,
  });
  const [apiKeyBusy, setApiKeyBusy] = useState(false);
  const [apiKeySecretResult, setApiKeySecretResult] = useState(null);
  const [scopedSecretPanelState, setScopedSecretPanelState] = useState({
    visible: false,
    copied: false,
  });
  const [scopedSecretVerificationState, setScopedSecretVerificationState] = useState(createSecretVerificationEntry);
  const [copiedIntegrationKey, setCopiedIntegrationKey] = useState("");

  const credentialsReady = Boolean(application?.setupProgress?.hasApiCredentials || application?.clientId);
  const activationReady = Boolean(application?.setupProgress?.readyForActivation);
  const savedSocialProviderMap = useMemo(
    () => Object.fromEntries(socialProviders.map((provider) => [provider.provider, provider])),
    [socialProviders]
  );
  const testingApiKey = useMemo(
    () =>
      integrationState.apiKeys.find((apiKey) => apiKey.apiKeyId?.startsWith("nexera_test_")) ||
      integrationState.apiKeys.find((apiKey) => apiKey.environment === "staging") ||
      null,
    [integrationState.apiKeys]
  );
  const visibleApiKeySecret =
    activationResult?.apiCredentials?.live?.apiKeySecret ||
    activationResult?.apiKeySecret ||
    application?.apiCredentials?.live?.apiKeySecret ||
    application?.apiKeySecret ||
    null;
  const visibleTestApiKeyId =
    activationResult?.apiCredentials?.test?.apiKeyId ||
    activationResult?.testApiKeyId ||
    application?.apiCredentials?.test?.apiKeyId ||
    application?.testApiKeyId ||
    testingApiKey?.apiKeyId ||
    null;
  const visibleTestApiKeySecret =
    activationResult?.apiCredentials?.test?.apiKeySecret ||
    activationResult?.testApiKeySecret ||
    application?.apiCredentials?.test?.apiKeySecret ||
    application?.testApiKeySecret ||
    null;
  const visibleScopedApiKeys = useMemo(
    () =>
      integrationState.apiKeys.filter(
        (apiKey) =>
          apiKey.status === "active" &&
          apiKey.apiKeyId !== visibleTestApiKeyId &&
          !apiKey.apiKeyId?.startsWith("nexera_test_")
      ),
    [integrationState.apiKeys, visibleTestApiKeyId]
  );
  const activeScopedApiKey =
    visibleScopedApiKeys.find((apiKey) => apiKey.apiKeyId === apiKeySecretResult?.apiKeyId) ||
    visibleScopedApiKeys[0] ||
    (apiKeySecretResult?.apiKeyId
      ? {
          apiKeyId: apiKeySecretResult.apiKeyId,
          name: newApiKeyDraft.name || "Scoped API key",
          status: "active",
          permissionScopes: newApiKeyDraft.permissionScopes || [],
        }
      : null);
  const visibleScopedApiKeySecret =
    apiKeySecretResult?.apiKeyId && apiKeySecretResult.apiKeyId === activeScopedApiKey?.apiKeyId
      ? apiKeySecretResult.apiKeySecret
      : null;

  const selectedPlatform = useMemo(
    () => PLATFORM_OPTIONS.find((option) => option.id === platformId) || PLATFORM_OPTIONS[0],
    [platformId]
  );
  const selectedValidationMode = useMemo(
    () => VALIDATION_MODE_OPTIONS.find((option) => option.id === appValidation.authMode) || VALIDATION_MODE_OPTIONS[0],
    [appValidation.authMode]
  );
  const usesLocalTokens = appValidation.authMode === "local_jwt" || appValidation.authMode === "hybrid";
  const centralValidationEnabled = appValidation.authMode === "central_session" || appValidation.authMode === "hybrid";
  const jwtAccessTokensEnabled = usesLocalTokens;

  function updateSecretVerification(environment, patch) {
    const key = environment === "test" ? "test" : "production";
    setSecretVerificationState((current) => ({
      ...current,
      [key]: {
        ...current[key],
        ...patch,
      },
    }));
  }

  function resetSecretVerification(environment = null) {
    if (!environment) {
      setSecretVerificationState(createSecretVerificationState());
      return;
    }

    const key = environment === "test" ? "test" : "production";
    setSecretVerificationState((current) => ({
      ...current,
      [key]: createSecretVerificationEntry(),
    }));
  }

  function updateScopedSecretVerification(patch) {
    setScopedSecretVerificationState((current) => ({
      ...current,
      ...patch,
    }));
  }

  function resetScopedSecretVerification() {
    setScopedSecretVerificationState(createSecretVerificationEntry());
  }

  function setWizardStep(nextStep, appIdOverride = application?.appId, options = {}) {
    const normalizedStep = Math.max(1, Math.min(STEP_TITLES.length, Number(nextStep) || 1));
    setActiveStep(normalizedStep);

    if (appIdOverride) {
      setSearchParams(
        {
          appId: String(appIdOverride),
          step: getStepSlug(normalizedStep),
        },
        { replace: Boolean(options.replace) }
      );
    }
  }

  useEffect(() => {
    let mounted = true;

    async function loadApplication(appId) {
      setLoading(true);
      setLoadingError("");
      setStepError("");

      try {
        const [appResponse, rolesResponse, socialResponse] = await Promise.all([
          developerApplicationsService.getApplication(appId),
          developerApplicationsService.listRoles(appId),
          developerApplicationsService.listSocialProviders(appId),
        ]);

        if (!mounted) {
          return;
        }

        const loadedApplication = appResponse.application;
        setApplication(loadedApplication);
        setActivationResult(
          loadedApplication?.clientId
            ? {
                apiKeyId: loadedApplication.clientId,
                apiKeySecret: loadedApplication.apiKeySecret || null,
              }
            : null
        );
        setSecretVerificationState(createSecretVerificationState());
        setSocialProviders(socialResponse.providers);
        setSocialDrafts(createSocialProviderDrafts(socialResponse.providers));
        setSocialMessage("");
        setRoles(rolesResponse.roles);
        setRoleDrafts(
          Object.fromEntries(
            rolesResponse.roles.map((role) => [
              role.tenantRoleId,
              {
                roleName: role.roleName,
                status: role.status,
                webSessionTimeoutValue: String(role.webSessionTimeoutValue ?? 10),
                webSessionTimeoutUnit: role.webSessionTimeoutUnit || "hours",
                mobileSessionTimeoutValue: String(role.mobileSessionTimeoutValue ?? 6),
                mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || "months",
                requireSignupOtp: Boolean(role.requireSignupOtp),
                totpMfaPolicy: role.totpMfaPolicy || "optional",
              },
            ])
          )
        );
        const nextStep = loadedApplication?.clientId
          ? 5
          : ["configured", "skipped"].includes(loadedApplication?.emailSetupStatus)
            ? 4
            : loadedApplication?.appId
              ? 2
              : 1;
        setActiveStep(stepFromQuery || nextStep);
        setPlatformId(
          loadedApplication?.supportsMobile && !loadedApplication?.supportsWeb
            ? "mobile"
            : loadedApplication?.supportsWeb && loadedApplication?.supportsMobile
              ? "both"
              : "web"
        );
        setAppBasics({
          name: loadedApplication?.name || "",
          primaryBaseUrl: loadedApplication?.primaryBaseUrl || "",
          environment: normalizeApplicationEnvironment(loadedApplication?.environment),
        });
        setAppValidation(buildValidationDraft(loadedApplication));
        setInitialAppBasics({
          name: loadedApplication?.name || "",
          primaryBaseUrl: loadedApplication?.primaryBaseUrl || "",
          environment: normalizeApplicationEnvironment(loadedApplication?.environment),
        });
        setInitialAppValidation(buildValidationDraft(loadedApplication));
        setInitialPlatformId(
          loadedApplication?.supportsMobile && !loadedApplication?.supportsWeb
            ? "mobile"
            : loadedApplication?.supportsWeb && loadedApplication?.supportsMobile
              ? "both"
              : "web"
        );
      } catch (requestError) {
        if (!mounted) {
          return;
        }
        setLoadingError(requestError.response?.data?.error || "Unable to load the application wizard right now.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    if (appIdFromQuery) {
      loadApplication(appIdFromQuery);
    } else {
      setApplication(null);
      setRoles([]);
      setRoleDrafts({});
      setSocialProviders([]);
      setSocialDrafts(createSocialProviderDrafts());
      setSocialMessage("");
      setActivationResult(null);
      setActiveStep(1);
      setPlatformId("web");
      setAppBasics({ name: "", primaryBaseUrl: "", environment: "production" });
      setAppValidation(buildValidationDraft());
      setInitialAppBasics({ name: "", primaryBaseUrl: "", environment: "production" });
      setInitialAppValidation(buildValidationDraft());
      setInitialPlatformId("web");
      setLoading(false);
      setLoadingError("");
    }

    return () => {
      mounted = false;
    };
  }, [appIdFromQuery]);

  useEffect(() => {
    if (appIdFromQuery && stepFromQuery && stepFromQuery !== activeStep) {
      setActiveStep(stepFromQuery);
    }
  }, [appIdFromQuery, stepFromQuery, activeStep]);

  useEffect(() => {
    if (!visibleApiKeySecret) {
      setSecretPanelState({ visible: false, copied: false });
      return undefined;
    }

    setSecretPanelState({ visible: true, copied: false });
    const timeoutId = window.setTimeout(() => {
      setSecretPanelState((current) => ({ ...current, visible: false }));
    }, SECRET_VISIBLE_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [visibleApiKeySecret]);

  useEffect(() => {
    if (!visibleScopedApiKeySecret) {
      setScopedSecretPanelState({ visible: false, copied: false });
      return undefined;
    }

    setScopedSecretPanelState({ visible: true, copied: false });
    const timeoutId = window.setTimeout(() => {
      setScopedSecretPanelState((current) => ({ ...current, visible: false }));
    }, SECRET_VISIBLE_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [visibleScopedApiKeySecret]);

  useEffect(() => {
    resetScopedSecretVerification();
  }, [activeScopedApiKey?.apiKeyId]);

  useEffect(() => {
    if (activeStep !== 5 || !application?.appId || !credentialsReady) {
      return;
    }

    loadIntegrationDetails(application.appId);
  }, [activeStep, application?.appId, credentialsReady]);

  useEffect(() => {
    if (!application?.appId) {
      return;
    }

    const currentQueryAppId = searchParams.get("appId");
    const currentStep = searchParams.get("step");
    if (String(currentQueryAppId || "") === String(application.appId) && currentStep) {
      return;
    }

    setSearchParams({ appId: String(application.appId), step: getStepSlug(activeStep) }, { replace: true });
  }, [application, activeStep, searchParams, setSearchParams]);

  function syncRoles(nextRoles) {
    setRoles(nextRoles);
    setRoleDrafts(
      Object.fromEntries(
        nextRoles.map((role) => [
          role.tenantRoleId,
          roleDrafts[role.tenantRoleId]
            ? roleDrafts[role.tenantRoleId]
            : {
                roleName: role.roleName,
                status: role.status,
                webSessionTimeoutValue: String(role.webSessionTimeoutValue ?? 10),
                webSessionTimeoutUnit: role.webSessionTimeoutUnit || "hours",
                mobileSessionTimeoutValue: String(role.mobileSessionTimeoutValue ?? 6),
                mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || "months",
                requireSignupOtp: Boolean(role.requireSignupOtp),
                totpMfaPolicy: role.totpMfaPolicy || "optional",
              },
        ])
      )
    );
  }

  function updateRoleDraft(tenantRoleId, key, value) {
    setRoleDrafts((current) => ({
      ...current,
      [tenantRoleId]: {
        ...current[tenantRoleId],
        [key]: value,
      },
    }));
  }

  function resetAppBasics() {
    setAppBasics(initialAppBasics);
    setAppValidation(initialAppValidation);
    setPlatformId(initialPlatformId);
    setAppBasicsError("");
    setStepError("");
  }

  function selectValidationMode(authMode) {
    const normalizedMode = normalizeAuthMode(authMode);
    const defaults = validationDefaultsForMode(normalizedMode);
    setAppValidation((current) => ({
      ...current,
      authMode: normalizedMode,
      issueIdTokens: defaults.issueIdTokens,
      allowRevocationFeed: defaults.allowRevocationFeed,
    }));
  }

  async function reloadRoles(appIdToLoad = application?.appId) {
    if (!appIdToLoad) {
      return;
    }

    const rolesResponse = await developerApplicationsService.listRoles(appIdToLoad);
    setRoles(rolesResponse.roles);
    setRoleDrafts(
      Object.fromEntries(
        rolesResponse.roles.map((role) => [
          role.tenantRoleId,
          {
            roleName: role.roleName,
            status: role.status,
            webSessionTimeoutValue: String(role.webSessionTimeoutValue ?? 10),
            webSessionTimeoutUnit: role.webSessionTimeoutUnit || "hours",
            mobileSessionTimeoutValue: String(role.mobileSessionTimeoutValue ?? 6),
            mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || "months",
            requireSignupOtp: Boolean(role.requireSignupOtp),
            totpMfaPolicy: role.totpMfaPolicy || "optional",
          },
        ])
      )
    );
  }

  async function saveAllRoles() {
    if (!application?.appId) {
      return;
    }

    setApplicationsBusy(true);
    setStepError("");

    try {
      for (const role of roles) {
        await persistRole(role.tenantRoleId);
      }

      setWizardStep(3);
    } finally {
      setApplicationsBusy(false);
    }
  }

  async function resetRoles() {
    if (!application?.appId) {
      return;
    }

    setApplicationsBusy(true);
    setStepError("");
    setNewRoleError("");

    try {
      await reloadRoles(application.appId);
    } catch (requestError) {
      setStepError(requestError.response?.data?.error || "Unable to reload the roles.");
    } finally {
      setApplicationsBusy(false);
    }
  }

  async function persistRole(tenantRoleId) {
    if (!application?.appId) {
      return;
    }

    const draft = roleDrafts[tenantRoleId];
    if (!draft) {
      return;
    }

    setStepError("");
    setSavingRoleIds((current) => ({ ...current, [tenantRoleId]: true }));
    const role = roles.find((item) => item.tenantRoleId === tenantRoleId);
    const roleRef = role?.publicRoleId || tenantRoleId;

    try {
      const response = await developerApplicationsService.updateRole(
        application.appId,
        roleRef,
        buildRoleUpdatePayload(draft, {
          supportsWeb: Boolean(application.supportsWeb),
          supportsMobile: Boolean(application.supportsMobile),
        })
      );

      const updatedRole = normalizeRole(response.role);
      const nextRoles = roles.map((role) => (role.tenantRoleId === tenantRoleId ? updatedRole : role));
      syncRoles(nextRoles);
    } catch (requestError) {
      setStepError(requestError.response?.data?.error || requestError.message || "Unable to save the role.");
      throw requestError;
    } finally {
      setSavingRoleIds((current) => ({ ...current, [tenantRoleId]: false }));
    }
  }

  async function saveAppBasics() {
    setApplicationsBusy(true);
    setStepError("");
    setAppBasicsError("");
    setActivationResult(null);

    const normalizedBaseUrl = appBasics.primaryBaseUrl.trim();
    if (!appBasics.name.trim()) {
      setAppBasicsError("Application name is required.");
      setApplicationsBusy(false);
      return;
    }

    if (!normalizedBaseUrl) {
      setAppBasicsError("Trusted base URL is required.");
      setApplicationsBusy(false);
      return;
    }

    try {
      const validationPayload = buildValidationPayload(appValidation);
      const payload = {
        name: appBasics.name.trim(),
        appType: selectedPlatform.appType,
        clientType: "public",
        environment: normalizeApplicationEnvironment(appBasics.environment),
        primaryBaseUrl: normalizePrimaryBaseUrl(normalizedBaseUrl),
        supportsWeb: selectedPlatform.supportsWeb,
        supportsMobile: selectedPlatform.supportsMobile,
        ...validationPayload,
      };

      if (!application?.appId) {
        payload.setupStatus = "draft";
      }

      const response = application?.appId
        ? await developerApplicationsService.updateApplication(application.appId, payload)
        : await developerApplicationsService.createApplication(payload);

      const normalizedApplication = normalizeApplication(response.application);
      setApplication(normalizedApplication);
      setInitialAppBasics({
        name: normalizedApplication.name || "",
        primaryBaseUrl: normalizedApplication.primaryBaseUrl || "",
        environment: normalizeApplicationEnvironment(normalizedApplication.environment),
      });
      setAppValidation(buildValidationDraft(normalizedApplication));
      setInitialAppValidation(buildValidationDraft(normalizedApplication));
      setInitialPlatformId(
        normalizedApplication?.supportsMobile && !normalizedApplication?.supportsWeb
          ? "mobile"
          : normalizedApplication?.supportsWeb && normalizedApplication?.supportsMobile
            ? "both"
            : "web"
      );
      await reloadRoles(normalizedApplication.appId);
      setWizardStep(2, normalizedApplication.appId, { replace: true });
    } catch (requestError) {
      setAppBasicsError(requestError.response?.data?.error || requestError.message || "Unable to save the application basics.");
    } finally {
      setApplicationsBusy(false);
    }
  }

  async function deleteApplication() {
    if (!application?.appId) {
      return;
    }

    const confirmed = window.confirm(
      `Delete ${application.name}? This will permanently delete the application and revoke active sessions.`
    );

    if (!confirmed) {
      return;
    }

    setApplicationsBusy(true);
    setStepError("");
    setLoadingError("");

    try {
      await developerApplicationsService.deleteApplication(application.appId);
      navigate("/developer");
    } catch (requestError) {
      setStepError(requestError.response?.data?.error || "Unable to delete the application right now.");
    } finally {
      setApplicationsBusy(false);
    }
  }

  async function addRole() {
    if (!application?.appId) {
      setNewRoleError("Create the application basics first.");
      return;
    }

    if (!newRoleName.trim()) {
      setNewRoleError("Role name is required.");
      return;
    }

    setNewRoleError("");
    setApplicationsBusy(true);

    try {
      const response = await developerApplicationsService.createRole(application.appId, {
        roleName: newRoleName.trim(),
      });

      const createdRole = normalizeRole(response.role);
      const nextRoles = [...roles, createdRole];
      syncRoles(nextRoles);
      setNewRoleName("");
      setWizardStep(2);
    } catch (requestError) {
      setNewRoleError(requestError.response?.data?.error || "Unable to create the role right now.");
    } finally {
      setApplicationsBusy(false);
    }
  }

  async function loadSocialProviders(appIdToLoad = application?.appId) {
    if (!appIdToLoad) {
      return;
    }

    setSocialBusy(true);
    setStepError("");
    setSocialMessage("");

    try {
      const response = await developerApplicationsService.listSocialProviders(appIdToLoad);
      setSocialProviders(response.providers);
      setSocialDrafts(createSocialProviderDrafts(response.providers));
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to load social login credentials.");
    } finally {
      setSocialBusy(false);
    }
  }

  function updateSocialDraft(provider, key, value) {
    setSocialDrafts((current) => ({
      ...current,
      [provider]: {
        ...current[provider],
        [key]: value,
      },
    }));
    setSocialMessage("");
  }

  async function handleSaveSocialProviders() {
    if (!application?.appId) {
      return;
    }

    const providers = buildSocialProviderPayload(socialDrafts);
    if (!Object.keys(providers).length) {
      setSocialMessage("");
      setStepError("Enter credentials for at least one social provider before saving.");
      return;
    }

    setSocialBusy(true);
    setStepError("");
    setSocialMessage("");

    try {
      const response = await developerApplicationsService.saveSocialProviders(application.appId, providers);
      setSocialProviders(response.providers);
      setSocialDrafts(createSocialProviderDrafts(response.providers));
      setSocialMessage(response.message || "Social login credentials saved.");
    } catch (error) {
      const responseData = error.response?.data || {};
      setStepError(responseData.error || "Unable to save social login credentials.");
    } finally {
      setSocialBusy(false);
    }
  }

  async function handleDeleteSocialProvider(provider) {
    if (!application?.appId) {
      return;
    }

    setSocialDeletingProvider(provider);
    setStepError("");
    setSocialMessage("");

    try {
      const response = await developerApplicationsService.deleteSocialProvider(application.appId, provider);
      setSocialProviders(response.providers);
      setSocialDrafts(createSocialProviderDrafts(response.providers));
      setSocialMessage(response.message || "Social login credentials deleted.");
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to delete social login credentials.");
    } finally {
      setSocialDeletingProvider("");
    }
  }

  function handleSkipSocialLogins() {
    setStepError("");
    setSocialMessage("");
    setWizardStep(5);
  }

  async function saveRole(tenantRoleId) {
    try {
      await persistRole(tenantRoleId);
    } catch (error) {
      // persistRole already exposes the backend error in the step banner.
    }
  }

  async function deleteRole(tenantRoleId) {
    if (!application?.appId) {
      return;
    }

    const role = roles.find((item) => item.tenantRoleId === tenantRoleId);
    const roleName = role?.roleName || "this role";

    setStepError("");
    setDeletingRoleIds((current) => ({ ...current, [tenantRoleId]: true }));
    const previousRoles = roles;
    const previousRoleDrafts = roleDrafts;
    const nextRoles = previousRoles.filter((item) => item.tenantRoleId !== tenantRoleId);
    const nextRoleDrafts = { ...previousRoleDrafts };
    delete nextRoleDrafts[tenantRoleId];
    setRoles(nextRoles);
    setRoleDrafts(nextRoleDrafts);

    try {
      await developerApplicationsService.deleteRole(application.appId, role?.publicRoleId || tenantRoleId);
      await reloadRoles(application.appId);
      setWizardStep(2);
    } catch (requestError) {
      setRoles(previousRoles);
      setRoleDrafts(previousRoleDrafts);
      setStepError(requestError.response?.data?.error || "Unable to delete the role.");
    } finally {
      setDeletingRoleIds((current) => ({ ...current, [tenantRoleId]: false }));
    }
  }

  const stepStatus = useMemo(() => {
    return STEP_TITLES.map((_, index) => {
      const number = index + 1;
      const complete =
        number < activeStep ||
        (number === 2 && Boolean(application?.appId) && roles.length > 0) ||
        (number === 3 && Boolean(application?.emailSetupStatus === "configured" || application?.emailSetupStatus === "skipped")) ||
        (number === 4 && (activeStep >= 4 || socialProviders.length > 0 || credentialsReady)) ||
        (number === 5 && credentialsReady);

      return { number, complete, active: activeStep === number };
    });
  }, [activeStep, application, roles.length, credentialsReady, socialProviders.length]);

  const visibleApiKeyId =
    activationResult?.apiCredentials?.live?.apiKeyId ||
    activationResult?.apiKeyId ||
    application?.apiCredentials?.live?.apiKeyId ||
    application?.clientId ||
    null;
  const integrationGuide = integrationState.guide;
  const signingKeyStatus = integrationState.signingKeyStatus;
  const integrationRows = useMemo(
    () => [
      { key: "issuer", label: "Issuer", value: integrationGuide?.issuer },
      { key: "audience", label: "Audience", value: integrationGuide?.audience },
      { key: "jwks", label: "JWKS URL", value: integrationGuide?.jwksUrl },
      { key: "introspection", label: "Introspection URL", value: integrationGuide?.introspectionUrl },
      { key: "central", label: "Central validation URL", value: integrationGuide?.centralValidationUrl },
      { key: "revocation", label: "Revocation URL", value: integrationGuide?.revocationUrl },
      { key: "revocation-feed", label: "Revocation feed URL", value: integrationGuide?.revocationFeedUrl },
      { key: "revocation-check", label: "Revocation check URL", value: integrationGuide?.revocationCheckUrl },
    ],
    [integrationGuide]
  );
  const middlewareMetadata = integrationGuide?.sampleMiddleware?.metadata || {};
  const middlewareSnippet = `const jwt = require("jsonwebtoken");
const jwksClient = require("jwks-rsa");

const jwks = jwksClient({ jwksUri: "${middlewareMetadata.jwksUrl || "<JWKS_URL>"}" });

function getKey(header, callback) {
  jwks.getSigningKey(header.kid, (error, key) => {
    callback(error, key?.getPublicKey());
  });
}

function verifyNexeraAccessToken(token) {
  return new Promise((resolve, reject) => {
    jwt.verify(token, getKey, {
      algorithms: ["RS256"],
      issuer: "${middlewareMetadata.issuer || "<ISSUER>"}",
      audience: "${middlewareMetadata.audience || "<AUDIENCE>"}",
    }, (error, payload) => {
      if (error) return reject(error);
      if (payload.token_type !== "access_token") return reject(new Error("Access token required."));
      resolve(payload);
    });
  });
}`;

  async function copyTextToClipboard(value) {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }

    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();

    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  }

  async function handleCopyApiKeySecret() {
    if (!visibleApiKeySecret) {
      return;
    }

    try {
      await copyTextToClipboard(visibleApiKeySecret);
      setSecretPanelState({ visible: false, copied: true });
      window.setTimeout(() => {
        setSecretPanelState((current) => ({ ...current, copied: false }));
      }, 1800);
    } catch (error) {
      setStepError("Unable to copy the API key secret right now.");
    }
  }

  async function handleCopyScopedApiKeySecret() {
    if (!visibleScopedApiKeySecret) {
      return;
    }

    try {
      await copyTextToClipboard(visibleScopedApiKeySecret);
      setScopedSecretPanelState({ visible: false, copied: true });
      window.setTimeout(() => {
        setScopedSecretPanelState((current) => ({ ...current, copied: false }));
      }, 1800);
    } catch (error) {
      setStepError("Unable to copy the scoped API key secret right now.");
    }
  }

  async function loadIntegrationDetails(appIdToLoad = application?.appId) {
    if (!appIdToLoad) {
      return;
    }

    setIntegrationState((current) => ({ ...current, loading: true, error: "" }));

    try {
      const [guideResponse, signingKeyResponse, apiKeysResponse] = await Promise.all([
        developerApplicationsService.getVerificationGuide(appIdToLoad),
        developerApplicationsService.getSigningKeyStatus(),
        developerApplicationsService.listApiKeys(appIdToLoad),
      ]);

      setIntegrationState({
        loading: false,
        error: "",
        guide: guideResponse.guide,
        signingKeyStatus: signingKeyResponse.status,
        apiKeys: apiKeysResponse.apiKeys,
      });
    } catch (error) {
      setIntegrationState((current) => ({
        ...current,
        loading: false,
        error: error.response?.data?.error || "Unable to load integration metadata right now.",
      }));
    }
  }

  async function handleCopyIntegrationValue(key, value) {
    if (!value) {
      return;
    }

    try {
      await copyTextToClipboard(String(value));
      setCopiedIntegrationKey(key);
      window.setTimeout(() => {
        setCopiedIntegrationKey((current) => (current === key ? "" : current));
      }, 1800);
    } catch (error) {
      setStepError("Unable to copy this integration value right now.");
    }
  }

  function toggleApiKeyScope(scopeId) {
    setNewApiKeyDraft((current) => {
      const scopes = new Set(current.permissionScopes || []);
      if (scopes.has(scopeId)) {
        scopes.delete(scopeId);
      } else {
        scopes.add(scopeId);
      }

      return {
        ...current,
        permissionScopes: Array.from(scopes),
      };
    });
  }

  async function handleCreateScopedApiKey() {
    if (!application?.appId) {
      return;
    }

    if (!newApiKeyDraft.name.trim()) {
      setStepError("API key name is required.");
      return;
    }

    if (!newApiKeyDraft.permissionScopes.length) {
      setStepError("Choose at least one API key scope.");
      return;
    }

    setApiKeyBusy(true);
    setStepError("");

    try {
      const response = await developerApplicationsService.createApiKey(application.appId, {
        name: newApiKeyDraft.name.trim(),
        environment: newApiKeyDraft.environment,
        permissionScopes: newApiKeyDraft.permissionScopes,
      });
      setApiKeySecretResult({
        apiKeyId: response.apiKey?.apiKeyId,
        apiKeySecret: response.apiKeySecret,
      });
      setScopedSecretPanelState({ visible: Boolean(response.apiKeySecret), copied: false });
      resetScopedSecretVerification();
      await loadIntegrationDetails(application.appId);
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to create the scoped API key.");
    } finally {
      setApiKeyBusy(false);
    }
  }

  async function handleRotateScopedApiKey(apiKeyId) {
    if (!application?.appId || !apiKeyId) {
      return;
    }

    setApiKeyBusy(true);
    setStepError("");

    try {
      const response = await developerApplicationsService.rotateApiKey(application.appId, apiKeyId);
      setApiKeySecretResult({
        apiKeyId: response.apiKey?.apiKeyId || apiKeyId,
        apiKeySecret: response.apiKeySecret,
      });
      setScopedSecretPanelState({ visible: Boolean(response.apiKeySecret), copied: false });
      resetScopedSecretVerification();
      await loadIntegrationDetails(application.appId);
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to rotate the scoped API key.");
    } finally {
      setApiKeyBusy(false);
    }
  }

  async function handleRevokeScopedApiKey(apiKeyId) {
    if (!application?.appId || !apiKeyId) {
      return;
    }

    setApiKeyBusy(true);
    setStepError("");

    try {
      await developerApplicationsService.revokeApiKey(application.appId, apiKeyId);
      if (apiKeySecretResult?.apiKeyId === apiKeyId) {
        setApiKeySecretResult(null);
      }
      setScopedSecretPanelState({ visible: false, copied: false });
      resetScopedSecretVerification();
      await loadIntegrationDetails(application.appId);
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to revoke the scoped API key.");
    } finally {
      setApiKeyBusy(false);
    }
  }

  async function handleVerifyApiCredentialSecret(environment, event) {
    event.preventDefault();

    if (!application?.appId) {
      return;
    }

    const key = environment === "test" ? "test" : "production";
    const candidateSecret = secretVerificationState[key].value.trim();

    if (!candidateSecret) {
      updateSecretVerification(key, {
        error: "Paste a secret to verify.",
        result: null,
      });
      return;
    }

    updateSecretVerification(key, {
      loading: true,
      error: "",
      result: null,
    });

    try {
      const response = await developerApplicationsService.verifyApplicationCredentialSecret(
        application.appId,
        key,
        candidateSecret
      );
      updateSecretVerification(key, {
        loading: false,
        result: response.valid ? "match" : "mismatch",
        error: "",
      });
    } catch (error) {
      updateSecretVerification(key, {
        loading: false,
        result: null,
        error: error.response?.data?.error || "Unable to verify this secret.",
      });
    }
  }

  async function handleVerifyScopedApiKeySecret(event) {
    event.preventDefault();

    if (!application?.appId || !activeScopedApiKey?.apiKeyId) {
      updateScopedSecretVerification({
        error: "No active scoped key to verify.",
        result: null,
      });
      return;
    }

    const candidateSecret = scopedSecretVerificationState.value.trim();

    if (!candidateSecret) {
      updateScopedSecretVerification({
        error: "Paste a scoped key secret to verify.",
        result: null,
      });
      return;
    }

    updateScopedSecretVerification({
      loading: true,
      error: "",
      result: null,
    });

    try {
      const response = await developerApplicationsService.verifyApiKeySecret(
        application.appId,
        activeScopedApiKey.apiKeyId,
        candidateSecret
      );
      updateScopedSecretVerification({
        loading: false,
        result: response.valid ? "match" : "mismatch",
        error: "",
      });
    } catch (error) {
      updateScopedSecretVerification({
        loading: false,
        result: null,
        error: error.response?.data?.error || "Unable to verify this scoped key secret.",
      });
    }
  }

  async function handleRegenerateApiCredentials(environment = "production") {
    if (!application?.appId) {
      return;
    }

    setCredentialsBusy(true);
    setStepError("");
    try {
      const response = await developerApplicationsService.rotateApplicationCredentials(application.appId, environment);
      const normalizedApplication = normalizeApplication(response.application);
      setApplication(normalizedApplication);
      setActivationResult({
        apiKeyId: response.apiKeyId || normalizedApplication.clientId,
        apiKeySecret: response.apiKeySecret || normalizedApplication.apiKeySecret,
        testApiKeyId: response.testApiKeyId || normalizedApplication.testApiKeyId,
        testApiKeySecret: response.testApiKeySecret || normalizedApplication.testApiKeySecret,
        apiCredentials: response.apiCredentials || normalizedApplication.apiCredentials,
      });
      setSecretPanelState({
        visible: Boolean(
          response.apiKeySecret ||
            response.testApiKeySecret ||
            normalizedApplication.apiKeySecret ||
            normalizedApplication.testApiKeySecret
        ),
        copied: false,
      });
      resetSecretVerification(environment);
      await loadIntegrationDetails(normalizedApplication.appId);
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to regenerate the API key secret.");
    } finally {
      setCredentialsBusy(false);
    }
  }

  async function handleActivateApplication() {
    if (!application?.appId) {
      return;
    }

    setCredentialsBusy(true);
    setStepError("");
    setActivationResult(null);

    try {
      const response = await developerApplicationsService.activateApplication(application.appId);
      const normalizedApplication = normalizeApplication(response.application);
      setApplication(normalizedApplication);
      setActivationResult({
        apiKeyId: response.apiKeyId || normalizedApplication.clientId,
        apiKeySecret: response.apiKeySecret || normalizedApplication.apiKeySecret,
        testApiKeyId: response.testApiKeyId || normalizedApplication.testApiKeyId,
        testApiKeySecret: response.testApiKeySecret || normalizedApplication.testApiKeySecret,
        apiCredentials: response.apiCredentials || normalizedApplication.apiCredentials,
      });
      setSecretPanelState({
        visible: Boolean(
          response.apiKeySecret ||
            response.testApiKeySecret ||
            normalizedApplication.apiKeySecret ||
            normalizedApplication.testApiKeySecret
        ),
        copied: false,
      });
      resetSecretVerification();
      await loadIntegrationDetails(normalizedApplication.appId);
    } catch (error) {
      setStepError(error.response?.data?.error || "Unable to activate this application.");
    } finally {
      setCredentialsBusy(false);
    }
  }

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          <Link to="/developer" className="nexera-back-link">
            <ArrowLeft size={16} />
            Back to applications
          </Link>
          <div className="nexera-wizard-topbar-actions">
            {application?.appId ? (
              <Button
                variant="ghost"
                onClick={deleteApplication}
                disabled={applicationsBusy}
                className="border border-[rgba(239,68,68,0.28)] bg-[rgba(239,68,68,0.1)] text-red-200 hover:border-[rgba(239,68,68,0.5)] hover:bg-[rgba(239,68,68,0.16)] hover:text-red-100"
              >
                <Trash2 size={16} />
                Delete application
              </Button>
            ) : null}
          </div>
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">New Application</span>
          <h1 className="nexera-dashboard-title">{application?.appId ? "Continue setup" : "Create an application"}</h1>
          <p className="nexera-dashboard-copy">
            Step through platform choice, app basics, roles, email setup, social logins, and API credential generation
            without leaving the dashboard shell.
          </p>
        </div>

        <div className="nexera-stepper">
          {STEP_TITLES.map((title, index) => (
            <StepPill
              key={title}
              number={index + 1}
              title={title}
              active={stepStatus[index]?.active}
              complete={stepStatus[index]?.complete}
              onClick={() => setWizardStep(index + 1)}
            />
          ))}
        </div>

        {loadingError ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{loadingError}</span>
          </div>
        ) : null}

        {stepError ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{stepError}</span>
          </div>
        ) : null}

        <AnimatePresence mode="wait">
          {loading ? (
            <motion.div
              key="loading"
              className="nexera-wizard-panel"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <div className="nexera-loading-panel">
                <Loader2 className="animate-spin" size={18} />
                Loading application setup...
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={`${application?.appId || "new"}-${activeStep}`}
              className="nexera-wizard-single"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
            >
              <div className="nexera-wizard-main">
                {activeStep === 1 ? (
                  <section className="nexera-wizard-stack">
                    <div className="nexera-dashboard-hero nexera-console-hero">
                      <div>
                        <span className="section-kicker">Step 1</span>
                        <h2 className="nexera-dashboard-title">Choose platform and basics</h2>
                        <p className="nexera-dashboard-copy">
                          Pick the platform mix, set the application identity, and keep the primary URL aligned before
                          you move into roles.
                        </p>
                      </div>

                      <div className="nexera-console-hero-actions">
                        <Badge tone="info">{getPlatformPillLabel(selectedPlatform)}</Badge>
                        <Badge tone="info">{selectedValidationMode.label}</Badge>
                        <Button variant="ghost" onClick={resetAppBasics} disabled={applicationsBusy}>
                          Reset
                        </Button>
                        <Button onClick={saveAppBasics} disabled={applicationsBusy}>
                          {applicationsBusy ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                          {application?.appId ? "Update basics" : "Create application"}
                        </Button>
                      </div>
                    </div>

                    <section className="nexera-wizard-panel nexera-basic-panel">
                      <div className="nexera-basic-main">
                        <div className="nexera-platform-grid">
                          {PLATFORM_OPTIONS.map((option) => (
                            <PlatformCard
                              key={option.id}
                              option={option}
                              active={platformId === option.id}
                              onSelect={() => setPlatformId(option.id)}
                            />
                          ))}
                        </div>

                        <div className="nexera-basic-fields">
                          <LabeledInput
                            label="Application name"
                            value={appBasics.name}
                            onChange={(event) =>
                              setAppBasics((current) => ({ ...current, name: event.target.value }))
                            }
                            placeholder="Brewpoint"
                          />

                          <LabeledInput
                            label="Trusted domain / base URL"
                            value={appBasics.primaryBaseUrl}
                            onChange={(event) =>
                              setAppBasics((current) => ({ ...current, primaryBaseUrl: event.target.value }))
                            }
                            placeholder="nexera.example"
                          />

                          <LabeledSelect
                            label="Application environment"
                            value={appBasics.environment}
                            onChange={(event) =>
                              setAppBasics((current) => ({ ...current, environment: event.target.value }))
                            }
                          >
                            {APPLICATION_ENVIRONMENT_OPTIONS.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.label}
                              </option>
                            ))}
                          </LabeledSelect>
                        </div>

                        <p className="nexera-inline-note">
                          Enter the domain or base URL and we&apos;ll normalize it automatically for you.
                        </p>

                        <div className="nexera-basic-section">
                          <div className="nexera-basic-section-head">
                            <span className="section-kicker">Validation</span>
                            <h3>Choose how this application validates users</h3>
                          </div>

                          <div className="nexera-platform-grid nexera-validation-mode-grid">
                            {VALIDATION_MODE_OPTIONS.map((option) => (
                              <PlatformCard
                                key={option.id}
                                option={option}
                                active={appValidation.authMode === option.id}
                                onSelect={() => selectValidationMode(option.id)}
                              />
                            ))}
                          </div>

                          <div className="nexera-summary-grid nexera-validation-summary-grid">
                            <div className="nexera-summary-card">
                              <span>Central validation</span>
                              <strong>{centralValidationEnabled ? "Enabled" : "Off"}</strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>JWT access tokens</span>
                              <strong>{jwtAccessTokensEnabled ? "Issued" : "Not issued"}</strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>OIDC ID tokens</span>
                              <strong>{appValidation.issueIdTokens ? "Issued" : "Off"}</strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>Revocation feed</span>
                              <strong>{appValidation.allowRevocationFeed && usesLocalTokens ? "Enabled" : "Off"}</strong>
                            </div>
                          </div>

                          <div className="nexera-validation-settings-grid">
                            <LabeledToggle
                              label="Issue OIDC ID tokens"
                              checked={appValidation.issueIdTokens}
                              description="Use this when the customer application needs identity claims after hosted auth."
                              onChange={(event) =>
                                setAppValidation((current) => ({ ...current, issueIdTokens: event.target.checked }))
                              }
                            />
                            <LabeledToggle
                              label="Enable revocation feed"
                              checked={usesLocalTokens && appValidation.allowRevocationFeed}
                              disabled={!usesLocalTokens}
                              description="Available for local and hybrid JWT verification."
                              onChange={(event) =>
                                setAppValidation((current) => ({ ...current, allowRevocationFeed: event.target.checked }))
                              }
                            />
                          </div>

                          <div className="nexera-validation-ttl-grid">
                            {usesLocalTokens ? (
                              <LabeledInput
                                label="Access token TTL minutes"
                                type="number"
                                min={TOKEN_TTL_LIMITS.accessMinutes.min}
                                max={TOKEN_TTL_LIMITS.accessMinutes.max}
                                step="1"
                                value={appValidation.accessTokenTtlMinutes}
                                onChange={(event) =>
                                  setAppValidation((current) => ({ ...current, accessTokenTtlMinutes: event.target.value }))
                                }
                              />
                            ) : null}

                            {appValidation.issueIdTokens ? (
                              <LabeledInput
                                label="ID token TTL minutes"
                                type="number"
                                min={TOKEN_TTL_LIMITS.idMinutes.min}
                                max={TOKEN_TTL_LIMITS.idMinutes.max}
                                step="1"
                                value={appValidation.idTokenTtlMinutes}
                                onChange={(event) =>
                                  setAppValidation((current) => ({ ...current, idTokenTtlMinutes: event.target.value }))
                                }
                              />
                            ) : null}

                            <LabeledInput
                              label="Refresh token TTL days"
                              type="number"
                              min={TOKEN_TTL_LIMITS.refreshDays.min}
                              max={TOKEN_TTL_LIMITS.refreshDays.max}
                              step="1"
                              value={appValidation.refreshTokenTtlDays}
                              onChange={(event) =>
                                setAppValidation((current) => ({ ...current, refreshTokenTtlDays: event.target.value }))
                              }
                            />
                          </div>
                        </div>
                      </div>

                      {appBasicsError ? <p className="nexera-inline-error">{appBasicsError}</p> : null}
                    </section>
                  </section>
                ) : null}

                {activeStep === 2 ? (
                  <section className="nexera-wizard-stack">
                    <div className="nexera-dashboard-hero nexera-console-hero">
                      <div>
                        <span className="section-kicker">Step 2</span>
                        <h2 className="nexera-dashboard-title">Roles</h2>
                        <p className="nexera-dashboard-copy">
                          Define access groups and save changes from the same top row pattern used across the dashboard.
                        </p>
                      </div>

                      <div className="nexera-console-hero-actions">
                        <Badge tone="info">{roles.length} role(s)</Badge>
                        <Button variant="ghost" onClick={resetRoles} disabled={applicationsBusy}>
                          Reset
                        </Button>
                        <Button onClick={saveAllRoles} disabled={applicationsBusy || !roles.length}>
                          <Save size={16} />
                          Save roles
                        </Button>
                      </div>
                    </div>

                    {application?.appId ? (
                      <>
                        <section className="nexera-wizard-panel">
                          <div className="nexera-panel-header">
                            <div>
                              <span className="section-kicker">Add role</span>
                              <h2>Create access rule</h2>
                            </div>
                          </div>

                          <div className="nexera-role-create">
                            <div className="nexera-form-grid nexera-role-create-grid">
                              <LabeledInput
                                label="New role name"
                                placeholder="Support"
                                value={newRoleName}
                                onChange={(event) => setNewRoleName(event.target.value)}
                              />
                            </div>

                            <div className="nexera-role-create-actions">
                              <Button onClick={addRole} disabled={applicationsBusy}>
                                <Plus size={16} />
                                Add role
                              </Button>
                            </div>
                            {newRoleError ? <p className="nexera-inline-error">{newRoleError}</p> : null}
                          </div>
                        </section>

                        <div className="nexera-role-list">
                          {roles.length ? (
                            roles.map((role) => {
                              const draft = roleDrafts[role.tenantRoleId] || {
                                roleName: role.roleName,
                                status: role.status,
                                webSessionTimeoutValue: String(role.webSessionTimeoutValue || 10),
                                webSessionTimeoutUnit: role.webSessionTimeoutUnit || "hours",
                                mobileSessionTimeoutValue: String(role.mobileSessionTimeoutValue || 6),
                                mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || "months",
                                requireSignupOtp: Boolean(role.requireSignupOtp),
                                totpMfaPolicy: role.totpMfaPolicy || "optional",
                              };

                              return (
                                <RoleEditor
                                  key={role.tenantRoleId}
                                  role={role}
                                  draft={draft}
                                  dirty={isRoleDraftDirty(role, draft)}
                                  onChange={updateRoleDraft}
                                  onSave={saveRole}
                                  onDelete={deleteRole}
                                  saving={Boolean(savingRoleIds[role.tenantRoleId])}
                                  deleting={Boolean(deletingRoleIds[role.tenantRoleId])}
                                  supportsWeb={Boolean(application.supportsWeb)}
                                  supportsMobile={Boolean(application.supportsMobile)}
                                />
                              );
                            })
                          ) : (
                            <div className="nexera-inline-placeholder">
                              <CircleAlert size={16} />
                              No roles yet. Add your first role above to continue setup.
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="nexera-inline-placeholder">
                        Create the application basics first so we can continue with role creation.
                      </div>
                    )}
                  </section>
                ) : null}

                {activeStep === 3 ? (
                <div className="nexera-wizard-step-content">
                  {application?.appId ? (
                    <DeveloperEmailConfigContent
                      appId={application.appId}
                      onComplete={({ application: nextApplication }) => {
                        const normalizedApplication = normalizeApplication(nextApplication);
                        setApplication(normalizedApplication);
                        setActivationResult(null);
                        setWizardStep(4, normalizedApplication.appId);
                      }}
                    />
                  ) : (
                    <div className="nexera-inline-placeholder">
                      Create the application basics first so email setup can be attached to the app.
                    </div>
                  )}
                </div>
                ) : null}

                {activeStep === 4 ? (
                  <section className="nexera-wizard-stack">
                    <div className="nexera-dashboard-hero nexera-console-hero">
                      <div>
                        <span className="section-kicker">Step 4</span>
                        <h2 className="nexera-dashboard-title">Social logins</h2>
                        <p className="nexera-dashboard-copy">
                          Add app-owned provider credentials for Google, Facebook/Meta, and Apple. This step is optional,
                          and Nexera will verify them during real client-domain social login exchanges.
                        </p>
                      </div>

                      <div className="nexera-console-hero-actions">
                        <Badge tone={socialProviders.length ? "success" : "neutral"}>
                          {socialProviders.length ? `${socialProviders.length} configured` : "Optional"}
                        </Badge>
                        <Button variant="ghost" onClick={() => loadSocialProviders(application?.appId)} disabled={socialBusy || !application?.appId}>
                          {socialBusy ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                          Reset
                        </Button>
                        <Button variant="ghost" onClick={handleSkipSocialLogins} disabled={socialBusy}>
                          Skip
                        </Button>
                        <Button onClick={handleSaveSocialProviders} disabled={socialBusy || !application?.appId}>
                          {socialBusy ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
                          Save credentials
                        </Button>
                      </div>
                    </div>

                    {application?.appId ? (
                      <>
                        {socialMessage ? (
                          <div className="nexera-inline-placeholder is-success">
                            <Check size={16} />
                            {socialMessage}
                          </div>
                        ) : null}

                        <div className="nexera-social-provider-grid">
                          {SOCIAL_PROVIDER_OPTIONS.map((option) => (
                            <SocialProviderEditor
                              key={option.id}
                              option={option}
                              application={application}
                              draft={socialDrafts[option.id] || {}}
                              savedProvider={savedSocialProviderMap[option.id]}
                              busy={socialBusy}
                              deleting={socialDeletingProvider === option.id}
                              onChange={updateSocialDraft}
                              onDelete={handleDeleteSocialProvider}
                            />
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="nexera-inline-placeholder">
                        Create the application basics first so social login credentials can be attached to the app.
                      </div>
                    )}
                  </section>
                ) : null}

                {activeStep === 5 ? (
                  <section className="nexera-wizard-stack">
                    <div className="nexera-dashboard-hero nexera-console-hero">
                      <div>
                        <span className="section-kicker">Step 5</span>
                        <h2 className="nexera-dashboard-title">API credentials</h2>
                        <p className="nexera-dashboard-copy">
                          Review the generated API Key ID and Key Secret for this application before you connect your
                          website or service to Nexera.
                        </p>
                      </div>

                      <div className="nexera-console-hero-actions">
                        <Badge tone={credentialsReady ? "success" : "neutral"}>
                          {credentialsReady ? "Ready" : activationReady ? "Ready to activate" : "Pending"}
                        </Badge>
                        {!credentialsReady ? (
                          <Button onClick={handleActivateApplication} disabled={credentialsBusy || !activationReady}>
                            {credentialsBusy ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />}
                            Activate app
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {application?.appId ? (
                      <>
                        <section className="nexera-wizard-panel">
                          <div className="nexera-panel-header">
                            <div>
                              <span className="section-kicker">Status</span>
                              <h2>{credentialsReady ? "API credentials are ready" : "API credentials are pending"}</h2>
                            </div>
                            <Badge tone={credentialsReady ? "success" : "neutral"}>
                              {credentialsReady ? "Generated" : activationReady ? "Ready to activate" : "Waiting"}
                            </Badge>
                          </div>

                          <div className="nexera-summary-grid">
                            <div className="nexera-summary-card">
                              <span>Application</span>
                              <strong>{application.name || "Not named yet"}</strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>Credential status</span>
                              <strong>
                                {credentialsReady
                                  ? "Ready to use"
                                  : activationReady
                                    ? "Ready to activate"
                                    : "Pending setup"}
                              </strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>Production API Key ID</span>
                              <strong>{visibleApiKeyId || "Pending"}</strong>
                            </div>
                            <div className="nexera-summary-card">
                              <span>Testing API Key ID</span>
                              <strong>{visibleTestApiKeyId || "Pending"}</strong>
                            </div>
                          </div>
                        </section>

                        <section className="nexera-wizard-panel nexera-setup-handoff-panel">
                          <div className="nexera-panel-header nexera-setup-handoff-header">
                            <div className="nexera-setup-handoff-copy-block">
                              <span className="section-kicker">Implementation handoff</span>
                              <h2>NexeraSetup.md</h2>
                              <p className="nexera-setup-handoff-copy">
                                After saving the API Key ID and Secret in the target app's server-side env or secret
                                manager, give this file to Codex or Claude Code. It fetches the setup config, asks only
                                for missing project-specific answers, and creates <code>NexeraAuth.md</code> as a step-by-step
                                implementation plan from database to backend to frontend before implementation starts.
                              </p>
                            </div>
                            <a
                              className="nexera-button nexera-button-ghost nexera-setup-download-button inline-flex cursor-pointer items-center justify-center gap-2 leading-none"
                              href={NEXERA_SETUP_GUIDE_DOWNLOAD_URL}
                              download="NexeraSetup.md"
                            >
                              <Download size={16} />
                              Download setup file
                            </a>
                          </div>
                        </section>

                        <section className="nexera-wizard-panel">
                          <div className="nexera-panel-header">
                            <div>
                              <span className="section-kicker">Credentials</span>
                              <h2>Application access keys</h2>
                            </div>
                          </div>

                          {credentialsReady ? (
                            <>
                              <div className="nexera-credential-grid">
                                <div className="nexera-secret-panel">
                                  <div className="nexera-secret-row">
                                    <span>Production API Key ID</span>
                                    <strong>{visibleApiKeyId || "Pending"}</strong>
                                  </div>
                                  <div className="nexera-secret-row">
                                    <span>Production API Key Secret</span>
                                    <div className="nexera-secret-value-row">
                                      <strong>
                                        {visibleApiKeySecret && secretPanelState.visible
                                          ? visibleApiKeySecret
                                          : "*******"}
                                      </strong>
                                      {visibleApiKeySecret && secretPanelState.visible ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={handleCopyApiKeySecret}
                                        >
                                          {secretPanelState.copied ? <Check size={16} /> : <Copy size={16} />}
                                          {secretPanelState.copied ? "Copied" : "Copy secret"}
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={() => handleRegenerateApiCredentials("production")}
                                          disabled={credentialsBusy}
                                        >
                                          {credentialsBusy ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                                          Re-generate
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                  <SecretVerificationBar
                                    label="Production"
                                    placeholder="Paste production secret"
                                    state={secretVerificationState.production}
                                    onChange={(value) =>
                                      updateSecretVerification("production", {
                                        value,
                                        result: null,
                                        error: "",
                                      })
                                    }
                                    onSubmit={(event) => handleVerifyApiCredentialSecret("production", event)}
                                  />
                                </div>
                                <div className="nexera-secret-panel nexera-secret-panel-test">
                                  <div className="nexera-secret-row">
                                    <span>Testing API Key ID</span>
                                    <strong>{visibleTestApiKeyId || "Pending"}</strong>
                                  </div>
                                  <div className="nexera-secret-row">
                                    <span>Testing API Key Secret</span>
                                    <div className="nexera-secret-value-row">
                                      <strong>
                                        {visibleTestApiKeySecret && secretPanelState.visible
                                          ? visibleTestApiKeySecret
                                          : "*******"}
                                      </strong>
                                      {visibleTestApiKeySecret && secretPanelState.visible ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={() => handleCopyIntegrationValue("testing-api-secret", visibleTestApiKeySecret)}
                                        >
                                          {copiedIntegrationKey === "testing-api-secret" ? <Check size={16} /> : <Copy size={16} />}
                                          {copiedIntegrationKey === "testing-api-secret" ? "Copied" : "Copy secret"}
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={() => handleRegenerateApiCredentials("test")}
                                          disabled={credentialsBusy}
                                        >
                                          {credentialsBusy ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                                          Re-generate
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                  <SecretVerificationBar
                                    label="Testing"
                                    placeholder="Paste testing secret"
                                    state={secretVerificationState.test}
                                    onChange={(value) =>
                                      updateSecretVerification("test", {
                                        value,
                                        result: null,
                                        error: "",
                                      })
                                    }
                                    onSubmit={(event) => handleVerifyApiCredentialSecret("test", event)}
                                  />
                                </div>
                              </div>
                              <p className="nexera-inline-note">
                                API Key Secrets are shown only once after activation or regeneration. Existing
                                secrets cannot be revealed again; regenerate the specific secret that needs replacing.
                                Keep both server-side only.
                              </p>
                            </>
                          ) : (
                            <>
                              <div className="nexera-inline-placeholder">
                                {activationReady
                                  ? "Activate this application to generate the API Key ID and one-time Key Secret."
                                  : "Complete roles, trusted base URL, and email setup before activation."}
                              </div>
                              <div className="nexera-panel-actions">
                                <Button onClick={handleActivateApplication} disabled={credentialsBusy || !activationReady}>
                                  {credentialsBusy ? <Loader2 className="animate-spin" size={16} /> : <Check size={16} />}
                                  Activate app
                                </Button>
                              </div>
                            </>
                          )}
                        </section>

                        {credentialsReady ? (
                          <>
                            <section className="nexera-wizard-panel">
                              <div className="nexera-panel-header">
                                <div>
                                  <span className="section-kicker">Integration</span>
                                  <h2>Backend verification values</h2>
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={() => loadIntegrationDetails(application.appId)}
                                  disabled={integrationState.loading}
                                >
                                  {integrationState.loading ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                                  Refresh
                                </Button>
                              </div>

                              {integrationState.error ? (
                                <div className="nexera-inline-placeholder is-warning">{integrationState.error}</div>
                              ) : null}

                              <div className="nexera-summary-grid nexera-integration-summary-grid">
                                <div className="nexera-summary-card">
                                  <span>Auth mode</span>
                                  <strong>{AUTH_MODE_LABELS[application.authMode] || application.authMode}</strong>
                                </div>
                                <div className="nexera-summary-card">
                                  <span>Access token TTL</span>
                                  <strong>{Math.round((application.accessTokenTtlSeconds || 0) / 60)} min</strong>
                                </div>
                                <div className="nexera-summary-card">
                                  <span>ID token TTL</span>
                                  <strong>{Math.round((application.idTokenTtlSeconds || 0) / 60)} min</strong>
                                </div>
                                <div className="nexera-summary-card">
                                  <span>Refresh token TTL</span>
                                  <strong>{Math.round((application.refreshTokenTtlSeconds || 0) / 86400)} days</strong>
                                </div>
                              </div>

                              <div className="nexera-integration-values">
                                {integrationRows.map((item) => (
                                  <div className="nexera-integration-row" key={item.key}>
                                    <span>{item.label}</span>
                                    <strong>{item.value || "Pending"}</strong>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      className="nexera-secret-copy-button"
                                      onClick={() => handleCopyIntegrationValue(item.key, item.value)}
                                      disabled={!item.value}
                                    >
                                      {copiedIntegrationKey === item.key ? <Check size={16} /> : <Copy size={16} />}
                                      {copiedIntegrationKey === item.key ? "Copied" : "Copy"}
                                    </Button>
                                  </div>
                                ))}
                              </div>
                            </section>

                            <section className="nexera-wizard-panel">
                              <div className="nexera-panel-header">
                                <div>
                                  <span className="section-kicker">Signing keys</span>
                                  <h2>Public key status</h2>
                                </div>
                                <Badge tone={signingKeyStatus?.ready ? "success" : "warning"}>
                                  {signingKeyStatus?.ready ? "Ready" : "Needs active key"}
                                </Badge>
                              </div>

                              <div className="nexera-summary-grid nexera-signing-summary-grid">
                                <div className="nexera-summary-card">
                                  <span>Active kid</span>
                                  <strong>{signingKeyStatus?.activeKid || "Missing"}</strong>
                                </div>
                                <div className="nexera-summary-card">
                                  <span>Algorithm</span>
                                  <strong>{signingKeyStatus?.algorithm || "RS256"}</strong>
                                </div>
                                <div className="nexera-summary-card">
                                  <span>Previous key grace</span>
                                  <strong>
                                    {signingKeyStatus?.previousKids?.length
                                      ? `${signingKeyStatus.previousKids.length} key(s) in JWKS`
                                      : "No previous keys"}
                                  </strong>
                                </div>
                              </div>

                              {signingKeyStatus?.keysInJwks?.length ? (
                                <div className="nexera-key-status-list">
                                  {signingKeyStatus.keysInJwks.map((key) => (
                                    <div className="nexera-key-status-row" key={key.kid}>
                                      <strong>{key.kid}</strong>
                                      <span>{key.status}</span>
                                      <small>{key.grace_expires_at ? `Grace until ${key.grace_expires_at}` : "No grace expiry"}</small>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </section>

                            <section className="nexera-wizard-panel">
                              <div className="nexera-panel-header">
                                <div>
                                  <span className="section-kicker">Scoped API keys</span>
                                  <h2>Validation and revocation scopes</h2>
                                </div>
                                <Badge tone={activeScopedApiKey ? "success" : "neutral"}>
                                  {activeScopedApiKey ? "Active" : "No active key"}
                                </Badge>
                              </div>

                              {activeScopedApiKey ? (
                                <div className="nexera-secret-panel nexera-scoped-secret-panel">
                                  <div className="nexera-secret-row nexera-secret-row-prominent">
                                    <span>Active Scoped API Key ID</span>
                                    <div className="nexera-secret-value-row">
                                      <strong className="nexera-api-key-id-value">{activeScopedApiKey.apiKeyId}</strong>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        className="nexera-secret-copy-button"
                                        onClick={() =>
                                          handleCopyIntegrationValue(`scoped-api-id-${activeScopedApiKey.apiKeyId}`, activeScopedApiKey.apiKeyId)
                                        }
                                      >
                                        {copiedIntegrationKey === `scoped-api-id-${activeScopedApiKey.apiKeyId}` ? <Check size={16} /> : <Copy size={16} />}
                                        {copiedIntegrationKey === `scoped-api-id-${activeScopedApiKey.apiKeyId}` ? "Copied" : "Copy ID"}
                                      </Button>
                                    </div>
                                  </div>

                                  <div className="nexera-secret-row">
                                    <span>Scoped API Key Secret</span>
                                    <div className="nexera-secret-value-row">
                                      <strong>
                                        {visibleScopedApiKeySecret && scopedSecretPanelState.visible
                                          ? visibleScopedApiKeySecret
                                          : "*******"}
                                      </strong>
                                      {visibleScopedApiKeySecret && scopedSecretPanelState.visible ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={handleCopyScopedApiKeySecret}
                                        >
                                          {scopedSecretPanelState.copied ? <Check size={16} /> : <Copy size={16} />}
                                          {scopedSecretPanelState.copied ? "Copied" : "Copy secret"}
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          className="nexera-secret-copy-button"
                                          onClick={() => handleRotateScopedApiKey(activeScopedApiKey.apiKeyId)}
                                          disabled={apiKeyBusy}
                                        >
                                          {apiKeyBusy ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                                          Re-generate
                                        </Button>
                                      )}
                                    </div>
                                  </div>

                                  <div className="nexera-secret-row">
                                    <span>Active scopes</span>
                                    <div className="nexera-scoped-scope-list">
                                      {(activeScopedApiKey.permissionScopes?.length ? activeScopedApiKey.permissionScopes : ["No explicit scopes"]).map((scope) => (
                                        <span key={scope}>{scope}</span>
                                      ))}
                                    </div>
                                  </div>

                                  <SecretVerificationBar
                                    label="Scoped"
                                    placeholder="Paste scoped key secret"
                                    state={scopedSecretVerificationState}
                                    onChange={(value) =>
                                      updateScopedSecretVerification({
                                        value,
                                        result: null,
                                        error: "",
                                      })
                                    }
                                    onSubmit={handleVerifyScopedApiKeySecret}
                                  />

                                  <div className="nexera-scoped-actions">
                                    <span>{activeScopedApiKey.name || "Scoped API key"}</span>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      onClick={() => handleRevokeScopedApiKey(activeScopedApiKey.apiKeyId)}
                                      disabled={apiKeyBusy}
                                    >
                                      {apiKeyBusy ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
                                      Revoke active key
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <div className="nexera-inline-placeholder">
                                  No active scoped keys. Create one below for validation, introspection, and revocation calls.
                                </div>
                              )}

                              <div className="nexera-api-key-builder">
                                <LabeledInput
                                  label="Key name"
                                  value={newApiKeyDraft.name}
                                  onChange={(event) =>
                                    setNewApiKeyDraft((current) => ({ ...current, name: event.target.value }))
                                  }
                                />
                              </div>

                              <div className="nexera-scope-grid">
                                {API_KEY_SCOPE_OPTIONS.map((scope) => (
                                  <label
                                    key={scope.id}
                                    className={`nexera-scope-chip ${newApiKeyDraft.permissionScopes.includes(scope.id) ? "is-selected" : ""}`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={newApiKeyDraft.permissionScopes.includes(scope.id)}
                                      onChange={() => toggleApiKeyScope(scope.id)}
                                    />
                                    <span>{scope.label}</span>
                                  </label>
                                ))}
                              </div>

                              <div className="nexera-panel-actions">
                                <Button type="button" onClick={handleCreateScopedApiKey} disabled={apiKeyBusy}>
                                  {apiKeyBusy ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}
                                  Create scoped key
                                </Button>
                              </div>
                            </section>

                            <section className="nexera-wizard-panel">
                              <div className="nexera-panel-header">
                                <div>
                                  <span className="section-kicker">Verification guide</span>
                                  <h2>Node middleware metadata</h2>
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onClick={() => handleCopyIntegrationValue("middleware-snippet", middlewareSnippet)}
                                >
                                  {copiedIntegrationKey === "middleware-snippet" ? <Check size={16} /> : <Copy size={16} />}
                                  {copiedIntegrationKey === "middleware-snippet" ? "Copied" : "Copy snippet"}
                                </Button>
                              </div>

                              <pre className="nexera-code-snippet">{middlewareSnippet}</pre>
                            </section>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <div className="nexera-inline-placeholder">
                        Create the application basics first so API credentials can be generated.
                      </div>
                    )}
                  </section>
                ) : null}

              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </ConsoleLayout>
  );
}
