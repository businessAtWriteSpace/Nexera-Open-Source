# Nexera Auth Integration Parameters

This file is the parameter map for generating a project-specific `NexeraSetup.md` and then a concrete `NexeraAuth.md` implementation plan.

Use it as a question script for a coding agent. The agent should ask these questions in phases, inspect the target repo first, fetch Nexera app settings when credentials and permission are available, and then produce a step-by-step auth implementation plan that matches the target project's existing backend, frontend, database, and coding style.

This file is not the final implementation plan. It defines what must be known before a safe implementation can be planned or coded.

---

## 1. Expected Generated Files

### 1.1 `NexeraSetup.md`

`NexeraSetup.md` should be the interactive setup runbook for the coding agent.

It should:

- Ask the developer the questions from this file in small groups.
- Prefer reading the target repo before asking questions the code can answer.
- Ask for permission before reading or changing a connected database.
- Ask the developer to put secrets in `.env` or the platform secret manager, not in chat or markdown.
- Fetch Nexera app metadata when safe credentials are available.
- Detect the target stack and generate instructions in that stack's language and style.
- Produce a completed `NexeraAuth.md` once enough answers are collected.

### 1.2 `NexeraAuth.md`

`NexeraAuth.md` should be the project-specific auth plan.

It should:

- State the selected Nexera application, environment, roles, validation mode, and endpoints.
- State the exact backend and frontend files to edit.
- State the exact database tables or collections to add, reuse, or skip.
- Include implementation phases aligned with the Nexera checklist order.
- Include edge cases and verification checks before coding starts.
- Be safe for a coding agent to follow step by step with minimal backtracking.

---

## 2. Agent Behavior Rules

### 2.1 Ask Like Codex During Development

The agent should not dump every question at once unless the developer asks for the full questionnaire.

Ask in this order:

1. Blockers needed to inspect the repo and decide stack.
2. Nexera application and credential questions.
3. Role and session behavior questions.
4. Backend and database integration questions.
5. Frontend flow questions.
6. Edge-case and launch questions.

When enough information exists to continue, write the next section of `NexeraAuth.md` and keep moving. If a later answer changes an earlier assumption, update `NexeraAuth.md` instead of restarting from scratch.

### 2.2 Match The Target Codebase

Before writing the plan, inspect the target project for:

- Backend language and framework.
- Frontend framework and routing style.
- Package manager and script names.
- Existing auth middleware, session handling, and user model.
- Database type, ORM/query builder, and migration workflow.
- Existing env-loading path and secret naming.
- Existing UI service/helper style for API calls.

For this Nexera repo, the current style is:

- Backend: Node.js, CommonJS, Express, `mysql2`, direct SQL, `express-validator`, cookie sessions, env loaded from `backend/.env`.
- Frontend: React 18, Vite, React Router, service files for API calls, hooks/components, dark developer console.
- Database: MySQL tables generated and snapshotted through `backend/dbSchema.js`.
- Public API base: `/public/api/v1`.

For another target repo, do not force this stack. If the stack cannot be detected, ask:

- What backend language and framework are you using?
- What frontend framework are you using?
- Are you using serverless functions, a long-running backend, or both?
- What database and ORM/migration tool should be used?
- Should I implement directly or create only a plan?

### 2.3 Secret Handling

The agent should ask the developer to add secrets to `.env`, `.env.local`, deployment secrets, or the project's normal secret manager.

Do not write real secrets into:

- `NexeraSetup.md`
- `NexeraAuth.md`
- source files
- committed examples
- logs
- screenshots

Allowed in docs:

- Placeholder names.
- Example variable names.
- Redacted examples such as `nexera_live_...`.

---

## 3. Source Of Truth Priority

Use sources in this order:

1. Target project code and current runtime behavior.
2. Target project docs, env examples, migrations, and tests.
3. Nexera app settings fetched from Nexera, if credentials and permission are available.
4. Developer answers.
5. Safe defaults from this file.

For this Nexera repo, also use:

- `checklist.md` for build order and edge-case categories.
- `Endpoint.md` for the canonical endpoint catalog.
- `AuthSystem.md` for auth-mode semantics and product rules.

---

## 4. Automatic Nexera Settings Fetch

### 4.1 Ask Permission First

Ask:

- Do you want me to fetch your Nexera app settings automatically if possible?
- Which environment should I target: development, staging, or production?
- Have you added the Nexera credentials to the target project's `.env` or secret manager?
- May I run a read-only API-key validation request against Nexera?
- May I use a developer-console session or export file to read full app settings, roles, URLs, and social provider status?

### 4.2 Minimum Env Values To Request

Ask the developer to add values similar to these, using the target project's naming style:

```env
NEXERA_AUTH_BASE_URL=https://nexera.example.com/public/api/v1
NEXERA_API_KEY_ID=nexera_live_or_test_api_key_id
NEXERA_API_KEY_SECRET=secret_value_from_one_time_reveal
NEXERA_ENVIRONMENT=production
NEXERA_AUTH_MODE=central_session
```

For local JWT or hybrid mode, also ask for:

