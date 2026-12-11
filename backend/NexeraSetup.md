# NexeraSetup.md

You are a coding agent configuring Nexera authentication inside an unknown target project.

This file is standalone. Do not assume access to any internal planning file. Your job is to inspect the target project, ask the developer the required questions, optionally run read-only Nexera public API checks when credentials are available, and then create a project-specific `NexeraAuth.md` plan.

Do not create `NexeraAuth.md` until all required answers and repo observations have been collected.

---

## 1. Mission

Create a complete `NexeraAuth.md` implementation plan that lets another coding agent integrate Nexera auth into the target project with minimal follow-up.

The plan must cover:

- Target stack and repo structure.
- Nexera app identity and environment.
- Web, mobile, or both platform support.
- Validation mode: `central_session`, `local_jwt`, or `hybrid`.
- Role list, public role IDs, timeouts, and OTP behavior.
- Public Nexera endpoint usage.
- Backend auth middleware and route changes.
- Frontend auth flow changes, including browser CSRF token bootstrap and header injection.
- Database strategy, if the project has a database.
- Edge cases and verification checks.

Only after `NexeraAuth.md` is complete should you ask whether to start implementation.

---

## 2. Hard Rules

- This file is for a coding agent only.
- Do not depend on any separate `parameters.md` file.
- Do not use Nexera internal app-management routes.
- Do not use `/developer/...` routes.
- Do not use `/platform/admin/...` routes.
- Use only public customer-facing Nexera API routes listed in this file.
- Never ask the developer to paste secrets into chat.
- Ask the developer to put secrets in `.env`, `.env.local`, deployment secrets, or the target project's standard secret manager.
- Never write real secrets into markdown, source files, logs, screenshots, examples, or commits.
- Detect the target stack before choosing libraries, code style, file names, or database commands.
- Keep the database strategy database-agnostic until the project stack and DB are detected.
- Ask permission before reading database schema.
- Ask separate permission before making database changes.
- Match the target project's existing coding style, framework, file layout, API helper patterns, and test approach.
- If the project has existing auth, clarify whether Nexera replaces it fully or runs beside it temporarily.
- Fail closed in backend auth logic when Nexera validation fails, credentials are missing, app is inactive, role is disabled, user is disabled, billing/service status is stopped, or token verification is invalid.

---

## 3. Output Contract

You must create one file:

```text
NexeraAuth.md
```

Do not create this file until all required answers have been collected or explicitly marked as unknown/todo with the developer's approval.

`NexeraAuth.md` must include:

1. Repo discovery summary.
2. Stack and commands.
3. Nexera configuration answers.
4. Role matrix.
5. Public endpoint map to be used.
6. Backend implementation phases.
7. Frontend implementation phases.
8. Database plan.
9. Edge cases.
10. Verification plan.
11. Required env variables.
12. Open questions and blocked items.

---

## 4. Public Nexera API Surface

Use only these public/customer-facing routes.

### 4.0 URL Rule

Use this one base URL everywhere:

```env
NEXERA_AUTH_BASE_URL=https://nexera.example.invalid/public/api/v1
```

All API endpoints in this file are suffixes for that base URL. They must not include `/public/api/v1`.

```text
/health
/security/csrf
/integration/api-key/validate
/integration/application/config
/integration/revocations/check
/users/signup
```

Never include the versioned prefix again in endpoint suffixes. `NEXERA_AUTH_BASE_URL` already contains it.

Never derive Nexera API URLs from `window.location.origin`, the customer app URL, `APP_URL`, `FRONTEND_URL`, or the customer's primary base URL. Nexera validation calls go through `NEXERA_AUTH_BASE_URL`.

### 4.1 Health, Discovery, JWKS, OAuth, And OIDC

| Method | Route | Use |
| --- | --- | --- |
| GET | `/health` | Public health check. |
| GET | `/security/csrf` | Issues the browser-readable CSRF token cookie and returns the required header name. |
| GET | `/.well-known/openid-configuration` | OIDC discovery. |
| GET | `/clients/{clientId}/.well-known/openid-configuration` | Client-scoped discovery. |
| GET | `/.well-known/jwks.json` | JWKS for RS256 local verification. |
| GET | `/oauth2/authorize` | Authorization-code flow with PKCE. |
| POST | `/oauth2/token` | Authorization-code or refresh-token exchange. |
| GET | `/oauth2/userinfo` | OIDC userinfo. |
| POST | `/oauth2/revoke` | OAuth token revocation. |
| GET | `/oauth2/jwks` | JWKS alias. |
| GET | `/oauth2/signing-keys/status` | Public signing-key metadata. |
| POST | `/oauth2/introspect` | API-key protected token introspection. |

### 4.2 Browser-Facing Role-User Auth

These routes are for the customer app's browser/mobile auth flows. They do not require API Key Secret.

For browser cookie flows, call `GET /security/csrf` first. Then send the returned `nexera-csrf-token` value in the `X-CSRF-Token` header for every browser `POST`, `PUT`, `PATCH`, and `DELETE` request. Mobile clients that call public auth mutations directly should send `platform: "mobile"` where applicable; bearer, mobile, and API-key integration requests are not browser CSRF flows.

Frontend implementations must wire this automatically when custom browser auth pages are implemented. Add a reusable CSRF helper, request interceptor, API wrapper, or equivalent existing-stack pattern that fetches the CSRF cookie before the first auth mutation and attaches `X-CSRF-Token` to all cookie-based state-changing auth requests. Do not make each page remember this manually.

| Method | Route | Use |
| --- | --- | --- |
| POST | `/users/signup` | Tenant-user signup. |
| POST | `/users/signup/verify` | Signup OTP verification. |
| POST | `/users/signup/resend-otp` | Resend signup OTP. |
| POST | `/sessions/login` | Email/password login. |
| POST | `/sessions/login/otp/request` | Request passwordless login OTP. |
| POST | `/sessions/login/otp/verify` | Verify passwordless login OTP. |
| POST | `/sessions/passkeys/login/options` | Request tenant-application WebAuthn/passkey login options. |
| POST | `/sessions/passkeys/login/verify` | Verify tenant-application WebAuthn/passkey login response. |
| POST | `/sessions/mfa/totp/verify` | Complete a tenant-application authenticator-app 2FA challenge. |
| POST | `/sessions/mfa/totp/enrollment/options` | Request required first-login authenticator-app setup options. |
| POST | `/sessions/mfa/totp/enrollment/verify` | Verify required authenticator-app setup and issue the session. |
| POST | `/sessions/social/{provider}/complete` | Complete client-callback social signup/login with a provider authorization code. |
| GET | `/users/me` | Current user/session context. |
| POST | `/tokens/refresh` | Refresh session/token response. |
| POST | `/sessions/logout` | Logout current session. |
| POST | `/sessions/logout-all` | Logout all devices. |
| POST | `/users/password/forgot` | Forgot password. |
| POST | `/users/password/reset` | Reset password. |
| POST | `/users/password/set` | Set first password for social-created account. |
| POST | `/users/password/change` | Change password. |
| GET | `/users/me/social/{provider}` | Current social link status. |
| POST | `/users/me/social/{provider}/complete` | Complete client-callback account linking with a provider authorization code. |
| DELETE | `/users/me/social/{provider}` | Unlink social provider. |
| GET | `/users/me/passkeys` | List the current tenant-app user's active passkeys. |
| POST | `/users/me/passkeys/register/options` | Request tenant-application WebAuthn/passkey registration options. |
| POST | `/users/me/passkeys/register/verify` | Verify and save a new tenant-application passkey. |
| PATCH | `/users/me/passkeys/{publicPasskeyId}` | Rename a tenant-application passkey. |
| DELETE | `/users/me/passkeys/{publicPasskeyId}` | Revoke a tenant-application passkey. |
| GET | `/users/me/mfa/totp` | Read authenticator-app 2FA policy and factor status. |
| POST | `/users/me/mfa/totp/enrollment/options` | Request tenant-application authenticator-app setup options. |
| POST | `/users/me/mfa/totp/enrollment/verify` | Verify tenant-application authenticator-app setup. |
| POST | `/users/me/mfa/totp/recovery-codes/rotate` | Rotate authenticator-app recovery codes. |
| DELETE | `/users/me/mfa/totp` | Disable authenticator-app 2FA for the current tenant-app user. |
| POST | `/users/email-change/request` | Request email change. |
| POST | `/users/email-change/verify` | Verify email change. |
| POST | `/users/email-change/otp/request` | Request email-change OTP. |
| POST | `/users/email-change/otp/verify` | Verify email-change OTP. |
| DELETE | `/users/me/delete-request` | Delete current tenant-user account. |
| POST | `/users/me/delete-request` | Compatibility alias. Prefer DELETE. |
| POST | `/users/me/delete-request/otp/request` | Request account-deletion OTP. |
| POST | `/users/me/delete-request/otp/verify` | Verify account-deletion OTP. |

