const API_KEY_HEADER_EXAMPLE = `X-Nexera-API-Key-ID: {{api_key_id}}
X-Nexera-API-Key-Secret: {{api_key_secret}}`;

const COOKIE_EXAMPLE = `Cookie: nexera-access-token=...
Cookie: nexera-refresh-token=...
Cookie: nexera-csrf-token=...`;

const CSRF_HEADER_EXAMPLE = "X-CSRF-Token: {{csrf_token}}";
const BEARER_EXAMPLE = "Authorization: Bearer {{access_token}}";
const PUBLIC_USER_ID_EXAMPLE = "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const PUBLIC_CLIENT_ID_EXAMPLE = "nexera_client_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const PUBLIC_SESSION_ID_EXAMPLE = "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const PUBLIC_ROLE_ID_EXAMPLE = "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const PUBLIC_TOTP_FACTOR_ID_EXAMPLE = "nexera_totp_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6";
const SUBJECT_EXAMPLE = PUBLIC_USER_ID_EXAMPLE;

const GROUP_DEFAULTS = {
  public: {
    label: "Public auth",
    kicker: "Public v1 endpoint",
    audience: "End-user browser or hosted UI",
    auth: "Public payload, CSRF token, or session cookie",
    iconKey: "globe2",
    headers: "Content-Type: application/json",
    highlights: [
      "Public auth routes use opaque client, session, user, and role IDs; Nexera resolves the linked application scope server-side.",
      "Browser session routes use HttpOnly cookies after login or signup verification succeeds.",
      "Browser POST, PUT, PATCH, and DELETE requests must send the readable nexera-csrf-token cookie value in X-CSRF-Token.",
      "Do not store tenant-user passwords, OTP codes, or reset tokens in localStorage.",
      "Validation failures return structured backend errors that should be shown as form-level messages.",
    ],
    details: [
      "If the role is disabled, the application is disabled, billing has stopped service, or the account is not active, the backend should reject the request even when the payload shape is valid.",
      "For production domains, call these routes only from the registered application domain. Test credentials run in Nexera's single database; test-created users and their child auth rows are cleaned after 7 days.",
    ],
    faqs: [
      {
        question: "Do these routes need API key headers?",
        answer: "No. Role-based browser flows use public payloads and cookies. API key secrets are only for trusted server-side integration endpoints.",
      },
      {
        question: "When do I send X-CSRF-Token?",
        answer: "Call the CSRF token endpoint first, then send the returned token in X-CSRF-Token for browser cookie-based POST, PUT, PATCH, and DELETE requests.",
      },
      {
        question: "Why do public flows include clientId and publicRoleId?",
        answer: "They let Nexera resolve the correct application role without exposing internal database IDs.",
      },
      {
        question: "What does publicUserId look like?",
        answer: "publicUserId is an opaque stable value such as nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6. JWT and validation responses also use it as the subject.",
      },
      {
        question: "What does clientId look like?",
        answer: "clientId is an opaque public application identifier such as nexera_client_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6. It lets Nexera resolve the linked app without exposing internal IDs.",
      },
      {
        question: "What does publicSessionId look like?",
        answer: "publicSessionId is an opaque stable value such as nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6. Validation and status responses use it for session references.",
      },
      {
        question: "What does publicRoleId look like?",
        answer: "publicRoleId is an opaque stable value such as nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6. Public auth and validation routes use it for role references.",
      },
    ],
  },
  integration: {
    label: "Server validation",
    kicker: "Server-side integration endpoint",
    audience: "Application backend only",
    auth: "API Key ID and API Key Secret",
    iconKey: "shieldCheck",
    headers: `${API_KEY_HEADER_EXAMPLE}
Content-Type: application/json`,
    highlights: [
      "Call this route only from your backend. Never ship the API Key Secret to the browser.",
      "Nexera re-checks application, role, user, billing, service-stop, and revocation state before returning an allow decision.",
      "Production credentials are meant for registered production domains; test credentials can be used from any browser domain and create rows that expire with the test user after 7 days.",
      "Treat network failures, invalid credentials, inactive responses, and denied responses as fail-closed authorization outcomes.",
    ],
    details: [
      "Use short cache windows for active validation responses and do not cache inactive, denied, revoked, or service-stopped responses as allow decisions.",
      "If the response contains a reason or required scope, surface it in logs but avoid exposing raw secrets or internal state to end users.",
    ],
    faqs: [
      {
        question: "Can this be called from Postman?",
        answer: "Yes, with test API credentials. Production credentials should be reserved for registered production backends.",
      },
      {
        question: "What should my backend do when Nexera is unreachable?",
        answer: "Fail closed for protected work. For low-risk reads, use local RS256 verification with short token TTLs and central checks for sensitive actions.",
      },
    ],
  },
  oidc: {
    label: "OIDC and JWT",
    kicker: "OIDC and RS256 endpoint",
    audience: "Application backend or OIDC client",
    auth: "Bearer token, client credentials, or public metadata",
    iconKey: "keyRound",
    headers: "Accept: application/json",
    highlights: [
      "Local JWT verification means validating the RS256 signature, issuer, audience, expiry, token type, role, session, and jti claims.",
      "JWKS and discovery responses can be cached according to response headers, but refresh keys immediately when a JWT header contains an unknown kid.",
      "Decoding a JWT without signature and claim verification is not authorization.",
      "Google, Facebook/Meta, and Apple sign up and sign in require app-owned provider credentials, client-domain provider callbacks, and allowlisted callback URLs.",
    ],
    details: [
      "Use the global discovery document when one backend validates many clients, and use client-scoped discovery when a backend is pinned to one client.",
      "Keep access tokens short lived. Use central validation, introspection, or revocation checks when immediate disablement matters.",
    ],
    faqs: [
      {
        question: "Is HS256 used for these tokens?",
        answer: "No. Production access and ID token validation uses RS256 with public keys exposed through JWKS.",
      },
      {
        question: "Can I pin a single public key forever?",
        answer: "No. Cache JWKS, but support key rotation by refreshing when a token references an unknown kid.",
      },
    ],
  },
  operations: {
    label: "Operations",
    kicker: "Operational endpoint",
    audience: "Load balancer, monitor, or operator",
    auth: "Public health or protected metric context",
    iconKey: "serverCog",
    headers: "Accept: application/json",
    highlights: [
      "Health endpoints are documented separately so monitors can target the exact route they need.",
      "Readiness should be used for deploy gates because it checks runtime dependencies more deeply than simple liveness.",
      "Metrics and operations responses should never expose secrets.",
    ],
    details: [
      "Use health for liveness, ready for deploy readiness, and metrics for operational summaries.",
      "If readiness fails, block production promotion until the failing dependency is understood.",
    ],
    faqs: [
      {
        question: "Should deployment use health or ready?",
        answer: "Use ready for deployment gates. Health is useful for basic liveness only.",
      },
    ],
  },
};

function stringifyBody(body) {
  if (!body) {
    return "";
  }

  return `\n\n${JSON.stringify(body, null, 2)}`;
}

function isStateChangingMethod(method) {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(String(method || "").toUpperCase());
}

function headersForConfig(config, group) {
  const headers = config.headers || GROUP_DEFAULTS[group].headers;
  if (
    group === "public" &&
    isStateChangingMethod(config.method) &&
    config.csrfRequired !== false &&
    !headers.includes("X-CSRF-Token")
  ) {
    return `${headers}
${CSRF_HEADER_EXAMPLE}`;
  }
  return headers;
}