```env
NEXERA_ISSUER=https://nexera.example.com
NEXERA_JWKS_URL=https://nexera.example.com/public/api/v1/.well-known/jwks.json
NEXERA_INTROSPECTION_URL=https://nexera.example.com/public/api/v1/oauth2/introspect
NEXERA_REVOCATION_FEED_URL=https://nexera.example.com/public/api/v1/integration/revocations
```

Do not ask for separate public-client-ID or token-audience env values by default. Fetch both through the API-key-authenticated setup config as `authClient.clientId` and `authClient.audience`. Test API credentials return the application client/audience that browser and mobile auth should use, plus credential metadata showing that the key itself is a test credential.

For browser cookie auth, do not ask developers to hand-enter CSRF secrets. Nexera issues the CSRF cookie through `GET /public/api/v1/security/csrf`; the target app should read `security.csrf` from `/integration/application/config` or use that route directly.

Do not treat CSRF as a test-vs-production check. Confirm production/test mode through `/integration/application/config` or `/integration/api-key/validate`, especially `security.environmentGuard.runtimeDatabaseMode`, `credentialEnvironment`, and `testCredential`.

### 4.3 What Can Be Fetched With API Key Credentials

With API key credentials, the agent can validate the key and fetch application metadata through:

```http
GET /public/api/v1/integration/api-key/validate
X-Nexera-API-Key-ID: ...
X-Nexera-API-Key-Secret: ...
```

This can confirm:

- Credential validity.
- Credential source.
- Credential environment and whether the credential is test or production.
- Runtime database mode through `security.environmentGuard.runtimeDatabaseMode`.
- Public auth client ID through `authClient.clientId`.
- Local JWT audience through `authClient.audience`.
- Application name.
- App type/client type.
- Primary base URL.
- Status, setup status, service status.
- Environment.
- API-key scopes.

This does not replace all questions. Full role lists, app URL lists, social provider configuration status, email templates, and developer-console settings usually require either developer-console access, an exported settings file, or manual answers from the developer.

### 4.4 If Fetch Is Not Possible

If the agent cannot fetch settings, continue manually and mark fields as:

- `confirmed` when the developer answered.
- `inferred` when read from code.
- `todo` when still needed before implementation.

---

## 5. Stack And Repo Questions

Ask these first unless the code already answers them.

### 5.1 Project Shape

- What is the target repo path?
- Should I edit files directly, create a plan only, or create patches for review?
- Is this a web app, mobile app, backend API, admin panel, or a combination?
- Does the project have separate frontend and backend folders?
- What command starts the backend locally?
- What command starts the frontend locally?
- What command runs tests?
- What command runs database migrations?
- Is this deployed as serverless functions, a persistent server, static frontend plus API, or something else?

### 5.2 Language And Framework Detection

The agent should inspect for:

- `package.json`, `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`
- `requirements.txt`, `pyproject.toml`, `Pipfile`
- `go.mod`
- `Cargo.toml`
- `pom.xml`, `build.gradle`
- `composer.json`
- framework folders such as `routes`, `controllers`, `middleware`, `pages`, `app`, `src`, `server`, `api`

Ask only if unclear:

- Which backend language/framework should I implement in?
- Which frontend framework/router should I use?
- Which style should I follow for API clients and form handling?
- Should generated code be TypeScript or JavaScript?
- Should generated code use existing helpers or be standalone?

### 5.3 Existing Auth

- Is there already an auth system in this project?
- Should Nexera replace it completely or run beside it temporarily?
- Which current auth files should be removed, preserved, or wrapped?
- Are there existing user/session cookies or JWTs that must remain compatible during migration?
- Are there protected routes that should become Nexera-protected immediately?
- Are there internal admin routes that should stay separate from Nexera tenant-user auth?

---

## 6. Nexera Application Questions

### 6.1 Application Identity

- What is the Nexera application name?
- What is the Nexera environment: `development`, `staging`, or `production`?
- Is the app active in Nexera?
- Is the setup status active in Nexera?
- Can I fetch the browser/mobile auth client ID and token audience through `/integration/application/config`?
- What is the live API Key ID?
- What is the test API Key ID, if any?
- Do you want this target project to use live credentials, test credentials, or both?
- Should live and test modes be switchable from env?

### 6.2 Platform Support

- Is this Nexera app configured for web, mobile, or both?
- If web is enabled, what frontend origins are allowed?
- If mobile is enabled, which platforms are supported: iOS, Android, React Native, Flutter, native, or other?
- If both are enabled, should web and mobile share one backend session model or have separate handling?
- Do any platforms need different callback URLs, return URLs, or token storage behavior?

Nexera values to map:

```yaml
supportsWeb: true | false
supportsMobile: true | false
appType: web_spa | traditional_web | mobile | backend_api | machine_to_machine
clientType: public | confidential
primaryBaseUrl: https://example.com
```

### 6.3 App URLs

Ask:

- What is the primary base URL?
- What are the allowed frontend origins?
- What are the allowed redirect URIs?
- What are the allowed logout redirect URIs?
- What custom domains should be trusted?
- Are localhost origins needed for development?
- Are staging and production domains separate?
- Are wildcard subdomains required?

Edge cases:

- Exact redirect URI matching is required for OAuth/OIDC hosted flows.
- Production browser-origin API-key usage is bound to registered origins/domains.
- Test credentials can be accepted more flexibly in sandbox deployments.
- Changing the primary base URL after activation must re-run collision and trusted-origin checks.