### 4.3 Server-To-Server Validation

These routes are for the customer's backend only. API Key Secret must never be exposed to frontend or mobile clients.

| Method | Route | Required scope | Use |
| --- | --- | --- | --- |
| GET | `/integration/api-key/validate` | API key | Read-only credential/app metadata check. |
| POST | `/integration/sessions/validate` | `sessions:validate` | Central session validation. |
| POST | `/integration/tokens/validate` | `tokens:validate` | Central token validation. |
| GET | `/integration/sessions/{publicSessionId}/status` | `sessions:validate` | Session status lookup. |
| GET | `/integration/users/{sub}/status` | `users:status` | User status lookup. |
| POST | `/integration/authorize` | `authorize` | Role/policy authorization check. |
| GET | `/integration/health` | API key | Validation service health. |
| GET | `/integration/application/status` | `apps:status` | App/billing/service status. |
| GET | `/integration/application/config` | `apps:status` | Setup config for coding-agent integration planning. |
| GET | `/integration/revocations` | `revocations:read` | Revocation feed. |
| POST | `/integration/revocations/check` | `revocations:read` | Single revocation check. |

Preferred API-key headers:

```http
X-Nexera-API-Key-ID: ...
X-Nexera-API-Key-Secret: ...
```

### 4.4 Webhooks And Realtime

Nexera emits durable auth events for public auth, OAuth/OIDC, and integration endpoints. Events are stored in MySQL, delivered to configured webhooks, and published to realtime sockets when a matching client is connected.

Webhook management is developer-authenticated:

| Method | Route | Use |
| --- | --- | --- |
| GET | `/developer/applications/{appId}/webhooks` | List app webhooks. |
| POST | `/developer/applications/{appId}/webhooks` | Create a webhook endpoint and reveal its signing secret once. |
| GET | `/developer/applications/{appId}/webhooks/{webhookId}` | Read webhook config. |
| PATCH | `/developer/applications/{appId}/webhooks/{webhookId}` | Update URL, name, event filters, or status. |
| POST | `/developer/applications/{appId}/webhooks/{webhookId}/disable` | Disable a webhook. |
| DELETE | `/developer/applications/{appId}/webhooks/{webhookId}` | Delete a webhook. |
| POST | `/developer/applications/{appId}/webhooks/{webhookId}/rotate-secret` | Rotate and reveal the new signing secret once. |
| POST | `/developer/applications/{appId}/webhooks/{webhookId}/test` | Queue a signed test delivery. |
| GET | `/developer/applications/{appId}/webhooks/deliveries` | List delivery attempts. |
| POST | `/developer/applications/{appId}/webhooks/deliveries/{deliveryId}/redeliver` | Queue a delivery retry. |

Webhook signatures use `X-Nexera-Signature: t={unix_timestamp},v1={hmac_sha256}` where the HMAC payload is `{timestamp}.{raw_json_body}` and the secret is the one-time `whsec_...` value.

Realtime sockets are available at:

```text
wss://nexera.example.invalid/public/api/v1/realtime/socket
```

Session clients authenticate with the existing Nexera access cookie or a bearer/access-token query value. Server-side app listeners can authenticate with API-key headers or Basic auth. Send `{"type":"replay","lastEventId":"evt_..."}` after reconnecting to fetch missed events. Redis provisions exist in env, but Redis is bypassed by default; MySQL remains the durable event source.

### 4.5 Hosted UI Routes

Use these only if the developer chooses Nexera-hosted UI instead of custom forms.

| Method | Route | Use |
| --- | --- | --- |
| GET | `/tenant/signup` | Hosted role-user signup page. |
| GET | `/tenant/login` | Hosted passwordless OTP login page. |

Hosted UI query parameters may include:

- `client_id` or `clientId`
- `role_id`, `roleId`, or `publicRoleId`
- `returnTo`
- `auth_mode`
- `state`
- `nonce`
- `code_challenge`
- `code_challenge_method`
- `redirect_uri`

---

## 5. Forbidden Nexera Routes

Do not use Nexera developer-console, app-management, or platform-admin routes in customer app integration plans.

Those routes are for Nexera's own console or internal operators and are intentionally not listed in this setup guide. A customer app integration should consume only public auth, hosted UI, OIDC/JWKS/OAuth, and server-to-server validation endpoint suffixes.

---

## 6. First Message To The Developer

Start by asking only this batch:

1. What target repo/path should I configure?
2. Should I create only `NexeraAuth.md`, or should I also implement after the plan is complete and approved?
3. Is your Nexera app configured for web, mobile, or both?
4. Which validation mode did you choose in Nexera: `central_session`, `local_jwt`, or `hybrid`?
5. Where should Nexera credentials live for this project: `.env`, deployment secret manager, local shell only, or another project-specific config path?
6. May I create blank Nexera credential placeholders or tell you the exact secret-manager keys to add, then pause until you confirm they are filled?
7. May I run the read-only Nexera setup config request against your app credentials after you confirm they are available?
8. Does the target project already have a database, and may I inspect its schema read-only?
9. Should Nexera replace the current auth system completely or run beside it during migration?

After this first batch, inspect the repo before asking the next questions.

---

## 7. Repo Discovery Workflow

Inspect the target repo using read-only commands first.

Look for:

- Language and framework.
- Backend entrypoint.
- Frontend entrypoint.
- Package manager.
- Existing auth code.
- Existing API client.
- Existing route guards.
- Existing database config.
- Existing migration files.
- Existing user/profile tables or collections.
- Existing tests.
- Env-loading path.
- Deployment/serverless platform files.

Common detection files:

| Stack | Files to inspect |
| --- | --- |
| Node/Express/Fastify/Nest | `package.json`, `server.js`, `app.js`, `src`, `routes`, `controllers`, `middleware` |
| Next.js | `package.json`, `next.config.*`, `app`, `pages`, `middleware.*`, `src/app/api` |
| React/Vite/SPA | `package.json`, `vite.config.*`, `src`, `src/services`, `src/routes`, `src/context` |
| Python/Django | `manage.py`, `settings.py`, `urls.py`, `requirements.txt`, `pyproject.toml` |
| Python/FastAPI/Flask | `main.py`, `app.py`, `requirements.txt`, `pyproject.toml`, routers/blueprints |
| Laravel/PHP | `composer.json`, `routes/web.php`, `routes/api.php`, `app/Http`, `database/migrations` |
| Rails | `Gemfile`, `config/routes.rb`, `app/controllers`, `db/migrate` |
| Spring Boot | `pom.xml`, `build.gradle`, `src/main/java`, `application.yml` |
| .NET | `.csproj`, `Program.cs`, `Startup.cs`, `appsettings.json` |
| Go | `go.mod`, `cmd`, `internal`, `main.go`, router/middleware files |
| Mobile | `pubspec.yaml`, `android`, `ios`, `package.json`, `App.tsx`, native auth storage files |

Do not choose implementation libraries until this inspection is complete.

---

## 8. Stack Questions After Discovery

Ask only the questions not answered by code inspection:

- What backend framework should I modify?
- What frontend framework should I modify?
- Is the backend long-running, serverless, edge runtime, or mixed?
- What package manager should I use?
- What command runs backend tests?
- What command runs frontend tests or build?
- What command runs database migrations?
- Should generated code be JavaScript, TypeScript, Python, Java, C#, Go, PHP, Ruby, Dart, or another language?
- Should I match an existing auth middleware/helper pattern?
- Should I preserve any legacy login during migration?

---

## 9. Nexera Credentials And Env Questions

Ask the developer to add credentials to env, not chat.

Credential setup flow:

1. Detect the project's existing secret pattern before editing anything.
2. If the project uses `.env`, `.env.local`, `.env.development`, or similar local env files, add blank Nexera placeholders in the same style as the project.
3. If the project is serverless or does not use env files, do not force an `.env` file. Ask which platform owns secrets and provide exact key names for that platform.
4. Pause planning until the developer confirms the credentials are filled in the local env file, active shell, or platform secret manager.
5. Resume planning by running the read-only setup config fetch, then prefill all values returned by Nexera.

Blank local placeholder example:

```env
NEXERA_AUTH_BASE_URL=https://nexera.example.invalid/public/api/v1
NEXERA_API_KEY_ID=
NEXERA_API_KEY_SECRET=
NEXERA_ENVIRONMENT=production
NEXERA_AUTH_MODE=
```

Minimum server-side env values:

```env
NEXERA_AUTH_BASE_URL=https://nexera.example.invalid/public/api/v1
NEXERA_API_KEY_ID=nexera_live_or_test_api_key_id
NEXERA_API_KEY_SECRET=secret_value_from_one_time_reveal
NEXERA_ENVIRONMENT=production
NEXERA_AUTH_MODE=central_session
```

Optional server-side endpoint suffix values:

```env
NEXERA_SETUP_CONFIG_PATH=/integration/application/config
NEXERA_API_KEY_VALIDATE_PATH=/integration/api-key/validate
NEXERA_APPLICATION_STATUS_PATH=/integration/application/status
NEXERA_SESSION_VALIDATE_PATH=/integration/sessions/validate
NEXERA_TOKEN_VALIDATE_PATH=/integration/tokens/validate
NEXERA_CSRF_PATH=/security/csrf
```

For local JWT or hybrid:

```env
NEXERA_ISSUER=https://nexera.example.invalid
NEXERA_JWKS_PATH=/.well-known/jwks.json
NEXERA_INTROSPECTION_PATH=/oauth2/introspect
NEXERA_REVOCATION_FEED_PATH=/integration/revocations
```

Do not add separate browser-client or token-audience env values. Fetch both from `/integration/application/config` using the API key and secret, then use `authClient.clientId` for browser/mobile auth request bodies and `authClient.audience` for local JWT verification. When test credentials are used, the same endpoint still returns the application client/audience to use, plus credential metadata and test-data context.

Do not use CSRF as the test-vs-production check. CSRF proves that a browser mutation came from a page that could read the CSRF cookie; it does not prove billing mode or credential mode. Use `/integration/application/config` or `/integration/api-key/validate` and read `security.environmentGuard` to confirm `applicationEnvironment`, `credentialEnvironment`, and whether the credential is a test credential. Nexera uses one `DB_NAME`; test-vs-production is credential and row-marker based.

Ask:

- Are these names acceptable for your stack, or should I adapt them to the existing env naming style?
- Do you need separate live and test variables?
- Should the implementation support switching between test and live by env?
- Should missing Nexera credentials fail server startup or only fail protected auth requests?
- Are you using deployment secrets, Docker secrets, Vercel/Netlify/Railway/Render secrets, Kubernetes secrets, or plain `.env`?
- If the app is serverless, can I read the local platform config and tell you the exact commands or dashboard keys needed?

Serverless and no-`.env` projects:

- Vercel: use project environment variables or `vercel env pull` if the developer approves and the CLI is already authenticated.
- Netlify: use site environment variables or `netlify env:list` / `netlify env:get` if the developer approves and the CLI is already authenticated.
- Cloudflare Workers/Pages: use Wrangler secrets or `.dev.vars` for local-only testing if that is already the project pattern.
- AWS Lambda/SST/Serverless Framework: use the existing IaC secret mechanism, parameter store, or deployment env config.
- Azure/GCP/Firebase/Supabase/Render/Railway/Fly: follow the existing project config and secret store.

Creative read-only fetch options when there is no env file:

1. Prefer a temporary shell session where the developer exports values locally, then run the setup config curl without writing secrets to disk.
2. If the platform CLI can inject env into a command, use that pattern with permission, for example a platform-specific `env pull`, `env exec`, or local dev command.
3. If the target project has a secure secret loader helper, run a tiny read-only script through that existing loader and print only the non-secret setup config response.
4. If none of the above is possible, ask the developer to run the curl command locally and paste only the sanitized JSON response without API key values or secrets.

Never put `NEXERA_API_KEY_SECRET` in frontend env variables such as:

- `VITE_*`
- `NEXT_PUBLIC_*`
- `REACT_APP_*`
- public mobile config bundles

---

## 10. Read-Only Nexera Fetch Commands

Run these only after the developer confirms credentials are available through the target project's env file, secret manager, active shell, or approved platform CLI flow and gives permission.

Use the target project's shell and env-loading style when possible. If running manually, adapt these commands.

Before running these commands, confirm `NEXERA_AUTH_BASE_URL` points to the Nexera auth server, for example:

```bash
NEXERA_AUTH_BASE_URL="https://nexera.example.invalid/public/api/v1"
```

Do not replace that host with the customer's app domain unless the customer intentionally built a backend proxy to Nexera and confirms the proxy URL.

### 10.1 Application Setup Config

Run this first when the developer permits a read-only Nexera fetch. Use it to prefill the app identity, platform, validation mode, token TTLs, role public IDs, per-role OTP/timeout settings, social-provider status, and endpoint paths.

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS \
  -H "X-Nexera-API-Key-ID: ${NEXERA_API_KEY_ID}" \
  -H "X-Nexera-API-Key-Secret: ${NEXERA_API_KEY_SECRET}" \
  "${NEXERA_AUTH_BASE_URL}/integration/application/config"