function buildRequestExample(config, group) {
  if (config.requestExample) {
    return config.requestExample;
  }

  const headers = headersForConfig(config, group);
  return `{{endpoint}}
${headers}${stringifyBody(config.bodyExample)}`;
}

function buildDoc(config) {
  const defaults = GROUP_DEFAULTS[config.group];

  return {
    ...config,
    iconKey: config.iconKey || defaults.iconKey,
    kicker: config.kicker || defaults.kicker,
    title: config.title || config.label,
    description:
      config.description ||
      `${config.purpose} This page documents only this endpoint so method, URL, auth requirements, request shape, response shape, FAQs, and edge cases stay easy to scan.`,
    endpoint: {
      method: config.method,
      path: config.path,
      note: config.note || config.purpose,
    },
    meta: [
      { label: "Audience", value: config.audience || defaults.audience },
      { label: "Auth", value: config.auth || defaults.auth },
      { label: "Mode", value: config.mode || defaults.label },
    ],
    highlights: [...defaults.highlights, ...(config.highlights || [])],
    details: [...defaults.details, ...(config.details || [])],
    requestExample: buildRequestExample(config, config.group),
    successResponse: config.successResponse || {
      success: true,
      data: {
        message: config.successMessage || "Request completed successfully.",
      },
    },
    failureResponse: config.failureResponse || {
      error: config.failureMessage || "Request failed validation or authorization.",
      code: config.failureCode || "REQUEST_FAILED",
    },
    faqs: [...defaults.faqs, ...(config.faqs || [])],
  };
}

const SYSTEM_ENDPOINTS = [
  {
    group: "operations",
    slug: "health",
    label: "Health check",
    iconKey: "activity",
    method: "GET",
    path: "/public/api/v1/health",
    purpose: "Check that the Nexera public auth API is alive.",
    auth: "Public",
    mode: "Platform",
    successResponse: {
      name: "Nexera",
      service: "authentication-platform",
      status: "ok",
      time: "2026-05-28T10:30:00.000Z",
    },
    details: [
      "Use this for basic uptime and liveness checks before calling auth, OAuth, or integration validation routes.",
      "This route does not require API key credentials and should not expose customer scope, billing, or secret material.",
    ],
  },
  {
    group: "operations",
    slug: "version",
    label: "Version",
    iconKey: "serverCog",
    method: "GET",
    path: "/public/api/v1/version",
    purpose: "Read the current Nexera API version and realtime socket mount path.",
    auth: "Public",
    mode: "Platform",
    successResponse: {
      name: "Nexera",
      version: "0.1.0",
      apiPrefix: "/public/api/v1",
      websocketPath: "/public/api/v1/realtime/socket",
    },
    details: [
      "Use this when implementation handoffs need to confirm the deployed API prefix and socket path.",
      "The version comes from the backend package metadata so deployment checks can detect stale bundles.",
    ],
  },
  {
    group: "operations",
    slug: "setup-guide",
    label: "Nexera setup guide",
    iconKey: "fileText",
    method: "GET",
    path: "/public/api/v1/docs/nexera-setup.md",
    purpose: "Download the implementation handoff guide for wiring Nexera Auth into a customer project.",
    auth: "Public",
    mode: "Platform",
    headers: "Accept: text/markdown",
    successResponse: "Downloads NexeraSetup.md.",
    failureResponse: {
      error: "Nexera setup guide not found.",
    },
    details: [
      "This is the same backend-served guide used by the developer setup workflow.",
      "Use it before implementation so app registration, API credentials, public auth routes, server validation, CSRF, social providers, and verification steps are planned in order.",
    ],
  },
];