### 6.4 Auth Mode

Ask:

- Which Nexera validation mode should this project use?
- Do you want `central_session`, `local_jwt`, or `hybrid`?
- Should central validation be used on every protected backend request?
- Should local JWT verification be used for low-latency backend checks?
- In hybrid mode, which actions require central re-checks?

Mode meanings:

| Mode | Meaning | Best for |
| --- | --- | --- |
| `central_session` | Backend asks Nexera if the session/user/role/app is still active. | Fast integration and strongest live revocation behavior. |
| `local_jwt` | Backend verifies RS256 JWTs locally with Nexera JWKS. | Low-latency APIs that can tolerate short token lifetime windows. |
| `hybrid` | Verify JWT locally, then call Nexera for sensitive actions. | Balanced performance and live enforcement. |

### 6.5 Token And Session TTLs

Ask:

- What access token TTL did you configure?
- What ID token TTL did you configure?
- What refresh token TTL did you configure?
- Should mobile refresh tokens be returned in the response body?
- Should web refresh tokens stay in HttpOnly cookies?
- What session timeout should each role use for web?
- What session timeout should each role use for mobile?

Nexera limits to respect:

```yaml
accessTokenTtlSeconds:
  min: 300
  max: 3600
idTokenTtlSeconds:
  min: 300
  max: 3600
refreshTokenTtlSeconds:
  min: 3600
  max: 31536000
roleTimeoutUnits:
  - hours
  - days
  - months
```

Recommended local JWT access-token TTL:

- 5 to 15 minutes unless product policy explicitly chooses a different value.

---

## 7. Role Questions

Ask for every Nexera role configured in the application.

### 7.1 Role Inventory

- How many roles are configured?
- What is each role name?
- What is each public role ID?
- What is each role status: active or disabled?
- What is the internal role code, if visible?
- Should the target app ever use role code directly, or only public role ID?
- Which role is the default for signup?
- Can a user have accounts under multiple roles with the same email?
- Which route or UI entry point selects each role?

Important:

- Public integrations should use `publicRoleId` / `roleId`, not editable role codes.
- Nexera role code is generated, 4-digit, and non-editable.
- Same email can exist under different roles in the same application, but should remain unique inside one role.

### 7.2 Per-Role Auth Rules

For each role, ask:

- Does this role allow signup?
- Does this role require signup OTP verification?
- Does this role allow password login?
- Does this role allow passwordless login OTP?
- Does this role allow social login?
- What is the web session timeout value and unit?
- What is the mobile session timeout value and unit?
- Should disabling this role revoke active sessions?
- What backend permissions should this app map to the role?

Parameter shape:

```yaml
roles:
  - roleName: Customer
    publicRoleId: role_public_id
    status: active
    requireSignupOtp: true
    webSessionTimeoutValue: 10
    webSessionTimeoutUnit: hours
    mobileSessionTimeoutValue: 6
    mobileSessionTimeoutUnit: months
    appPermissions:
      - customer:read-own
      - customer:update-own
```

### 7.3 Common Role Examples

Ask which of these exist and which should be protected by Nexera:

- Admin
- Customer
- Vendor
- Delivery
- Customer support
- Manager
- Staff
- Partner
- Internal operator

Do not hard-code these role names. They are examples only.

---

## 8. Data Collection Questions

This section helps the agent reuse how the target app already collects data.

### 8.1 Signup Form Data

Ask or inspect:

- Where is the current signup form?
- What fields does the signup form collect?
- Which fields map directly to Nexera?
- Which fields belong in the target app database?
- Is role selected by route, dropdown, subdomain, invitation, admin choice, or hidden config?
- Is email normalized before submit?
- Are passwords validated on the frontend, backend, or both?
- Does signup create a local profile before or after Nexera succeeds?

Nexera public signup accepts:

```yaml
clientId: string
roleId: string
name: string
email: string
password: string
platform: web | mobile
returnTo: optional string
```

Fields outside this shape should be stored in the target app database after Nexera returns a stable user/session identity.

### 8.2 Login Form Data

Ask or inspect:

- Where is the current login form?
- Does the form know the role in advance?
- Is role selected by page, route, tab, domain, or dropdown?
- Does the app support email/password login?
- Does the app support passwordless OTP login?
- Does the app need social login buttons?
- Should failed login messages be generic or role-specific?

Nexera password login accepts:

```yaml
clientId: string
roleId: string
email: string
password: string
platform: web | mobile
```

### 8.3 OTP Data

Ask:

- Which roles require signup OTP?
- Which roles allow login OTP?
- What OTP input UI already exists?
- Should resend OTP be available?
- What is the retry/error UX?
- Should pending signup data be held only in Nexera, or mirrored locally after verification?

Nexera OTP routes use:

```yaml
clientId: string
roleId: string
email: string
code: string
platform: web | mobile
```

### 8.4 Local Profile Data

Ask:

- Does the target app have its own user/profile table?
- What is the local primary key?
- Which Nexera field should be stored as the external auth ID?
- Should the app store `sub`, `public_user_id`, `publicSessionId`, `publicRoleId`, or all of them?
- What additional profile fields are required before the user can use the app?
- Are there onboarding, KYC, vendor, delivery, or admin-specific profile tables?
- Should profile creation happen in the same request as signup success, or in a separate onboarding step?

