const { body, param } = require("express-validator");
const bcrypt = require("bcryptjs");
const validate = require("../middleware/validate");
const {
  findUserByEmail,
  findUserById,
  createDeveloperAccountFromPendingSignup,
  verifyPassword,
  getApplicationById,
  getApplicationByClientId,
  getPrimaryApplicationForTenant,
  resolveApplicationBaseUrl,
  findExistingAccountByEmail,
  findPendingDeveloperSignupByEmail,
  upsertPendingDeveloperSignup,
  markPendingDeveloperSignupVerified,
  incrementFailedLoginAttempt,
  resetFailedLoginAttempts,
  updatePasswordForUser,
  updateEmailForUser,
  createSession,
  revokeSession,
  getCurrentUser,
  recordAuditLog,
  getPasswordIdentityVerification,
  upsertPendingTenantUserSignup,
  consumePendingTenantUserSignupCode,
  resendPendingTenantUserSignupCode,
} = require("../services/authService");
const {
  createVerificationToken,
  consumeVerificationToken,
} = require("../services/verificationService");
const {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendLoginOtpEmail,
  sendEmailChangeVerificationEmail,
  sendEmailChangeNoticeEmail,
  sendAccountDeletionOtpEmail,
} = require("../services/emailService");
const {
  createPasswordResetToken,
  consumePasswordResetToken,
} = require("../services/passwordResetService");
const {
  createLoginOtpToken,
  consumeLoginOtpToken,
} = require("../services/loginOtpService");
const {
  createPendingEmailChange,
  consumePendingEmailChange,
} = require("../services/emailChangeService");
const {
  deleteTenantAccount,
  deleteTenantUserAccount,
} = require("../services/tenantDeletionService");
const {
  buildAuthUsageIdempotencyKey,
  recordUsageEvent,
} = require("../services/usageEventService");
const { capTestDataMarkerToUser, getRequestTestDataMarker } = require("../services/testDataContextService");
const { canRecoverOverdueBilling } = require("../utils/billingRecovery");
const { buildPublicUrl, resolvePublicBaseUrl } = require("../utils/publicBaseUrl");
const {
  normalizePublicRoleId,
} = require("../utils/publicIds");
const {
  findTenantUserByCredentials,
  findTenantUserByEmailRole,
  findTenantUserById,
  getTenantRoleByCode,
  getTenantRoleByPublicId,
  getTenantRoleById,
  createTenantUser,
} = require("../services/tenantAccessService");
const {
  buildAccessToken,
  buildIdToken,
  createRefreshToken,
  recordIssuedToken,
  resolveAudience,
  resolveIssuer,
  resolveRefreshTokenExpiryDate,
} = require("../services/tokenService");
const {
  storeRefreshToken,
  getRefreshTokenRecord,
  markRefreshTokenUsed,
  markSessionCompromised,
  revokeRefreshToken,
  revokeTokensForSession,
  revokeAllForUser,
  revokeAllForUserExceptSession,
} = require("../services/refreshTokenService");
const { setAuthCookies, clearAuthCookies } = require("../utils/cookies");
const { PUBLIC_API_PREFIX } = require("../config/constants");
const jwt = require("jsonwebtoken");
const {
  exchangeSocialAuthorizationCode,
  findSocialIdentityForTenantUser,
  isRedirectUriAllowed,
  linkSocialIdentityForTenantUser,
  normalizeProvider,
  normalizeRedirectUriCandidate,
  resolveSocialProviderConfig,
  resolveTenantUserForSocialIdentity,
  unlinkSocialIdentityForTenantUser,
} = require("../services/socialAuthService");
const {
  createPasskeyAuthenticationOptions,
  createPasskeyRegistrationOptions,
  listPasskeysForUser,
  renamePasskey,
  revokePasskey,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} = require("../services/passkeyService");
const {
  createEnrollmentOptions: createTotpEnrollmentOptions,
  createLoginChallengeIfNeeded,
  disableTotp,
  getEnrollmentChallenge,
  getTotpStatus,
  markEnrollmentChallengeUsed,
  normalizeTotpMfaPolicy,
  rotateRecoveryCodes,
  verifyEnrollment: verifyTotpEnrollment,
  verifyLoginChallenge: verifyTotpLoginChallenge,
} = require("../services/totpMfaService");

const FAILED_LOGIN_LIMIT = Number(process.env.AUTH_MAX_FAILED_LOGIN_ATTEMPTS || 5);
const LOCKOUT_MINUTES = Number(process.env.AUTH_LOCKOUT_MINUTES || 15);

function getRoleIdField(role) {
  if (role === "admin") {
    return "admin_id";
  }

  if (role === "tenant_user") {
    return "tenant_user_id";
  }

  return "tenant_id";
}