const PUBLIC_ENDPOINTS = [
  {
    group: "public",
    slug: "csrf-token",
    label: "CSRF token",
    iconKey: "shieldCheck",
    method: "GET",
    path: "/public/api/v1/security/csrf",
    purpose: "Issue a browser-readable CSRF token cookie for cookie-based auth requests.",
    auth: "Public",
    csrfRequired: false,
    headers: "Accept: application/json",
    successResponse: {
      success: true,
      data: {
        csrfToken: "v1.1779790400.nonce.signature",
        cookieName: "nexera-csrf-token",
        headerName: "X-CSRF-Token",
        expiresInSeconds: 7200,
        requiredFor: "state_changing_cookie_requests",
      },
    },
    failureResponse: {
      message: "CSRF token could not be issued.",
      code: "CSRF_ISSUE_FAILED",
    },
    details: [
      "Call this once before browser signup, login, refresh, logout, password, email-change, social-link, or account-deletion mutations.",
      "Read the nexera-csrf-token cookie value and send the same value in X-CSRF-Token.",
      "Mobile requests using platform mobile and server requests using Authorization bearer tokens are not CSRF-protected browser cookie flows.",
    ],
  },
  {
    group: "public",
    slug: "signup",
    label: "Role signup",
    iconKey: "userRoundPlus",
    method: "POST",
    path: "/public/api/v1/users/signup",
    purpose: "Create a role-scoped account for a registered client.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      name: "Role User",
      email: "user@example.com",
      password: "Secret123!",
      confirmPassword: "Secret123!",
      platform: "web",
    },
    successResponse: {
      message: "Verification code sent. Enter it inside the application to finish creating your account.",
      verificationRequired: true,
      emailSent: true,
    },
    failureResponse: {
      message: "Signup could not be completed.",
      code: "VALIDATION_ERROR",
    },
    highlights: [
      "If the role requires signup OTP, Nexera stores a pending signup and sends only the verification code.",
      "The customer application must collect and submit the OTP through the signup verification endpoint.",
      "If the role does not require OTP, the account can be created immediately.",
      "password and confirmPassword are both required and must match.",
    ],
  },
  {
    group: "public",
    slug: "verify-email",
    label: "Signup verification",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/signup/verify",
    purpose: "Verify the signup OTP and finish creating the role-scoped account.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      code: "482910",
      platform: "web",
    },
    successResponse: {
      message: "Signup verified successfully.",
      user: {
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      },
    },
    failureResponse: {
      message: "Verification code is invalid or expired.",
      code: "VERIFICATION_FAILED",
    },
  },
  {
    group: "public",
    slug: "signup-resend-otp",
    label: "Resend signup OTP",
    method: "POST",
    path: "/public/api/v1/users/signup/resend-otp",
    purpose: "Send a fresh signup verification code for a pending role signup.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      platform: "web",
    },
    successResponse: {
      message: "Verification code resent.",
      emailSent: true,
    },
    failureResponse: {
      message: "Pending signup not found or expired.",
      code: "OTP_RESEND_FAILED",
    },
  },
  {
    group: "public",
    slug: "login",
    label: "Role login",
    iconKey: "logIn",
    method: "POST",
    path: "/public/api/v1/sessions/login",
    purpose: "Sign in a role-scoped user with email and password.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      password: "Secret123!",
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      user: {
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
        sessionExpiresAt: "2026-05-19T15:30:00.000Z",
      },
    },
    failureResponse: {
      message: "Invalid email or password.",
      code: "INVALID_CREDENTIALS",
    },
  },
  {
    group: "public",
    slug: "otp-login",
    label: "OTP login request",
    iconKey: "keyRound",
    method: "POST",
    path: "/public/api/v1/sessions/login/otp/request",
    purpose: "Request an email OTP for passwordless role login.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      platform: "web",
    },
    successResponse: {
      message: "Login code sent to email.",
      verificationRequired: true,
    },
    failureResponse: {
      message: "Unable to send login code.",
      code: "OTP_REQUEST_FAILED",
    },
  },
  {
    group: "public",
    slug: "otp-login-verify",
    label: "OTP login verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/login/otp/verify",
    purpose: "Verify the emailed login code and issue the role session.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      code: "482910",
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      user: {
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
        sessionExpiresAt: "2026-05-19T15:30:00.000Z",
      },
    },
    failureResponse: {
      message: "Login code is invalid or expired.",
      code: "OTP_VERIFY_FAILED",
    },
  },
  {
    group: "public",
    slug: "passkey-login-options",
    label: "Passkey login options",
    iconKey: "fingerprint",
    method: "POST",
    path: "/public/api/v1/sessions/passkeys/login/options",
    purpose: "Create a WebAuthn passkey login challenge for a tenant-application role user.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      platform: "web",
    },
    successResponse: {
      rpId: "example.com",
      options: {
        challenge: "base64url_challenge",
        userVerification: "required",
      },
    },
    failureResponse: {
      message: "No active passkey is registered for this account on this origin.",
      code: "PASSKEY_NOT_FOUND",
    },
    details: [
      "Use the returned options inside the tenant application with the browser WebAuthn API or native platform passkey APIs.",
      "The origin or RP ID must be configured on the Nexera application; Nexera dashboard login does not use passkeys.",
      "Nexera stores only public-key credential material, never biometric data.",
    ],
  },
  {
    group: "public",
    slug: "passkey-login-verify",
    label: "Passkey login verify",
    iconKey: "fingerprint",
    method: "POST",
    path: "/public/api/v1/sessions/passkeys/login/verify",
    purpose: "Verify a WebAuthn assertion from the tenant application and issue the role session.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
      response: {
        id: "credential_id",
        type: "public-key",
        response: "webauthn_assertion_response",
      },
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      user: {
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
        sessionExpiresAt: "2026-05-19T15:30:00.000Z",
      },
    },
    failureResponse: {
      message: "Passkey verification failed.",
      code: "PASSKEY_AUTHENTICATION_FAILED",
    },
  },
  {
    group: "public",
    slug: "totp-mfa-verify",
    label: "TOTP MFA verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/mfa/totp/verify",
    purpose: "Complete a tenant-application MFA challenge with a Google/Microsoft Authenticator compatible code or one recovery code.",
    bodyExample: {
      mfaChallengeToken: "mfa_example_challenge_token",
      code: "123456",
    },
    successResponse: {
      message: "Authentication successful.",
      mfa: {
        required: true,
        verified: true,
        method: "totp",
        policy: "required",
      },
    },
    failureResponse: {
      message: "Invalid authenticator or recovery code.",
      code: "TOTP_CODE_INVALID",
    },
    details: [
      "Use this after password, login OTP, social login, or passkey first factor returns mfaRequired.",
      "Recovery codes can be submitted as recoveryCode and are consumed once.",
      "Nexera dashboard/admin/developer login does not use TOTP 2FA.",
    ],
  },
  {
    group: "public",
    slug: "totp-mfa-enrollment-options",
    label: "TOTP MFA setup options",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/mfa/totp/enrollment/options",
    purpose: "Start required first-login authenticator-app setup before issuing a tenant-application session.",
    bodyExample: {
      mfaChallengeToken: "mfa_example_challenge_token",
      issuer: "Example App",
      accountLabel: "user@example.com",
    },
    successResponse: {
      publicTotpFactorId: PUBLIC_TOTP_FACTOR_ID_EXAMPLE,
      secret: "JBSWY3DPEHPK3PXP",
      otpauthUri: "otpauth://totp/Example%20App%3Auser%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example%20App&algorithm=SHA1&digits=6&period=30",
    },
    failureResponse: {
      message: "MFA challenge has expired.",
      code: "MFA_CHALLENGE_EXPIRED",
    },
    details: [
      "Render the returned otpauthUri as a QR code in the tenant application.",
      "Authenticator apps use RFC 6238 TOTP with SHA-1, 6 digits, and a 30-second period.",
    ],
  },
  {
    group: "public",
    slug: "totp-mfa-enrollment-verify",
    label: "TOTP MFA setup verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/mfa/totp/enrollment/verify",
    purpose: "Verify required authenticator-app setup and issue the tenant-application session.",
    bodyExample: {
      mfaChallengeToken: "mfa_example_challenge_token",
      publicTotpFactorId: PUBLIC_TOTP_FACTOR_ID_EXAMPLE,
      code: "123456",
    },
    successResponse: {
      message: "Authentication successful.",
      totp: {
        recoveryCodes: ["ABCD-EFGH-IJKL-MNOP"],
      },
    },
    failureResponse: {
      message: "Invalid authenticator code.",
      code: "TOTP_CODE_INVALID",
    },
  },
  {
    group: "public",
    slug: "google-signin-complete",
    label: "Google sign up / sign in complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/social/google/complete",
    purpose: "Complete a client-domain Google callback by exchanging the provider code through Nexera.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      code: "google-auth-code",
      redirectUri: "https://example.com/public/api/v1/sessions/social/google/callback",
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      social: { provider: "google", created: false, linked: true },
    },
    failureResponse: {
      message: "Google sign-in could not be completed.",
      code: "SOCIAL_COMPLETE_FAILED",
    },
    details: [
      "The customer backend owns the Google start and callback routes on its registered domain.",
      "redirectUri must exactly match the client-domain callback URL used with Google and one active ApplicationRedirectUris record.",
      "If credentials are sent in the body, they must match the credentials saved in Nexera.",
      "If the email already belongs to a password-based account, Nexera blocks auto-linking and asks the user to log in with password first.",
      "New Google users are created immediately with email stored and no password set until they add one.",
    ],
  },
  {
    group: "public",
    slug: "facebook-signin-complete",
    label: "Facebook/Meta sign up / sign in complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/social/facebook/complete",
    purpose: "Complete a client-domain Facebook/Meta callback by exchanging the provider code through Nexera.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      code: "facebook-auth-code",
      redirectUri: "https://example.com/public/api/v1/sessions/social/facebook/callback",
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      social: { provider: "facebook", created: false, linked: true },
    },
    failureResponse: {
      message: "Facebook/Meta sign-in could not be completed.",
      code: "SOCIAL_COMPLETE_FAILED",
    },
    details: [
      "The customer backend owns the Facebook/Meta start and callback routes on its registered domain.",
      "redirectUri must exactly match the client-domain callback URL used with Meta and one active ApplicationRedirectUris record.",
      "If credentials are sent in the body, they must match the credentials saved in Nexera.",
      "Meta may omit email for accounts that do not expose one; Nexera returns provider_email_required in that case.",
      "If the email already belongs to a password-based account, Nexera blocks auto-linking and asks the user to log in with password first.",
      "New Facebook/Meta users are created immediately when Meta returns an email; no password is set until they add one.",
    ],
  },
  {
    group: "public",
    slug: "apple-signin-complete",
    label: "Apple sign up / sign in complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/sessions/social/apple/complete",
    purpose: "Complete a client-domain Apple callback by exchanging the provider code through Nexera.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      code: "apple-auth-code",
      redirectUri: "https://example.com/public/api/v1/sessions/social/apple/callback",
      platform: "web",
    },
    successResponse: {
      message: "Authentication successful.",
      social: { provider: "apple", created: false, linked: true },
    },
    failureResponse: {
      message: "Apple sign-in could not be completed.",
      code: "SOCIAL_COMPLETE_FAILED",
    },
    details: [
      "The customer backend owns the Apple start and callback routes on its registered domain.",
      "redirectUri must exactly match the client-domain callback URL used with Apple and one active ApplicationRedirectUris record.",
      "If credentials are sent in the body, they must match the credentials saved in Nexera.",
      "Apple requires app-owned Services ID, Team ID, Key ID, and private key credentials saved in the developer console.",
      "Nexera uses Apple subject as the stable identity anchor.",
      "If Apple does not return email for a new account, Nexera returns provider_email_required.",
    ],
  },
  {
    group: "public",
    slug: "session",
    label: "Current session user",
    iconKey: "users",
    method: "GET",
    path: "/public/api/v1/users/me",
    purpose: "Read the current authenticated role session user.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      user: {
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        name: "Role User",
        email: "user@example.com",
      },
      publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "refresh-token",
    label: "Refresh token",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/tokens/refresh",
    purpose: "Rotate the refresh token family and issue fresh auth cookies.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "Session refreshed.",
      expiresAt: "2026-05-19T15:45:00.000Z",
    },
    failureResponse: {
      message: "Refresh token is invalid or expired.",
      code: "REFRESH_FAILED",
    },
  },
  {
    group: "public",
    slug: "logout",
    label: "Logout current session",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/sessions/logout",
    purpose: "Revoke the current role session and clear auth cookies.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "Logged out successfully.",
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "logout-all",
    label: "Logout all sessions",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/sessions/logout-all",
    purpose: "Revoke every active role session for the current account.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "All sessions revoked successfully.",
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "forgot-password",
    label: "Forgot password",
    iconKey: "circleSlash2",
    method: "POST",
    path: "/public/api/v1/users/password/forgot",
    purpose: "Send password reset instructions to an account email address.",
    bodyExample: {
      clientId: PUBLIC_CLIENT_ID_EXAMPLE,
      publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      email: "user@example.com",
    },
    successResponse: {
      message: "Password reset instructions sent to email.",
    },
    failureResponse: {
      message: "We could not send reset instructions.",
      code: "RESET_EMAIL_FAILED",
    },
    details: [
      "Keep the UI response generic so the browser does not reveal whether the email exists.",
    ],
  },
  {
    group: "public",
    slug: "reset-password",
    label: "Reset password",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/users/password/reset",
    purpose: "Complete password recovery with the issued reset token.",
    bodyExample: {
      token: "reset-token-value",
      password: "Secret123!",
      confirmPassword: "Secret123!",
      platform: "web",
    },
    successResponse: {
      message: "Password reset successfully.",
    },
    failureResponse: {
      message: "Reset token is invalid or expired.",
      code: "RESET_FAILED",
    },
  },
  {
    group: "public",
    slug: "set-password",
    label: "Set first password",
    iconKey: "keyRound",
    method: "POST",
    path: "/public/api/v1/users/password/set",
    purpose: "Let a signed-in social-created user add their first password.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      newPassword: "Secret123!",
      confirmPassword: "Secret123!",
    },
    successResponse: {
      message: "Password set successfully.",
    },
    failureResponse: {
      message: "A password already exists for this account.",
      code: "PASSWORD_ALREADY_SET",
    },
    details: [
      "Use this route only after the user is already signed in and does not have a password yet.",
    ],
  },
  {
    group: "public",
    slug: "change-password",
    label: "Change password",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/users/password/change",
    purpose: "Change the password for the currently signed-in role account.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
      newPassword: "NewSecret123!",
      confirmPassword: "NewSecret123!",
    },
    successResponse: {
      message: "Password updated successfully.",
    },
    failureResponse: {
      message: "Current password is incorrect.",
      code: "PASSWORD_CHANGE_FAILED",
    },
  },
  {
    group: "public",
    slug: "google-link-status",
    label: "Google link status",
    iconKey: "users",
    method: "GET",
    path: "/public/api/v1/users/me/social/google",
    purpose: "Check whether the current signed-in user already has Google linked.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      provider: "google",
      linked: true,
      providerEmail: null,
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "google-link-complete",
    label: "Google link complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/social/google/complete",
    purpose: "Complete Google account linking after the client-domain callback receives a provider code.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      code: "google-auth-code",
      redirectUri: "https://example.com/public/api/v1/users/me/social/google/callback",
    },
    successResponse: {
      message: "Google sign-in linked successfully.",
      provider: "google",
      linked: true,
    },
    failureResponse: {
      message: "Google linking could not be completed.",
      code: "SOCIAL_LINK_COMPLETE_FAILED",
    },
  },
  {
    group: "public",
    slug: "google-unlink",
    label: "Google unlink",
    iconKey: "circleSlash2",
    method: "DELETE",
    path: "/public/api/v1/users/me/social/google",
    purpose: "Unlink Google from the current user after a password has been set.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "Google sign-in unlinked successfully.",
      provider: "google",
      linked: false,
    },
    failureResponse: {
      message: "Set a password before unlinking Google sign-in.",
      code: "PASSWORD_REQUIRED_FOR_UNLINK",
    },
  },
  {
    group: "public",
    slug: "facebook-link-status",
    label: "Facebook/Meta link status",
    iconKey: "users",
    method: "GET",
    path: "/public/api/v1/users/me/social/facebook",
    purpose: "Check whether the current signed-in user already has Facebook/Meta linked.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      provider: "facebook",
      linked: true,
      providerEmail: null,
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "facebook-link-complete",
    label: "Facebook/Meta link complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/social/facebook/complete",
    purpose: "Complete Facebook/Meta account linking after the client-domain callback receives a provider code.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      code: "facebook-auth-code",
      redirectUri: "https://example.com/public/api/v1/users/me/social/facebook/callback",
    },
    successResponse: {
      message: "Facebook/Meta sign-in linked successfully.",
      provider: "facebook",
      linked: true,
    },
    failureResponse: {
      message: "Facebook/Meta linking could not be completed.",
      code: "SOCIAL_LINK_COMPLETE_FAILED",
    },
  },
  {
    group: "public",
    slug: "facebook-unlink",
    label: "Facebook/Meta unlink",
    iconKey: "circleSlash2",
    method: "DELETE",
    path: "/public/api/v1/users/me/social/facebook",
    purpose: "Unlink Facebook/Meta from the current user after a password has been set.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "Facebook/Meta sign-in unlinked successfully.",
      provider: "facebook",
      linked: false,
    },
    failureResponse: {
      message: "Set a password before unlinking Facebook/Meta sign-in.",
      code: "PASSWORD_REQUIRED_FOR_UNLINK",
    },
  },
  {
    group: "public",
    slug: "apple-link-status",
    label: "Apple link status",
    iconKey: "users",
    method: "GET",
    path: "/public/api/v1/users/me/social/apple",
    purpose: "Check whether the current signed-in user already has Apple linked.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      provider: "apple",
      linked: true,
      providerEmail: null,
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "apple-link-complete",
    label: "Apple link complete",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/social/apple/complete",
    purpose: "Complete Apple account linking after the client-domain callback receives a provider code.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      code: "apple-auth-code",
      redirectUri: "https://example.com/public/api/v1/users/me/social/apple/callback",
    },
    successResponse: {
      message: "Apple sign-in linked successfully.",
      provider: "apple",
      linked: true,
    },
    failureResponse: {
      message: "Apple linking could not be completed.",
      code: "SOCIAL_LINK_COMPLETE_FAILED",
    },
  },
  {
    group: "public",
    slug: "apple-unlink",
    label: "Apple unlink",
    iconKey: "circleSlash2",
    method: "DELETE",
    path: "/public/api/v1/users/me/social/apple",
    purpose: "Unlink Apple from the current user after a password has been set.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      message: "Apple sign-in unlinked successfully.",
      provider: "apple",
      linked: false,
    },
    failureResponse: {
      message: "Set a password before unlinking Apple sign-in.",
      code: "PASSWORD_REQUIRED_FOR_UNLINK",
    },
  },
  {
    group: "public",
    slug: "passkey-list",
    label: "List passkeys",
    iconKey: "fingerprint",
    method: "GET",
    path: "/public/api/v1/users/me/passkeys",
    purpose: "List active passkeys for the current signed-in tenant-application role user.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      passkeys: [
        {
          publicPasskeyId: "nexera_passkey_0123456789abcdef0123456789abcdef",
          name: "This device",
          rpId: "example.com",
          lastUsedAt: null,
        },
      ],
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "passkey-register-options",
    label: "Passkey register options",
    iconKey: "fingerprint",
    method: "POST",
    path: "/public/api/v1/users/me/passkeys/register/options",
    purpose: "Create a WebAuthn registration challenge for the current signed-in tenant-application role user.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      platform: "web",
    },
    successResponse: {
      rpId: "example.com",
      options: {
        challenge: "base64url_challenge",
        userVerification: "required",
      },
    },
    failureResponse: {
      message: "This origin is not allowed for passkeys on this application.",
      code: "PASSKEY_ORIGIN_NOT_ALLOWED",
    },
  },
  {
    group: "public",
    slug: "passkey-register-verify",
    label: "Passkey register verify",
    iconKey: "fingerprint",
    method: "POST",
    path: "/public/api/v1/users/me/passkeys/register/verify",
    purpose: "Verify a WebAuthn attestation and save the new passkey public credential.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      name: "This device",
      response: {
        id: "credential_id",
        type: "public-key",
        response: "webauthn_attestation_response",
      },
    },
    successResponse: {
      passkey: {
        publicPasskeyId: "nexera_passkey_0123456789abcdef0123456789abcdef",
        name: "This device",
        rpId: "example.com",
      },
    },
    failureResponse: {
      message: "Passkey registration could not be verified.",
      code: "PASSKEY_REGISTRATION_FAILED",
    },
    details: [
      "Nexera stores the credential ID, public key, counter, RP ID, and device metadata.",
      "Face ID, Touch ID, fingerprint, or device PIN stays inside the user's platform authenticator.",
      "These credentials are for tenant applications, not Nexera dashboard login.",
    ],
  },
  {
    group: "public",
    slug: "passkey-rename",
    label: "Rename passkey",
    iconKey: "fingerprint",
    method: "PATCH",
    path: "/public/api/v1/users/me/passkeys/{publicPasskeyId}",
    purpose: "Rename one active passkey for the current signed-in tenant-application role user.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      name: "Work phone",
    },
    successResponse: {
      passkey: {
        publicPasskeyId: "nexera_passkey_0123456789abcdef0123456789abcdef",
        name: "Work phone",
      },
    },
    failureResponse: {
      message: "Passkey not found.",
      code: "PASSKEY_NOT_FOUND",
    },
  },
  {
    group: "public",
    slug: "passkey-delete",
    label: "Delete passkey",
    iconKey: "fingerprint",
    method: "DELETE",
    path: "/public/api/v1/users/me/passkeys/{publicPasskeyId}",
    purpose: "Revoke one active passkey for the current signed-in tenant-application role user.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      passkey: {
        publicPasskeyId: "nexera_passkey_0123456789abcdef0123456789abcdef",
        status: "revoked",
      },
    },
    failureResponse: {
      message: "Passkey not found.",
      code: "PASSKEY_NOT_FOUND",
    },
  },
  {
    group: "public",
    slug: "totp-status",
    label: "TOTP status",
    iconKey: "shieldCheck",
    method: "GET",
    path: "/public/api/v1/users/me/mfa/totp",
    purpose: "Show authenticator-app 2FA status for the current signed-in tenant-application role user.",
    headers: COOKIE_EXAMPLE,
    successResponse: {
      policy: "optional",
      enabled: true,
      factor: {
        publicTotpFactorId: PUBLIC_TOTP_FACTOR_ID_EXAMPLE,
        status: "active",
        periodSeconds: 30,
      },
      dashboardLoginSupported: false,
    },
    failureResponse: {
      message: "Authentication required.",
      code: "UNAUTHORIZED",
    },
  },
  {
    group: "public",
    slug: "totp-enrollment-options",
    label: "TOTP setup options",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/mfa/totp/enrollment/options",
    purpose: "Create an authenticator-app setup secret for the current tenant-application user.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      issuer: "Example App",
      accountLabel: "user@example.com",
    },
    successResponse: {
      publicTotpFactorId: PUBLIC_TOTP_FACTOR_ID_EXAMPLE,
      secret: "JBSWY3DPEHPK3PXP",
      otpauthUri: "otpauth://totp/Example%20App%3Auser%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example%20App&algorithm=SHA1&digits=6&period=30",
    },
    failureResponse: {
      message: "Authenticator app 2FA is disabled for this role.",
      code: "TOTP_POLICY_OFF",
    },
    details: [
      "The tenant application owns QR rendering and setup UI.",
      "The returned secret is stored encrypted by Nexera; authenticator app biometrics or device unlock data never leave the user's device.",
    ],
  },
  {
    group: "public",
    slug: "totp-enrollment-verify",
    label: "TOTP setup verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/mfa/totp/enrollment/verify",
    purpose: "Verify a pending authenticator-app factor and return recovery codes once.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      publicTotpFactorId: PUBLIC_TOTP_FACTOR_ID_EXAMPLE,
      code: "123456",
    },
    successResponse: {
      message: "Authenticator app 2FA enabled.",
      recoveryCodes: ["ABCD-EFGH-IJKL-MNOP"],
    },
    failureResponse: {
      message: "Invalid authenticator code.",
      code: "TOTP_CODE_INVALID",
    },
  },
  {
    group: "public",
    slug: "totp-recovery-rotate",
    label: "TOTP recovery rotate",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/mfa/totp/recovery-codes/rotate",
    purpose: "Rotate authenticator-app recovery codes for the current tenant-application user.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      code: "123456",
    },
    successResponse: {
      message: "Recovery codes rotated.",
      recoveryCodes: ["ABCD-EFGH-IJKL-MNOP"],
    },
    failureResponse: {
      message: "Invalid authenticator or recovery code.",
      code: "TOTP_CODE_INVALID",
    },
  },
  {
    group: "public",
    slug: "totp-disable",
    label: "Disable TOTP",
    iconKey: "shieldCheck",
    method: "DELETE",
    path: "/public/api/v1/users/me/mfa/totp",
    purpose: "Disable authenticator-app 2FA for the current tenant-application user.",
    headers: COOKIE_EXAMPLE,
    bodyExample: {
      code: "123456",
    },
    successResponse: {
      message: "Authenticator app 2FA disabled.",
      disabled: true,
    },
    failureResponse: {
      message: "Invalid authenticator or recovery code.",
      code: "TOTP_CODE_INVALID",
    },
  },
  {
    group: "public",
    slug: "change-email",
    label: "Email change request",
    iconKey: "refreshCw",
    method: "POST",
    path: "/public/api/v1/users/email-change/request",
    purpose: "Start a verified email change for the current role session.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
      newEmail: "user.new@example.com",
    },
    successResponse: {
      message: "Email change verification sent.",
      emailChangeRequired: true,
      emailSent: true,
    },
    failureResponse: {
      message: "Current password is incorrect.",
      code: "EMAIL_CHANGE_FAILED",
    },
    details: [
      "currentPassword is required only when the account already has a password.",
      "Social-only accounts can change their profile email while signed in without matching the provider account email.",
    ],
  },
  {
    group: "public",
    slug: "change-email-verify",
    label: "Email change verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/email-change/verify",
    purpose: "Verify the code sent to the new email address and complete the email change.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      email: "user.new@example.com",
      code: "482910",
    },
    successResponse: {
      message: "Email updated successfully.",
    },
    failureResponse: {
      message: "Invalid or expired verification code.",
      code: "EMAIL_CHANGE_VERIFY_FAILED",
    },
  },
  {
    group: "public",
    slug: "change-email-otp",
    label: "Email change OTP request",
    iconKey: "keyRound",
    method: "POST",
    path: "/public/api/v1/users/email-change/otp/request",
    purpose: "Start the OTP-based email change flow for roles that required signup verification.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
      newEmail: "user.new@example.com",
    },
    successResponse: {
      message: "Email change OTP sent to the new email address.",
      emailChangeRequired: true,
      emailSent: true,
    },
    failureResponse: {
      message: "This role should use the standard email change flow.",
      code: "EMAIL_CHANGE_FAILED",
    },
    details: [
      "currentPassword is required only when the account already has a password.",
      "Social-only accounts can request the email change OTP while signed in without matching the provider account email.",
    ],
  },
  {
    group: "public",
    slug: "change-email-otp-verify",
    label: "Email change OTP verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/email-change/otp/verify",
    purpose: "Verify the email-change OTP and complete the role-specific email update.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      email: "user.new@example.com",
      code: "482910",
    },
    successResponse: {
      message: "Email updated successfully.",
    },
    failureResponse: {
      message: "Invalid or expired verification code.",
      code: "EMAIL_CHANGE_OTP_VERIFY_FAILED",
    },
  },
  {
    group: "public",
    slug: "delete-account",
    label: "Delete account",
    iconKey: "trash2",
    method: "DELETE",
    path: "/public/api/v1/users/me/delete-request",
    purpose: "Delete the current role account.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
    },
    successResponse: {
      message: "Account deleted successfully.",
    },
    failureResponse: {
      message: "Current password is incorrect.",
      code: "DELETE_ACCOUNT_FAILED",
    },
    details: [
      "currentPassword is required only when the account already has a password.",
      "Social-only accounts can delete themselves while signed in without sending currentPassword.",
    ],
  },
  {
    group: "public",
    slug: "delete-account-post",
    label: "Delete account POST",
    iconKey: "trash2",
    method: "POST",
    path: "/public/api/v1/users/me/delete-request",
    purpose: "POST-compatible account deletion route for clients that cannot send DELETE bodies reliably.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
    },
    successResponse: {
      message: "Account deleted successfully.",
    },
    failureResponse: {
      message: "Current password is incorrect.",
      code: "DELETE_ACCOUNT_FAILED",
    },
    details: [
      "currentPassword is required only when the account already has a password.",
    ],
  },
  {
    group: "public",
    slug: "delete-account-otp-request",
    label: "Delete account OTP request",
    iconKey: "keyRound",
    method: "POST",
    path: "/public/api/v1/users/me/delete-request/otp/request",
    purpose: "Request an OTP for account deletion.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      currentPassword: "OldSecret123!",
    },
    successResponse: {
      message: "Account deletion code sent.",
      emailSent: true,
    },
    failureResponse: {
      message: "Current password is incorrect.",
      code: "DELETE_ACCOUNT_OTP_REQUEST_FAILED",
    },
    details: [
      "currentPassword is required only when the account already has a password.",
      "Social-only accounts can request the deletion OTP while signed in without sending currentPassword.",
    ],
  },
  {
    group: "public",
    slug: "delete-account-otp-verify",
    label: "Delete account OTP verify",
    iconKey: "shieldCheck",
    method: "POST",
    path: "/public/api/v1/users/me/delete-request/otp/verify",
    purpose: "Verify the deletion OTP and delete the current role account.",
    headers: `${COOKIE_EXAMPLE}
Content-Type: application/json`,
    bodyExample: {
      code: "482910",
    },
    successResponse: {
      message: "Account deleted successfully.",
    },
    failureResponse: {
      message: "Invalid or expired verification code.",
      code: "DELETE_ACCOUNT_OTP_VERIFY_FAILED",
    },
  },
];