Recommended local auth mapping:

```yaml
externalAuthProvider: nexera
nexeraSub: string
nexeraPublicUserId: string
nexeraPublicRoleId: string
nexeraClientId: string
email: string
roleName: string
localStatus: active | pending_profile | disabled
```

---

## 9. Public Endpoint Groups To Support

The generated `NexeraAuth.md` should include only the endpoint groups required by the chosen integration. The agent should still know the full public surface so it can avoid stale or invented route names.

### 9.1 Health, Discovery, JWKS, And OAuth/OIDC

Use for local JWT, hybrid, OIDC, readiness, and key discovery.

| Method | Route | Use |
| --- | --- | --- |
| GET | `/public/api/v1/health` | Public health check. |
| GET | `/public/api/v1/security/csrf` | Browser-readable CSRF token cookie and required header metadata. |
| GET | `/public/api/v1/.well-known/openid-configuration` | OIDC discovery. |
| GET | `/public/api/v1/clients/{clientId}/.well-known/openid-configuration` | Client-scoped discovery. |
| GET | `/public/api/v1/.well-known/jwks.json` | JWKS for RS256 verification. |
| GET | `/public/api/v1/oauth2/authorize` | Authorization-code flow with PKCE. |
| POST | `/public/api/v1/oauth2/token` | Code or refresh-token exchange. |
| GET | `/public/api/v1/oauth2/userinfo` | OIDC userinfo. |
| POST | `/public/api/v1/oauth2/revoke` | OAuth token revoke. |
| GET | `/public/api/v1/oauth2/jwks` | JWKS alias. |
| GET | `/public/api/v1/oauth2/signing-keys/status` | Public signing-key metadata. |
| POST | `/public/api/v1/oauth2/introspect` | API-key protected token introspection. |

### 9.2 Browser-Facing Role-User Auth

Use for custom frontend auth pages. Browser cookie flows must fetch `/public/api/v1/security/csrf` first and send the readable `nexera-csrf-token` value in `X-CSRF-Token` for browser `POST`, `PUT`, `PATCH`, and `DELETE` requests.

| Method | Route | Use |
| --- | --- | --- |
| POST | `/public/api/v1/users/signup` | Tenant-user signup. |
| POST | `/public/api/v1/users/signup/verify` | Signup OTP verification. |
| POST | `/public/api/v1/users/signup/resend-otp` | Resend signup OTP. |
| POST | `/public/api/v1/sessions/login` | Password login. |
| POST | `/public/api/v1/sessions/login/otp/request` | Request passwordless login OTP. |
| POST | `/public/api/v1/sessions/login/otp/verify` | Verify passwordless login OTP. |
| POST | `/public/api/v1/sessions/social/{provider}/complete` | Complete client-callback social signup/login. |
| GET | `/public/api/v1/users/me` | Current session/user context. |
| POST | `/public/api/v1/tokens/refresh` | Refresh session/token response. |
| POST | `/public/api/v1/sessions/logout` | Logout current session. |
| POST | `/public/api/v1/sessions/logout-all` | Logout all devices. |
| POST | `/public/api/v1/users/password/forgot` | Forgot password. |
| POST | `/public/api/v1/users/password/reset` | Reset password. |
| POST | `/public/api/v1/users/password/set` | Set first password for social-created account. |
| POST | `/public/api/v1/users/password/change` | Change password. |
| GET | `/public/api/v1/users/me/social/{provider}` | Current social link status. |
| POST | `/public/api/v1/users/me/social/{provider}/complete` | Complete client-callback account linking. |
| DELETE | `/public/api/v1/users/me/social/{provider}` | Unlink social provider. |
| POST | `/public/api/v1/users/email-change/request` | Request email change. |
| POST | `/public/api/v1/users/email-change/verify` | Verify email change. |
| POST | `/public/api/v1/users/email-change/otp/request` | Request email-change OTP. |
| POST | `/public/api/v1/users/email-change/otp/verify` | Verify email-change OTP. |
| DELETE | `/public/api/v1/users/me/delete-request` | Delete current tenant-user account. |
| POST | `/public/api/v1/users/me/delete-request` | Compatibility alias. |
| POST | `/public/api/v1/users/me/delete-request/otp/request` | Request account-deletion OTP. |
| POST | `/public/api/v1/users/me/delete-request/otp/verify` | Verify account-deletion OTP. |

### 9.3 Server-To-Server Validation

Use from the customer's backend only. API Key Secret must stay server-side.

Headers:

```http
X-Nexera-API-Key-ID: ...
X-Nexera-API-Key-Secret: ...
```

Supported alternatives in Nexera backend include HTTP Basic credentials and selected OAuth client-secret body fields, but the generated implementation should prefer headers unless the target stack has a strong reason not to.