```

Use the response to reduce follow-up questions. Ask the developer only for values that are missing, ambiguous, project-specific, or intentionally overridden in the target app.

Expected response shape:

```yaml
success: true
data:
  authClient:
    clientId: nexera_client_...
    audience: nexera_client_...
    credentialEnvironment: staging
    credentialSource: sandbox_application_api_key
    testCredential: true
    resolvedFrom: test_api_key_credentials
  application:
    clientId: nexera_client_...
    audience: nexera_client_...
    name: Example App
    environment: production
    platform: both
    authMode: hybrid
    allowCentralValidation: true
    issueJwtAccessTokens: true
    accessTokenTtlSeconds: 900
    refreshTokenTtlSeconds: 2592000
  roles:
    - publicRoleId: nexera_role_...
      roleName: Customer
      status: active
      requireSignupOtp: true
      totpMfaPolicy: optional
      webSessionTimeout:
        value: 10
        unit: hours
      mobileSessionTimeout:
        value: 6
        unit: months
  socialProviders:
    - provider: google
      configured: true
      startPath: /sessions/social/google/start
      callbackPath: /sessions/social/google/callback
      startUrl: https://example.com/public/api/v1/sessions/social/google/start
      callbackUrl: https://example.com/public/api/v1/sessions/social/google/callback
      completePath: /sessions/social/google/complete
      completeUrl: https://nexera.example.invalid/public/api/v1/sessions/social/google/complete
  integration:
    authBaseUrl: https://nexera.example.invalid/public/api/v1
    authClient:
      clientId: nexera_client_...
      audience: nexera_client_...
      testCredential: true
    csrf:
      enabled: true
      endpointPath: /security/csrf
      endpointUrl: https://nexera.example.invalid/public/api/v1/security/csrf
      cookieName: nexera-csrf-token
      headerName: X-CSRF-Token
      requiredFor: browser_cookie_state_changing_requests
    paths:
      setupConfig: /integration/application/config
      apiKeyValidate: /integration/api-key/validate
      csrf: /security/csrf
      mfaTotpLoginVerify: /sessions/mfa/totp/verify
      mfaTotpEnrollmentOptions: /sessions/mfa/totp/enrollment/options
      mfaTotpEnrollmentVerify: /sessions/mfa/totp/enrollment/verify
      userTotpStatus: /users/me/mfa/totp
      userTotpEnrollmentOptions: /users/me/mfa/totp/enrollment/options
      userTotpEnrollmentVerify: /users/me/mfa/totp/enrollment/verify
      userTotpRecoveryCodesRotate: /users/me/mfa/totp/recovery-codes/rotate
      userTotpDisable: /users/me/mfa/totp
    mfa:
      totp:
        publicOnly: true
        dashboardLoginSupported: false
        algorithm: SHA1
        digits: 6
        periodSeconds: 30
        policies:
          - off
          - optional
          - required
  security:
    environmentGuard:
      runtimeDatabaseMode: production
      applicationEnvironment: production
      credentialEnvironment: production
      credentialSource: application_primary_credentials
      testCredential: false
      productionCredential: true
      productionTrafficAllowed: true
    testDataContext:
      enabled: false
      retentionDays:
      headerName:
      bodyField:
      token:
```

### 10.2 API Key Validation

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS \
  -H "X-Nexera-API-Key-ID: ${NEXERA_API_KEY_ID}" \
  -H "X-Nexera-API-Key-Secret: ${NEXERA_API_KEY_SECRET}" \
  "${NEXERA_AUTH_BASE_URL}/integration/api-key/validate"
```

This can confirm:

- Credential validity.
- Credential source.
- Credential environment and whether the credential is test or production.
- Test-data context through `security.testDataContext`; pass it to browser auth mutations when using test credentials so test-created users and their child auth rows can be marked for seven-day cleanup.
- Auth client metadata through `authClient` and `security.authClient`; use its `clientId` and `audience` instead of env values.
- Application name.
- App type/client type.
- Primary base URL.
- Status, setup status, service status.
- Environment.
- API-key scopes.

### 10.3 Public Health

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS "${NEXERA_AUTH_BASE_URL}/health"
```

### 10.3.1 Browser CSRF Token

Use this when testing browser cookie flows. The response sets `nexera-csrf-token`; send that same value in `X-CSRF-Token` for browser state-changing requests.

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -i -sS "${NEXERA_AUTH_BASE_URL}/security/csrf"
```

### 10.4 OIDC Discovery

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS "${NEXERA_AUTH_BASE_URL}/.well-known/openid-configuration"
```

### 10.5 Client-Scoped OIDC Discovery

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS "${NEXERA_AUTH_BASE_URL}/clients/<authClient.clientId>/.well-known/openid-configuration"
```

### 10.6 JWKS

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS "${NEXERA_AUTH_BASE_URL}/.well-known/jwks.json"
```

### 10.7 Central Session Validation Smoke Check

Run only if the developer has a test `publicSessionId`.

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS \
  -X POST \
  -H "Content-Type: application/json" \
  -H "X-Nexera-API-Key-ID: ${NEXERA_API_KEY_ID}" \
  -H "X-Nexera-API-Key-Secret: ${NEXERA_API_KEY_SECRET}" \
  -d '{"publicSessionId":"replace_with_test_public_session_id","includeUser":true,"includeRole":true,"includeClaims":true}' \
  "${NEXERA_AUTH_BASE_URL}/integration/sessions/validate"
```

### 10.8 Token Validation Smoke Check

Run only if the developer has a test access token.

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS \
  -X POST \
  -H "Content-Type: application/json" \
  -H "X-Nexera-API-Key-ID: ${NEXERA_API_KEY_ID}" \
  -H "X-Nexera-API-Key-Secret: ${NEXERA_API_KEY_SECRET}" \
  -d '{"token":"replace_with_test_access_token","token_type_hint":"access_token","includeClaims":true}' \
  "${NEXERA_AUTH_BASE_URL}/integration/tokens/validate"
```

### 10.9 Application Status

```bash
NEXERA_AUTH_BASE_URL="${NEXERA_AUTH_BASE_URL%/}"
curl -sS \
  -H "X-Nexera-API-Key-ID: ${NEXERA_API_KEY_ID}" \
  -H "X-Nexera-API-Key-Secret: ${NEXERA_API_KEY_SECRET}" \
  "${NEXERA_AUTH_BASE_URL}/integration/application/status"