const PUBLIC_SIGNUP_AND_LOGIN_SLUGS = [
  "csrf-token",
  "signup",
  "verify-email",
  "signup-resend-otp",
  "login",
  "otp-login",
  "otp-login-verify",
  "passkey-login-options",
  "passkey-login-verify",
  "totp-mfa-verify",
  "totp-mfa-enrollment-options",
  "totp-mfa-enrollment-verify",
];

const PUBLIC_GOOGLE_AUTH_SLUGS = [
  "google-signin-complete",
  "google-link-status",
  "google-link-complete",
  "google-unlink",
];

const PUBLIC_FACEBOOK_META_AUTH_SLUGS = [
  "facebook-signin-complete",
  "facebook-link-status",
  "facebook-link-complete",
  "facebook-unlink",
];

const PUBLIC_APPLE_AUTH_SLUGS = [
  "apple-signin-complete",
  "apple-link-status",
  "apple-link-complete",
  "apple-unlink",
];

const PUBLIC_SESSION_SLUGS = [
  "session",
  "refresh-token",
  "logout",
  "logout-all",
];

const PUBLIC_PASSWORD_AND_RECOVERY_SLUGS = [
  "forgot-password",
  "reset-password",
  "set-password",
  "change-password",
];

const PUBLIC_ACCOUNT_MANAGEMENT_SLUGS = [
  "change-email",
  "change-email-verify",
  "change-email-otp",
  "change-email-otp-verify",
  "passkey-list",
  "passkey-register-options",
  "passkey-register-verify",
  "passkey-rename",
  "passkey-delete",
  "totp-status",
  "totp-enrollment-options",
  "totp-enrollment-verify",
  "totp-recovery-rotate",
  "totp-disable",
  "delete-account",
  "delete-account-post",
  "delete-account-otp-request",
  "delete-account-otp-verify",
];