| Method | Route | Required scope | Use |
| --- | --- | --- | --- |
| GET | `/public/api/v1/integration/api-key/validate` | API key | Credential and app metadata check. |
| POST | `/public/api/v1/integration/sessions/validate` | `sessions:validate` | Central session validation. |
| POST | `/public/api/v1/integration/tokens/validate` | `tokens:validate` | Central token validation. |
| GET | `/public/api/v1/integration/sessions/{publicSessionId}/status` | `sessions:validate` | Session status lookup. |
| GET | `/public/api/v1/integration/users/{sub}/status` | `users:status` | User status lookup. |
| POST | `/public/api/v1/integration/authorize` | `authorize` | Role/policy authorization check. |
| GET | `/public/api/v1/integration/health` | API key | Validation service health. |
| GET | `/public/api/v1/integration/application/status` | `apps:status` | App/billing/service status. |
| GET | `/public/api/v1/integration/revocations` | `revocations:read` | Revocation feed. |
| POST | `/public/api/v1/integration/revocations/check` | `revocations:read` | Single revocation check. |

### 9.4 Hosted UI Routes

Use if the developer wants Nexera-hosted auth pages instead of custom forms.

| Method | Route | Use |
| --- | --- | --- |
| GET | `/tenant/signup` | Hosted role-user signup page. |
| GET | `/tenant/signup/verify` | Hosted signup OTP page. |
| GET | `/tenant/login` | Hosted passwordless OTP login page. |

Hosted UI should preserve:

- `client_id` / `clientId`
- `role_id` / `roleId` / `publicRoleId`
- `returnTo`
- `auth_mode`
- `state`
- `nonce`
- `code_challenge`
- `code_challenge_method`
- `redirect_uri`

### 9.5 Developer Console Endpoints

These are public to the Nexera developer console, not normally needed inside a customer's app runtime.

Use only if the generated setup flow is meant to manage Nexera itself or if the developer explicitly provides a developer-console session.

Groups:

- Developer signup/login/session/profile.
- Developer applications.
- Application domains, origins, redirect URIs, logout redirect URIs.
- Tenant roles and tenant users.
- API keys.
- Email config and five templates.
- Social provider credential storage and client-domain callback verification.
- Billing and usage.
- Verification guide.

Developer auth and account routes:

| Method | Route | Use |
| --- | --- | --- |
| POST | `/api/developer/signup/request` | Developer signup request. |
| POST | `/api/developer/signup/verify` | Developer signup OTP verification. |
| POST | `/api/developer/signup/resend-otp` | Resend developer signup OTP. |
| POST | `/api/developer/sessions/login` | Developer password login. |
| POST | `/api/developer/sessions/login/otp/request` | Developer login OTP request. |
| POST | `/api/developer/sessions/login/otp/verify` | Developer login OTP verify. |
| GET | `/api/developer/overview` | Developer dashboard overview. |
| GET | `/api/developer/profile` | Developer profile. |
| PUT | `/api/developer/profile` | Developer profile update. |
| GET | `/api/developer/sessions` | Developer session list. |
| POST | `/api/developer/sessions/{publicSessionId}/revoke` | Revoke one developer session. |

Application management routes:

| Method | Route | Use |
| --- | --- | --- |
| GET | `/api/developer/applications` | List developer applications. |
| POST | `/api/developer/applications` | Create draft/configuring application. |
| GET | `/api/developer/applications/{appId}` | Application detail and setup progress. |
| PUT | `/api/developer/applications/{appId}` | Update application settings. |
| POST | `/api/developer/applications/{appId}/activate` | Activate app and reveal one-time credentials. |
| POST | `/api/developer/applications/{appId}/api-credentials/rotate` | Rotate primary live/test credentials. |
| POST | `/api/developer/applications/{appId}/api-credentials/verify` | Verify a one-time secret without revealing stored hash. |
| DELETE | `/api/developer/applications/{appId}` | Delete/archive application. |
| GET | `/api/developer/applications/{appId}/verification-guide` | App-specific middleware and endpoint metadata. |

Application child route families:

| Route family | Use |
| --- | --- |
| `/api/developer/applications/{appId}/urls/domains` | App domains and primary-domain management. |
| `/api/developer/applications/{appId}/tenant-roles` | Role list/create/update/delete. |
| `/api/developer/applications/{appId}/tenant-users` | Tenant-user list/create/status management. |
| `/api/developer/applications/{appId}/api-keys` | Additional scoped API keys. |
| `/api/developer/applications/{appId}/email-config` | App email config. |
| `/api/developer/applications/{appId}/email-config/template` | Five-template email setup. |
| `/api/developer/applications/{appId}/social-providers` | App-owned Google/Facebook/Apple provider config. |
| `/api/developer/applications/{appId}/billing` | App-scoped billing aliases. |
| `/api/developer/billing` | Tenant billing, usage, invoice, and restore routes. |

### 9.6 Internal Platform Admin Endpoints

Do not include these in a customer integration plan unless the developer is building Nexera itself.

Group:

- `/api/admin/...`

---

## 10. Social Login Questions

Ask:

- Which social providers are enabled in Nexera?
- Should the target app show Google, Facebook/Meta, Apple, or none?
- Are provider credentials already saved inside Nexera?
- Are client-domain callback URLs registered in the provider console?
- Are provider apps in test/development mode or production mode?
- Should social login create new users automatically?
- Should social login link to existing email/password users?
- For Facebook/Meta, should automatic email linking remain disabled unless explicitly enabled?
- How should the client backend complete social login and account linking after receiving the provider code?

Provider setup values:

```yaml
google:
  clientId: stored in Nexera
  clientSecret: stored in Nexera
  clientStartUrl: https://example.com/public/api/v1/sessions/social/google/start
  clientCallbackUrl: https://example.com/public/api/v1/sessions/social/google/callback
  nexeraCompleteUrl: https://nexera.example.invalid/public/api/v1/sessions/social/google/complete
facebook:
  clientId: stored in Nexera
  clientSecret: stored in Nexera
  clientStartUrl: https://example.com/public/api/v1/sessions/social/facebook/start
  clientCallbackUrl: https://example.com/public/api/v1/sessions/social/facebook/callback
  nexeraCompleteUrl: https://nexera.example.invalid/public/api/v1/sessions/social/facebook/complete
apple:
  clientId: stored in Nexera
  teamId: stored in Nexera
  keyId: stored in Nexera
  privateKey: stored in Nexera
  clientStartUrl: https://example.com/public/api/v1/sessions/social/apple/start
  clientCallbackUrl: https://example.com/public/api/v1/sessions/social/apple/callback
  nexeraCompleteUrl: https://nexera.example.invalid/public/api/v1/sessions/social/apple/complete
```

The customer app receives the provider callback on its own domain, then sends the authorization code and exact callback URL to Nexera. Nexera exchanges the code using the credentials saved in `ApplicationSocialProviders`. If the customer backend also sends provider credentials, Nexera must reject the request unless they match the saved credentials.

---

## 11. Backend Integration Questions

### 11.1 Central Session Validation

Ask if using `central_session` or `hybrid`:

- Where will the backend receive the user's session identity from: cookie, header, bearer token, request body, or frontend state?
- Does the frontend receive `publicSessionId` after login?
- Should the backend store `publicSessionId` in its own session store?
- Should every protected route call Nexera central validation?
- Which protected routes can cache validation briefly?
- Which routes must fail closed with no cache?
- What local role/permission checks happen after Nexera says the session is active?

Central validation request shape:

```yaml
publicSessionId: string
requiredPublicRoleIds: optional string[]
includeUser: true | false
includeRole: true | false
includeClaims: true | false
```

Implementation edge:

- Central validation must fail closed on inactive, expired, revoked, banned, disabled, service-stopped, billing-overdue, or wrong-role responses.

### 11.2 Local JWT Verification

Ask if using `local_jwt` or `hybrid`:

- Which backend library should verify RS256 JWTs?
- Where will access tokens be sent: `Authorization: Bearer`, cookie, or both?
- What issuer should be expected?
- What audience should be expected?
- Which claims does the app need?
- Should JWKS be cached, and for how long?
- How should unknown `kid` be handled?
- Which routes also need central introspection or revocation checks?

Claims to verify:

```yaml
iss: required
sub: required
aud: required
exp: required
iat: required
jti: required
token_type: access_token
public_role_id: required for role checks
public_session_id: required for hybrid/revocation checks
```

Implementation edge:

- Local verification means signature and claim verification, not just decoding.
- Already-issued local JWTs may stay valid until expiry unless the app also uses introspection or revocation checks.

### 11.3 Hybrid Sensitive Actions

Ask:

- Which actions are sensitive enough to require central re-checks?
- Should payment, profile update, delete account, admin mutation, KYC, vendor approval, or delivery assignment call central validation?
- Should revocation feed polling run in the background?
- Should revocation checks happen per request or only on sensitive actions?

### 11.4 API Key Storage

Ask:

- Where should `NEXERA_API_KEY_ID` and `NEXERA_API_KEY_SECRET` be stored?
- Is the app serverless? If yes, which platform secret manager should be used?
- Are separate live/test secrets required?
- Should the implementation include an API-key validation startup check?
- Should the agent rotate credentials, or only consume existing credentials?

Rules:

- Never expose API Key Secret to browser or mobile clients.
- Do not put API Key Secret in frontend `.env` files such as `VITE_*`, `NEXT_PUBLIC_*`, or `REACT_APP_*`.
- Test credentials should be restricted to development/sandbox flows.

---

## 12. Frontend Integration Questions

### 12.1 Custom UI Or Hosted UI

Ask:

- Should the target app use custom auth pages or Nexera hosted UI?
- Which existing pages should be reused?
- Which routes should be created or replaced?
- What happens after signup success?
- What happens after login success?
- What happens after logout?
- What happens when session validation fails while browsing?

### 12.2 Token And Session Storage

Ask:

- Is the frontend browser-based?
- Should sessions rely on HttpOnly cookies?
- Does the app need to read access tokens in JavaScript?
- For mobile, where should access and refresh tokens be stored?
- Should refresh be automatic on page load/API failure?
- How should logout clear local state?

Preferred web behavior:

- Keep refresh tokens in HttpOnly cookies.
- Avoid storing API secrets or refresh tokens in browser-visible storage.
- Keep frontend state as a view of `/public/api/v1/users/me` or backend session state.

### 12.3 Role-Based Routing

Ask:

- Which frontend routes require each role?
- Should role selection happen before login or after login?
- Should the URL encode role context?
- Should unauthorized users be redirected to login, dashboard, or a 403 page?
- Should disabled/service-stopped responses show a billing/service page?