```

Important: the coding agent should fetch whatever Nexera exposes through public server-to-server endpoints before asking the developer manually.

Public fetch behavior:

- Use `NEXERA_API_KEY_ID` and `NEXERA_API_KEY_SECRET` for server-to-server fetches.
- Do not use the browser auth client identifier alone as a server credential.
- `/integration/application/config` should be used first to prefill setup planning data, including the browser auth client ID and local JWT audience.
- `/integration/api-key/validate` can confirm credential validity, credential environment, and basic app metadata.
- `/integration/application/status` can confirm active/inactive app, billing, and service status.
- OIDC discovery and JWKS can confirm issuer, token, and verification metadata.
- `/security/csrf` can confirm browser CSRF wiring, but it is not a production billing or credential-mode check.

---

## 11. Nexera App Questions

Ask after repo discovery and optional read-only API checks. If `/integration/application/config` already returned a value, record it and ask only for confirmation or project-specific overrides.

### 11.1 Application Identity

- What is the Nexera application name?
- What is the environment: `development`, `staging`, or `production`?
- What is the live API Key ID?
- What is the test API Key ID, if any?
- Should the target project use live credentials, test credentials, or both?
- Is the app status active?
- Is the setup status active?
- Is the service status active?

### 11.2 Platform Support

- Is this app configured for web, mobile, or both?
- If web, what frontend origins are allowed?
- If mobile, which platforms are supported: iOS, Android, React Native, Flutter, native, or other?
- If both, should web and mobile share backend auth logic or use separate session/token handling?
- Should web refresh tokens remain HttpOnly cookies?
- Should browser POST/PUT/PATCH/DELETE calls send `X-CSRF-Token` directly to Nexera or through the target backend?
- Do not ask whether browser CSRF should be implemented. It is required for custom web auth; only ask whether the frontend should fetch the token directly from Nexera or through the target backend/proxy.
- Should mobile refresh tokens be returned in the response body and stored in secure device storage?

### 11.3 URLs

- What is the primary base URL?
- Are localhost origins needed for development?
- Are staging and production domains separate?
- Are custom domains or subdomains used?

### 11.4 Auth Mode

Ask which one applies:

- `central_session`: backend calls Nexera to validate live session state.
- `local_jwt`: backend verifies RS256 JWTs locally using JWKS.
- `hybrid`: backend verifies JWTs locally and calls Nexera for sensitive actions.

Ask:

- Which mode is configured in Nexera?
- Should this project implement only that mode, or support switching by env?
- For hybrid, which actions require central re-checks?
- For local JWT, what maximum stale-access window is acceptable after logout/ban/service-stop?

### 11.5 Token TTLs

Ask:

- What is the access token TTL?
- What is the ID token TTL?
- What is the refresh token TTL?
- Should ID tokens be used at all?
- Should revocation feed support be enabled?

Nexera safe limits:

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
```

Recommended local JWT access-token TTL:

- 5 to 15 minutes unless the developer explicitly confirms a different policy.

---

## 12. Role Questions

Use the `roles` array from `/integration/application/config` first. Ask these questions only for fields that are missing from the response, ambiguous in the target app, or mapped to local application behavior.

### 12.1 Role Inventory

- How many roles are configured?
- What is each role name?
- What is each public role ID?
- What is each role status: active or disabled?
- Which frontend route or UI entry point maps to each role?
- Can the same email exist under multiple roles?
- Should the target app ever display role names to users?

Do not depend on editable role codes. Public integrations should use `roleId` / `publicRoleId`.

### 12.2 Per-Role Rules

For each role:

- Does this role allow signup?
- Does this role allow email/password login?
- Does this role allow passwordless login OTP?
- Does this role allow social login?
- What is this role's `totpMfaPolicy`: `off`, `optional`, or `required`?
- Should authenticator-app 2FA setup be offered in account settings when policy is `optional`?
- What local app permissions should this role receive?
- Should disabling this role immediately block active sessions?

Record answers like:

```yaml
roles:
  - roleName: Customer
    publicRoleId: nexera_role_...
    status: active
    allowSignup: true
    requireSignupOtp: true
    allowPasswordLogin: true
    allowPasswordlessOtp: false
    allowSocialLogin: true
    totpMfaPolicy: optional
    allowTotpSetup: true
    webSessionTimeoutValue: 10
    webSessionTimeoutUnit: hours
    mobileSessionTimeoutValue: 6
    mobileSessionTimeoutUnit: months
    localPermissions:
      - customer:read-own
      - customer:update-own
```

Example role names only:

- Admin
- Customer
- Vendor
- Delivery
- Customer support
- Manager
- Staff
- Partner

Do not hard-code these names unless the developer confirms them.

---

## 13. Auth Flow Questions

### 13.1 Signup

- Should signup use Nexera custom API calls or hosted UI?
- Which page/form currently collects signup data?
- What fields are collected?
- Which fields map to Nexera: `name`, `email`, `password`, `clientId`, `roleId`, `platform`?
- Which fields belong only in the local database?
- Does role come from route, subdomain, dropdown, invitation, hidden config, or admin choice?
- If signup OTP is required, the OTP page must live inside the customer application.
- Should local profile creation happen after Nexera signup success, after OTP verification, or after first login?

Nexera signup body:

```yaml
clientId: string
roleId: string
name: string
email: string
password: string
confirmPassword: string
platform: web | mobile
returnTo: optional string
```

Client UI requirement:

- Collect `password` and `confirmPassword` on the signup screen.
- Validate both fields before submit: 8-128 chars, at least one uppercase letter, one lowercase letter, and one number.
- When `/users/signup` returns `verificationRequired: true`, keep the user in the same application screen and reveal an OTP input there.
- Submit that OTP from the customer application to `/users/signup/verify`.
- Do not redirect to a Nexera-hosted OTP URL and do not expect Nexera signup emails to include a verification link.

### 13.2 Login

- Should login use email/password, passwordless OTP, social login, or multiple methods?
- Does the login form know the role in advance?
- Should users choose a role during login?
- What happens after login success?
- What happens after wrong password, disabled role, disabled user, inactive app, or service-stopped response?

Nexera password login body:

```yaml
clientId: string
roleId: string
email: string
password: string
platform: web | mobile
```

### 13.3 OTP

- Which roles require signup OTP?
- Which roles allow login OTP?
- Should resend OTP be available?
- How should invalid/expired code errors display?
- Should OTP state survive refresh/back navigation?

Nexera OTP verification body:

```yaml
clientId: string
roleId: string
email: string
code: string
platform: web | mobile
```

Signup OTP emails contain the code only. Nexera does not send a hosted verification link for role-user signup, and `/tenant/signup/verify` must not be used as the customer OTP entry page.

### 13.4 Passkeys

- Should users be allowed to register passkeys after their first successful login?
- Should login offer email/password, OTP, social login, passkeys, or multiple methods?
- For web, is the login page served from the customer domain or a reverse-proxied/custom auth domain registered on the Nexera application?
- For mobile, which first-party credential APIs are used: iOS AuthenticationServices/passkeys, Android Credential Manager, React Native bridge, Flutter plugin, or another wrapper?
- Are associated domains / Digital Asset Links configured so the platform authenticator can create credentials for the chosen RP ID?
- Which origins are registered on the Nexera application for passkey verification?
- Should passkey registration be blocked until email is verified? Recommended: yes.
- Should users be able to rename and revoke passkeys from account settings? Recommended: yes.

Passkey login is WebAuthn/FIDO2 for tenant-owned applications and their customer users. Nexera dashboard/admin/developer login does not use these passkey routes. Nexera stores the credential ID, public key, counter, RP ID, origin, and device metadata. Face ID, Touch ID, fingerprint, device PIN, or biometric templates stay inside the user's platform authenticator and are never sent to Nexera.

Nexera passkey login bodies:

```yaml
# POST /sessions/passkeys/login/options
clientId: string
roleId: string
email: string
platform: web | mobile

# POST /sessions/passkeys/login/verify
clientId: string
roleId: string
email: string
platform: web | mobile
response: WebAuthn assertion response
```