function pickPublicEndpoints(slugs) {
  const slugSet = new Set(slugs);
  return PUBLIC_ENDPOINTS.filter((endpoint) => slugSet.has(endpoint.slug));
}

const PUBLIC_SIGNUP_AND_LOGIN_ENDPOINTS = pickPublicEndpoints(PUBLIC_SIGNUP_AND_LOGIN_SLUGS);
const PUBLIC_GOOGLE_AUTH_ENDPOINTS = pickPublicEndpoints(PUBLIC_GOOGLE_AUTH_SLUGS);
const PUBLIC_FACEBOOK_META_AUTH_ENDPOINTS = pickPublicEndpoints(PUBLIC_FACEBOOK_META_AUTH_SLUGS);
const PUBLIC_APPLE_AUTH_ENDPOINTS = pickPublicEndpoints(PUBLIC_APPLE_AUTH_SLUGS);
const PUBLIC_SESSION_ENDPOINTS = pickPublicEndpoints(PUBLIC_SESSION_SLUGS);
const PUBLIC_PASSWORD_AND_RECOVERY_ENDPOINTS = pickPublicEndpoints(PUBLIC_PASSWORD_AND_RECOVERY_SLUGS);
const PUBLIC_ACCOUNT_MANAGEMENT_ENDPOINTS = pickPublicEndpoints(PUBLIC_ACCOUNT_MANAGEMENT_SLUGS);