### 12.4 Error Handling

Ask:

- How does the current UI display backend validation errors?
- Should the implementation show `details[]` when Nexera returns field errors?
- Should auth errors be generic for security?
- Should expired sessions auto-logout or prompt refresh?
- Should pending OTP and resend states survive refresh/back navigation?

---

## 13. Database Questions

### 13.1 Existing Database Access

Ask:

- Does the target project already have a database?
- Which database is it: MySQL, PostgreSQL, MongoDB, SQLite, Supabase, Firebase, Prisma, Drizzle, Sequelize, Mongoose, raw SQL, or other?
- Is the database connected locally?
- May I read schema/table/collection definitions?
- May I run read-only introspection commands?
- May I create migrations?
- May I apply migrations directly?
- Should I only write migration files and leave execution to you?
- Is there production data that requires a backfill plan?

If permission is not granted:

- Assume no database changes can be applied.
- Generate sample schemas and commands for the chosen database.
- Mark DB work as developer-run.

### 13.2 Local User Mapping Strategy

Ask:

- Does the app need a local user row for every Nexera user?
- Should the local row be created after signup verification, first login, webhook, or admin invite?
- Which local tables depend on user ID?
- Should the app support multiple Nexera roles per email?
- Should local uniqueness be by email, Nexera subject, or `(clientId, publicRoleId, email)`?
- Should local status mirror Nexera status or remain app-specific?

Recommended local table fields:

```yaml
id: local primary key
nexera_sub: unique external subject
nexera_public_user_id: stable public user id
nexera_public_role_id: role scope
nexera_client_id: application client id
email: normalized email
name: display name
role_name: app role label
status: active | pending_profile | disabled
created_at: timestamp
updated_at: timestamp
last_login_at: timestamp
```

### 13.3 Sample Database Outputs To Generate Later

`NexeraSetup.md` should choose one database path after the developer answers.

For MySQL, generate:

```sql
CREATE TABLE app_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nexera_sub VARCHAR(190) NOT NULL,
  nexera_public_user_id VARCHAR(190) NULL,
  nexera_public_role_id VARCHAR(190) NOT NULL,
  nexera_client_id VARCHAR(190) NOT NULL,
  email VARCHAR(255) NOT NULL,
  name VARCHAR(255) NULL,
  role_name VARCHAR(120) NULL,
  status ENUM('active', 'pending_profile', 'disabled') NOT NULL DEFAULT 'active',
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_app_users_nexera_sub (nexera_sub),
  KEY idx_app_users_role_email (nexera_public_role_id, email)
);
```

For PostgreSQL, generate:

```sql
CREATE TABLE app_users (
  id BIGSERIAL PRIMARY KEY,
  nexera_sub VARCHAR(190) NOT NULL UNIQUE,
  nexera_public_user_id VARCHAR(190),
  nexera_public_role_id VARCHAR(190) NOT NULL,
  nexera_client_id VARCHAR(190) NOT NULL,
  email VARCHAR(255) NOT NULL,
  name VARCHAR(255),
  role_name VARCHAR(120),
  status VARCHAR(40) NOT NULL DEFAULT 'active',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_app_users_role_email ON app_users (nexera_public_role_id, email);
```

For MongoDB, generate:

```js
db.app_users.createIndex({ nexera_sub: 1 }, { unique: true });
db.app_users.createIndex({ nexera_public_role_id: 1, email: 1 });
db.app_users.insertOne({
  nexera_sub: "sub_from_nexera",
  nexera_public_user_id: "public_user_id",
  nexera_public_role_id: "public_role_id",
  nexera_client_id: "client_id",
  email: "user@example.com",
  name: "Example User",
  role_name: "Customer",
  status: "active",
  last_login_at: new Date(),
  created_at: new Date(),
  updated_at: new Date()
});
```

Adjust these to the target project's migration/ORM style before writing files.

---

## 14. Email And Template Questions

Ask:

- Will this target app use Nexera default email delivery or custom app-owned email config?
- Are custom email settings already configured inside Nexera?
- Are all five templates configured?
- Do templates contain `{pushed_value}`?
- Should the target app show any email-template UI, or should that stay inside Nexera?
- Should auth emails use the target app's brand name/logo/colors?
- What sender/from address should users see?

Nexera current template set:

- Signup OTP.
- Login OTP.
- Forgot password.
- Email verification.
- Email change OTP.

Edge cases:

- Custom email is sending-only.
- Nexera should not read the developer's mailbox.
- Saved email credentials must be masked.
- Missing `{pushed_value}` should block template saves.
- Skipped custom email setup uses Nexera default delivery.

---

## 15. Billing, Service Status, And Usage Questions

Ask:

- Should the target app check Nexera application status before serving protected routes?
- Should service-stopped/billing-overdue responses block app access?
- What UI should be shown when Nexera reports service stopped?
- Does the app need to show usage, invoices, or billing state?
- Does the app need endpoint usage tracking locally, or only Nexera-side?

Implementation rules:

- Central validation re-checks app, tenant, billing, role, user, session, and service-stop state.
- Inactive validation responses should fail closed.
- Billing/service-stop states should not be treated like normal login errors.

---

## 16. Edge Cases To Ask And Implement

### 16.1 Application And Activation