Nexera passkey registration bodies, after the user is signed in:

```yaml
# POST /users/me/passkeys/register/options
platform: web | mobile

# POST /users/me/passkeys/register/verify
name: optional string
response: WebAuthn attestation response
```

The RP ID must resolve from the tenant application's configured primary base URL, allowed origins, or active application domain. Nexera's hosted dashboard origin is not an implicit passkey origin.

### 13.5 Authenticator App 2FA

Authenticator-app 2FA is TOTP for tenant-owned applications and their customer users. Nexera dashboard/admin/developer login is not part of this flow. The tenant app owns setup screens, QR rendering, code entry, recovery-code display, and user education.

Role policy comes from `roles[].totpMfaPolicy` in `/integration/application/config`:

- `off`: do not offer or require authenticator-app 2FA for that role.
- `optional`: users without an active factor get normal sessions; users with an active factor receive `mfaRequired`.
- `required`: users without an active factor receive `mfaEnrollmentRequired`; no session is issued until setup verification succeeds.

Nexera uses RFC 6238 TOTP: SHA-1, 6 digits, 30-second period, and previous/current/next time windows. Google Authenticator, Microsoft Authenticator, iOS password manager passkey-adjacent UIs, and standard TOTP apps can scan the returned `otpauthUri`. Biometrics and device unlock data never reach Nexera; the authenticator app generates a numeric code locally, and Nexera verifies the code against the encrypted shared secret.

Login handling:

```yaml
# A first factor can return this instead of a session.
mfaRequired: true
mfaEnrollmentRequired: false
mfaChallengeToken: mfa_...
methods:
  - totp
  - recovery_code

# Required role with no active factor.
mfaRequired: true
mfaEnrollmentRequired: true
mfaChallengeToken: mfa_...
methods:
  - totp
```

Tenant-app login completion:

```yaml
# POST /sessions/mfa/totp/verify
mfaChallengeToken: mfa_...
code: "123456"

# Or use one recovery code.
mfaChallengeToken: mfa_...
recoveryCode: ABCD-EFGH-IJKL-MNOP
```

Required first-login setup:

```yaml
# POST /sessions/mfa/totp/enrollment/options
mfaChallengeToken: mfa_...
issuer: Example App
accountLabel: user@example.com

# Response fields for the tenant app UI:
publicTotpFactorId: nexera_totp_...
secret: JBSWY3DPEHPK3PXP
otpauthUri: otpauth://totp/...

# POST /sessions/mfa/totp/enrollment/verify
mfaChallengeToken: mfa_...
publicTotpFactorId: nexera_totp_...
code: "123456"
```

Signed-in account management:

```yaml
# GET /users/me/mfa/totp
policy: optional
enabled: true

# POST /users/me/mfa/totp/enrollment/options
issuer: Example App
accountLabel: user@example.com

# POST /users/me/mfa/totp/enrollment/verify
publicTotpFactorId: nexera_totp_...
code: "123456"

# POST /users/me/mfa/totp/recovery-codes/rotate
code: "123456"

# DELETE /users/me/mfa/totp
code: "123456"
```

Recovery codes are returned once during enrollment or rotation. The tenant application should show them immediately, ask users to store them somewhere safe, and never rely on Nexera to show the plaintext values again. Nexera stores recovery codes as hashes only and consumes a recovery code once when it completes MFA.

### 13.6 Social Login

- Use `/integration/application/config` to read social-provider configured status before asking the developer.
- Nexera stores the customer's provider credentials in `ApplicationSocialProviders` and uses the saved credentials for the provider code exchange.
- Do not build a provider credential health check. The only reliable health check is a real browser flow from the customer's registered callback domain.
- If the customer backend sends provider credentials in a completion request, they must match the credentials saved in Nexera; mismatched credentials must fail closed and no session should be created.
- For customer apps, the browser entry point is the customer backend's provider start URL on the customer's domain.
- The provider callback URL registered in Google, Meta, or Apple must also be on the customer's domain, unless the customer intentionally uses a Nexera auth custom domain or reverse proxy.
- Which providers are enabled: Google, Facebook/Meta, Apple?
- Are client-domain callback URLs registered in the provider console?
- Are provider apps in test/development mode or production mode?
- Should social login create new users automatically?
- Should social login link to existing password users?
- Does the target app want to store social provider profile data locally, such as provider subject, avatar, raw profile JSON, or provider email?
- Recommended answer: no, unless the app has a product-specific reason to show or sync that data. Nexera stores the social identity needed for authentication and creates the secured session from Nexera's database, so the client app only needs its own local profile fields and the Nexera user/session identifiers it actually uses.
- Should social-created users be prompted to set a password later?
- Should unlinking a provider be blocked when no password exists?
- What route handles success/error redirect after provider callback?

Client-owned provider start routes:

```text
https://example.com/public/api/v1/sessions/social/google/start
https://example.com/public/api/v1/sessions/social/facebook/start
https://example.com/public/api/v1/sessions/social/apple/start
```

Client-owned provider callback routes to register with provider consoles:

```text
https://example.com/public/api/v1/sessions/social/google/callback
https://example.com/public/api/v1/sessions/social/facebook/callback
https://example.com/public/api/v1/sessions/social/apple/callback
```

Optional env path values if the target project prefers named social paths:

```env
APP_PUBLIC_AUTH_BASE_URL=https://example.com/public/api/v1
APP_SOCIAL_GOOGLE_START_PATH=/sessions/social/google/start
APP_SOCIAL_FACEBOOK_START_PATH=/sessions/social/facebook/start
APP_SOCIAL_APPLE_START_PATH=/sessions/social/apple/start
APP_SOCIAL_GOOGLE_CALLBACK_PATH=/sessions/social/google/callback
APP_SOCIAL_FACEBOOK_CALLBACK_PATH=/sessions/social/facebook/callback
APP_SOCIAL_APPLE_CALLBACK_PATH=/sessions/social/apple/callback
NEXERA_SOCIAL_GOOGLE_COMPLETE_PATH=/sessions/social/google/complete
NEXERA_SOCIAL_FACEBOOK_COMPLETE_PATH=/sessions/social/facebook/complete
NEXERA_SOCIAL_APPLE_COMPLETE_PATH=/sessions/social/apple/complete
```

Final client social start URLs:

```text
${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_GOOGLE_START_PATH}
https://example.com/public/api/v1/sessions/social/google/start

${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_FACEBOOK_START_PATH}
https://example.com/public/api/v1/sessions/social/facebook/start

${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_APPLE_START_PATH}
https://example.com/public/api/v1/sessions/social/apple/start
```

Final client provider callback URLs:

```text
${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_GOOGLE_CALLBACK_PATH}
https://example.com/public/api/v1/sessions/social/google/callback

${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_FACEBOOK_CALLBACK_PATH}
https://example.com/public/api/v1/sessions/social/facebook/callback

${APP_PUBLIC_AUTH_BASE_URL}${APP_SOCIAL_APPLE_CALLBACK_PATH}
https://example.com/public/api/v1/sessions/social/apple/callback
```

After the customer callback receives a provider `code`, the customer backend sends it to Nexera:

```yaml
method: POST
url: ${NEXERA_AUTH_BASE_URL}/sessions/social/{provider}/complete
clientId: string
roleId: string
code: provider authorization code
redirectUri: exact client callback URL used with the provider
platform: optional web | mobile
nonce: optional nonce used in the provider request
credentials: optional provider credentials; if sent, they must match Nexera's saved credentials
```