const INTEGRATION_ENDPOINTS = [
  {
    group: "integration",
    slug: "integration-api-key-validate",
    label: "API key validate",
    method: "GET",
    path: "/public/api/v1/integration/api-key/validate",
    purpose: "Validate the API Key ID and Secret and return the linked client context.",
    successResponse: {
      valid: true,
      apiKey: {
        apiKeyId: "nexera_live_example",
        environment: "production",
        scopes: ["sessions:validate", "tokens:validate"],
      },
      authClient: {
        clientId: PUBLIC_CLIENT_ID_EXAMPLE,
        audience: PUBLIC_CLIENT_ID_EXAMPLE,
        credentialEnvironment: "production",
        credentialSource: "application_primary_credentials",
        testCredential: false,
        resolvedFrom: "production_api_key_credentials",
      },
      security: {
        authClient: {
          clientId: PUBLIC_CLIENT_ID_EXAMPLE,
          audience: PUBLIC_CLIENT_ID_EXAMPLE,
          testCredential: false,
        },
      },
    },
  },
  {
    group: "integration",
    slug: "central-validation",
    label: "Session validate",
    method: "POST",
    path: "/public/api/v1/integration/sessions/validate",
    purpose: "Centrally validate a live session before the application backend authorizes work.",
    bodyExample: {
      publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
      requiredPublicRoleIds: [PUBLIC_ROLE_ID_EXAMPLE],
      includeUser: true,
      includeClaims: true,
    },
    successResponse: {
      success: true,
      data: {
        active: true,
        reason: null,
        cache_ttl_seconds: 30,
      },
    },
  },
  {
    group: "integration",
    slug: "token-validate",
    label: "Token validate",
    method: "POST",
    path: "/public/api/v1/integration/tokens/validate",
    purpose: "Centrally validate an access token or session token with current app and revocation state.",
    bodyExample: {
      token: "{{access_token}}",
      requiredPublicRoleIds: [PUBLIC_ROLE_ID_EXAMPLE],
    },
    successResponse: {
      success: true,
      data: {
        active: true,
        token_type: "access_token",
        sub: SUBJECT_EXAMPLE,
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
        publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
      },
    },
  },
  {
    group: "integration",
    slug: "session-status",
    label: "Session status",
    method: "GET",
    path: "/public/api/v1/integration/sessions/{publicSessionId}/status",
    purpose: "Read a single public session status from a trusted application backend.",
    successResponse: {
      success: true,
      data: {
        active: true,
        publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
      },
    },
  },
  {
    group: "integration",
    slug: "user-status",
    label: "User status",
    method: "GET",
    path: "/public/api/v1/integration/users/{publicUserId}/status",
    purpose: "Read the current status for one publicUserId, optionally scoped by public role id.",
    successResponse: {
      success: true,
      data: {
        active: true,
        sub: SUBJECT_EXAMPLE,
        publicUserId: PUBLIC_USER_ID_EXAMPLE,
        publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
      },
    },
  },
  {
    group: "integration",
    slug: "authorize-request",
    label: "Authorize request",
    method: "POST",
    path: "/public/api/v1/integration/authorize",
    purpose: "Ask Nexera for an allow or deny decision for a protected backend operation.",
    bodyExample: {
      publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
      action: "orders:export",
      resource: "orders",
      requiredPublicRoleIds: [PUBLIC_ROLE_ID_EXAMPLE],
    },
    successResponse: {
      success: true,
      data: {
        allowed: true,
        reason: null,
      },
    },
  },
  {
    group: "integration",
    slug: "integration-health",
    label: "Integration health",
    method: "GET",
    path: "/public/api/v1/integration/health",
    purpose: "Check validation service availability for the authenticated API key.",
    successResponse: {
      success: true,
      data: {
        status: "ok",
        validation_service: "available",
      },
    },
  },
  {
    group: "integration",
    slug: "app-status",
    label: "Application status",
    method: "GET",
    path: "/public/api/v1/integration/application/status",
    purpose: "Read validation-relevant status for the application linked to the API key.",
    successResponse: {
      success: true,
      data: {
        active: true,
        service_status: "active",
      },
    },
  },
  {
    group: "integration",
    slug: "app-config",
    label: "Application config",
    method: "GET",
    path: "/public/api/v1/integration/application/config",
    purpose: "Fetch the setup config needed by a customer backend or coding agent to wire Nexera Auth.",
    successResponse: {
      success: true,
      data: {
        authClient: {
          clientId: PUBLIC_CLIENT_ID_EXAMPLE,
          audience: PUBLIC_CLIENT_ID_EXAMPLE,
          credentialEnvironment: "production",
          credentialSource: "application_primary_credentials",
          testCredential: false,
          resolvedFrom: "production_api_key_credentials",
        },
        application: {
          clientId: PUBLIC_CLIENT_ID_EXAMPLE,
          audience: PUBLIC_CLIENT_ID_EXAMPLE,
          platform: "both",
          authMode: "hybrid",
          allowCentralValidation: true,
        },
        integration: {
          authClient: {
            clientId: PUBLIC_CLIENT_ID_EXAMPLE,
            audience: PUBLIC_CLIENT_ID_EXAMPLE,
            testCredential: false,
          },
          csrf: {
            enabled: true,
            endpointPath: "/security/csrf",
            endpointUrl: "https://nexera.example/public/api/v1/security/csrf",
            cookieName: "nexera-csrf-token",
            headerName: "X-CSRF-Token",
            requiredFor: "browser_cookie_state_changing_requests",
          },
          localJwt: {
            issuer: "https://nexera.example",
            audience: PUBLIC_CLIENT_ID_EXAMPLE,
            jwksUrl: "https://nexera.example/public/api/v1/.well-known/jwks.json",
            algorithms: ["RS256"],
            requiredTokenType: "access_token",
          },
          mfa: {
            totp: {
              publicOnly: true,
              dashboardLoginSupported: false,
              policies: ["off", "optional", "required"],
              paths: {
                loginVerify: "/sessions/mfa/totp/verify",
                userStatus: "/users/me/mfa/totp",
                userEnrollmentOptions: "/users/me/mfa/totp/enrollment/options",
              },
            },
          },
        },
        roles: [
          {
            publicRoleId: PUBLIC_ROLE_ID_EXAMPLE,
            roleName: "Customer",
            requireSignupOtp: true,
            totpMfaPolicy: "optional",
            webSessionTimeout: { value: 10, unit: "hours" },
            mobileSessionTimeout: { value: 6, unit: "months" },
          },
        ],
        socialProviders: [
          {
            provider: "google",
            configured: true,
            startPath: "/sessions/social/google/start",
            callbackPath: "/sessions/social/google/callback",
            startUrl: "https://example.com/public/api/v1/sessions/social/google/start",
            callbackUrl: "https://example.com/public/api/v1/sessions/social/google/callback",
            completePath: "/sessions/social/google/complete",
            completeUrl: "https://nexera.example/public/api/v1/sessions/social/google/complete",
          },
        ],
        security: {
          environmentGuard: {
            runtimeDatabaseMode: "production",
            applicationEnvironment: "production",
            credentialEnvironment: "production",
            credentialSource: "application_primary_credentials",
            testCredential: false,
            productionCredential: true,
            productionTrafficAllowed: true,
          },
        },
      },
    },
  },
  {
    group: "integration",
    slug: "revocation-feed",
    label: "Revocation feed",
    method: "GET",
    path: "/public/api/v1/integration/revocations",
    purpose: "Read cursor-based revocation events for local or hybrid validation caches.",
    requestExample: `{{endpoint}}
${API_KEY_HEADER_EXAMPLE}
Accept: application/json

Query params:
cursor=optional_cursor
since=2026-05-19T00:00:00.000Z
limit=100`,
    successResponse: {
      success: true,
      data: {
        events: [],
        next_cursor: null,
      },
    },
  },
  {
    group: "integration",
    slug: "revocation-check",
    label: "Revocation check",
    method: "POST",
    path: "/public/api/v1/integration/revocations/check",
    purpose: "Check one session, subject, or token jti before allowing a sensitive operation.",
    bodyExample: {
      publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
      sub: SUBJECT_EXAMPLE,
      publicUserId: PUBLIC_USER_ID_EXAMPLE,
      jti: "jwt-id-value",
      iat: 1779171000,
    },
    successResponse: {
      success: true,
      data: {
        revoked: false,
        reason: null,
      },
    },
  },
  {
    group: "integration",
    slug: "oauth-introspect",
    label: "OAuth introspect",
    method: "POST",
    path: "/public/api/v1/oauth2/introspect",
    purpose: "Run OAuth-compatible token introspection with API key authentication.",
    bodyExample: {
      token: "{{access_token}}",
      token_type_hint: "access_token",
    },
    successResponse: {
      active: true,
      token_type: "access_token",
      sub: SUBJECT_EXAMPLE,
      publicUserId: PUBLIC_USER_ID_EXAMPLE,
      aud: PUBLIC_CLIENT_ID_EXAMPLE,
      publicSessionId: PUBLIC_SESSION_ID_EXAMPLE,
    },
  },
];