- What should happen if the Nexera app is still draft/configuring?
- What should happen if the Nexera app is disabled?
- What should happen if the setup status is not active?
- What should happen if the app has no active role?
- What should happen if primary base URL or redirect URI is missing?
- Should the integration run a startup check against `/integration/api-key/validate`?

### 16.2 Credentials

- What should happen if API Key ID is missing?
- What should happen if API Key Secret is missing?
- What should happen if live credentials are used in local development?
- What should happen if test credentials are used in production?
- Should invalid credentials fail server startup or only protected auth requests?
- Should API-key validation errors be logged with redaction?

### 16.3 Roles And Users

- What should happen if a role is disabled after the user logs in?
- What should happen if a user is disabled, suspended, deleted, or locked?
- Should existing local users be backfilled with Nexera IDs?
- Should deleting a local profile delete the Nexera user, or only unlink locally?
- Should deleting a Nexera account cascade local data deletion?
- Can a user switch roles without logging out?

### 16.4 Sessions And Tokens

- What should happen if central validation is unavailable?
- What should happen if JWKS fetch fails?
- What should happen if `kid` is unknown?
- What should happen if an access token is expired but refresh is valid?
- What should happen if refresh-token reuse is detected?
- Should logout revoke only current session or all devices?
- Should mobile logout call a backend endpoint first?
- Should browser cookie mutations call Nexera directly with `X-CSRF-Token`, or should the target backend proxy them?

### 16.5 Social Login

- What should happen if provider credentials are not configured?
- What should happen if provider callback state is invalid?
- What should happen if a social email already exists under another role?
- Should social-created users set a password later?
- Should unlinking a provider be blocked when no password exists?
- How should provider-console test mode be handled?

### 16.6 Frontend

- What should happen on browser refresh after login?
- Should auth state be restored from `/users/me`, local backend session, or token decode?
- What should happen on back navigation during OTP?
- Should pending OTP pages preserve `clientId`, `roleId`, `returnTo`, and `platform`?
- How should field-level validation errors display?
- How should disabled/service-stopped state display?

### 16.7 Database

- What should happen if local user creation succeeds but Nexera login response handling fails?
- What should happen if Nexera succeeds but local DB insert fails?
- Should local DB writes be idempotent by `nexera_sub`?
- Should role-specific tables be created lazily or during migration?
- How should local records be reconciled when Nexera user email changes?

### 16.8 Ops

- What health checks should be added?
- What logs should be added?
- What alerts should exist for auth failures?
- What test credentials can be safely used in CI?
- Should staging smoke tests cover signup, OTP, login, refresh, logout, central validation, local JWT verification, and role disable?

---

## 17. `NexeraAuth.md` Phase Plan Template

Generate `NexeraAuth.md` with this section order.

### Phase 0: Repo Discovery

- Stack detected.
- Existing auth files.
- Existing database/migrations.
- Existing frontend auth routes/forms.
- Commands to run.
- Missing confirmations.

### Phase 1: Nexera App Profile

- Environment.
- Client ID.
- API key IDs.
- Auth mode.
- Token TTLs.
- Platform support.
- Base URL, origins, redirects, logout redirects.
- Whether settings were fetched or manually supplied.

### Phase 2: Role And Data Model

- Role list.
- Public role IDs.
- Per-role timeout and signup OTP rules.
- Local user/profile mapping.
- Database migration plan.

### Phase 3: Backend Implementation

- Env loading.
- Nexera client module.
- Central/local/hybrid middleware.
- Auth route replacements.
- Local user sync.
- Protected route role checks.
- Logout/refresh behavior.

### Phase 4: Frontend Implementation

- Signup/login/OTP/social pages.
- Auth service changes.
- Route guards.
- State/session restoration.
- Error handling.
- Role-specific navigation.

### Phase 5: Social Login And Hosted UI

- Enabled providers.
- Start URLs.
- Callback handling.
- Account linking/unlinking.
- Hosted UI fallback, if chosen.

### Phase 6: Database And Migration

- Migration files.
- Backfill strategy.
- Idempotency rules.
- Rollback notes.
- Permission status: read-only, migration-file-only, or direct apply.

### Phase 7: Verification

- Unit checks.
- Backend integration checks.
- Frontend build.
- Local smoke test.
- Nexera API-key validation check.
- Central validation test.
- Local JWT/JWKS verification test.
- Hybrid sensitive-action test.
- Staging gates.

### Phase 8: Launch Notes

- Required env variables.
- Required Nexera console settings.
- Provider-console callback URLs.
- Known limitations.
- Operational rollback.
- Owner checklist.

---

## 18. Minimal First Questions

When starting with a developer, ask only these first:

1. What target repo/path should I configure?
2. Should I make code changes directly or only generate `NexeraAuth.md`?
3. Is the app web, mobile, or both in Nexera?
4. Which validation mode did you choose: `central_session`, `local_jwt`, or `hybrid`?
5. Have you added Nexera credentials to `.env`, and may I run a read-only validation request?
6. How many roles are configured, and what are their public role IDs?
7. Does the target project already have a database, and may I inspect it?
8. Should Nexera replace the current auth system completely or run beside it during migration?

After those answers, inspect the repo and ask the next smallest set of questions needed for the next phase.