For account linking, the customer backend uses the signed-in user's Nexera access token and sends:

```yaml
method: POST
url: ${NEXERA_AUTH_BASE_URL}/users/me/social/{provider}/complete
code: provider authorization code
redirectUri: exact client callback URL used with the provider
nonce: optional nonce used in the provider request
credentials: optional provider credentials; if sent, they must match Nexera's saved credentials
```

Social health check:

```text
Run this from the customer server, not from Nexera's developer console.

1. Start login at https://example.com/public/api/v1/sessions/social/google/start.
2. Confirm Google redirects to https://example.com/public/api/v1/sessions/social/google/callback.
3. From that callback, POST the code to ${NEXERA_AUTH_BASE_URL}/sessions/social/google/complete.
4. Treat a Nexera auth response and session/token creation as the credential and callback health signal.
```

---

## 14. Backend Integration Questions

### 14.1 Central Session Validation

Ask if mode is `central_session` or `hybrid`:

- Where does the backend receive session identity from: cookie, bearer token, header, body, or existing server session?
- Does the frontend receive `publicSessionId` after login?
- Should the backend store `publicSessionId` in its own session store?
- Should every protected route call central validation?
- Which routes can cache successful validation briefly?
- Which routes must always re-check Nexera?
- Which local permissions are checked after Nexera validates the session?

Request shape:

```yaml
publicSessionId: string
requiredPublicRoleIds: optional string[]
includeUser: true | false
includeRole: true | false
includeClaims: true | false
```

Fail closed when:

- Session is inactive, expired, revoked, missing, or wrong app.
- User is disabled, suspended, deleted, locked, or wrong role.
- Role is disabled.
- App is inactive, setup-inactive, disabled, or service-stopped.
- Tenant/account/billing/service status blocks access.
- API key is invalid or missing required scope.

### 14.2 Local JWT Verification

Ask if mode is `local_jwt` or `hybrid`:

- Which backend library should verify RS256 JWTs?
- Where is the access token sent: `Authorization: Bearer`, cookie, or both?
- What issuer should be expected?
- What audience should be expected?
- What claims should become local request context?
- How should JWKS be cached?
- How should unknown `kid` be handled?
- Which routes need central introspection in addition to local verification?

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

Rules:

- Local verification means signature and claim verification, not just decoding.
- ID tokens must not be accepted as API authorization tokens.
- Already-issued JWTs may remain valid until expiry unless introspection or revocation checks are also used.

### 14.3 Hybrid Sensitive Actions

Ask:

- Which routes are sensitive enough to require central re-checks?
- Should payment, profile update, delete account, admin mutation, KYC, vendor approval, delivery assignment, or data export call central validation?
- Should revocation feed polling run in the background?
- Should revocation checks happen per request or only on sensitive actions?

### 14.4 Logout And Refresh

Ask:

- Should logout revoke current session only or all devices?
- Should the frontend call Nexera directly or call the target backend logout route?
- Should refresh be handled by the backend, frontend, or Nexera cookies?
- What should happen if refresh-token reuse is detected?
- Should expired access tokens auto-refresh or redirect to login?

---

## 15. Frontend Questions

Ask:

- Should the app use custom auth pages or Nexera hosted UI?
- Which current pages should be reused?
- Which routes should be created or replaced?
- Should auth state be restored from `/users/me`, a local backend session endpoint, or local JWT verification?
- Should route guards be role-aware?
- What route should unauthorized users see?
- What route should disabled/service-stopped users see?
- How does the UI currently show backend validation errors?
- Should field-level `details[]` errors be displayed?
- Should OTP pending state preserve `clientId`, `roleId`, `returnTo`, and `platform`?

Preferred browser behavior:

- Do not expose API Key Secret in browser code.
- Prefer HttpOnly cookies for web refresh tokens.
- Fetch `/security/csrf` before cookie-based mutations and send `X-CSRF-Token` with the readable CSRF cookie value.
- Implement the CSRF behavior in the central frontend API client, auth service, request interceptor, or closest existing equivalent before wiring signup, login, OTP, refresh, logout, email-change, password-change, account-delete, or social-linking mutations.
- If the target backend proxies Nexera browser auth, expose a same-origin CSRF bootstrap endpoint that calls Nexera `/security/csrf`, forwards the readable CSRF cookie, and lets the frontend send the matching `X-CSRF-Token` header back to the backend for auth mutations.
- Keep frontend-visible state minimal.
- Treat the backend or `/users/me` as the session source of truth.

Mobile behavior:

- Store access/refresh tokens only in secure platform storage.
- Never store API Key Secret in the mobile app.
- Prefer backend-mediated sensitive operations when possible.

---

## 16. Database Workflow

Stay database-agnostic until detection is complete.

### 16.1 Permission Questions

Ask:

- Does this project already have a database?
- Which database is it?
- Which ORM/query builder/migration tool is used?
- Is the database connected locally?
- May I inspect schema read-only?
- May I run read-only introspection commands?
- May I create migration files?
- May I apply migrations directly?
- Should I only provide commands for the developer to run?
- Is there production data that needs a backfill/rollback plan?

Treat these as separate permissions:

1. Read project files.
2. Read database schema.
3. Create migration files.
4. Apply migrations.
5. Backfill existing data.

If permission is not granted, do not inspect or mutate the database. Write a migration plan and sample commands only.

### 16.2 Local User Mapping Questions

Ask:

- Does the app need local user/profile rows?
- What table/collection stores local users?
- What is the local primary key?
- Which Nexera identity should be stored: `sub`, `public_user_id`, `public_session_id`, `public_role_id`, or all relevant values?
- Should local uniqueness be by `nexera_sub`, `email`, or `(clientId, publicRoleId, email)`?
- Should local profile creation happen after signup verification, first login, webhook, or admin invite?
- Should local profile status mirror Nexera status or stay app-specific?
- Are role-specific profile tables needed?

Recommended local mapping fields:

```yaml
external_auth_provider: nexera
nexera_sub: string
nexera_public_user_id: string
nexera_public_role_id: string
nexera_public_session_id: string
nexera_client_id: string
email: string
name: string
role_name: string
status: active | pending_profile | disabled
last_login_at: timestamp
created_at: timestamp
updated_at: timestamp
```

### 16.3 Database Plan Requirements

In `NexeraAuth.md`, include:

- Detected DB and migration tool.
- Tables/collections to add or reuse.
- Index/unique constraints.
- Idempotency rules.
- Backfill plan.
- Rollback plan.
- Whether DB access was read-only, migration-file-only, or direct-apply approved.

Do not generate MySQL/PostgreSQL/MongoDB-specific commands until the database is detected or the developer selects one.

---

## 17. Edge Case Questions

Ask and record answers.

### 17.1 App And Credentials

- What should happen if Nexera app status is inactive?
- What should happen if setup status is not active?
- What should happen if service status is stopped?
- What should happen if API Key ID is missing?
- What should happen if API Key Secret is missing?
- Should invalid Nexera credentials fail startup?
- Should live credentials be blocked in development?
- Should test credentials be allowed from any browser domain and marked for seven-day Nexera cleanup?

### 17.2 Roles And Users