const OIDC_ENDPOINTS = [
  {
    group: "oidc",
    slug: "oidc-discovery",
    label: "OIDC discovery",
    method: "GET",
    path: "/public/api/v1/.well-known/openid-configuration",
    purpose: "Read global issuer, endpoint, scope, and JWKS metadata.",
  },
  {
    group: "oidc",
    slug: "client-discovery",
    label: "Client OIDC discovery",
    method: "GET",
    path: "/public/api/v1/clients/{clientId}/.well-known/openid-configuration",
    purpose: "Read client-scoped OIDC metadata for a single registered client.",
  },
  {
    group: "oidc",
    slug: "jwks",
    label: "JWKS",
    method: "GET",
    path: "/public/api/v1/.well-known/jwks.json",
    purpose: "Fetch public RS256 keys for access-token and ID-token verification.",
    successResponse: {
      keys: [
        {
          kid: "nexera_active_kid",
          kty: "RSA",
          alg: "RS256",
          use: "sig",
        },
      ],
    },
  },
  {
    group: "oidc",
    slug: "oauth-authorize",
    label: "OAuth authorize",
    method: "GET",
    path: "/public/api/v1/oauth2/authorize",
    purpose: "Start an OAuth authorization-code flow for an application redirect URI.",
    requestExample: `{{endpoint}}
Accept: text/html

Query params:
response_type=code
    clientId={{clientId}}
redirect_uri={{registered_redirect_uri}}
scope=openid profile email
state={{state}}
code_challenge={{pkce_challenge}}
code_challenge_method=S256`,
  },
  {
    group: "oidc",
    slug: "oauth-token",
    label: "OAuth token",
    method: "POST",
    path: "/public/api/v1/oauth2/token",
    purpose: "Exchange an authorization code for access, refresh, and optional ID tokens.",
    bodyExample: {
      grant_type: "authorization_code",
      code: "{{authorization_code}}",
      redirect_uri: "{{registered_redirect_uri}}",
      clientId: "{{clientId}}",
      code_verifier: "{{pkce_verifier}}",
    },
  },
  {
    group: "oidc",
    slug: "oauth-userinfo",
    label: "OAuth userinfo",
    method: "GET",
    path: "/public/api/v1/oauth2/userinfo",
    purpose: "Read OIDC user profile claims for a bearer access token.",
    headers: BEARER_EXAMPLE,
    successResponse: {
      sub: SUBJECT_EXAMPLE,
      publicUserId: PUBLIC_USER_ID_EXAMPLE,
      email: "user@example.com",
      name: "Role User",
    },
  },
  {
    group: "oidc",
    slug: "oauth-revoke",
    label: "OAuth revoke",
    method: "POST",
    path: "/public/api/v1/oauth2/revoke",
    purpose: "Revoke an OAuth token and its associated refresh family where applicable.",
    bodyExample: {
      token: "{{refresh_or_access_token}}",
      token_type_hint: "refresh_token",
      clientId: "{{clientId}}",
    },
  },
  {
    group: "oidc",
    slug: "oauth-jwks",
    label: "OAuth JWKS",
    method: "GET",
    path: "/public/api/v1/oauth2/jwks",
    purpose: "Fetch the JWKS alias under the OAuth namespace.",
  },
];