function appendQueryParam(path, key, value) {
  if (!value) {
    return path;
  }

  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${key}=${encodeURIComponent(value)}`;
}

function getAccountStatusMessage(accountStatus) {
  if (accountStatus === "suspended") {
    return "This account has been suspended.";
  }

  if (accountStatus === "disabled") {
    return "This account has been disabled.";
  }

  return "This account is not active.";
}

function hasUsablePasswordHash(passwordHash) {
  return typeof passwordHash === "string" && passwordHash.trim().length > 0;
}

function buildPasswordSetupRequiredBody() {
  return {
    error: "This account uses social sign-in. Use the linked provider or set a password first.",
    reason_code: "password_not_set",
  };
}

function socialProviderDisplayName(provider) {
  return provider === "google" ? "Google" : "Meta/Facebook";
}

async function validateCurrentPasswordForSensitiveAction(profile, currentPassword) {
  if (!hasUsablePasswordHash(profile?.password_hash)) {
    return { ok: true, passwordless: true };
  }

  const normalizedCurrentPassword = String(currentPassword || "");
  if (!normalizedCurrentPassword) {
    return {
      ok: false,
      status: 400,
      body: { error: "Current password is required." },
    };
  }

  const validPassword = await verifyPassword(normalizedCurrentPassword, profile.password_hash);
  if (!validPassword) {
    return {
      ok: false,
      status: 401,
      body: { error: "Current password is incorrect." },
    };
  }

  return { ok: true, passwordless: false };
}

function isVerifiedEmailFlag(value) {
  return value === true || value === 1 || value === "1";
}

function isLockActive(user) {
  if (!user?.locked_until) {
    return false;
  }

  return new Date(user.locked_until).getTime() > Date.now();
}

function getLoginAttemptMessage(user) {
  if (!isLockActive(user)) {
    return "Invalid email or password.";
  }

  return "Too many failed attempts. This account is temporarily locked.";
}

function normalizeAuthMode(application = null) {
  const configured = String(application?.auth_mode || application?.authMode || "").trim().toLowerCase();
  if (["central_session", "local_jwt", "hybrid"].includes(configured)) {
    return configured;
  }

  const issuesJwtAccessTokens =
    application?.issue_jwt_access_tokens === true ||
    application?.issue_jwt_access_tokens === 1 ||
    application?.issue_jwt_access_tokens === "1";
  const allowsCentralValidation =
    application?.allow_central_validation === true ||
    application?.allow_central_validation === 1 ||
    application?.allow_central_validation === "1";

  if (issuesJwtAccessTokens && allowsCentralValidation) {
    return "hybrid";
  }

  if (issuesJwtAccessTokens) {
    return "local_jwt";
  }

  return "central_session";
}

function getIssuerBase(req = null) {
  return resolvePublicBaseUrl();
}

function publicUrl(req, path) {
  return buildPublicUrl(path);
}

function publicApiPath(path) {
  const normalizedPath = String(path || "").startsWith("/") ? String(path || "") : `/${path || ""}`;
  return `${PUBLIC_API_PREFIX}${normalizedPath}`;
}

function shouldExposeRefreshToken({ platform = null } = {}) {
  return String(platform || "").trim().toLowerCase() === "mobile";
}

function readPublicClientId(source = {}) {
  return String(source.clientId || source.client_id || "").trim();
}

function readPublicRoleIdentifier(source = {}) {
  return String(
    source.publicRoleId ||
      source.public_role_id ||
      source.roleId ||
      source.role_id ||
      source.roleCode ||
      source.role_code ||
      ""
  ).trim();
}

function publicClientIdValidation() {
  return body("clientId")
    .custom((value, { req }) => Boolean(readPublicClientId(req.body)))
    .withMessage("Valid client ID is required.");
}

function publicRoleValidation() {
  return body("roleId")
    .custom((value, { req }) => {
      const identifier = readPublicRoleIdentifier(req.body);
      return /^\d{4}$/.test(identifier) || Boolean(normalizePublicRoleId(identifier));
    })
    .withMessage("Valid role identifier is required.");
}

async function resolvePublicAuthContext({ clientId, roleIdentifier }) {
  const application = await getApplicationByClientId(clientId);
  if (!application) {
    return { status: 404, body: { error: "Application not found." } };
  }

  if (application.status !== "active" || application.setup_status !== "active") {
    return { status: 403, body: { error: "This application is not active yet." } };
  }

  if (application.service_status === "stopped") {
    return { status: 402, body: { error: "This application is temporarily suspended for billing." } };
  }

  const tenantId = Number(application.tenant_id);
  const appId = Number(application.app_id);
  const normalizedRoleIdentifier = String(roleIdentifier || "").trim();
  const publicRoleId = normalizePublicRoleId(normalizedRoleIdentifier);
  const role = publicRoleId
    ? await getTenantRoleByPublicId({
        tenantId,
        appId,
        publicRoleId,
      })
    : await getTenantRoleByCode({
        tenantId,
        appId,
        roleCode: normalizedRoleIdentifier,
      });

  if (!role) {
    return { status: 404, body: { error: "Role not found." } };
  }

  if (role.status !== "active") {
    return { status: 403, body: { error: "This role is not active." } };
  }

  return {
    application,
    role,
    tenantId,
    appId,
    clientId: application.client_id,
    roleCode: role.role_code,
    publicRoleId: role.public_role_id,
  };
}

function buildHostedPublicPath(basePath, { clientId, roleCode, publicRoleId = null, email = null, returnTo = null, mode = null }) {
  const target = new URL(basePath, "https://nexera.local");
  if (mode) target.searchParams.set("mode", mode);
  if (clientId) target.searchParams.set("clientId", clientId);
  if (publicRoleId) {
    target.searchParams.set("publicRoleId", publicRoleId);
  }
  if (email) target.searchParams.set("email", email);
  if (returnTo) target.searchParams.set("returnTo", returnTo);
  return `${target.pathname}${target.search}`;
}

function buildIntegrationMetadata({ req, application = null, accessTokenResult = null, idTokenResult = null, authMode }) {
  const issuer = accessTokenResult?.issuer || idTokenResult?.issuer || resolveIssuer(application);
  const audience = accessTokenResult?.audience || idTokenResult?.audience || resolveAudience(application);

  return {
    authMode,
    auth_mode: authMode,
    issuer,
    audience,
    jwksUrl: publicUrl(req, publicApiPath("/.well-known/jwks.json")),
    jwks_url: publicUrl(req, publicApiPath("/.well-known/jwks.json")),
    oauthJwksUrl: publicUrl(req, publicApiPath("/oauth2/jwks")),
    oauth_jwks_url: publicUrl(req, publicApiPath("/oauth2/jwks")),
    introspectionUrl: publicUrl(req, publicApiPath("/oauth2/introspect")),
    introspection_url: publicUrl(req, publicApiPath("/oauth2/introspect")),
    sessionValidationUrl: publicUrl(req, publicApiPath("/integration/sessions/validate")),
    session_validation_url: publicUrl(req, publicApiPath("/integration/sessions/validate")),
    tokenValidationUrl: publicUrl(req, publicApiPath("/integration/tokens/validate")),
    token_validation_url: publicUrl(req, publicApiPath("/integration/tokens/validate")),
    centralValidationUrl: publicUrl(req, publicApiPath("/integration/sessions/validate")),
    central_validation_url: publicUrl(req, publicApiPath("/integration/sessions/validate")),
    revocationFeedUrl: publicUrl(req, publicApiPath("/integration/revocations")),
    revocation_feed_url: publicUrl(req, publicApiPath("/integration/revocations")),
    revocationCheckUrl: publicUrl(req, publicApiPath("/integration/revocations/check")),
    revocation_check_url: publicUrl(req, publicApiPath("/integration/revocations/check")),
    appStatusUrl: publicUrl(req, publicApiPath("/integration/application/status")),
    app_status_url: publicUrl(req, publicApiPath("/integration/application/status")),
    appConfigUrl: publicUrl(req, publicApiPath("/integration/application/config")),
    app_config_url: publicUrl(req, publicApiPath("/integration/application/config")),
    signing: {
      algorithm: "RS256",
      kid: accessTokenResult?.kid || idTokenResult?.kid || null,
      activeKid: accessTokenResult?.kid || idTokenResult?.kid || null,
      active_kid: accessTokenResult?.kid || idTokenResult?.kid || null,
    },
  };
}

function serializeAuthSuccessPayload({
  message,
  user,
  role,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantRoleCode = null,
  publicRoleId = null,
  session,
  sessionExpiresAt,
  application = null,
  accessTokenResult,
  idTokenResult = null,
  refreshToken = null,
  refreshExpiresAt = null,
  req,
  platform = null,
  mfaMethod = "none",
  mfaVerifiedAt = null,
  mfaPolicy = "off",
}) {
  const authMode = normalizeAuthMode(application);
  const exposeJwtTokens = authMode === "local_jwt" || authMode === "hybrid";
  const exposeRefreshToken = shouldExposeRefreshToken({ platform });
  const accessToken = exposeJwtTokens ? accessTokenResult.token : null;
  const idToken = idTokenResult?.token || null;
  const refreshTokenValue = exposeRefreshToken ? refreshToken : null;
  const resolvedPublicUserId = user.publicUserId || user.public_user_id || null;
  const resolvedPublicRoleId = publicRoleId || user.publicRoleId || user.public_role_id || null;
  const normalizedMfaMethod = ["totp", "recovery_code"].includes(String(mfaMethod || "")) ? mfaMethod : "none";
  const mfaVerifiedDate = mfaVerifiedAt ? new Date(mfaVerifiedAt) : null;
  const mfaVerifiedAtIso =
    mfaVerifiedDate && !Number.isNaN(mfaVerifiedDate.getTime()) ? mfaVerifiedDate.toISOString() : null;
  const mfaPayload = {
    required: normalizeTotpMfaPolicy(mfaPolicy) === "required",
    verified: normalizedMfaMethod !== "none",
    method: normalizedMfaMethod === "none" ? null : normalizedMfaMethod,
    verifiedAt: mfaVerifiedAtIso,
    verified_at: mfaVerifiedAtIso,
    policy: normalizeTotpMfaPolicy(mfaPolicy),
  };
  const sessionPayload = {
    publicSessionId: session.publicSessionId || session.public_session_id || null,
    public_session_id: session.publicSessionId || session.public_session_id || null,
    status: "active",
    expiresAt: sessionExpiresAt,
    expires_at: sessionExpiresAt,
    validationMode: authMode,
    validation_mode: authMode,
    mfa: mfaPayload,
  };
  const tokensPayload = {
    tokenType: "Bearer",
    token_type: "Bearer",
    accessToken,
    access_token: accessToken,
    idToken,
    id_token: idToken,
    refreshToken: refreshTokenValue,
    refresh_token: refreshTokenValue,
    refreshTokenType: "opaque",
    refresh_token_type: "opaque",
    refreshTokenDelivery: exposeRefreshToken ? "response_body" : "http_only_cookie",
    refresh_token_delivery: exposeRefreshToken ? "response_body" : "http_only_cookie",
    accessTokenExpiresAt: accessTokenResult.expiresAt,
    access_token_expires_at: accessTokenResult.expiresAt,
    accessTokenExpiresIn: accessTokenResult.expiresInSeconds,
    access_token_expires_in: accessTokenResult.expiresInSeconds,
    idTokenExpiresAt: idTokenResult?.expiresAt || null,
    id_token_expires_at: idTokenResult?.expiresAt || null,
    idTokenExpiresIn: idTokenResult?.expiresInSeconds || null,
    id_token_expires_in: idTokenResult?.expiresInSeconds || null,
    refreshTokenExpiresAt: refreshExpiresAt,
    refresh_token_expires_at: refreshExpiresAt,
  };

  return {
    message,
    authMode,
    auth_mode: authMode,
    user: {
      role,
      publicUserId: resolvedPublicUserId,
      public_user_id: resolvedPublicUserId,
      publicDeveloperId: role === "developer" ? resolvedPublicUserId : null,
      public_developer_id: role === "developer" ? resolvedPublicUserId : null,
      publicRoleId: resolvedPublicRoleId,
      public_role_id: resolvedPublicRoleId,
      sessionExpiresAt,
      name: user.owner_name || user.name,
      email: user.email,
    },
    session: sessionPayload,
    mfa: mfaPayload,
    publicSessionId: sessionPayload.publicSessionId,
    public_session_id: sessionPayload.public_session_id,
    tokens: tokensPayload,
    accessToken,
    access_token: accessToken,
    idToken,
    id_token: idToken,
    refreshToken: refreshTokenValue,
    refresh_token: refreshTokenValue,
    accessTokenExpiresAt: accessTokenResult.expiresAt,
    access_token_expires_at: accessTokenResult.expiresAt,
    idTokenExpiresAt: idTokenResult?.expiresAt || null,
    id_token_expires_at: idTokenResult?.expiresAt || null,
    refreshTokenExpiresAt: refreshExpiresAt,
    refresh_token_expires_at: refreshExpiresAt,
    integration: buildIntegrationMetadata({
      req,
      application,
      accessTokenResult,
      idTokenResult,
      authMode,
    }),
  };
}

const adminLoginValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body("password").isLength({ min: 8, max: 128 }).withMessage("Password is required."),
]);

const developerLoginValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body("password").isLength({ min: 8, max: 128 }).withMessage("Password is required."),
]);

const signupValidation = validate([
  body("name").isString().trim().isLength({ min: 2, max: 120 }).withMessage("Valid name is required."),
  body("email")
    .isEmail()
    .withMessage("Valid email is required.")
    .custom(async (value) => {
      const normalizedEmail = value.trim().toLowerCase();
      const existingAccount = await findExistingAccountByEmail(normalizedEmail);
      if (existingAccount) {
        throw new Error("An account with this email already exists.");
      }
      return true;
    }),
  body("password")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .exists({ values: "falsy" })
    .withMessage("Confirm password is required.")
    .bail()
    .custom((value, { req }) => value === req.body.password)
    .withMessage("Passwords do not match."),
  body("role").optional().isIn(["developer"]).withMessage("Only developer signup is supported."),
  body("tenantName").optional().isString().trim().isLength({ min: 2, max: 120 }),
  body("acceptedLegalTerms")
    .custom((value) => value === true || value === "true")
    .withMessage("Privacy Policy and Terms and Conditions must be accepted."),
]);

const verificationValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Verification code is required."),
]);

const resendVerificationValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
]);

const loginOtpRequestValidation = validate([
  body("role").isIn(["admin", "developer"]).withMessage("Valid role is required."),
  body("email").isEmail().withMessage("Valid email is required."),
]);

const loginOtpVerifyValidation = validate([
  body("role").isIn(["admin", "developer"]).withMessage("Valid role is required."),
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Login code is required."),
]);

const tenantLoginValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("password").isLength({ min: 8, max: 128 }).withMessage("Password is required."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const tenantSignupValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("password")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .exists({ values: "falsy" })
    .withMessage("Confirm password is required.")
    .bail()
    .custom((value, { req }) => value === req.body.password)
    .withMessage("Passwords do not match."),
  body("name").optional().isString().trim().isLength({ min: 2, max: 255 }).withMessage("Name must be valid."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const tenantSignupVerificationValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Verification code is required."),
]);

const tenantSignupResendValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const tenantLoginOtpRequestValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
]);

const tenantLoginOtpVerifyValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Login code is required."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const tenantPasskeyLoginOptionsValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const tenantPasskeyLoginVerifyValidation = validate([
  publicClientIdValidation(),
  publicRoleValidation(),
  body("email").isEmail().withMessage("Valid email is required."),
  body("response").isObject().withMessage("Passkey response is required."),
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const passkeyRegistrationOptionsValidation = validate([
  body("platform").optional().isIn(["web", "mobile"]).withMessage("Platform must be web or mobile."),
]);

const passkeyRegistrationVerifyValidation = validate([
  body("response").isObject().withMessage("Passkey response is required."),
  body("name").optional({ values: "falsy" }).isString().trim().isLength({ max: 120 }).withMessage("Passkey name must be 120 characters or fewer."),
]);

const passkeyRenameValidation = validate([
  param("publicPasskeyId").isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid passkey ID is required."),
  body("name").isString().trim().isLength({ min: 1, max: 120 }).withMessage("Passkey name is required."),
]);

const passkeyDeleteValidation = validate([
  param("publicPasskeyId").isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid passkey ID is required."),
]);

const totpEnrollmentOptionsValidation = validate([
  body("issuer").optional({ values: "falsy" }).isString().trim().isLength({ max: 190 }).withMessage("Issuer must be 190 characters or fewer."),
  body("accountLabel").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Account label must be 255 characters or fewer."),
  body("account_label").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Account label must be 255 characters or fewer."),
]);

const totpEnrollmentVerifyValidation = validate([
  body("publicTotpFactorId").optional().isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid TOTP factor ID is required."),
  body("public_totp_factor_id").optional().isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid TOTP factor ID is required."),
  body().custom((value) => {
    if (value.publicTotpFactorId || value.public_totp_factor_id) return true;
    throw new Error("Valid TOTP factor ID is required.");
  }),
  body("code").isString().trim().matches(/^\d{6}$/).withMessage("A 6-digit authenticator code is required."),
]);

const totpRecoveryRotateValidation = validate([
  body("code").optional({ values: "falsy" }).isString().trim().matches(/^\d{6}$/).withMessage("A 6-digit authenticator code is required."),
  body("recoveryCode").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 64 }).withMessage("Recovery code is invalid."),
  body("recovery_code").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 64 }).withMessage("Recovery code is invalid."),
  body().custom((value) => {
    if (value.code || value.recoveryCode || value.recovery_code) return true;
    throw new Error("Authenticator code or recovery code is required.");
  }),
]);

const totpDisableValidation = totpRecoveryRotateValidation;

const totpMfaLoginVerifyValidation = validate([
  body("mfaChallengeToken").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("mfa_challenge_token").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("code").optional({ values: "falsy" }).isString().trim().matches(/^\d{6}$/).withMessage("A 6-digit authenticator code is required."),
  body("recoveryCode").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 64 }).withMessage("Recovery code is invalid."),
  body("recovery_code").optional({ values: "falsy" }).isString().trim().isLength({ min: 8, max: 64 }).withMessage("Recovery code is invalid."),
  body().custom((value) => {
    if (!value.mfaChallengeToken && !value.mfa_challenge_token) {
      throw new Error("MFA challenge token is required.");
    }
    if (!value.code && !value.recoveryCode && !value.recovery_code) {
      throw new Error("Authenticator code or recovery code is required.");
    }
    return true;
  }),
]);

const totpMfaEnrollmentOptionsValidation = validate([
  body("mfaChallengeToken").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("mfa_challenge_token").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("issuer").optional({ values: "falsy" }).isString().trim().isLength({ max: 190 }).withMessage("Issuer must be 190 characters or fewer."),
  body("accountLabel").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Account label must be 255 characters or fewer."),
  body("account_label").optional({ values: "falsy" }).isString().trim().isLength({ max: 255 }).withMessage("Account label must be 255 characters or fewer."),
  body().custom((value) => {
    if (value.mfaChallengeToken || value.mfa_challenge_token) return true;
    throw new Error("MFA challenge token is required.");
  }),
]);

const totpMfaEnrollmentVerifyValidation = validate([
  body("mfaChallengeToken").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("mfa_challenge_token").optional().isString().trim().isLength({ min: 20, max: 255 }).withMessage("MFA challenge token is required."),
  body("publicTotpFactorId").optional().isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid TOTP factor ID is required."),
  body("public_totp_factor_id").optional().isString().trim().isLength({ min: 10, max: 80 }).withMessage("Valid TOTP factor ID is required."),
  body("code").isString().trim().matches(/^\d{6}$/).withMessage("A 6-digit authenticator code is required."),
  body().custom((value) => {
    if (!value.mfaChallengeToken && !value.mfa_challenge_token) {
      throw new Error("MFA challenge token is required.");
    }
    if (!value.publicTotpFactorId && !value.public_totp_factor_id) {
      throw new Error("Valid TOTP factor ID is required.");
    }
    return true;
  }),
]);

const forgotPasswordValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body().custom((value, { req }) => {
    const clientId = readPublicClientId(req.body);
    const roleIdentifier = readPublicRoleIdentifier(req.body);

    if ((clientId && roleIdentifier) || (!clientId && !roleIdentifier)) {
      return true;
    }

    throw new Error("clientId and roleId are required together for role-user password reset.");
  }),
]);

const resetPasswordValidation = validate([
  body("token").isString().trim().isLength({ min: 20, max: 255 }).withMessage("Reset token is required."),
  body("password")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .custom((value, { req }) => value === req.body.password)
    .withMessage("Passwords do not match."),
]);

const changeEmailValidation = validate([
  body("currentPassword")
    .optional({ values: "falsy" })
    .isLength({ min: 8, max: 128 })
    .withMessage("Current password is required."),
  body("newEmail").isEmail().withMessage("Valid email is required."),
]);

const verifyChangeEmailValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Verification code is required."),
]);

const changePasswordValidation = validate([
  body("currentPassword").isLength({ min: 8, max: 128 }).withMessage("Current password is required."),
  body("newPassword")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .custom((value, { req }) => value === req.body.newPassword)
    .withMessage("Passwords do not match."),
]);

const setPasswordValidation = validate([
  body("newPassword")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .custom((value, { req }) => value === req.body.newPassword)
    .withMessage("Passwords do not match."),
]);

const deleteTenantAccountValidation = validate([
  body("currentPassword")
    .optional({ values: "falsy" })
    .isLength({ min: 8, max: 128 })
    .withMessage("Current password is required."),
]);

const deleteTenantAccountOtpRequestValidation = validate([
  body("currentPassword")
    .optional({ values: "falsy" })
    .isLength({ min: 8, max: 128 })
    .withMessage("Current password is required."),
]);

const deleteTenantAccountOtpVerifyValidation = validate([
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Verification code is required."),
]);

async function issueSessionAndRespond({
  res,
  user,
  role,
  tenantId = null,
  appId = null,
  tenantRoleId = null,
  tenantRoleCode = null,
  platform = null,
  loginMethod = "password",
  application = null,
  usageEventType = null,
  usageEventMeta = null,
  testDataMarker = null,
  req,
  responseMode = "json",
  mfaMethod = "none",
  mfaVerifiedAt = null,
  mfaPolicy = "off",
}) {
  const resolvedTestDataMarker = capTestDataMarkerToUser(
    testDataMarker || getRequestTestDataMarker(req, { tenantId, appId }),
    user
  );
  const session = await createSession({
    role,
    userId: user.id,
    tenantId,
    appId,
    tenantRoleId,
    platform,
    loginMethod,
    mfaMethod,
    mfaVerifiedAt,
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
    createdViaTestCredentials: resolvedTestDataMarker.createdViaTestCredentials,
    testDataExpiresAt: resolvedTestDataMarker.testDataExpiresAt,
  });
  const sessionExpiresAt = session.expiresAt;
  const tenantRole = tenantRoleId ? await getTenantRoleById(tenantRoleId) : null;
  const publicRoleId =
    user.publicRoleId ||
    user.public_role_id ||
    tenantRole?.public_role_id ||
    null;
  const publicUserId =
    user.publicUserId ||
    user.public_user_id ||
    user.publicDeveloperId ||
    user.public_developer_id ||
    null;

  const resolvedApplication =
    application ||
    (appId ? await getApplicationById(appId) : null);
  const accessTokenResult = await buildAccessToken({
    userId: user.id,
    role,
    tenantId,
    appId,
    tenantRoleId,
    tenantRoleCode,
    sessionId: session.sessionId,
    publicSessionId: session.publicSessionId,
    publicRoleId,
    application: resolvedApplication,
    loginMethod,
    name: user.owner_name || user.name,
    email: user.email,
    emailVerified: true,
    publicUserId,
    mfaMethod,
    mfaVerifiedAt,
  });
  const refreshToken = createRefreshToken();
  const refreshExpiresAt = resolveRefreshTokenExpiryDate({
    sessionExpiresAt,
    application: resolvedApplication,
  });
  const idTokenResult = resolvedApplication?.issue_id_tokens
    ? await buildIdToken({
        userId: user.id,
        role,
        tenantId,
        appId,
        tenantRoleId,
        tenantRoleCode,
        sessionId: session.sessionId,
        publicSessionId: session.publicSessionId,
        publicRoleId,
        application: resolvedApplication,
        loginMethod,
        name: user.owner_name || user.name,
        email: user.email,
        emailVerified: true,
        publicUserId,
        mfaMethod,
        mfaVerifiedAt,
      })
    : null;

  await storeRefreshToken({
    sessionId: session.sessionId,
    rawToken: refreshToken,
    expiresAt: refreshExpiresAt,
  });

  await recordIssuedToken({
    jti: accessTokenResult.jti,
    tokenType: "access_token",
    tenantId,
    appId,
    tenantRoleId,
    tenantUserId: role === "tenant_user" ? user.id : null,
    sessionId: session.sessionId,
    signingKeyId: accessTokenResult.signingKeyId,
    kid: accessTokenResult.kid,
    issuer: accessTokenResult.issuer,
    audience: accessTokenResult.audience,
    subject: accessTokenResult.subject,
    issuedAt: accessTokenResult.issuedAt,
    expiresAt: accessTokenResult.expiresAt,
    createdViaTestCredentials: resolvedTestDataMarker.createdViaTestCredentials,
    testDataExpiresAt: resolvedTestDataMarker.testDataExpiresAt,
  });

  if (idTokenResult) {
    await recordIssuedToken({
      jti: idTokenResult.jti,
      tokenType: "id_token",
      tenantId,
      appId,
      tenantRoleId,
      tenantUserId: role === "tenant_user" ? user.id : null,
      sessionId: session.sessionId,
      signingKeyId: idTokenResult.signingKeyId,
      kid: idTokenResult.kid,
      issuer: idTokenResult.issuer,
      audience: idTokenResult.audience,
      subject: idTokenResult.subject,
      issuedAt: idTokenResult.issuedAt,
      expiresAt: idTokenResult.expiresAt,
      createdViaTestCredentials: resolvedTestDataMarker.createdViaTestCredentials,
      testDataExpiresAt: resolvedTestDataMarker.testDataExpiresAt,
    });
  }

  const accessMaxAge = Math.max(0, accessTokenResult.expiresAt.getTime() - Date.now());
  const refreshMaxAge = Math.max(0, refreshExpiresAt.getTime() - Date.now());
  setAuthCookies(res, accessTokenResult.token, refreshToken, {
    accessMaxAge,
    refreshMaxAge,
  });

  if (usageEventType) {
    try {
      const authEventAt = new Date();
      const authUsageIdempotencyKey = buildAuthUsageIdempotencyKey({
        tenantId,
        appId,
        tenantRoleId,
        tenantUserId: user.id,
        occurredAt: authEventAt,
      });
      await recordUsageEvent({
        tenantId,
        appId,
        tenantRoleId,
        tenantUserId: role === "tenant_user" ? user.id : null,
        eventType: usageEventType,
        idempotencyKey: resolvedTestDataMarker.createdViaTestCredentials
          ? `${authUsageIdempotencyKey}:test`
          : authUsageIdempotencyKey,
        meta: {
          ...(usageEventMeta || {}),
          loginMethod,
          role,
        },
        occurredAt: authEventAt,
        createdViaTestCredentials: resolvedTestDataMarker.createdViaTestCredentials,
        testDataExpiresAt: resolvedTestDataMarker.testDataExpiresAt,
      });
    } catch (error) {
      console.error("Failed to record auth usage event:", error);
    }
  }

  const payload = serializeAuthSuccessPayload({
    message: "Authentication successful.",
    user,
    publicRoleId,
    role,
    tenantId,
    appId,
    tenantRoleId,
    tenantRoleCode,
    session,
    sessionExpiresAt,
    application: resolvedApplication,
    accessTokenResult,
    idTokenResult,
    refreshToken,
    refreshExpiresAt,
    req,
    platform,
    mfaMethod,
    mfaVerifiedAt,
    mfaPolicy,
  });

  if (responseMode === "payload") {
    return payload;
  }

  return res.status(200).json(payload);
}

function buildTenantAuthUser(tenantUser) {
  return {
    id: tenantUser.tenant_user_id,
    publicUserId: tenantUser.public_user_id,
    name: tenantUser.name,
    email: tenantUser.email,
  };
}

function readMfaChallengeToken(source = {}) {
  return String(source.mfaChallengeToken || source.mfa_challenge_token || "").trim();
}

function readPublicTotpFactorId(source = {}) {
  return String(source.publicTotpFactorId || source.public_totp_factor_id || "").trim();
}

function readRecoveryCode(source = {}) {
  return String(source.recoveryCode || source.recovery_code || "").trim();
}

function buildTotpIssuer(application = null) {
  return String(application?.name || "Nexera").trim() || "Nexera";
}

function buildTotpAccountLabel(user) {
  return String(user?.email || user?.publicUserId || user?.public_user_id || user?.id || "tenant-user").trim();
}

function parseJsonObject(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    return {};
  }
}

async function maybeStartTotpMfaChallenge({
  req,
  res,
  tenantUser,
  role,
  loginMethod,
  platform = "web",
  usageEventType = null,
  usageEventMeta = null,
  extraMeta = null,
}) {
  const policy = normalizeTotpMfaPolicy(role?.totp_mfa_policy || "optional");
  const authUser = buildTenantAuthUser(tenantUser);
  const testDataMarker = capTestDataMarkerToUser(
    getRequestTestDataMarker(req, { tenantId: tenantUser.tenant_id, appId: tenantUser.app_id }),
    tenantUser
  );
  const challengeBody = await createLoginChallengeIfNeeded({
    policy,
    tenantId: tenantUser.tenant_id,
    appId: tenantUser.app_id,
    tenantRoleId: tenantUser.tenant_role_id,
    user: authUser,
    loginMethod,
    platform,
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
    meta: {
      tenantRoleCode: tenantUser.role_code || role?.role_code || null,
      publicRoleId: tenantUser.public_role_id || role?.public_role_id || null,
      usageEventType,
      usageEventMeta,
      ...(extraMeta || {}),
    },
    createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
    testDataExpiresAt: testDataMarker.testDataExpiresAt,
  });

  if (!challengeBody) {
    return false;
  }

  await recordAuditLog({
    tenantId: tenantUser.tenant_id || null,
    appId: tenantUser.app_id || null,
    actorRole: "tenant_user",
    actorId: tenantUser.tenant_user_id,
    eventType: challengeBody.mfaEnrollmentRequired ? "tenant_user.totp_enrollment_required" : "tenant_user.totp_mfa_required",
    meta: {
      loginMethod,
      roleCode: tenantUser.role_code || role?.role_code || null,
      publicRoleId: tenantUser.public_role_id || role?.public_role_id || null,
      policy,
    },
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
  });

  res.status(200).json({
    ...challengeBody,
    loginMethod,
    login_method: loginMethod,
  });
  return true;
}

function validateTenantMfaUserState(tenantUser) {
  if (!tenantUser) {
    return { status: 401, body: { error: "MFA challenge is invalid." } };
  }

  if (tenantUser.account_status !== "active") {
    return { status: 403, body: { error: getAccountStatusMessage(tenantUser.account_status) } };
  }

  if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
    return { status: 403, body: { error: "Please verify your email before signing in." } };
  }

  if (tenantUser.role_status !== "active") {
    return { status: 403, body: { error: "This role is not active." } };
  }

  if (tenantUser.app_status && tenantUser.app_status !== "active") {
    return { status: 403, body: { error: "This application has been disabled." } };
  }

  if (tenantUser.app_setup_status && tenantUser.app_setup_status !== "active") {
    return { status: 403, body: { error: "This application is not active yet." } };
  }

  if (tenantUser.app_service_status === "stopped") {
    return { status: 402, body: { error: "This application is temporarily suspended for billing." } };
  }

  return null;
}

async function completeMfaSession({
  req,
  res,
  tenantUser,
  tenantId,
  appId,
  tenantRoleId,
  loginMethod,
  platform,
  mfaMethod,
  mfaVerifiedAt,
  meta = null,
  responseMode = "json",
}) {
  const role = await getTenantRoleById(tenantRoleId);
  const application = await getApplicationById(appId);
  const usageEventType =
    meta?.usageEventType ||
    (loginMethod === "otp" ? "tenant_user.login_otp" : `tenant_user.login_${loginMethod || "password"}`);
  const usageEventMeta = meta?.usageEventMeta || null;

  return issueSessionAndRespond({
    res,
    user: buildTenantAuthUser(tenantUser),
    role: "tenant_user",
    tenantId,
    appId,
    tenantRoleId,
    tenantRoleCode: tenantUser.role_code || role?.role_code || meta?.tenantRoleCode || null,
    platform,
    loginMethod,
    application,
    usageEventType,
    usageEventMeta,
    req,
    responseMode,
    mfaMethod,
    mfaVerifiedAt,
    mfaPolicy: role?.totp_mfa_policy || "optional",
  });
}

async function signup(req, res, next) {
  try {
    const { name, tenantName, email, password, confirmPassword } = req.body;
    const normalizedName = name.trim();
    const normalizedEmail = email.trim().toLowerCase();
    const projectOwnerName = typeof tenantName === "string" && tenantName.trim() ? tenantName.trim() : normalizedName;

    if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(String(password || ""))) {
      return res.status(400).json({ error: "Password must be 8-128 chars and include upper, lower, and number." });
    }

    if (!confirmPassword || confirmPassword !== password) {
      return res.status(400).json({ error: "Passwords do not match." });
    }

    const existingAccount = await findExistingAccountByEmail(normalizedEmail);
    if (existingAccount) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }

    const pendingSignup = await upsertPendingDeveloperSignup({
      name: normalizedName,
      email: normalizedEmail,
      password,
      tenantName: projectOwnerName,
    });

    const verificationToken = await createVerificationToken({
      tenantId: null,
      appId: null,
      role: "developer",
      userId: pendingSignup.pendingSignupId,
      email: normalizedEmail,
    });

    const emailDelivery = await sendVerificationEmail({
      appId: null,
      appName: "Nexera",
      developerName: normalizedName,
      toEmail: normalizedEmail,
      verificationCode: verificationToken.code,
    });

    await recordAuditLog({
      tenantId: null,
      actorRole: "developer",
      actorId: pendingSignup.pendingSignupId,
      eventType: "developer.signup_verification_requested",
      meta: {
        email: normalizedEmail,
        developerName: normalizedName,
        pendingSignupId: pendingSignup.pendingSignupId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(201).json({
      message: "Verification code sent. Enter it to finish creating your account.",
      verificationRequired: true,
      emailSent: Boolean(emailDelivery.sent),
      verificationUrl: emailDelivery.verificationUrl,
      user: {
        role: "developer",
        name: normalizedName,
        email: normalizedEmail,
        pendingSignupId: pendingSignup.pendingSignupId,
      },
    });
  } catch (error) {
    if (error.message.includes("already exists") || error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: error.message });
    }

    return next(error);
  }
}

async function loginByRole(req, res, next, role) {
  try {
    const { email, password } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const user = await findUserByEmail(role, normalizedEmail);

    if (!user) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    if (user.account_status !== "active") {
      await recordAuditLog({
        tenantId: user.tenant_id || null,
        actorRole: role,
        actorId: user[getRoleIdField(role)],
        eventType: "auth.login_blocked",
        meta: { email: normalizedEmail, reason: "inactive_account", accountStatus: user.account_status },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json({ error: getAccountStatusMessage(user.account_status) });
    }

    if (isLockActive(user)) {
      await recordAuditLog({
        tenantId: user.tenant_id || null,
        actorRole: role,
        actorId: user[getRoleIdField(role)],
        eventType: "auth.login_blocked",
        meta: { email: normalizedEmail, reason: "locked_out", lockedUntil: user.locked_until },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(423).json({ error: getLoginAttemptMessage(user) });
    }

    const isValidPassword = await verifyPassword(password, user.password_hash);

    if (!isValidPassword) {
      const failedState = await incrementFailedLoginAttempt(role, user[getRoleIdField(role)], {
        limit: FAILED_LOGIN_LIMIT,
        lockoutMinutes: LOCKOUT_MINUTES,
      });
      const lockedAfterAttempt = Boolean(failedState?.locked_until && new Date(failedState.locked_until).getTime() > Date.now());

      await recordAuditLog({
        tenantId: user.tenant_id || null,
        actorRole: role,
        actorId: user[getRoleIdField(role)],
        eventType: lockedAfterAttempt ? "auth.login_locked_out" : "auth.login_failed",
        meta: {
          email: normalizedEmail,
          failedLoginAttempts: failedState?.failed_login_attempts || null,
          lockedUntil: failedState?.locked_until || null,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(lockedAfterAttempt ? 423 : 401).json({
        error: lockedAfterAttempt ? "Too many failed attempts. This account is temporarily locked." : "Invalid email or password.",
      });
    }

    const userId = user[getRoleIdField(role)];
    const app = role === "developer" ? await getPrimaryApplicationForTenant(user.tenant_id) : null;
    if (role === "developer" && app && app.status !== "active") {
      await recordAuditLog({
        tenantId: user.tenant_id || null,
        actorRole: role,
        actorId: userId,
        eventType: "auth.login_blocked_application_disabled",
        meta: { email: normalizedEmail, appId: app.app_id || null },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json({ error: "This application has been disabled." });
    }

    const requiresEmailVerification = Boolean(app?.require_email_verification);
    const passwordIdentity = role === "developer" ? await getPasswordIdentityVerification(role, userId, normalizedEmail) : null;

    if (role === "developer" && requiresEmailVerification && !passwordIdentity?.is_verified) {
      await recordAuditLog({
        tenantId: user.tenant_id || null,
        actorRole: role,
        actorId: userId,
        eventType: "auth.login_blocked_unverified_email",
        meta: { email: normalizedEmail, appId: app?.app_id || null },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json({
        error: "Please verify your email before logging in.",
        verificationRequired: true,
      });
    }

    await resetFailedLoginAttempts(role, userId);

    await recordAuditLog({
      tenantId: user.tenant_id || null,
      actorRole: role,
      actorId: userId,
      eventType: "auth.login_succeeded",
      meta: { email: normalizedEmail, loginMethod: "password" },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: {
        id: userId,
        publicUserId: user.public_developer_id || null,
        publicDeveloperId: user.public_developer_id || null,
        name: user.name,
        email: user.email,
      },
      role,
      tenantId: user.tenant_id || null,
      loginMethod: "password",
      usageEventType: role === "developer" ? "developer.login_password" : "admin.login_password",
      req,
    });
  } catch (error) {
    return next(error);
  }
}

async function tenantLogin(req, res, next) {
  try {
    const { email, password, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { tenantId, appId, role, roleCode: normalizedRoleCode } = context;

    const tenantUser = await findTenantUserByCredentials({
      tenantId,
      appId,
      roleCode: normalizedRoleCode,
      email: normalizedEmail,
    });

    if (!tenantUser) {
      return res.status(401).json({ error: "Invalid credentials." });
    }

    if (tenantUser.account_status !== "active") {
      await recordAuditLog({
        tenantId: tenantUser.tenant_id || null,
        appId: tenantUser.app_id || null,
        actorRole: "tenant_user",
        actorId: tenantUser.tenant_user_id,
        eventType: "auth.login_blocked",
        meta: {
          email: normalizedEmail,
          roleCode: normalizedRoleCode,
          reason: "inactive_account",
          accountStatus: tenantUser.account_status,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json({ error: getAccountStatusMessage(tenantUser.account_status) });
    }

    if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
      await recordAuditLog({
        tenantId: tenantUser.tenant_id || null,
        appId: tenantUser.app_id || null,
        actorRole: "tenant_user",
        actorId: tenantUser.tenant_user_id,
        eventType: "auth.login_blocked",
        meta: {
          email: normalizedEmail,
          roleCode: normalizedRoleCode,
          reason: "email_not_verified",
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json({ error: "Please verify your email before signing in." });
    }

    if (tenantUser.role_status !== "active") {
      return res.status(403).json({ error: "This role is not active." });
    }

    if (tenantUser.app_status && tenantUser.app_status !== "active") {
      return res.status(403).json({ error: "This application has been disabled." });
    }

    if (tenantUser.app_setup_status && tenantUser.app_setup_status !== "active") {
      return res.status(403).json({ error: "This application is not active yet." });
    }

    if (tenantUser.app_service_status === "stopped") {
      return res.status(402).json({ error: "This application is temporarily suspended for billing." });
    }

    if (isLockActive(tenantUser)) {
      await recordAuditLog({
        tenantId: tenantUser.tenant_id || null,
        appId: tenantUser.app_id || null,
        actorRole: "tenant_user",
        actorId: tenantUser.tenant_user_id,
        eventType: "auth.login_blocked",
        meta: { email: normalizedEmail, roleCode: normalizedRoleCode, reason: "locked_out", lockedUntil: tenantUser.locked_until },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(423).json({ error: getLoginAttemptMessage(tenantUser) });
    }

    if (!hasUsablePasswordHash(tenantUser.password_hash)) {
      await recordAuditLog({
        tenantId: tenantUser.tenant_id || null,
        appId: tenantUser.app_id || null,
        actorRole: "tenant_user",
        actorId: tenantUser.tenant_user_id,
        eventType: "auth.login_blocked",
        meta: {
          email: normalizedEmail,
          roleCode: normalizedRoleCode,
          reason: "password_not_set",
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(403).json(buildPasswordSetupRequiredBody());
    }

    const isValidPassword = await verifyPassword(password, tenantUser.password_hash);
    if (!isValidPassword) {
      const failedState = await incrementFailedLoginAttempt("tenant_user", tenantUser.tenant_user_id, {
        limit: FAILED_LOGIN_LIMIT,
        lockoutMinutes: LOCKOUT_MINUTES,
      });

      const lockedAfterAttempt = Boolean(failedState?.locked_until && new Date(failedState.locked_until).getTime() > Date.now());

      await recordAuditLog({
        tenantId: tenantUser.tenant_id || null,
        appId: tenantUser.app_id || null,
        actorRole: "tenant_user",
        actorId: tenantUser.tenant_user_id,
        eventType: lockedAfterAttempt ? "auth.login_locked_out" : "auth.login_failed",
        meta: {
          email: normalizedEmail,
          roleCode: normalizedRoleCode,
          failedLoginAttempts: failedState?.failed_login_attempts || null,
          lockedUntil: failedState?.locked_until || null,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(lockedAfterAttempt ? 423 : 401).json({
        error: lockedAfterAttempt ? "Too many failed attempts. This account is temporarily locked." : "Invalid credentials.",
      });
    }

    await resetFailedLoginAttempts("tenant_user", tenantUser.tenant_user_id);

    if (await maybeStartTotpMfaChallenge({
      req,
      res,
      tenantUser,
      role,
      loginMethod: "password",
      platform,
      usageEventType: "tenant_user.login_password",
    })) {
      return null;
    }

    await recordAuditLog({
      tenantId: tenantUser.tenant_id || null,
      appId: tenantUser.app_id || null,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "auth.login_succeeded",
      meta: { email: normalizedEmail, roleCode: normalizedRoleCode, loginMethod: "password" },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: {
        id: tenantUser.tenant_user_id,
        publicUserId: tenantUser.public_user_id,
        name: tenantUser.name,
        email: tenantUser.email,
      },
      role: "tenant_user",
      tenantId: tenantUser.tenant_id,
      appId: tenantUser.app_id,
      tenantRoleId: tenantUser.tenant_role_id,
      tenantRoleCode: tenantUser.role_code,
      platform,
      loginMethod: "password",
      usageEventType: "tenant_user.login_password",
      req,
    });
  } catch (error) {
    return next(error);
  }
}

function readSocialRedirectUri(source = {}) {
  return normalizeRedirectUriCandidate(source.redirectUri || source.redirect_uri || "");
}

function readSocialPlatform(source = {}) {
  const normalized = String(source.platform || "").trim().toLowerCase();
  return ["web", "mobile"].includes(normalized) ? normalized : "web";
}

function buildSocialErrorBody(reasonCode, message) {
  return {
    error: message,
    reason_code: reasonCode,
  };
}

function validateSocialTenantUserLoginState(tenantUser) {
  if (!tenantUser) {
    return { status: 401, body: buildSocialErrorBody("social_user_not_found", "Unable to resolve social account.") };
  }

  if (tenantUser.account_status !== "active") {
    return {
      status: tenantUser.account_status === "locked" ? 423 : 403,
      body: buildSocialErrorBody("inactive_account", getAccountStatusMessage(tenantUser.account_status)),
    };
  }

  if (isLockActive(tenantUser)) {
    return {
      status: 423,
      body: buildSocialErrorBody("locked_out", getLoginAttemptMessage(tenantUser)),
    };
  }

  if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
    return {
      status: 403,
      body: buildSocialErrorBody("email_not_verified", "Please verify your email before signing in."),
    };
  }

  if (tenantUser.role_status !== "active") {
    return { status: 403, body: buildSocialErrorBody("role_disabled", "This role is not active.") };
  }

  if (tenantUser.app_status && tenantUser.app_status !== "active") {
    return { status: 403, body: buildSocialErrorBody("app_disabled", "This application has been disabled.") };
  }

  if (tenantUser.app_setup_status && tenantUser.app_setup_status !== "active") {
    return { status: 403, body: buildSocialErrorBody("app_not_active", "This application is not active yet.") };
  }

  if (tenantUser.app_service_status === "stopped") {
    return {
      status: 402,
      body: buildSocialErrorBody("app_service_stopped", "This application is temporarily suspended for billing."),
    };
  }

  return null;
}

function readSocialAuthorizationCode(source = {}) {
  return String(source.code || source.authorizationCode || source.authorization_code || "").trim();
}

function readSocialNonce(source = {}) {
  return String(source.nonce || source.idTokenNonce || source.id_token_nonce || "").trim() || null;
}

function readSubmittedSocialCredentials(source = {}, provider) {
  const explicitContainer =
    source.credentials ||
    source.providerCredentials ||
    source.provider_credentials ||
    source.oauthCredentials ||
    source.oauth_credentials ||
    source.socialCredentials ||
    source.social_credentials ||
    null;
  const hasRootSecret =
    source.clientSecret ||
    source.client_secret ||
    source.appSecret ||
    source.app_secret ||
    source.teamId ||
    source.team_id ||
    source.keyId ||
    source.key_id ||
    source.privateKey ||
    source.private_key ||
    source.applePrivateKey ||
    source.apple_private_key;
  const container = explicitContainer || (hasRootSecret ? source : {});
  const providerSource = container?.[provider] && typeof container[provider] === "object" ? container[provider] : container;

  return {
    clientId: String(providerSource.clientId || providerSource.client_id || providerSource.appId || providerSource.app_id || "").trim(),
    clientSecret: String(
      providerSource.clientSecret ||
        providerSource.client_secret ||
        providerSource.appSecret ||
        providerSource.app_secret ||
        ""
    ).trim(),
    teamId: String(providerSource.teamId || providerSource.team_id || providerSource.appleTeamId || providerSource.apple_team_id || "").trim(),
    keyId: String(providerSource.keyId || providerSource.key_id || providerSource.appleKeyId || providerSource.apple_key_id || "").trim(),
    privateKey: String(
      providerSource.privateKey ||
        providerSource.private_key ||
        providerSource.applePrivateKey ||
        providerSource.apple_private_key ||
        ""
    ).trim(),
  };
}

function hasSubmittedSocialCredentials(credentials = {}) {
  return Object.values(credentials).some((value) => String(value || "").trim());
}

function normalizeSocialPrivateKey(value) {
  return String(value || "").trim().replace(/\r\n/g, "\n").replace(/\\n/g, "\n");
}

function socialCredentialsMatchStored(provider, credentials, providerConfig) {
  if (!hasSubmittedSocialCredentials(credentials)) {
    return true;
  }

  if (!providerConfig?.clientId || credentials.clientId !== providerConfig.clientId) {
    return false;
  }

  if (provider === "apple") {
    return (
      credentials.teamId === providerConfig.teamId &&
      credentials.keyId === providerConfig.keyId &&
      normalizeSocialPrivateKey(credentials.privateKey) === normalizeSocialPrivateKey(providerConfig.privateKey)
    );
  }

  return credentials.clientSecret === providerConfig.clientSecret;
}

function rejectSocialCredentialMismatch(res, provider) {
  return res.status(403).json(
    buildSocialErrorBody(
      "social_credentials_mismatch",
      `${socialProviderDisplayName(provider)} credentials must match the credentials saved in Nexera before a session can be created.`
    )
  );
}

async function completeSocialLogin(req, res, next) {
  try {
    const provider = normalizeProvider(req.params.provider);
    if (!provider) {
      return res.status(400).json(buildSocialErrorBody("unsupported_provider", "Unsupported social login provider."));
    }

    const code = readSocialAuthorizationCode(req.body);
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const redirectUri = readSocialRedirectUri(req.body);
    const platform = readSocialPlatform(req.body);

    if (!code) {
      return res.status(400).json(buildSocialErrorBody("authorization_code_required", "Social provider authorization code is required."));
    }

    if (!publicClientId) {
      return res.status(400).json(buildSocialErrorBody("client_id_required", "Valid client ID is required."));
    }

    if (!requestedRoleIdentifier) {
      return res.status(400).json(buildSocialErrorBody("role_required", "Valid role identifier is required."));
    }

    if (!redirectUri) {
      return res.status(400).json(buildSocialErrorBody("redirect_uri_required", "Valid provider callback URI is required."));
    }

    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const allowedRedirectUri = await isRedirectUriAllowed({
      appId: context.appId,
      redirectUri,
    });

    if (!allowedRedirectUri) {
      return res.status(400).json(buildSocialErrorBody("redirect_uri_not_allowed", "Provider callback URI is not allowlisted for this application."));
    }

    const providerConfig = await resolveSocialProviderConfig({
      provider,
      appId: context.appId,
    });

    if (!providerConfig) {
      return res.status(503).json(
        buildSocialErrorBody(
          "provider_not_configured",
          `${socialProviderDisplayName(provider)} social login is not configured in Nexera.`
        )
      );
    }

    const submittedCredentials = readSubmittedSocialCredentials(req.body, provider);
    if (!socialCredentialsMatchStored(provider, submittedCredentials, providerConfig)) {
      return rejectSocialCredentialMismatch(res, provider);
    }

    const socialIdentity = await exchangeSocialAuthorizationCode({
      provider,
      code,
      config: providerConfig,
      nonce: readSocialNonce(req.body),
      redirectUri,
    });

    const socialUserResult = await resolveTenantUserForSocialIdentity({
      tenantId: context.tenantId,
      appId: context.appId,
      role: context.role,
      provider,
      identity: socialIdentity,
      configSource: providerConfig.source,
    });

    if (socialUserResult.error) {
      return res.status(socialUserResult.error.status).json(socialUserResult.error.body);
    }

    const tenantUser = socialUserResult.tenantUser;
    const blocked = validateSocialTenantUserLoginState(tenantUser);
    if (blocked) {
      await recordAuditLog({
        tenantId: context.tenantId,
        appId: context.appId,
        actorRole: "tenant_user",
        actorId: tenantUser?.tenant_user_id || null,
        eventType: "auth.login_blocked",
        meta: {
          provider,
          reason: blocked.body.reason_code,
          email: tenantUser?.email || socialIdentity.email || null,
          roleCode: context.roleCode,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(blocked.status).json(blocked.body);
    }

    await resetFailedLoginAttempts("tenant_user", tenantUser.tenant_user_id);

    if (await maybeStartTotpMfaChallenge({
      req,
      res,
      tenantUser,
      role: context.role,
      loginMethod: provider,
      platform,
      usageEventType: `tenant_user.login_${provider}`,
      usageEventMeta: {
        provider,
        created: Boolean(socialUserResult.created),
        linked: Boolean(socialUserResult.linked),
      },
      extraMeta: {
        social: {
          provider,
          created: Boolean(socialUserResult.created),
          linked: Boolean(socialUserResult.linked),
        },
      },
    })) {
      return null;
    }

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.social_login_succeeded",
      meta: {
        provider,
        email: tenantUser.email,
        roleCode: context.roleCode,
        publicRoleId: context.publicRoleId,
        created: Boolean(socialUserResult.created),
        linked: Boolean(socialUserResult.linked),
        providerConfigSource: providerConfig.source,
        providerCallbackUri: redirectUri,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    const payload = await issueSessionAndRespond({
      res,
      user: {
        id: tenantUser.tenant_user_id,
        publicUserId: tenantUser.public_user_id,
        name: tenantUser.name,
        email: tenantUser.email,
      },
      role: "tenant_user",
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: tenantUser.tenant_role_id,
      tenantRoleCode: tenantUser.role_code,
      platform,
      loginMethod: provider,
      application: context.application,
      usageEventType: `tenant_user.login_${provider}`,
      usageEventMeta: {
        provider,
        created: Boolean(socialUserResult.created),
        linked: Boolean(socialUserResult.linked),
      },
      req,
      responseMode: "payload",
    });

    return res.status(200).json({
      ...payload,
      social: {
        provider,
        created: Boolean(socialUserResult.created),
        linked: Boolean(socialUserResult.linked),
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function completeSocialLink(req, res, next) {
  try {
    const provider = normalizeProvider(req.params.provider);
    if (!provider) {
      return res.status(400).json(buildSocialErrorBody("unsupported_provider", "Unsupported social login provider."));
    }

    if (req.auth.role !== "tenant_user") {
      return res.status(403).json(buildSocialErrorBody("unsupported_role", "Only tenant-user accounts can link social sign-in."));
    }

    const code = readSocialAuthorizationCode(req.body);
    const redirectUri = readSocialRedirectUri(req.body);

    if (!code) {
      return res.status(400).json(buildSocialErrorBody("authorization_code_required", "Social provider authorization code is required."));
    }

    if (!redirectUri) {
      return res.status(400).json(buildSocialErrorBody("redirect_uri_required", "Valid provider callback URI is required."));
    }

    const tenantUser = await findUserById("tenant_user", req.auth.userId);
    const blocked = validateSocialTenantUserLoginState(tenantUser);
    if (blocked) {
      return res.status(blocked.status).json(blocked.body);
    }

    const allowedRedirectUri = await isRedirectUriAllowed({
      appId: req.auth.appId,
      redirectUri,
    });

    if (!allowedRedirectUri) {
      return res.status(400).json(buildSocialErrorBody("redirect_uri_not_allowed", "Provider callback URI is not allowlisted for this application."));
    }

    const providerConfig = await resolveSocialProviderConfig({
      provider,
      appId: req.auth.appId,
    });

    if (!providerConfig) {
      return res.status(503).json(
        buildSocialErrorBody(
          "provider_not_configured",
          `${socialProviderDisplayName(provider)} social login is not configured in Nexera.`
        )
      );
    }

    const submittedCredentials = readSubmittedSocialCredentials(req.body, provider);
    if (!socialCredentialsMatchStored(provider, submittedCredentials, providerConfig)) {
      return rejectSocialCredentialMismatch(res, provider);
    }

    const socialIdentity = await exchangeSocialAuthorizationCode({
      provider,
      code,
      config: providerConfig,
      nonce: readSocialNonce(req.body),
      redirectUri,
    });

    const linkedResult = await linkSocialIdentityForTenantUser({
      tenantUser,
      provider,
      identity: socialIdentity,
      configSource: providerConfig.source,
    });

    if (linkedResult.error) {
      return res.status(linkedResult.error.status).json(linkedResult.error.body);
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId || null,
      appId: req.auth.appId || null,
      actorRole: "tenant_user",
      actorId: req.auth.userId,
      eventType: "tenant_user.social_link_completed",
      meta: {
        provider,
        sessionId: req.auth.sessionId || null,
        alreadyLinked: Boolean(linkedResult.alreadyLinked),
        providerConfigSource: providerConfig.source,
        providerCallbackUri: redirectUri,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: `${socialProviderDisplayName(provider)} sign-in linked successfully.`,
      provider,
      linked: true,
      alreadyLinked: Boolean(linkedResult.alreadyLinked),
    });
  } catch (error) {
    return next(error);
  }
}

async function getSocialLinkStatus(req, res, next) {
  try {
    const provider = normalizeProvider(req.params.provider);
    if (!provider) {
      return res.status(400).json(buildSocialErrorBody("unsupported_provider", "Unsupported social login provider."));
    }

    if (req.auth.role !== "tenant_user") {
      return res.status(403).json(buildSocialErrorBody("unsupported_role", "Only tenant-user accounts can manage social sign-in links."));
    }

    const linkedIdentity = await findSocialIdentityForTenantUser({
      userId: req.auth.userId,
      provider,
    });

    return res.json({
      provider,
      linked: Boolean(linkedIdentity),
      providerEmail: linkedIdentity?.provider_email || null,
      provider_email: linkedIdentity?.provider_email || null,
      linkedAt: linkedIdentity?.linked_at || null,
      linked_at: linkedIdentity?.linked_at || null,
      lastLoginAt: linkedIdentity?.last_login_at || null,
      last_login_at: linkedIdentity?.last_login_at || null,
    });
  } catch (error) {
    return next(error);
  }
}

async function unlinkSocialLink(req, res, next) {
  try {
    const provider = normalizeProvider(req.params.provider);
    if (!provider) {
      return res.status(400).json(buildSocialErrorBody("unsupported_provider", "Unsupported social login provider."));
    }

    if (req.auth.role !== "tenant_user") {
      return res.status(403).json(buildSocialErrorBody("unsupported_role", "Only tenant-user accounts can unlink social sign-in."));
    }

    const tenantUser = await findUserById("tenant_user", req.auth.userId);
    if (!tenantUser) {
      return res.status(404).json({ error: "Account not found." });
    }

    if (!hasUsablePasswordHash(tenantUser.password_hash)) {
      return res.status(409).json({
        error: `Set a password before unlinking ${socialProviderDisplayName(provider)} sign-in.`,
        reason_code: "password_required_for_unlink",
      });
    }

    const linkedIdentity = await findSocialIdentityForTenantUser({
      userId: req.auth.userId,
      provider,
    });

    if (!linkedIdentity) {
      return res.status(404).json(buildSocialErrorBody("social_not_linked", "This social account is not linked."));
    }

    const unlinkResult = await unlinkSocialIdentityForTenantUser({
      userId: req.auth.userId,
      provider,
    });

    if (!unlinkResult.removed) {
      return res.status(404).json(buildSocialErrorBody("social_not_linked", "This social account is not linked."));
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId || null,
      appId: req.auth.appId || null,
      actorRole: "tenant_user",
      actorId: req.auth.userId,
      eventType: "tenant_user.social_link_removed",
      meta: {
        provider,
        sessionId: req.auth.sessionId || null,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: `${socialProviderDisplayName(provider)} sign-in unlinked successfully.`,
      provider,
      linked: false,
    });
  } catch (error) {
    return next(error);
  }
}

async function tenantSignup(req, res, next) {
  try {
    const { email, password, confirmPassword, name, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();

    if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(String(password || ""))) {
      return res.status(400).json({ error: "Password must be 8-128 chars and include upper, lower, and number." });
    }

    if (!confirmPassword || confirmPassword !== password) {
      return res.status(400).json({ error: "Passwords do not match." });
    }

    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { application, role, tenantId, appId } = context;
    const testDataMarker = getRequestTestDataMarker(req, { tenantId, appId });

    const existingUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (existingUser) {
      return res.status(409).json({ error: "An account already exists with this email." });
    }

    if (!role.require_signup_otp) {
      const createdUser = await createTenantUser({
        tenantId,
        appId,
        roleCode: role.role_code,
        email: normalizedEmail,
        password,
        name: typeof name === "string" ? name.trim() : null,
        emailVerified: true,
        createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
        testDataExpiresAt: testDataMarker.testDataExpiresAt,
      });

      await recordAuditLog({
        tenantId,
        appId,
        actorRole: "tenant_user",
        actorId: createdUser.tenantUserId,
        eventType: "tenant_user.signup_completed",
        meta: {
          email: normalizedEmail,
          roleCode: role.role_code,
          requiresSignupOtp: false,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
        testDataExpiresAt: testDataMarker.testDataExpiresAt,
      });

      return issueSessionAndRespond({
        res,
        user: {
          id: createdUser.tenantUserId,
          publicUserId: createdUser.publicUserId,
          name: createdUser.name,
          email: createdUser.email,
        },
        role: "tenant_user",
        tenantId,
        appId,
        tenantRoleId: createdUser.tenantRoleId,
        tenantRoleCode: createdUser.roleCode,
        platform,
        loginMethod: "password",
        usageEventType: "tenant_user.signup_completed",
        testDataMarker,
        req,
      });
    }

    const pendingSignup = await upsertPendingTenantUserSignup({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      name: typeof name === "string" ? name.trim() : null,
      email: normalizedEmail,
      password,
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    const verificationEmail = await sendVerificationEmail({
      appId,
      appName: application.name || "Nexera",
      developerName: typeof name === "string" && name.trim() ? name.trim() : normalizedEmail,
      toEmail: normalizedEmail,
      verificationCode: pendingSignup.code,
      includeVerificationLink: false,
    });

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: pendingSignup.pendingTenantUserSignupId,
      eventType: "tenant_user.signup_verification_requested",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        pendingTenantUserSignupId: pendingSignup.pendingTenantUserSignupId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    return res.status(201).json({
      message: "Verification code sent. Enter it inside the application to finish creating your account.",
      verificationRequired: true,
      emailSent: Boolean(verificationEmail.sent),
      user: {
        role: "tenant_user",
        publicRoleId: role.public_role_id,
        public_role_id: role.public_role_id,
        email: normalizedEmail,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyTenantSignup(req, res, next) {
  try {
    const { email, code, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { role, tenantId, appId } = context;
    const requestTestDataMarker = getRequestTestDataMarker(req, { tenantId, appId });

    const existingUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (existingUser) {
      return res.status(409).json({ error: "An account already exists with this email." });
    }

    const pendingSignup = await consumePendingTenantUserSignupCode({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
      code: code.trim(),
    });

    if (!pendingSignup) {
      return res.status(400).json({ error: "Invalid or expired verification code." });
    }
    const testDataMarker = {
      createdViaTestCredentials: Boolean(
        pendingSignup.created_via_test_credentials || requestTestDataMarker.createdViaTestCredentials
      ),
      testDataExpiresAt:
        pendingSignup.test_data_expires_at ||
        requestTestDataMarker.testDataExpiresAt ||
        null,
    };

    const finalUser = await createTenantUser({
      tenantId,
      appId,
      roleCode: role.role_code,
      email: normalizedEmail,
      passwordHash: pendingSignup.password_hash,
      name: pendingSignup.name,
      emailVerified: true,
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: finalUser.tenantUserId,
      eventType: "tenant_user.signup_completed",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        pendingTenantUserSignupId: pendingSignup.pending_tenant_user_signup_id,
        requiresSignupOtp: true,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    return issueSessionAndRespond({
      res,
      user: {
        id: finalUser.tenantUserId,
        publicUserId: finalUser.publicUserId,
        name: finalUser.name,
        email: finalUser.email,
      },
      role: "tenant_user",
      tenantId,
      appId,
      tenantRoleId: finalUser.tenantRoleId,
      tenantRoleCode: finalUser.roleCode,
      platform,
      loginMethod: "password",
      usageEventType: "tenant_user.signup_verified",
      testDataMarker,
      req,
    });
  } catch (error) {
    return next(error);
  }
}

async function resendTenantSignupOtp(req, res, next) {
  try {
    const { email, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { application, role, tenantId, appId } = context;

    const pendingSignup = await resendPendingTenantUserSignupCode({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (!pendingSignup) {
      return res.status(404).json({ error: "Please start signup again." });
    }

    const verificationEmail = await sendVerificationEmail({
      appId,
      appName: application.name || "Nexera",
      developerName: pendingSignup.name || normalizedEmail,
      toEmail: normalizedEmail,
      verificationCode: pendingSignup.code,
      includeVerificationLink: false,
    });

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: pendingSignup.pending_tenant_user_signup_id,
      eventType: "tenant_user.signup_verification_resent",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        pendingTenantUserSignupId: pendingSignup.pending_tenant_user_signup_id,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Verification code sent.",
      verificationRequired: true,
      emailSent: Boolean(verificationEmail.sent),
      user: {
        role: "tenant_user",
        publicRoleId: role.public_role_id,
        public_role_id: role.public_role_id,
        email: normalizedEmail,
      },
      platform,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyEmail(req, res, next) {
  try {
    const { email, code } = req.body;
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const normalizedCode = String(code || "").trim();

    const pendingSignup = await findPendingDeveloperSignupByEmail(normalizedEmail);

    if (!pendingSignup || pendingSignup.status !== "pending") {
      return res.status(404).json({ error: "Please start signup again." });
    }

    if (pendingSignup.expires_at && new Date(pendingSignup.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: "The verification code has expired. Please resend a new code." });
    }

    const verifiedToken = await consumeVerificationToken({
      role: "developer",
      userId: pendingSignup.pending_signup_id,
      code: normalizedCode,
    });

    if (!verifiedToken) {
      return res.status(400).json({ error: "Invalid or expired verification code." });
    }

    const developer = await createDeveloperAccountFromPendingSignup(pendingSignup);

    await markPendingDeveloperSignupVerified(pendingSignup.pending_signup_id);

    await recordAuditLog({
      tenantId: developer.tenantId || null,
      appId: null,
      actorRole: "developer",
      actorId: developer.id,
      eventType: "developer.email_verified",
      meta: { email: normalizedEmail, pendingSignupId: pendingSignup.pending_signup_id },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: developer,
      role: "developer",
      tenantId: developer.tenantId,
      appId: null,
      loginMethod: "password",
      usageEventType: "developer.signup_verified",
      req,
    });
  } catch (error) {
    return next(error);
  }
}

async function resendEmailVerification(req, res, next) {
  try {
    const { email } = req.body;
    const normalizedEmail = String(email || "").trim().toLowerCase();

    const pendingSignup = await findPendingDeveloperSignupByEmail(normalizedEmail);

    if (!pendingSignup || pendingSignup.status !== "pending") {
      return res.status(404).json({ error: "Please start signup again." });
    }

    const verificationToken = await createVerificationToken({
      tenantId: null,
      appId: null,
      role: "developer",
      userId: pendingSignup.pending_signup_id,
      email: normalizedEmail,
    });

    const emailDelivery = await sendVerificationEmail({
      appId: null,
      appName: "Nexera",
      developerName: pendingSignup.name,
      toEmail: normalizedEmail,
      verificationCode: verificationToken.code,
    });

    await recordAuditLog({
      tenantId: null,
      actorRole: "developer",
      actorId: pendingSignup.pending_signup_id,
      eventType: "developer.email_verification_resent",
      meta: { email: normalizedEmail, pendingSignupId: pendingSignup.pending_signup_id },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Verification code sent.",
      verificationRequired: true,
      emailSent: Boolean(emailDelivery.sent),
      verificationUrl: emailDelivery.verificationUrl,
    });
  } catch (error) {
    return next(error);
  }
}

async function requestLoginOtp(req, res, next) {
  try {
    const { role, email } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const account = await findUserByEmail(role, normalizedEmail);

    if (!account) {
      return res.json({
        message: "If an account exists, a login code has been sent.",
        otpSent: false,
      });
    }

    if (account.account_status && account.account_status !== "active") {
      return res.status(403).json({
        error: "This account is not active.",
      });
    }

    const app = role === "developer" ? await getPrimaryApplicationForTenant(account.tenant_id) : null;
    if (role === "developer" && app && app.status !== "active") {
      return res.status(403).json({
        error: "This application has been disabled.",
      });
    }

    const otp = await createLoginOtpToken({
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      role,
      userId: account[getRoleIdField(role)],
      email: normalizedEmail,
    });

    const otpEmail = await sendLoginOtpEmail({
      appId: app?.app_id || null,
      appName: app?.name || "Nexera",
      accountName: account.owner_name || account.name || "there",
      toEmail: normalizedEmail,
      otpCode: otp.code,
      loginPath: role === "admin" ? `/admin/login?mode=otp&email=${encodeURIComponent(normalizedEmail)}` : `/login?mode=otp&email=${encodeURIComponent(normalizedEmail)}`,
    });

    await recordAuditLog({
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      actorRole: role,
      actorId: account[getRoleIdField(role)],
      eventType: "auth.login_otp_requested",
      meta: { email: normalizedEmail, role, tokenFamily: otp.tokenFamily },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "If an account exists, a login code has been sent.",
      otpSent: Boolean(otpEmail.sent),
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyLoginOtp(req, res, next) {
  try {
    const { role, email, code } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const account = await findUserByEmail(role, normalizedEmail);

    if (!account) {
      return res.status(401).json({ error: "Invalid email or login code." });
    }

    if (account.account_status && account.account_status !== "active") {
      return res.status(403).json({ error: getAccountStatusMessage(account.account_status) });
    }

    const app = role === "developer" ? await getPrimaryApplicationForTenant(account.tenant_id) : null;
    if (role === "developer" && app && app.status !== "active") {
      return res.status(403).json({ error: "This application has been disabled." });
    }

    const otpToken = await consumeLoginOtpToken({
      role,
      userId: account[getRoleIdField(role)],
      email: normalizedEmail,
      code: code.trim(),
    });

    if (!otpToken) {
      return res.status(401).json({ error: "Invalid email or login code." });
    }

    await resetFailedLoginAttempts(role, account[getRoleIdField(role)]);

    await recordAuditLog({
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      actorRole: role,
      actorId: account[getRoleIdField(role)],
      eventType: "auth.login_otp_succeeded",
      meta: { email: normalizedEmail },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: {
        id: account[getRoleIdField(role)],
        name: account.owner_name || account.name,
        email: account.email,
      },
      role,
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      loginMethod: "otp",
      usageEventType: role === "developer" ? "developer.login_otp" : "admin.login_otp",
      req,
    });
  } catch (error) {
    return next(error);
  }
}

async function requestTenantLoginOtp(req, res, next) {
  try {
    const { email, returnTo } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const safeReturnTo = typeof returnTo === "string" && returnTo.startsWith("/") ? returnTo : null;
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { application, role, tenantId, appId, clientId, publicRoleId: normalizedPublicRoleId } = context;

    const tenantUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (!tenantUser) {
      return res.json({
        message: "If an account exists, a login code has been sent.",
        otpSent: false,
      });
    }

    const otp = await createLoginOtpToken({
      tenantId,
      appId,
      role: "tenant_user",
      userId: tenantUser.tenant_user_id,
      email: normalizedEmail,
    });

    const otpEmail = await sendLoginOtpEmail({
      appId,
      appName: application.name || "Nexera",
      accountName: tenantUser.name || normalizedEmail,
      toEmail: normalizedEmail,
      otpCode: otp.code,
      loginPath: appendQueryParam(
        buildHostedPublicPath("/tenant/login", {
          mode: "otp",
          clientId,
          publicRoleId: normalizedPublicRoleId,
          email: normalizedEmail,
        }),
        "returnTo",
        safeReturnTo
      ),
    });

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.login_otp_requested",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        publicRoleId: normalizedPublicRoleId,
        tokenFamily: otp.tokenFamily,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "If an account exists, a login code has been sent.",
      otpSent: Boolean(otpEmail.sent),
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyTenantLoginOtp(req, res, next) {
  try {
    const { email, code, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { role, tenantId, appId, publicRoleId: normalizedPublicRoleId } = context;

    const tenantUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (!tenantUser) {
      return res.status(401).json({ error: "Invalid email or login code." });
    }

    if (tenantUser.account_status !== "active") {
      return res.status(403).json({ error: getAccountStatusMessage(tenantUser.account_status) });
    }

    if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
      return res.status(403).json({ error: "Please verify your email before signing in." });
    }

    const otpToken = await consumeLoginOtpToken({
      role: "tenant_user",
      userId: tenantUser.tenant_user_id,
      email: normalizedEmail,
      code: code.trim(),
    });

    if (!otpToken) {
      return res.status(401).json({ error: "Invalid email or login code." });
    }

    await resetFailedLoginAttempts("tenant_user", tenantUser.tenant_user_id);

    if (await maybeStartTotpMfaChallenge({
      req,
      res,
      tenantUser: {
        ...tenantUser,
        role_code: role.role_code,
        public_role_id: normalizedPublicRoleId,
      },
      role,
      loginMethod: "otp",
      platform,
      usageEventType: "tenant_user.login_otp",
    })) {
      return null;
    }

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.login_otp_succeeded",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        publicRoleId: normalizedPublicRoleId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: {
        id: tenantUser.tenant_user_id,
        publicUserId: tenantUser.public_user_id,
        name: tenantUser.name,
        email: tenantUser.email,
      },
      role: "tenant_user",
      tenantId,
      appId,
      tenantRoleId: tenantUser.tenant_role_id,
      tenantRoleCode: tenantUser.role_code,
      platform,
      loginMethod: "otp",
      usageEventType: "tenant_user.login_otp",
      req,
    });
  } catch (error) {
    return next(error);
  }
}

function buildTenantPasskeyUser(tenantUser) {
  return {
    id: tenantUser.tenant_user_id,
    publicUserId: tenantUser.public_user_id,
    name: tenantUser.name,
    email: tenantUser.email,
  };
}

async function getAuthenticatedTenantPasskeyContext(req, res) {
  if (req.auth?.role !== "tenant_user") {
    res.status(403).json({ error: "Passkeys are only available for tenant users." });
    return null;
  }

  const tenantUser = await findUserById("tenant_user", req.auth.userId);
  if (!tenantUser) {
    res.status(404).json({ error: "User not found." });
    return null;
  }

  const application = req.auth.appId ? await getApplicationById(req.auth.appId) : null;
  if (!application) {
    res.status(404).json({ error: "Application not found." });
    return null;
  }

  return {
    application,
    tenantUser,
    tenantId: req.auth.tenantId,
    appId: req.auth.appId,
    tenantRoleId: req.auth.tenantRoleId,
    tenantRoleCode: req.auth.roleCode || tenantUser.role_code || null,
  };
}

async function requestPasskeyRegistrationOptions(req, res, next) {
  try {
    const context = await getAuthenticatedTenantPasskeyContext(req, res);
    if (!context) return null;

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: context.tenantId, appId: context.appId }),
      context.tenantUser
    );
    const result = await createPasskeyRegistrationOptions({
      req,
      application: context.application,
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      tenantRoleCode: context.tenantRoleCode,
      user: buildTenantPasskeyUser(context.tenantUser),
      platform: req.body.platform || "web",
      testDataMarker,
    });

    return res.json({
      options: result.options,
      publicKey: result.options,
      rpId: result.rpId,
      origin: result.origin,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyPasskeyRegistrationForCurrentUser(req, res, next) {
  try {
    const context = await getAuthenticatedTenantPasskeyContext(req, res);
    if (!context) return null;

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: context.tenantId, appId: context.appId }),
      context.tenantUser
    );
    const passkey = await verifyPasskeyRegistration({
      req,
      application: context.application,
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      tenantRoleCode: context.tenantRoleCode,
      user: buildTenantPasskeyUser(context.tenantUser),
      response: req.body.response,
      name: req.body.name,
      testDataMarker,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.passkey_registered",
      meta: {
        publicPasskeyId: passkey.publicPasskeyId,
        rpId: passkey.rpId,
        origin: passkey.origin,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    return res.status(201).json({ passkey });
  } catch (error) {
    return next(error);
  }
}

async function listCurrentUserPasskeys(req, res, next) {
  try {
    const context = await getAuthenticatedTenantPasskeyContext(req, res);
    if (!context) return null;

    const passkeys = await listPasskeysForUser({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      userRole: "tenant_user",
      userId: context.tenantUser.tenant_user_id,
    });

    return res.json({ passkeys });
  } catch (error) {
    return next(error);
  }
}

async function renameCurrentUserPasskey(req, res, next) {
  try {
    const context = await getAuthenticatedTenantPasskeyContext(req, res);
    if (!context) return null;

    const passkey = await renamePasskey({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      userId: context.tenantUser.tenant_user_id,
      publicPasskeyId: req.params.publicPasskeyId,
      name: req.body.name,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.passkey_renamed",
      meta: {
        publicPasskeyId: passkey.publicPasskeyId,
        name: passkey.name,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ passkey });
  } catch (error) {
    return next(error);
  }
}

async function deleteCurrentUserPasskey(req, res, next) {
  try {
    const context = await getAuthenticatedTenantPasskeyContext(req, res);
    if (!context) return null;

    const passkey = await revokePasskey({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      userId: context.tenantUser.tenant_user_id,
      publicPasskeyId: req.params.publicPasskeyId,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.passkey_revoked",
      meta: {
        publicPasskeyId: passkey.publicPasskeyId,
        rpId: passkey.rpId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({ passkey });
  } catch (error) {
    return next(error);
  }
}

function handleTotpControllerError(error, res, next) {
  if (error?.statusCode) {
    return res.status(error.statusCode).json({
      error: error.message,
      reason_code: error.code || "TOTP_ERROR",
    });
  }

  return next(error);
}

async function getAuthenticatedTenantTotpContext(req, res) {
  if (req.auth?.role !== "tenant_user") {
    res.status(403).json({ error: "Authenticator app 2FA is only available for tenant users." });
    return null;
  }

  const tenantUser = await findUserById("tenant_user", req.auth.userId);
  if (!tenantUser) {
    res.status(404).json({ error: "User not found." });
    return null;
  }

  const application = req.auth.appId ? await getApplicationById(req.auth.appId) : null;
  if (!application) {
    res.status(404).json({ error: "Application not found." });
    return null;
  }

  const role = req.auth.tenantRoleId ? await getTenantRoleById(req.auth.tenantRoleId) : null;
  if (!role) {
    res.status(404).json({ error: "Role not found." });
    return null;
  }

  return {
    application,
    role,
    tenantUser,
    tenantId: req.auth.tenantId,
    appId: req.auth.appId,
    tenantRoleId: req.auth.tenantRoleId,
    tenantRoleCode: req.auth.roleCode || tenantUser.role_code || null,
    policy: normalizeTotpMfaPolicy(role.totp_mfa_policy || "optional"),
  };
}

async function getCurrentUserTotpStatus(req, res, next) {
  try {
    const context = await getAuthenticatedTenantTotpContext(req, res);
    if (!context) return null;

    if (context.policy === "off") {
      return res.status(403).json({ error: "Authenticator app 2FA is disabled for this role." });
    }

    const status = await getTotpStatus({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      userId: context.tenantUser.tenant_user_id,
      policy: context.policy,
    });

    return res.json({
      ...status,
      dashboardLoginSupported: false,
      dashboard_login_supported: false,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function requestCurrentUserTotpEnrollmentOptions(req, res, next) {
  try {
    const context = await getAuthenticatedTenantTotpContext(req, res);
    if (!context) return null;

    if (context.policy === "off") {
      return res.status(403).json({
        error: "Authenticator app 2FA is disabled for this role.",
        reason_code: "TOTP_POLICY_OFF",
      });
    }

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: context.tenantId, appId: context.appId }),
      context.tenantUser
    );
    const result = await createTotpEnrollmentOptions({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      user: buildTenantAuthUser(context.tenantUser),
      issuer: req.body.issuer || buildTotpIssuer(context.application),
      accountLabel: req.body.accountLabel || req.body.account_label || buildTotpAccountLabel(context.tenantUser),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.totp_enrollment_started",
      meta: {
        publicTotpFactorId: result.publicTotpFactorId,
        policy: context.policy,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(201).json({
      factor: result.factor,
      secret: result.secret,
      otpauthUri: result.otpauthUri,
      otpauth_uri: result.otpauthUri,
      publicTotpFactorId: result.publicTotpFactorId,
      public_totp_factor_id: result.publicTotpFactorId,
      expiresAt: result.expiresAt,
      expires_at: result.expiresAt,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function verifyCurrentUserTotpEnrollment(req, res, next) {
  try {
    const context = await getAuthenticatedTenantTotpContext(req, res);
    if (!context) return null;

    if (context.policy === "off") {
      return res.status(403).json({
        error: "Authenticator app 2FA is disabled for this role.",
        reason_code: "TOTP_POLICY_OFF",
      });
    }

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: context.tenantId, appId: context.appId }),
      context.tenantUser
    );
    const result = await verifyTotpEnrollment({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      user: buildTenantAuthUser(context.tenantUser),
      publicTotpFactorId: readPublicTotpFactorId(req.body),
      code: req.body.code,
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.totp_enrolled",
      meta: {
        publicTotpFactorId: result.factor.publicTotpFactorId,
        recoveryCodeCount: result.recoveryCodes.length,
        policy: context.policy,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(201).json({
      message: "Authenticator app 2FA enabled.",
      factor: result.factor,
      recoveryCodes: result.recoveryCodes,
      recovery_codes: result.recoveryCodes,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function rotateCurrentUserTotpRecoveryCodes(req, res, next) {
  try {
    const context = await getAuthenticatedTenantTotpContext(req, res);
    if (!context) return null;

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: context.tenantId, appId: context.appId }),
      context.tenantUser
    );
    const result = await rotateRecoveryCodes({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      user: buildTenantAuthUser(context.tenantUser),
      code: req.body.code,
      recoveryCode: readRecoveryCode(req.body),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await recordAuditLog({
      tenantId: context.tenantId,
      appId: context.appId,
      actorRole: "tenant_user",
      actorId: context.tenantUser.tenant_user_id,
      eventType: "tenant_user.totp_recovery_codes_rotated",
      meta: {
        publicTotpFactorId: result.factor.publicTotpFactorId,
        recoveryCodeCount: result.recoveryCodes.length,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Recovery codes rotated.",
      factor: result.factor,
      recoveryCodes: result.recoveryCodes,
      recovery_codes: result.recoveryCodes,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function deleteCurrentUserTotpFactor(req, res, next) {
  try {
    const context = await getAuthenticatedTenantTotpContext(req, res);
    if (!context) return null;

    const result = await disableTotp({
      tenantId: context.tenantId,
      appId: context.appId,
      tenantRoleId: context.tenantRoleId,
      user: buildTenantAuthUser(context.tenantUser),
      code: req.body.code,
      recoveryCode: readRecoveryCode(req.body),
    });

    if (result.disabled) {
      await recordAuditLog({
        tenantId: context.tenantId,
        appId: context.appId,
        actorRole: "tenant_user",
        actorId: context.tenantUser.tenant_user_id,
        eventType: "tenant_user.totp_disabled",
        meta: { policy: context.policy },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
    }

    return res.json({
      message: result.disabled ? "Authenticator app 2FA disabled." : "No active authenticator app 2FA factor was enrolled.",
      disabled: result.disabled,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function verifyTotpMfaLogin(req, res, next) {
  try {
    const result = await verifyTotpLoginChallenge({
      token: readMfaChallengeToken(req.body),
      code: req.body.code,
      recoveryCode: readRecoveryCode(req.body),
    });
    const tenantUser = await findTenantUserById(result.userId);
    const blocked = validateTenantMfaUserState(tenantUser);
    if (blocked) {
      return res.status(blocked.status).json(blocked.body);
    }

    await recordAuditLog({
      tenantId: result.tenantId,
      appId: result.appId,
      actorRole: "tenant_user",
      actorId: result.userId,
      eventType: "tenant_user.totp_mfa_verified",
      meta: {
        loginMethod: result.loginMethod,
        mfaMethod: result.mfaMethod,
        roleCode: tenantUser.role_code || result.meta.tenantRoleCode || null,
        publicRoleId: tenantUser.public_role_id || result.meta.publicRoleId || null,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    const payload = await completeMfaSession({
      req,
      res,
      tenantUser,
      tenantId: result.tenantId,
      appId: result.appId,
      tenantRoleId: result.tenantRoleId,
      loginMethod: result.loginMethod,
      platform: result.platform,
      mfaMethod: result.mfaMethod,
      mfaVerifiedAt: result.verifiedAt,
      meta: result.meta,
      responseMode: "payload",
    });

    return res.status(200).json({
      ...payload,
      ...(result.meta.social ? { social: result.meta.social } : {}),
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function requestTotpMfaEnrollmentOptions(req, res, next) {
  try {
    const challenge = await getEnrollmentChallenge(readMfaChallengeToken(req.body));
    const tenantUser = await findTenantUserById(challenge.user_id);
    const blocked = validateTenantMfaUserState(tenantUser);
    if (blocked) {
      return res.status(blocked.status).json(blocked.body);
    }

    const application = await getApplicationById(challenge.app_id);
    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: challenge.tenant_id, appId: challenge.app_id }),
      tenantUser
    );
    const result = await createTotpEnrollmentOptions({
      tenantId: challenge.tenant_id,
      appId: challenge.app_id,
      tenantRoleId: challenge.tenant_role_id,
      user: buildTenantAuthUser(tenantUser),
      issuer: req.body.issuer || buildTotpIssuer(application),
      accountLabel: req.body.accountLabel || req.body.account_label || buildTotpAccountLabel(tenantUser),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await recordAuditLog({
      tenantId: challenge.tenant_id,
      appId: challenge.app_id,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.totp_login_enrollment_started",
      meta: {
        publicTotpFactorId: result.publicTotpFactorId,
        loginMethod: challenge.login_method,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.status(201).json({
      factor: result.factor,
      secret: result.secret,
      otpauthUri: result.otpauthUri,
      otpauth_uri: result.otpauthUri,
      publicTotpFactorId: result.publicTotpFactorId,
      public_totp_factor_id: result.publicTotpFactorId,
      expiresAt: result.expiresAt,
      expires_at: result.expiresAt,
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function verifyTotpMfaEnrollment(req, res, next) {
  try {
    const challenge = await getEnrollmentChallenge(readMfaChallengeToken(req.body));
    const tenantUser = await findTenantUserById(challenge.user_id);
    const blocked = validateTenantMfaUserState(tenantUser);
    if (blocked) {
      return res.status(blocked.status).json(blocked.body);
    }

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId: challenge.tenant_id, appId: challenge.app_id }),
      tenantUser
    );
    const enrollment = await verifyTotpEnrollment({
      tenantId: challenge.tenant_id,
      appId: challenge.app_id,
      tenantRoleId: challenge.tenant_role_id,
      user: buildTenantAuthUser(tenantUser),
      publicTotpFactorId: readPublicTotpFactorId(req.body),
      code: req.body.code,
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    await markEnrollmentChallengeUsed(challenge.totp_challenge_id);

    await recordAuditLog({
      tenantId: challenge.tenant_id,
      appId: challenge.app_id,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.totp_login_enrolled",
      meta: {
        publicTotpFactorId: enrollment.factor.publicTotpFactorId,
        recoveryCodeCount: enrollment.recoveryCodes.length,
        loginMethod: challenge.login_method,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    const payload = await completeMfaSession({
      req,
      res,
      tenantUser,
      tenantId: challenge.tenant_id,
      appId: challenge.app_id,
      tenantRoleId: challenge.tenant_role_id,
      loginMethod: challenge.login_method,
      platform: challenge.platform,
      mfaMethod: "totp",
      mfaVerifiedAt: new Date(),
      meta: parseJsonObject(challenge.meta_json),
      responseMode: "payload",
    });

    return res.status(200).json({
      ...payload,
      ...(parseJsonObject(challenge.meta_json).social ? { social: parseJsonObject(challenge.meta_json).social } : {}),
      totp: {
        factor: enrollment.factor,
        recoveryCodes: enrollment.recoveryCodes,
        recovery_codes: enrollment.recoveryCodes,
      },
    });
  } catch (error) {
    return handleTotpControllerError(error, res, next);
  }
}

async function requestTenantPasskeyLoginOptions(req, res, next) {
  try {
    const { email, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { application, role, tenantId, appId, publicRoleId: normalizedPublicRoleId } = context;
    const tenantUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (!tenantUser) {
      return res.status(404).json({ error: "No active passkey is registered for this account." });
    }

    if (tenantUser.account_status !== "active") {
      return res.status(403).json({ error: getAccountStatusMessage(tenantUser.account_status) });
    }

    if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
      return res.status(403).json({ error: "Please verify your email before signing in." });
    }

    if (tenantUser.role_status !== "active") {
      return res.status(403).json({ error: "This role is not active." });
    }

    if (isLockActive(tenantUser)) {
      return res.status(423).json({ error: getLoginAttemptMessage(tenantUser) });
    }

    const testDataMarker = capTestDataMarkerToUser(
      getRequestTestDataMarker(req, { tenantId, appId }),
      tenantUser
    );
    const result = await createPasskeyAuthenticationOptions({
      req,
      application,
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      tenantRoleCode: role.role_code,
      user: buildTenantPasskeyUser(tenantUser),
      platform: platform || "web",
      testDataMarker,
    });

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.passkey_login_requested",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        publicRoleId: normalizedPublicRoleId,
        rpId: result.rpId,
        origin: result.origin,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
      testDataExpiresAt: testDataMarker.testDataExpiresAt,
    });

    return res.json({
      options: result.options,
      publicKey: result.options,
      rpId: result.rpId,
      origin: result.origin,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyTenantPasskeyLogin(req, res, next) {
  try {
    const { email, platform } = req.body;
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    const normalizedEmail = email.trim().toLowerCase();
    const context = await resolvePublicAuthContext({
      clientId: publicClientId,
      roleIdentifier: requestedRoleIdentifier,
    });

    if (context.status) {
      return res.status(context.status).json(context.body);
    }

    const { role, tenantId, appId, publicRoleId: normalizedPublicRoleId } = context;
    const tenantUser = await findTenantUserByEmailRole({
      tenantId,
      appId,
      tenantRoleId: role.tenant_role_id,
      email: normalizedEmail,
    });

    if (!tenantUser) {
      return res.status(401).json({ error: "Passkey verification failed." });
    }

    if (tenantUser.account_status !== "active") {
      return res.status(403).json({ error: getAccountStatusMessage(tenantUser.account_status) });
    }

    if (!isVerifiedEmailFlag(tenantUser.email_verified)) {
      return res.status(403).json({ error: "Please verify your email before signing in." });
    }

    if (tenantUser.role_status !== "active") {
      return res.status(403).json({ error: "This role is not active." });
    }

    if (isLockActive(tenantUser)) {
      return res.status(423).json({ error: getLoginAttemptMessage(tenantUser) });
    }

    let passkey = null;
    try {
      passkey = await verifyPasskeyAuthentication({
        req,
        appId,
        tenantId,
        tenantRoleId: role.tenant_role_id,
        user: buildTenantPasskeyUser(tenantUser),
        response: req.body.response,
      });
    } catch (error) {
      if (error?.statusCode === 401) {
        const failedState = await incrementFailedLoginAttempt("tenant_user", tenantUser.tenant_user_id, {
          limit: FAILED_LOGIN_LIMIT,
          lockoutMinutes: LOCKOUT_MINUTES,
        });
        const lockedAfterAttempt = Boolean(failedState?.locked_until && new Date(failedState.locked_until).getTime() > Date.now());

        await recordAuditLog({
          tenantId,
          appId,
          actorRole: "tenant_user",
          actorId: tenantUser.tenant_user_id,
          eventType: lockedAfterAttempt ? "tenant_user.passkey_login_locked_out" : "tenant_user.passkey_login_failed",
          meta: {
            email: normalizedEmail,
            roleCode: role.role_code,
            publicRoleId: normalizedPublicRoleId,
            failedLoginAttempts: failedState?.failed_login_attempts || null,
            lockedUntil: failedState?.locked_until || null,
          },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        return res.status(lockedAfterAttempt ? 423 : 401).json({
          error: lockedAfterAttempt ? "Too many failed attempts. This account is temporarily locked." : "Passkey verification failed.",
        });
      }

      throw error;
    }

    await resetFailedLoginAttempts("tenant_user", tenantUser.tenant_user_id);

    if (await maybeStartTotpMfaChallenge({
      req,
      res,
      tenantUser,
      role,
      loginMethod: "passkey",
      platform,
      usageEventType: "tenant_user.login_passkey",
      usageEventMeta: {
        publicPasskeyId: passkey.publicPasskeyId,
        rpId: passkey.rpId,
      },
      extraMeta: {
        passkey: {
          publicPasskeyId: passkey.publicPasskeyId,
          rpId: passkey.rpId,
        },
      },
    })) {
      return null;
    }

    await recordAuditLog({
      tenantId,
      appId,
      actorRole: "tenant_user",
      actorId: tenantUser.tenant_user_id,
      eventType: "tenant_user.passkey_login_succeeded",
      meta: {
        email: normalizedEmail,
        roleCode: role.role_code,
        publicRoleId: normalizedPublicRoleId,
        publicPasskeyId: passkey.publicPasskeyId,
        rpId: passkey.rpId,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return issueSessionAndRespond({
      res,
      user: buildTenantPasskeyUser(tenantUser),
      role: "tenant_user",
      tenantId,
      appId,
      tenantRoleId: tenantUser.tenant_role_id,
      tenantRoleCode: tenantUser.role_code,
      platform,
      loginMethod: "passkey",
      usageEventType: "tenant_user.login_passkey",
      usageEventMeta: {
        publicPasskeyId: passkey.publicPasskeyId,
        rpId: passkey.rpId,
      },
      req,
    });
  } catch (error) {
    return next(error);
  }
}

async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const publicClientId = readPublicClientId(req.body);
    const requestedRoleIdentifier = readPublicRoleIdentifier(req.body);
    let role = null;
    let account = null;
    let app = null;

    if (publicClientId && requestedRoleIdentifier) {
      const context = await resolvePublicAuthContext({
        clientId: publicClientId,
        roleIdentifier: requestedRoleIdentifier,
      });

      if (context.status) {
        return res.json({
          message: "If an account exists, a password reset link has been sent.",
        });
      }

      role = "tenant_user";
      app = context.application;
      account = await findTenantUserByEmailRole({
        tenantId: context.tenantId,
        appId: context.appId,
        tenantRoleId: context.role.tenant_role_id,
        email: normalizedEmail,
      });
    } else {
      const existingAccount = await findExistingAccountByEmail(normalizedEmail);

      if (!existingAccount) {
        return res.json({
          message: "If an account exists, a password reset link has been sent.",
        });
      }

      role = existingAccount.account_role;
      account = await findUserByEmail(role, normalizedEmail);
      app = role === "developer" ? await getPrimaryApplicationForTenant(account?.tenant_id) : null;
    }

    if (!account || !role) {
      return res.json({
        message: "If an account exists, a password reset link has been sent.",
      });
    }

    const resetToken = await createPasswordResetToken({
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      role,
      userId: account[getRoleIdField(role)],
    });

    const resetEmail = await sendPasswordResetEmail({
      appId: app?.app_id || null,
      appName: app?.name || "Nexera",
      accountName: account.owner_name || account.name || "there",
      toEmail: normalizedEmail,
      resetToken: resetToken.resetToken,
    });

    await recordAuditLog({
      tenantId: account.tenant_id || null,
      appId: app?.app_id || null,
      actorRole: role,
      actorId: account[getRoleIdField(role)],
      eventType: "auth.password_reset_requested",
      meta: {
        email: normalizedEmail,
        resetTokenFamily: resetToken.tokenFamily,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "If an account exists, a password reset link has been sent.",
      resetEmailSent: Boolean(resetEmail.sent),
    });
  } catch (error) {
    return next(error);
  }
}

async function resetPassword(req, res, next) {
  try {
    const { token, password } = req.body;
    const resetToken = await consumePasswordResetToken(token.trim());

    if (!resetToken) {
      return res.status(400).json({ error: "Invalid or expired reset token." });
    }

    const account = await findUserById(resetToken.user_role, resetToken.user_id);

    if (!account) {
      return res.status(404).json({ error: "The account linked to this reset token could not be found." });
    }

    const roleIdField = getRoleIdField(resetToken.user_role);
    const accountId = account[roleIdField];

    const bcrypt = require("bcryptjs");
    const passwordHash = await bcrypt.hash(password, 12);

    await updatePasswordForUser(resetToken.user_role, accountId, passwordHash);

    const shouldRevokeSessions =
      String(process.env.AUTH_REVOKE_SESSIONS_ON_PASSWORD_RESET || "true").toLowerCase() !== "false";

    if (shouldRevokeSessions) {
      await revokeAllForUser({
        role: resetToken.user_role,
        userId: accountId,
        reasonCode: "session_revoked",
        reasonDetail: "password_reset_completed",
      });
    }

    await recordAuditLog({
      tenantId: resetToken.tenant_id || account.tenant_id || null,
      appId: resetToken.app_id || null,
      actorRole: resetToken.user_role,
      actorId: accountId,
      eventType: "auth.password_reset_completed",
      meta: {
        tokenFamily: resetToken.token_family,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Password reset successful. You can now log in with your new password.",
    });
  } catch (error) {
    return next(error);
  }
}

async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body;
    const profile = await findUserById(req.auth.role, req.auth.userId);

    if (!profile) {
      return res.status(404).json({ error: "Account not found." });
    }

    if (!hasUsablePasswordHash(profile.password_hash)) {
      return res.status(409).json({
        error: "This account does not have a password yet. Use the set-password route first.",
        reason_code: "password_not_set",
      });
    }

    const validPassword = await verifyPassword(currentPassword, profile.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: "Current password is incorrect." });
    }

    const nextPasswordHash = await bcrypt.hash(newPassword, 12);
    await updatePasswordForUser(req.auth.role, req.auth.userId, nextPasswordHash);

    if (req.auth.sessionId) {
      await revokeAllForUserExceptSession({
        role: req.auth.role,
        userId: req.auth.userId,
        sessionId: req.auth.sessionId,
        reasonCode: "session_revoked",
        reasonDetail: "password_changed",
      });
    }

    await recordAuditLog({
      tenantId: req.auth?.tenantId || null,
      appId: req.auth?.appId || null,
      actorRole: req.auth.role,
      actorId: req.auth.userId,
      eventType: "auth.password_changed",
      meta: { sessionId: req.auth.sessionId || null },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Password updated successfully.",
    });
  } catch (error) {
    return next(error);
  }
}

async function setPassword(req, res, next) {
  try {
    const { newPassword } = req.body;
    const profile = await findUserById(req.auth.role, req.auth.userId);

    if (!profile) {
      return res.status(404).json({ error: "Account not found." });
    }

    if (hasUsablePasswordHash(profile.password_hash)) {
      return res.status(409).json({
        error: "A password already exists for this account. Use change password instead.",
        reason_code: "password_already_set",
      });
    }

    const nextPasswordHash = await bcrypt.hash(newPassword, 12);
    await updatePasswordForUser(req.auth.role, req.auth.userId, nextPasswordHash);

    if (req.auth.sessionId) {
      await revokeAllForUserExceptSession({
        role: req.auth.role,
        userId: req.auth.userId,
        sessionId: req.auth.sessionId,
        reasonCode: "session_revoked",
        reasonDetail: "password_set",
      });
    }

    await recordAuditLog({
      tenantId: req.auth?.tenantId || null,
      appId: req.auth?.appId || null,
      actorRole: req.auth.role,
      actorId: req.auth.userId,
      eventType: "auth.password_set",
      meta: { sessionId: req.auth.sessionId || null },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Password set successfully. You can now sign in with social sign-in or email and password.",
    });
  } catch (error) {
    return next(error);
  }
}

async function requestChangeEmailForRole(req, res, next, role) {
  try {
    const { currentPassword, newEmail } = req.body;
    const normalizedNewEmail = newEmail.trim().toLowerCase();
    const user = await findUserById(role, req.auth.userId);

    if (!user) {
      return res.status(404).json({ error: "Account not found." });
    }

    if (normalizedNewEmail === String(user.email || "").trim().toLowerCase()) {
      return res.json({
        message: "No email changes were provided.",
      });
    }

    const passwordCheck = await validateCurrentPasswordForSensitiveAction(user, currentPassword);
    if (!passwordCheck.ok) {
      return res.status(passwordCheck.status).json(passwordCheck.body);
    }

    if (role === "tenant_user" && req.auth.tenantRoleId) {
      const tenantRole = await getTenantRoleById(Number(req.auth.tenantRoleId));
      if (tenantRole?.require_signup_otp) {
        return res.status(400).json({
          error: "This role must use the OTP email change flow.",
        });
      }
    }

    let tenantId = req.auth.tenantId || null;
    let appId = req.auth.appId || null;
    let app = null;
    let verificationPath = "/login?step=confirm-email";
    let actorId = user.id || req.auth.userId;
    let actorDisplayName = user.owner_name || user.name || "there";
    let eventNamespace = "tenant_user";

    if (role === "developer") {
      const existingAccount = await findExistingAccountByEmail(normalizedNewEmail);
      if (existingAccount && Number(existingAccount.account_id) !== Number(user.tenant_id)) {
        return res.status(409).json({ error: "An account with this email already exists." });
      }

      app = await getPrimaryApplicationForTenant(user.tenant_id);
      tenantId = user.tenant_id || null;
      appId = app?.app_id || null;
      verificationPath = "/developer/profile?step=confirm-email";
      actorId = user.tenant_id;
      actorDisplayName = user.owner_name || user.name || "there";
      eventNamespace = "developer";
    } else {
      if (req.auth.tenantId && req.auth.appId && req.auth.tenantRoleId) {
        const existingUser = await findTenantUserByEmailRole({
          tenantId: Number(req.auth.tenantId),
          appId: Number(req.auth.appId),
          tenantRoleId: Number(req.auth.tenantRoleId),
          email: normalizedNewEmail,
        });

        if (existingUser && Number(existingUser.tenant_user_id) !== Number(user.tenant_user_id)) {
          return res.status(409).json({ error: "A user with this email already exists for this role." });
        }
      }

      app = await getApplicationById(Number(req.auth.appId));
      tenantId = req.auth.tenantId || null;
      appId = req.auth.appId || null;
      verificationPath = "/login?step=confirm-email";
      actorId = user.tenant_user_id;
      actorDisplayName = user.name || "there";
      eventNamespace = "tenant_user";
    }

    const pendingChange = await createPendingEmailChange({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      role,
      userId: actorId,
      currentEmail: user.email,
      newEmail: normalizedNewEmail,
    });

    const baseUrl =
      (await resolveApplicationBaseUrl({
        tenantId: tenantId ? Number(tenantId) : null,
        appId: appId ? Number(appId) : null,
      })) ||
      process.env.APP_URL ||
      process.env.FRONTEND_URL ||
      process.env.PUBLIC_APP_URL ||
      "http://localhost:5173";

    const verificationUrl = `${baseUrl}${verificationPath}${verificationPath.includes("?") ? "&" : "?"}email=${encodeURIComponent(normalizedNewEmail)}`;
    const emailDelivery = await sendEmailChangeVerificationEmail({
      appId: appId ? Number(appId) : null,
      appName: app?.name || "Nexera",
      developerName: actorDisplayName,
      toEmail: normalizedNewEmail,
      verificationCode: pendingChange.code,
      verificationUrl,
    });

    await recordAuditLog({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      actorRole: role,
      actorId,
      eventType: `${eventNamespace}.email_change_requested`,
      meta: { currentEmail: user.email, newEmail: normalizedNewEmail },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Email change verification sent.",
      emailChangeRequired: true,
      emailSent: Boolean(emailDelivery.sent),
      verificationUrl,
    });
  } catch (error) {
    return next(error);
  }
}

async function requestChangeEmailOtpForRole(req, res, next, role) {
  try {
    const { currentPassword, newEmail } = req.body;
    const normalizedNewEmail = newEmail.trim().toLowerCase();
    const user = await findUserById(role, req.auth.userId);

    if (!user) {
      return res.status(404).json({ error: "Account not found." });
    }

    if (normalizedNewEmail === String(user.email || "").trim().toLowerCase()) {
      return res.json({
        message: "No email changes were provided.",
      });
    }

    const passwordCheck = await validateCurrentPasswordForSensitiveAction(user, currentPassword);
    if (!passwordCheck.ok) {
      return res.status(passwordCheck.status).json(passwordCheck.body);
    }

    if (role === "tenant_user" && req.auth.tenantRoleId) {
      const tenantRole = await getTenantRoleById(Number(req.auth.tenantRoleId));
      if (!tenantRole?.require_signup_otp) {
        return res.status(400).json({
          error: "This role should use the standard email change flow.",
        });
      }
    }

    let tenantId = req.auth.tenantId || null;
    let appId = req.auth.appId || null;
    let app = null;
    let verificationPath = "/login?step=confirm-email";
    let actorId = user.id || req.auth.userId;
    let actorDisplayName = user.owner_name || user.name || "there";
    let eventNamespace = "tenant_user";

    if (role === "developer") {
      const existingAccount = await findExistingAccountByEmail(normalizedNewEmail);
      if (existingAccount && Number(existingAccount.account_id) !== Number(user.tenant_id)) {
        return res.status(409).json({ error: "An account with this email already exists." });
      }

      app = await getPrimaryApplicationForTenant(user.tenant_id);
      tenantId = user.tenant_id || null;
      appId = app?.app_id || null;
      verificationPath = "/developer/profile?step=confirm-email";
      actorId = user.tenant_id;
      actorDisplayName = user.owner_name || user.name || "there";
      eventNamespace = "developer";
    } else {
      if (req.auth.tenantId && req.auth.appId && req.auth.tenantRoleId) {
        const existingUser = await findTenantUserByEmailRole({
          tenantId: Number(req.auth.tenantId),
          appId: Number(req.auth.appId),
          tenantRoleId: Number(req.auth.tenantRoleId),
          email: normalizedNewEmail,
        });

        if (existingUser && Number(existingUser.tenant_user_id) !== Number(user.tenant_user_id)) {
          return res.status(409).json({ error: "A user with this email already exists for this role." });
        }
      }

      app = await getApplicationById(Number(req.auth.appId));
      tenantId = req.auth.tenantId || null;
      appId = req.auth.appId || null;
      verificationPath = "/login?step=confirm-email";
      actorId = user.tenant_user_id;
      actorDisplayName = user.name || "there";
      eventNamespace = "tenant_user";
    }

    const pendingChange = await createPendingEmailChange({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      role,
      userId: actorId,
      currentEmail: user.email,
      newEmail: normalizedNewEmail,
    });

    const baseUrl =
      (await resolveApplicationBaseUrl({
        tenantId: tenantId ? Number(tenantId) : null,
        appId: appId ? Number(appId) : null,
      })) ||
      process.env.APP_URL ||
      process.env.FRONTEND_URL ||
      process.env.PUBLIC_APP_URL ||
      "http://localhost:5173";

    const verificationUrl = `${baseUrl}${verificationPath}${verificationPath.includes("?") ? "&" : "?"}email=${encodeURIComponent(normalizedNewEmail)}`;
    const emailDelivery = await sendEmailChangeVerificationEmail({
      appId: appId ? Number(appId) : null,
      appName: app?.name || "Nexera",
      developerName: actorDisplayName,
      toEmail: normalizedNewEmail,
      verificationCode: pendingChange.code,
      verificationUrl,
    });

    await sendEmailChangeNoticeEmail({
      appId: appId ? Number(appId) : null,
      appName: app?.name || "Nexera",
      developerName: actorDisplayName,
      toEmail: user.email,
      newEmail: normalizedNewEmail,
    });

    await recordAuditLog({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      actorRole: role,
      actorId,
      eventType: `${eventNamespace}.email_change_otp_requested`,
      meta: { currentEmail: user.email, newEmail: normalizedNewEmail },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Email change OTP sent to the new email address.",
      emailChangeRequired: true,
      emailSent: Boolean(emailDelivery.sent),
      verificationUrl,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyChangeEmailForRole(req, res, next, role) {
  try {
    const { email, code } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const user = await findUserById(role, req.auth.userId);

    if (!user) {
      return res.status(404).json({ error: "Account not found." });
    }

    const verifiedChange = await consumePendingEmailChange({
      role,
      userId: role === "developer" ? user.tenant_id : user.tenant_user_id,
      email: normalizedEmail,
      code: code.trim(),
    });

    if (!verifiedChange) {
      return res.status(400).json({ error: "Invalid or expired verification code." });
    }

    await updateEmailForUser(role, role === "developer" ? user.tenant_id : user.tenant_user_id, verifiedChange.current_email, verifiedChange.new_email);

    const updatedUser = await findUserById(role, req.auth.userId);
    const app =
      role === "developer"
        ? await getPrimaryApplicationForTenant(updatedUser.tenant_id)
        : await getApplicationById(Number(req.auth.appId));
    const tenantId = role === "developer" ? updatedUser.tenant_id || null : req.auth.tenantId || null;
    const appId = app?.app_id || req.auth.appId || null;
    const actorId = role === "developer" ? updatedUser.tenant_id : updatedUser.tenant_user_id;
    const eventNamespace = role === "developer" ? "developer" : "tenant_user";

    await recordAuditLog({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      actorRole: role,
      actorId,
      eventType: `${eventNamespace}.email_changed`,
      meta: {
        oldEmail: verifiedChange.current_email,
        newEmail: verifiedChange.new_email,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    if (role === "developer") {
      return res.json({
        message: "Email updated successfully.",
        profile: {
          publicUserId: updatedUser.public_developer_id || null,
          public_user_id: updatedUser.public_developer_id || null,
          publicDeveloperId: updatedUser.public_developer_id || null,
          public_developer_id: updatedUser.public_developer_id || null,
          name: updatedUser.owner_name || updatedUser.name,
          email: updatedUser.email,
          accountStatus: updatedUser.account_status,
        },
      });
    }

    return res.json({
      message: "Email updated successfully.",
      profile: {
        publicUserId: updatedUser.public_user_id || null,
        public_user_id: updatedUser.public_user_id || null,
        publicRoleId: updatedUser.public_role_id || null,
        public_role_id: updatedUser.public_role_id || null,
        name: updatedUser.name,
        email: updatedUser.email,
        accountStatus: updatedUser.account_status,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyChangeEmailOtpForRole(req, res, next, role) {
  try {
    const { email, code } = req.body;
    const normalizedEmail = email.trim().toLowerCase();
    const user = await findUserById(role, req.auth.userId);

    if (!user) {
      return res.status(404).json({ error: "Account not found." });
    }

    const verifiedChange = await consumePendingEmailChange({
      role,
      userId: role === "developer" ? user.tenant_id : user.tenant_user_id,
      email: normalizedEmail,
      code: code.trim(),
    });

    if (!verifiedChange) {
      return res.status(400).json({ error: "Invalid or expired verification code." });
    }

    await updateEmailForUser(role, role === "developer" ? user.tenant_id : user.tenant_user_id, verifiedChange.current_email, verifiedChange.new_email);

    const updatedUser = await findUserById(role, req.auth.userId);
    const app =
      role === "developer"
        ? await getPrimaryApplicationForTenant(updatedUser.tenant_id)
        : await getApplicationById(Number(req.auth.appId));
    const tenantId = role === "developer" ? updatedUser.tenant_id || null : req.auth.tenantId || null;
    const appId = app?.app_id || req.auth.appId || null;
    const actorId = role === "developer" ? updatedUser.tenant_id : updatedUser.tenant_user_id;
    const eventNamespace = role === "developer" ? "developer" : "tenant_user";

    await recordAuditLog({
      tenantId: tenantId ? Number(tenantId) : null,
      appId: appId ? Number(appId) : null,
      actorRole: role,
      actorId,
      eventType: `${eventNamespace}.email_changed`,
      meta: {
        oldEmail: verifiedChange.current_email,
        newEmail: verifiedChange.new_email,
      },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Email updated successfully.",
      updatedEmail: verifiedChange.new_email,
    });
  } catch (error) {
    return next(error);
  }
}

async function developerLogin(req, res, next) {
  return loginByRole(req, res, next, "developer");
}

async function adminLogin(req, res, next) {
  return loginByRole(req, res, next, "admin");
}

async function me(req, res, next) {
  try {
    const currentUser = await getCurrentUser({
      role: req.auth.role,
      userId: req.auth.userId,
    });

    if (!currentUser) {
      return res.status(404).json({ error: "User not found." });
    }

    return res.json({
      user: {
        role: req.auth.role,
        publicUserId: currentUser.public_user_id || currentUser.public_developer_id || null,
        public_user_id: currentUser.public_user_id || currentUser.public_developer_id || null,
        publicDeveloperId: currentUser.public_developer_id || null,
        public_developer_id: currentUser.public_developer_id || null,
        publicRoleId: currentUser.public_role_id || null,
        public_role_id: currentUser.public_role_id || null,
        name: currentUser.owner_name || currentUser.name,
        email: currentUser.email,
        accountStatus: currentUser.account_status,
        roleName: currentUser.role_name || null,
        ...(req.auth.billingRecoveryOnly && { billingRecoveryOnly: true }),
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function refresh(req, res, next) {
  try {
    const refreshToken = req.cookies?.["nexera-refresh-token"];

    if (!refreshToken) {
      return res.status(401).json({ error: "Refresh token missing." });
    }

    const stored = await getRefreshTokenRecord(refreshToken);

    if (!stored) {
      clearAuthCookies(res);
      return res.status(401).json({ error: "Invalid refresh token." });
    }

    if (stored.session_status !== "active") {
      clearAuthCookies(res);
      return res.status(401).json({ error: "Session is no longer active." });
    }

    if (stored.session_expires_at && new Date(stored.session_expires_at).getTime() <= Date.now()) {
      clearAuthCookies(res);
      return res.status(401).json({ error: "Session has expired." });
    }

    if (stored.app_status && stored.app_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This application has been disabled." });
    }

    if (stored.app_setup_status && stored.app_setup_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This application is not active yet." });
    }

    if (stored.app_service_status === "stopped") {
      clearAuthCookies(res);
      return res.status(402).json({ error: "This application is temporarily suspended for billing." });
    }

    if (stored.app_service_status && stored.app_service_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This application service is not active." });
    }

    if (stored.tenant_status && stored.tenant_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This tenant is disabled." });
    }

    if (stored.tenant_account_status === "suspended") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This tenant account has been suspended." });
    }

    if (stored.tenant_account_status && stored.tenant_account_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This tenant account is not active." });
    }

    const billingRecoveryOnly = canRecoverOverdueBilling(stored);
    if (!billingRecoveryOnly && stored.tenant_service_status === "stopped") {
      clearAuthCookies(res);
      return res.status(402).json({ error: "This tenant service is temporarily suspended." });
    }

    if (!billingRecoveryOnly && stored.tenant_service_status && stored.tenant_service_status !== "active") {
      clearAuthCookies(res);
      return res.status(403).json({ error: "This tenant service is not active." });
    }

    if (!billingRecoveryOnly && stored.billing_status && stored.billing_status !== "active") {
      clearAuthCookies(res);
      return res.status(402).json({
        error:
          stored.billing_service_stop_reason === "overdue_invoice"
            ? "This tenant service is suspended for an overdue invoice."
            : "This tenant billing profile is not active.",
      });
    }

    if (stored.user_role === "tenant_user") {
      if (stored.role_status && stored.role_status !== "active") {
        clearAuthCookies(res);
        return res.status(403).json({ error: "This role is not active." });
      }

      if (stored.user_status && stored.user_status !== "active") {
        clearAuthCookies(res);
        return res.status(403).json({ error: "This account is not active." });
      }
    }

    if (stored.status !== "active") {
      await markSessionCompromised(stored.session_id);
      await recordAuditLog({
        tenantId: stored.tenant_id || null,
        actorRole: stored.user_role,
        actorId: stored.user_id,
        eventType: "auth.refresh_token_reuse_detected",
        meta: { sessionId: stored.session_id, tokenStatus: stored.status },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      clearAuthCookies(res);
      return res.status(401).json({ error: "Invalid refresh token." });
    }

    await markRefreshTokenUsed(refreshToken);

    const application = stored.app_id ? await getApplicationById(Number(stored.app_id)) : null;

    const newAccessTokenResult = await buildAccessToken({
      userId: stored.user_id,
      role: stored.user_role,
      tenantId: stored.tenant_id || null,
      appId: stored.app_id || null,
      tenantRoleId: stored.tenant_role_id || null,
      tenantRoleCode: stored.role_code || null,
      sessionId: stored.session_id,
      publicSessionId: stored.public_session_id || null,
      publicRoleId: stored.public_role_id || null,
      application,
      publicUserId: stored.public_user_id || null,
    });

    const newRefreshToken = createRefreshToken();
    const refreshExpiresAt = resolveRefreshTokenExpiryDate({
      sessionExpiresAt: stored.session_expires_at,
      application,
    });
    const newIdTokenResult = application?.issue_id_tokens
      ? await buildIdToken({
          userId: stored.user_id,
          role: stored.user_role,
          tenantId: stored.tenant_id || null,
          appId: stored.app_id || null,
          tenantRoleId: stored.tenant_role_id || null,
          tenantRoleCode: stored.role_code || null,
          sessionId: stored.session_id,
          publicSessionId: stored.public_session_id || null,
          publicRoleId: stored.public_role_id || null,
          application,
          publicUserId: stored.public_user_id || null,
        })
      : null;

    await storeRefreshToken({
      sessionId: stored.session_id,
      rawToken: newRefreshToken,
      expiresAt: refreshExpiresAt,
    });

    await recordIssuedToken({
      jti: newAccessTokenResult.jti,
      tokenType: "access_token",
      tenantId: stored.tenant_id || null,
      appId: stored.app_id || null,
      tenantRoleId: stored.tenant_role_id || null,
      tenantUserId: stored.user_role === "tenant_user" ? stored.user_id : null,
      sessionId: stored.session_id,
      signingKeyId: newAccessTokenResult.signingKeyId,
      kid: newAccessTokenResult.kid,
      issuer: newAccessTokenResult.issuer,
      audience: newAccessTokenResult.audience,
      subject: newAccessTokenResult.subject,
      issuedAt: newAccessTokenResult.issuedAt,
      expiresAt: newAccessTokenResult.expiresAt,
    });

    if (newIdTokenResult) {
      await recordIssuedToken({
        jti: newIdTokenResult.jti,
        tokenType: "id_token",
        tenantId: stored.tenant_id || null,
        appId: stored.app_id || null,
        tenantRoleId: stored.tenant_role_id || null,
        tenantUserId: stored.user_role === "tenant_user" ? stored.user_id : null,
        sessionId: stored.session_id,
        signingKeyId: newIdTokenResult.signingKeyId,
        kid: newIdTokenResult.kid,
        issuer: newIdTokenResult.issuer,
        audience: newIdTokenResult.audience,
        subject: newIdTokenResult.subject,
        issuedAt: newIdTokenResult.issuedAt,
        expiresAt: newIdTokenResult.expiresAt,
      });
    }

    const accessMaxAge = Math.max(0, newAccessTokenResult.expiresAt.getTime() - Date.now());
    const refreshMaxAge = Math.max(0, refreshExpiresAt.getTime() - Date.now());
    setAuthCookies(res, newAccessTokenResult.token, newRefreshToken, {
      accessMaxAge,
      refreshMaxAge,
    });

    await recordAuditLog({
      tenantId: stored.tenant_id || null,
      appId: stored.app_id || null,
      actorRole: stored.user_role,
      actorId: stored.user_id,
      eventType: "auth.refresh_succeeded",
      meta: { sessionId: stored.session_id },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    try {
      const occurredAt = new Date();
      const createdViaTestCredentials = Boolean(Number(stored.created_via_test_credentials));
      const authUsageIdempotencyKey = buildAuthUsageIdempotencyKey({
        tenantId: stored.tenant_id || null,
        appId: stored.app_id || null,
        tenantRoleId: stored.tenant_role_id || null,
        tenantUserId: stored.user_id,
        occurredAt,
      });
      await recordUsageEvent({
        tenantId: stored.tenant_id || null,
        appId: stored.app_id || null,
        tenantRoleId: stored.tenant_role_id || null,
        tenantUserId: stored.user_role === "tenant_user" ? stored.user_id : null,
        eventType: "auth.refresh_continued",
        idempotencyKey: createdViaTestCredentials ? `${authUsageIdempotencyKey}:test` : authUsageIdempotencyKey,
        occurredAt,
        meta: { sessionId: stored.session_id },
        createdViaTestCredentials,
        testDataExpiresAt: stored.test_data_expires_at,
      });
    } catch (error) {
      console.error("Failed to record auth usage event:", error);
    }

    return res.json(
      serializeAuthSuccessPayload({
        message: "Session refreshed.",
        user: {
          id: stored.user_id,
          publicUserId: stored.public_user_id || null,
          publicRoleId: stored.public_role_id || null,
          name: stored.user_name,
          email: stored.user_email,
        },
        role: stored.user_role,
        tenantId: stored.tenant_id || null,
        appId: stored.app_id || null,
        tenantRoleId: stored.tenant_role_id || null,
        tenantRoleCode: stored.role_code || null,
        session: { sessionId: stored.session_id, publicSessionId: stored.public_session_id || null },
        sessionExpiresAt: stored.session_expires_at,
        application,
        accessTokenResult: newAccessTokenResult,
        idTokenResult: newIdTokenResult,
        refreshToken: newRefreshToken,
        refreshExpiresAt,
        req,
        platform: stored.platform || null,
      })
    );
  } catch (error) {
    clearAuthCookies(res);
    return res.status(401).json({ error: "Refresh failed." });
  }
}

async function logout(req, res, next) {
  try {
    const refreshToken = req.cookies?.["nexera-refresh-token"];

    if (req.auth?.sessionId) {
      await revokeSession(req.auth.sessionId, { reasonCode: "logout" });
      await revokeTokensForSession(req.auth.sessionId, { reasonCode: "logout" });
    }

    if (refreshToken) {
      await revokeRefreshToken(refreshToken, { reasonCode: "logout" });
    }

    await recordAuditLog({
      tenantId: req.auth?.tenantId || null,
      appId: req.auth?.appId || null,
      actorRole: req.auth?.role || null,
      actorId: req.auth?.userId || null,
      eventType: "auth.logout",
      meta: { sessionId: req.auth?.sessionId || null },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    clearAuthCookies(res);

    return res.json({ message: "Logged out successfully." });
  } catch (error) {
    return next(error);
  }
}

async function logoutAll(req, res, next) {
  try {
    await revokeAllForUser({
      role: req.auth.role,
      userId: req.auth.userId,
      reasonCode: "logout_all",
    });

    await recordAuditLog({
      tenantId: req.auth?.tenantId || null,
      appId: req.auth?.appId || null,
      actorRole: req.auth?.role || null,
      actorId: req.auth?.userId || null,
      eventType: "auth.logout_all",
      meta: { sessionId: req.auth?.sessionId || null },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    clearAuthCookies(res);

    return res.json({ message: "Logged out from all devices." });
  } catch (error) {
    return next(error);
  }
}

async function deleteTenantAccountForUser(req, res, next) {
  try {
    if (req.auth?.role === "developer") {
      const profile = await findUserById("developer", req.auth.userId);
      if (!profile) {
        return res.status(404).json({ error: "Account not found." });
      }

      const passwordCheck = await validateCurrentPasswordForSensitiveAction(profile, req.body.currentPassword);
      if (!passwordCheck.ok) {
        return res.status(passwordCheck.status).json(passwordCheck.body);
      }

      const deletedAccount = await deleteTenantAccount({
        tenantId: profile.tenant_id,
      });

      if (!deletedAccount) {
        return res.status(404).json({ error: "Account not found." });
      }

      clearAuthCookies(res);

      return res.json({
        message: "Tenant account deleted successfully.",
      });
    }

    if (req.auth?.role !== "tenant_user") {
      return res.status(403).json({ error: "Only signed-in users can delete this account." });
    }

    const profile = await findUserById("tenant_user", req.auth.userId);
    if (!profile) {
      return res.status(404).json({ error: "Account not found." });
    }

    const passwordCheck = await validateCurrentPasswordForSensitiveAction(profile, req.body.currentPassword);
    if (!passwordCheck.ok) {
      return res.status(passwordCheck.status).json(passwordCheck.body);
    }

    const deletedAccount = await deleteTenantUserAccount({
      tenantUserId: profile.tenant_user_id,
    });

    if (!deletedAccount) {
      return res.status(404).json({ error: "Account not found." });
    }

    clearAuthCookies(res);

    return res.json({
      message: "Account deleted successfully.",
    });
  } catch (error) {
    return next(error);
  }
}

async function requestDeleteTenantAccountOtp(req, res, next) {
  try {
    if (req.auth?.role === "developer") {
      const profile = await findUserById("developer", req.auth.userId);
      if (!profile) {
        return res.status(404).json({ error: "Account not found." });
      }

      const passwordCheck = await validateCurrentPasswordForSensitiveAction(profile, req.body.currentPassword);
      if (!passwordCheck.ok) {
        return res.status(passwordCheck.status).json(passwordCheck.body);
      }

      const app = await getPrimaryApplicationForTenant(profile.tenant_id);
      const otp = await createVerificationToken({
        tenantId: profile.tenant_id,
        appId: app?.app_id || null,
        role: "developer",
        userId: profile.tenant_id,
      });

      const verificationEmail = await sendAccountDeletionOtpEmail({
        appId: app?.app_id || null,
        appName: app?.name || "Nexera",
        developerName: profile.owner_name || profile.name || "there",
        toEmail: profile.email,
        verificationCode: otp.code,
        verificationUrl: appendQueryParam("/developer/profile?step=delete-account", "email", profile.email),
      });

      await recordAuditLog({
        tenantId: profile.tenant_id,
        appId: app?.app_id || null,
        actorRole: "developer",
        actorId: profile.tenant_id,
        eventType: "developer.account_deletion_otp_requested",
        meta: { tokenFamily: otp.tokenFamily },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Account deletion code sent.",
        emailSent: Boolean(verificationEmail.sent),
        verificationUrl: verificationEmail.verificationUrl,
      });
    }

    if (req.auth?.role !== "tenant_user") {
      return res.status(403).json({ error: "Only signed-in users can delete this account." });
    }

    const profile = await findUserById("tenant_user", req.auth.userId);
    if (!profile) {
      return res.status(404).json({ error: "Account not found." });
    }

    const passwordCheck = await validateCurrentPasswordForSensitiveAction(profile, req.body.currentPassword);
    if (!passwordCheck.ok) {
      return res.status(passwordCheck.status).json(passwordCheck.body);
    }

    const app = req.auth.appId ? await getApplicationById(Number(req.auth.appId)) : null;
    const otp = await createVerificationToken({
      tenantId: req.auth.tenantId || profile.tenant_id || null,
      appId: req.auth.appId || profile.app_id || null,
      role: "tenant_user",
      userId: profile.tenant_user_id,
    });

    const verificationEmail = await sendAccountDeletionOtpEmail({
      appId: req.auth.appId || profile.app_id || null,
      appName: app?.name || "Nexera",
      developerName: profile.name || "there",
      toEmail: profile.email,
      verificationCode: otp.code,
      verificationUrl: appendQueryParam("/login?step=delete-account", "email", profile.email),
    });

    await recordAuditLog({
      tenantId: req.auth.tenantId || profile.tenant_id || null,
      appId: req.auth.appId || profile.app_id || null,
      actorRole: "tenant_user",
      actorId: profile.tenant_user_id,
      eventType: "tenant_user.account_deletion_otp_requested",
      meta: { tokenFamily: otp.tokenFamily },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    return res.json({
      message: "Account deletion code sent.",
      emailSent: Boolean(verificationEmail.sent),
      verificationUrl: verificationEmail.verificationUrl,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyDeleteTenantAccountOtp(req, res, next) {
  try {
    if (req.auth?.role === "developer") {
      const profile = await findUserById("developer", req.auth.userId);
      if (!profile) {
        return res.status(404).json({ error: "Account not found." });
      }

      const verification = await consumeVerificationToken({
        role: "developer",
        userId: profile.tenant_id,
        code: req.body.code.trim(),
      });

      if (!verification) {
        return res.status(400).json({ error: "Invalid or expired verification code." });
      }

      const deletedAccount = await deleteTenantAccount({
        tenantId: profile.tenant_id,
      });

      if (!deletedAccount) {
        return res.status(404).json({ error: "Account not found." });
      }

      clearAuthCookies(res);

      return res.json({
        message: "Tenant account deleted successfully.",
      });
    }

    if (req.auth?.role !== "tenant_user") {
      return res.status(403).json({ error: "Only signed-in users can delete this account." });
    }

    const profile = await findUserById("tenant_user", req.auth.userId);
    if (!profile) {
      return res.status(404).json({ error: "Account not found." });
    }

    const verification = await consumeVerificationToken({
      role: "tenant_user",
      userId: profile.tenant_user_id,
      code: req.body.code.trim(),
    });

    if (!verification) {
      return res.status(400).json({ error: "Invalid or expired verification code." });
    }

    const deletedAccount = await deleteTenantUserAccount({
      tenantUserId: profile.tenant_user_id,
    });

    if (!deletedAccount) {
      return res.status(404).json({ error: "Account not found." });
    }

    clearAuthCookies(res);

    return res.json({
      message: "Account deleted successfully.",
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  adminLoginValidation,
  developerLoginValidation,
  tenantLoginValidation,
  tenantSignupValidation,
  tenantSignupVerificationValidation,
  tenantSignupResendValidation,
  signupValidation,
  verificationValidation,
  resendVerificationValidation,
  loginOtpRequestValidation,
  loginOtpVerifyValidation,
  tenantLoginOtpRequestValidation,
  tenantLoginOtpVerifyValidation,
  tenantPasskeyLoginOptionsValidation,
  tenantPasskeyLoginVerifyValidation,
  passkeyRegistrationOptionsValidation,
  passkeyRegistrationVerifyValidation,
  passkeyRenameValidation,
  passkeyDeleteValidation,
  totpEnrollmentOptionsValidation,
  totpEnrollmentVerifyValidation,
  totpRecoveryRotateValidation,
  totpDisableValidation,
  totpMfaLoginVerifyValidation,
  totpMfaEnrollmentOptionsValidation,
  totpMfaEnrollmentVerifyValidation,
  forgotPasswordValidation,
  resetPasswordValidation,
  changeEmailValidation,
  verifyChangeEmailValidation,
  setPasswordValidation,
  deleteTenantAccountValidation,
  deleteTenantAccountOtpRequestValidation,
  deleteTenantAccountOtpVerifyValidation,
  signup,
  developerLogin,
  tenantLogin,
  completeSocialLogin,
  getSocialLinkStatus,
  completeSocialLink,
  unlinkSocialLink,
  adminLogin,
  me,
  refresh,
  logout,
  logoutAll,
  tenantSignup,
  verifyTenantSignup,
  resendTenantSignupOtp,
  verifyEmail,
  resendEmailVerification,
  requestLoginOtp,
  verifyLoginOtp,
  requestTenantLoginOtp,
  verifyTenantLoginOtp,
  requestTenantPasskeyLoginOptions,
  verifyTenantPasskeyLogin,
  requestPasskeyRegistrationOptions,
  verifyPasskeyRegistrationForCurrentUser,
  listCurrentUserPasskeys,
  renameCurrentUserPasskey,
  deleteCurrentUserPasskey,
  getCurrentUserTotpStatus,
  requestCurrentUserTotpEnrollmentOptions,
  verifyCurrentUserTotpEnrollment,
  rotateCurrentUserTotpRecoveryCodes,
  deleteCurrentUserTotpFactor,
  verifyTotpMfaLogin,
  requestTotpMfaEnrollmentOptions,
  verifyTotpMfaEnrollment,
  forgotPassword,
  resetPassword,
  setPassword,
  requestChangeEmailForRole,
  requestChangeEmailOtpForRole,
  verifyChangeEmailForRole,
  verifyChangeEmailOtpForRole,
  changePasswordValidation,
  changePassword,
  deleteTenantAccountForUser,
  requestDeleteTenantAccountOtp,
  verifyDeleteTenantAccountOtp,
};