- What should happen if role is disabled after login?
- What should happen if user is disabled/suspended/deleted/locked?
- Can a user switch roles without logging out?
- Can the same email exist under multiple roles?
- Should local account deletion delete the Nexera user or only unlink local data?
- Should Nexera account deletion cascade local data deletion?

### 17.3 Tokens And Sessions

- What should happen if central validation is unavailable?
- What should happen if JWKS fetch fails?
- What should happen if JWT `kid` is unknown?
- What should happen if access token expires but refresh is valid?
- What should happen if refresh-token reuse is detected?
- Should logout current session or all devices?

### 17.4 Passkeys

- What should happen if the device/browser does not support passkeys?
- What should happen if the configured RP ID does not match the app origin?
- Should the tenant application account settings allow passkey rename and revoke?
- Should a password or OTP fallback always remain available?
- Confirm Nexera dashboard/admin/developer login is not part of the passkey flow.

### 17.5 Authenticator App 2FA

- What should happen if a role is `required` but the user has not enrolled TOTP yet?
- Where will the tenant app render the QR code from `otpauthUri`?
- Where will recovery codes be displayed and acknowledged?
- Should recovery-code login trigger a reminder to rotate codes?
- What should happen if the device clock drift causes repeated invalid codes?
- Confirm Nexera dashboard/admin/developer login is not part of the TOTP flow.

### 17.6 Social Login

- What should happen if provider credentials are not configured in Nexera?
- What should happen if provider callback state is invalid?
- What should happen if social email already exists under another role?
- Should provider test mode be supported in staging only?
- Should social linking be exposed in account settings?

### 17.6 Frontend

- What should happen on browser refresh after login?
- What should happen on back navigation during OTP?
- What should happen when auth state is stale?
- What should happen when service is stopped for billing/status reasons?
- How should protected route loading states work?

### 17.7 Database

- What should happen if Nexera succeeds but local DB insert fails?
- Should local DB writes be idempotent by `nexera_sub`?
- How should email changes reconcile into local records?
- How should role changes reconcile into local records?
- What data must be retained after account deletion?

### 17.8 Ops And Verification

- What health checks should be added?
- What logs are safe and useful?
- What should be redacted?
- What staging smoke flow should be run?
- What test credentials can be safely used in CI, and where will the Nexera test-data context be passed?

---

## 18. `NexeraAuth.md` Template

After collecting answers, create `NexeraAuth.md` using this structure.

```markdown
# NexeraAuth.md

## 1. Summary

- Target repo:
- Plan status:
- Nexera environment:
- App platform:
- Validation mode:
- Implementation mode:

## 2. Confirmed Answers

### 2.1 Nexera App

- App name:
- Auth client ID source:
- API key ID source:
- Status/setup/service state:
- Base URL:
- Origins:
- Redirect URIs:
- Logout redirect URIs:

### 2.2 Roles

| Role | Public Role ID | Signup | Signup OTP | Login | Login OTP | Passkeys | TOTP MFA | Social | Web Timeout | Mobile Timeout |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### 2.3 Auth Mode

- Mode:
- Access TTL:
- ID token TTL:
- Refresh TTL:
- Revocation strategy:

## 3. Repo Discovery

- Backend stack:
- Frontend stack:
- Database:
- Package manager:
- Backend start command:
- Frontend start command:
- Test/build commands:
- Existing auth files:
- Existing user/profile model:
- Env-loading path:

## 4. Public Nexera Endpoints Used

List only endpoints required for this integration.

## 5. Environment Variables

List required server-side env variables.
List allowed frontend-public variables separately.
Explicitly state that API Key Secret is server-only.

## 6. Database Plan

- Permission status:
- Existing schema findings:
- Migration files to create:
- Local user mapping:
- Indexes/constraints:
- Backfill:
- Rollback:

## 7. Backend Plan

### Phase 1: Nexera Client
### Phase 2: Auth Middleware
### Phase 3: Auth Routes
### Phase 4: Local User Sync
### Phase 5: Role Checks
### Phase 6: Logout/Refresh
### Phase 7: Error Handling

## 8. Frontend Plan

### Phase 1: Auth Service
### Phase 1.1: CSRF Token Bootstrap And Header Injection
### Phase 2: Signup/Login/OTP
### Phase 3: Passkeys
### Phase 4: Authenticator App 2FA
### Phase 5: Social Login
### Phase 6: Route Guards
### Phase 7: Session Restore
### Phase 8: Error States

## 9. Edge Cases

List app, credential, role, user, session, token, passkey, TOTP MFA, recovery-code, social, frontend, database, and ops edge cases.

## 10. Verification Plan

- Static checks:
- Backend tests:
- Frontend build/tests:
- Nexera API-key validation:
- Central validation test:
- Local JWT/JWKS test:
- Hybrid sensitive-action test:
- Browser CSRF bootstrap/header test:
- Logout/refresh test:
- TOTP optional-role challenge test:
- TOTP required-role enrollment-before-session test:
- TOTP recovery-code consumption test:
- Role-disable/service-stop test:
- Staging smoke:

## 11. Implementation Order

1. Env and config.
2. Nexera client.
3. Backend validation middleware.
4. Database mapping/migrations.
5. Auth route changes.
6. Frontend auth service.
7. Frontend CSRF bootstrap/header injection.
8. Auth pages/guards.
9. Passkeys and authenticator-app 2FA.
10. Social login.
11. Edge cases.
12. Verification.

## 12. Open Questions

Any unanswered item that blocks implementation.
```

---

## 19. Implementation Planning Rules

When generating `NexeraAuth.md`:

- Make it specific to the detected project.
- Do not include generic code for every stack.
- Choose the implementation language only after stack detection.
- Choose DB commands only after DB detection.
- Prefer existing helpers and patterns over new abstractions.
- Identify exact files to edit.
- Identify exact files not to touch.
- Preserve unrelated code.
- Keep internal Nexera management endpoints out of the plan.
- Include a small verification step after every implementation phase.
- Mark blocked steps clearly instead of guessing.

---

## 20. When To Stop And Ask

Stop and ask the developer before continuing if:

- The stack cannot be detected.
- Existing auth replacement vs coexistence is unclear.
- Nexera credentials are missing and the selected mode requires server-side validation.
- Role IDs are missing.
- The database exists but permission to inspect it is denied and schema changes are required.
- The target app stores users in multiple places and ownership is unclear.
- Public/private env boundaries are unclear.
- The developer asks for direct implementation before `NexeraAuth.md` is complete.

---

## 21. Final Agent Checklist Before Creating `NexeraAuth.md`

Confirm all of these are answered or explicitly marked todo:

- Target repo path.
- Direct edit vs plan-only.
- Stack and commands.
- Existing auth strategy.
- Nexera base URL.
- Read-only setup config fetched or explicitly skipped.
- Auth client ID resolved from setup config.
- Server-side API Key ID and secret location.
- Environment: development/staging/production.
- Platform support: web/mobile/both.
- Auth mode: central/local/hybrid.
- Token TTLs.
- Role inventory from setup config or developer answer.
- Per-role signup/login/OTP/social behavior.
- Per-role web/mobile timeout behavior.
- Frontend auth flow choice.
- Frontend CSRF fetch/header strategy.
- Backend validation approach.
- Database type and permission status.
- Local user mapping strategy.
- Social providers.
- Edge-case policy.
- Verification commands.

Only then create `NexeraAuth.md`.