const GROUPS = [
  {
    label: "Platform",
    items: SYSTEM_ENDPOINTS,
  },
  {
    label: "Signup and login",
    items: PUBLIC_SIGNUP_AND_LOGIN_ENDPOINTS,
  },
  {
    label: "Google Auth",
    items: PUBLIC_GOOGLE_AUTH_ENDPOINTS,
  },
  {
    label: "Facebook/Meta Auth",
    items: PUBLIC_FACEBOOK_META_AUTH_ENDPOINTS,
  },
  {
    label: "Apple Auth",
    items: PUBLIC_APPLE_AUTH_ENDPOINTS,
  },
  {
    label: "Sessions",
    items: PUBLIC_SESSION_ENDPOINTS,
  },
  {
    label: "Password and recovery",
    items: PUBLIC_PASSWORD_AND_RECOVERY_ENDPOINTS,
  },
  {
    label: "Account management",
    items: PUBLIC_ACCOUNT_MANAGEMENT_ENDPOINTS,
  },
  {
    label: "Server validation",
    items: INTEGRATION_ENDPOINTS,
  },
  {
    label: "OIDC and JWT",
    items: OIDC_ENDPOINTS,
  },
];

export const API_DOC_GROUPS = GROUPS.map((group) => ({
  label: group.label,
  items: group.items.map((item) => {
    const doc = buildDoc(item);
    return {
      slug: doc.slug,
      to: `/api/${doc.slug}`,
      label: doc.label,
      iconKey: doc.iconKey,
    };
  }),
}));

export const API_DOC_ENDPOINTS = GROUPS.flatMap((group) => group.items.map(buildDoc));

export const API_DOC_ENDPOINT_MAP = Object.fromEntries(API_DOC_ENDPOINTS.map((endpoint) => [endpoint.slug, endpoint]));

export const API_DOC_ENDPOINT_SLUGS = API_DOC_ENDPOINTS.map((endpoint) => endpoint.slug);
