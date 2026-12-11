# Nexera Production v1 Endpoint Catalog

This is the canonical launch catalog for HTTP endpoints under `/public/api/v1/...`.
It replaces older role, user, and email-template route families with the production
app-scoped `tenant-roles`, `tenant-users`, and `email-config/template` sections.

Status legend:

- `Implemented`: mounted and active in the backend.
- `Internal-only`: production endpoint for Nexera admin/operator use, not public customer docs.
- `Post-v1`: intentionally excluded from launch.
- `Deprecated`: still listed only when a route exists for compatibility.

Audience legend:

- `Browser`: public hosted UI or first-party frontend.
- `Customer backend`: customer's server-to-server integration.
- `Developer console`: Nexera developer dashboard.
- `Platform admin`: Nexera internal admin dashboard.
- `Monitoring`: uptime/readiness tooling.

Security:

- `Public`: no session required.
- `Cookie session`: `nexera-access-token` and `nexera-refresh-token` HttpOnly cookies where applicable.
- `API key`: `X-Nexera-API-Key-ID` and `X-Nexera-API-Key-Secret`, or supported Basic auth/client-secret form where applicable.
- `Bearer`: `Authorization: Bearer <access_token>`.

Unless noted otherwise, JSON errors use `{ "error": "message" }`. Auth, signup, OTP, password, refresh, and public validation routes are rate-limited by the auth/global limiters; server-to-server validation routes are additionally scoped by API-key permissions.

---

## 1. Health, Discovery, JWKS, And OAuth/OIDC

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/public/api/v1/health` | Monitoring | Public | None | Health payload | 500 on service failure | Global limiter |
| Implemented | GET | `/public/api/v1/version` | Monitoring | Public | None | API version and mount paths | 500 on service failure | Global limiter |
| Implemented | GET | `/public/api/v1/docs/nexera-setup.md` | Customer backend | Public | None | `NexeraSetup.md` download | 404 guide missing | Global limiter |
| Implemented | GET | `/public/api/v1/.well-known/openid-configuration` | Customer backend | Public | None | OIDC metadata with issuer, JWKS, OAuth endpoints, auth modes | 500 | OIDC cache headers |
| Implemented | GET | `/public/api/v1/clients/{clientId}/.well-known/openid-configuration` | Customer backend | Public | Path `clientId` | Client-scoped OIDC metadata | 404 client not found | OIDC cache headers |
| Implemented | GET | `/public/api/v1/.well-known/jwks.json` | Customer backend | Public | None | Public JWKS active and grace-period keys | 500 | JWKS cache headers |
| Implemented | GET | `/public/api/v1/oauth2/authorize` | Browser | Cookie session | OAuth query: `response_type=code`, `client_id`, `redirect_uri`, `state`, `nonce`, `code_challenge`, `code_challenge_method=S256`, optional `role_id` | Redirect with `code` and `state` | OAuth redirect error or JSON error | Auth/global limiter |
| Implemented | POST | `/public/api/v1/oauth2/token` | Customer backend / browser public client | Public or client auth | Form/body `grant_type=authorization_code` with PKCE, or `grant_type=refresh_token` | Bearer access token, optional ID token, opaque refresh token, session id | `invalid_client`, `invalid_grant`, `unsupported_grant_type` | Auth/global limiter |
| Implemented | GET | `/public/api/v1/oauth2/userinfo` | Customer backend | Bearer or cookie session | Access token | OIDC userinfo claims | 401 invalid/missing token | Auth/global limiter |
| Implemented | POST | `/public/api/v1/oauth2/revoke` | Customer backend | Public or client auth | `token`, optional `token_type_hint`, optional client auth | `{ "revoked": true }` | Invalid client/token errors | Auth/global limiter |
| Implemented | GET | `/public/api/v1/oauth2/jwks` | Customer backend | Public | None | Public JWKS alias | 500 | JWKS cache headers |
| Implemented | GET | `/public/api/v1/oauth2/signing-keys/status` | Developer console / customer backend | Public metadata | None | Active `kid`, previous grace keys, readiness | 500 | JWKS cache headers |
| Implemented | POST | `/public/api/v1/oauth2/introspect` | Customer backend | API key scope `tokens:introspect` | `token`, optional `token_type_hint` | OAuth introspection response | 401/403 API-key errors | API-key scoped |

---

## 2. Public Role-User Auth

These routes are browser-facing and customer-application-facing. They never require an API key secret. Passkey and authenticator-app 2FA routes are for tenant-owned applications only; Nexera dashboard/admin/developer login does not use passkeys or authenticator-app 2FA.

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | POST | `/public/api/v1/users/signup` | Browser | Public | `clientId`, `roleId`, `name`, `email`, `password`, optional hosted/OAuth params | Pending verification or auth success | 400 validation, 403 inactive app/role, 409 duplicate | Auth limiter |
| Implemented | POST | `/public/api/v1/users/signup/verify` | Browser | Public | `clientId`, `roleId`, `email`, `code`, optional platform/hosted params | Auth success with mode-aware session/token shape | 400 invalid/expired code, 403 inactive app/role/user | Auth limiter |
| Implemented | POST | `/public/api/v1/users/signup/resend-otp` | Browser | Public | `clientId`, `roleId`, `email`, optional `returnTo` | New OTP sent | 400/404 pending signup not found | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/login` | Browser | Public | `clientId`, `roleId`, `email`, `password`, optional `platform` | Auth success with central/local/hybrid shape | 401 invalid credentials, 403 inactive state, 423 lockout | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/login/otp/request` | Browser | Public | `clientId`, `roleId`, `email`, optional `returnTo` | OTP sent | 400/401/403 | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/login/otp/verify` | Browser | Public | `clientId`, `roleId`, `email`, `code`, optional `platform` | Auth success with central/local/hybrid shape | 400 invalid code, 403 inactive state | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/passkeys/login/options` | Customer app / mobile | Public | `clientId`, `roleId`, `email`, optional `platform` | WebAuthn challenge/options for a registered passkey on the app origin/RP ID | 400/403/404 origin or credential state | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/passkeys/login/verify` | Customer app / mobile | Public | `clientId`, `roleId`, `email`, WebAuthn assertion `response`, optional `platform` | Auth success with central/local/hybrid shape | 400/401/403/423 verification or account state | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/mfa/totp/verify` | Customer app / mobile | Public MFA challenge | `mfaChallengeToken` plus 6-digit `code` or `recoveryCode` | Auth success with MFA metadata after first-factor challenge | 400/401/423 invalid, expired, replayed, or exhausted challenge | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/mfa/totp/enrollment/options` | Customer app / mobile | Public setup challenge | `mfaChallengeToken`, optional `issuer`, `accountLabel` | TOTP secret, otpauth URI, factor ID for required first-login setup | 400/401 expired or invalid challenge | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/mfa/totp/enrollment/verify` | Customer app / mobile | Public setup challenge | `mfaChallengeToken`, `publicTotpFactorId`, 6-digit `code` | Auth success plus one-time recovery codes after required setup | 400/401 invalid code, expired challenge, replay | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/social/{provider}/complete` | Customer backend | Public client context | `clientId`, `roleId`, provider `code`, exact client callback `redirectUri`, optional `platform`, `nonce`, optional credentials that must match saved credentials | Auth success with central/local/hybrid shape | 400 invalid context/redirect/code, 403 credential mismatch, 503 provider not configured | Auth limiter |
| Implemented | GET | `/public/api/v1/users/me` | Browser | Cookie session | None | Current user/session context | 401 missing/expired/invalid session | Global/auth middleware |
| Implemented | POST | `/public/api/v1/tokens/refresh` | Browser | Refresh cookie | None | Mode-aware refreshed session/token response | 401 invalid/reused/expired token, 403/402 inactive app/service | Auth limiter |
| Implemented | POST | `/public/api/v1/sessions/logout` | Browser | Cookie session | None | Current session and refresh family revoked | 401 missing session | Global/auth middleware |
| Implemented | POST | `/public/api/v1/sessions/logout-all` | Browser | Cookie session | None | All sessions and refresh families for account revoked | 401 missing session | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/password/forgot` | Browser | Public | `email`, optional `clientId` + `roleId` for role-user accounts | Reset email accepted/sent | 400 invalid email | Auth limiter |
| Implemented | POST | `/public/api/v1/users/password/reset` | Browser | Public | `token`, `password`, `confirmPassword` | Password reset | 400 invalid/expired token | Auth limiter |
| Implemented | POST | `/public/api/v1/users/password/set` | Browser | Cookie session | `newPassword`, `confirmPassword` | First password set for Google-created account | 400/401/409 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/password/change` | Browser | Cookie session | `currentPassword`, `newPassword`, `confirmPassword` | Password changed, other sessions revoked where applicable | 400/401 | Global/auth middleware |
| Implemented | GET | `/public/api/v1/users/me/social/google` | Browser | Cookie session | None | Current Google link status | 401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/social/google/complete` | Customer backend | Cookie/Bearer session | Provider `code`, exact client callback `redirectUri`, optional `nonce`, optional credentials that must match saved credentials | Google linked to current user | 400/401/403/409/503 | Global/auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/social/google` | Browser | Cookie session | None | Google unlinked after password check | 401/403/404/409 | Global/auth middleware |
| Implemented | GET | `/public/api/v1/users/me/social/facebook` | Browser | Cookie session | None | Current Facebook/Meta link status | 401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/social/facebook/complete` | Customer backend | Cookie/Bearer session | Provider `code`, exact client callback `redirectUri`, optional `nonce`, optional credentials that must match saved credentials | Facebook/Meta linked to current user | 400/401/403/409/503 | Global/auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/social/facebook` | Browser | Cookie session | None | Facebook/Meta unlinked after password check | 401/403/404/409 | Global/auth middleware |
| Implemented | GET | `/public/api/v1/users/me/social/apple` | Browser | Cookie session | None | Current Apple link status | 401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/social/apple/complete` | Customer backend | Cookie/Bearer session | Provider `code`, exact client callback `redirectUri`, optional `nonce`, optional credentials that must match saved credentials | Apple linked to current user | 400/401/403/409/503 | Global/auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/social/apple` | Browser | Cookie session | None | Apple unlinked after password check | 401/403/404/409 | Global/auth middleware |
| Implemented | GET | `/public/api/v1/users/me/passkeys` | Customer app | Cookie session | None | Active passkeys for the current tenant-app user | 401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/passkeys/register/options` | Customer app / mobile | Cookie session | Optional `platform` | WebAuthn challenge/options for current tenant-app user registration | 400/403 origin state | Auth middleware |
| Implemented | POST | `/public/api/v1/users/me/passkeys/register/verify` | Customer app / mobile | Cookie session | Optional `name`, WebAuthn attestation `response` | Passkey public credential saved | 400/401/409 verification or duplicate credential | Auth middleware |
| Implemented | PATCH | `/public/api/v1/users/me/passkeys/{publicPasskeyId}` | Customer app | Cookie session | `name` | Passkey renamed | 400/401/404 | Auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/passkeys/{publicPasskeyId}` | Customer app | Cookie session | None | Passkey revoked | 400/401/404 | Auth middleware |
| Implemented | GET | `/public/api/v1/users/me/mfa/totp` | Customer app / mobile | Cookie session | None | Current tenant-app user's TOTP policy and factor status | 401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/mfa/totp/enrollment/options` | Customer app / mobile | Cookie session | Optional `issuer`, `accountLabel` | TOTP secret, otpauth URI, factor ID for tenant-app UI QR rendering | 400/401/403 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/mfa/totp/enrollment/verify` | Customer app / mobile | Cookie session | `publicTotpFactorId`, 6-digit `code` | TOTP enabled plus one-time recovery codes | 400/401 invalid code or expired enrollment | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/mfa/totp/recovery-codes/rotate` | Customer app / mobile | Cookie session | 6-digit `code` or `recoveryCode` | New one-time recovery codes | 400/401 | Global/auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/mfa/totp` | Customer app / mobile | Cookie session | 6-digit `code` or `recoveryCode` | TOTP factor and active recovery codes revoked | 400/401 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/email-change/request` | Browser | Cookie session | `email`, `currentPassword` | Verification sent | 400/401/409 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/email-change/verify` | Browser | Cookie session | `email`, `code` | Email changed | 400 invalid/expired code | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/email-change/otp/request` | Browser | Cookie session | `email`, `currentPassword` | OTP sent to new email; notice to old email | 400/401/409 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/email-change/otp/verify` | Browser | Cookie session | `email`, `code` | Email changed | 400 invalid/expired code | Global/auth middleware |
| Implemented | DELETE | `/public/api/v1/users/me/delete-request` | Browser | Cookie session | Optional `currentPassword` when the account has a password | Account deleted/session revoked | 400/401 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/delete-request` | Browser | Cookie session | Optional `currentPassword` when the account has a password | Compatibility alias for delete-account | 400/401 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/delete-request/otp/request` | Browser | Cookie session | Optional `currentPassword` when the account has a password | Account deletion OTP sent | 400/401 | Global/auth middleware |
| Implemented | POST | `/public/api/v1/users/me/delete-request/otp/verify` | Browser | Cookie session | `code` | Account deleted/session revoked | 400 invalid/expired code | Global/auth middleware |

---

## 3. Server-To-Server Integration Validation

All routes in this section are customer-backend-facing. They must use API-key credentials stored server-side only.

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/public/api/v1/integration/api-key/validate` | Customer backend | API key | Headers only | API key and application metadata | 401/403 invalid key/app inactive | API-key middleware |
| Implemented | POST | `/public/api/v1/integration/sessions/validate` | Customer backend | API key scope `sessions:validate` | `publicSessionId` / `public_session_id`, optional required-role filters and include flags | `{ active, reason, cache_ttl_seconds, session, user, role, claims }` | Fail-closed inactive result or API-key errors | API-key scoped |
| Implemented | POST | `/public/api/v1/integration/tokens/validate` | Customer backend | API key scope `tokens:validate` | `token`, optional `token_type_hint`, include flags | Active/inactive access-token or session-token result | Fail-closed inactive result or API-key errors | API-key scoped |
| Implemented | GET | `/public/api/v1/integration/sessions/{publicSessionId}/status` | Customer backend | API key scope `sessions:validate` | Path public session id | Session status result | Fail-closed inactive result | API-key scoped |
| Implemented | GET | `/public/api/v1/integration/users/{sub}/status` | Customer backend | API key scope `users:status` | Path `sub`, optional `role_code` | User status result | Fail-closed inactive result | API-key scoped |
| Implemented | POST | `/public/api/v1/integration/authorize` | Customer backend | API key scope `authorize` | Session/user/token context and required role/policy data | `{ allowed, active, reason }` | Fail-closed denied result | API-key scoped |
| Implemented | GET | `/public/api/v1/integration/health` | Customer backend | API key | Headers only | Validation service/app health | 401/403 API-key errors | API-key middleware |
| Implemented | GET | `/public/api/v1/integration/application/status` | Customer backend | API key scope `apps:status` | Headers only | Application/billing/service status result | Fail-closed inactive result | API-key scoped |
| Implemented | GET | `/public/api/v1/integration/application/config` | Customer backend | API key scope `apps:status` | Headers only | Application setup config, role public IDs, TOTP MFA policies, session settings, social-provider status, and integration paths | 401/403 API-key errors | API-key scoped |
| Implemented | GET | `/public/api/v1/integration/revocations` | Customer backend | API key scope `revocations:read` | Optional `cursor`, `since`, `limit` | Cursor feed of revocation events | 400 bad cursor/date, 401/403 | API-key scoped |
| Implemented | POST | `/public/api/v1/integration/revocations/check` | Customer backend | API key scope `revocations:read` | `publicSessionId` / `public_session_id`, `sub`, `jti`, `iat` | `{ revoked, reason, cache_ttl_seconds, event }` | 400 invalid input, 401/403 | API-key scoped |

Central validation re-checks session, user, role, application, billing, and service-stop state. Inactive responses use `cache_ttl_seconds: 0` and must fail closed.

---

## 4. Developer Console Auth And Account Routes

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | POST | `/api/developer/signup/request` | Browser | Public | Developer name/email/password/legal acceptance | Signup verification sent | 400/409 | Auth limiter |
| Implemented | POST | `/api/developer/signup/verify` | Browser | Public | `email`, `code` | Developer account created and authenticated | 400 invalid/expired code | Auth limiter |
| Implemented | POST | `/api/developer/signup/resend-otp` | Browser | Public | `email` | Verification resent | 400/404 | Auth limiter |
| Implemented | POST | `/api/developer/sessions/login` | Browser | Public | `email`, `password` | Auth success | 401/423/403 | Auth limiter |
| Implemented | POST | `/api/developer/sessions/login/otp/request` | Browser | Public | `email`, `role=developer` | Login OTP sent | 400/401/403 | Auth limiter |
| Implemented | POST | `/api/developer/sessions/login/otp/verify` | Browser | Public | `email`, `code`, `role=developer` | Auth success | 400/401/403 | Auth limiter |
| Implemented | POST | `/api/developer/me/email-change/request` | Developer console | Cookie session | `email`, `currentPassword` | Verification sent | 400/401/409 | Auth middleware |
| Implemented | POST | `/api/developer/me/email-change/verify` | Developer console | Cookie session | `email`, `code` | Email changed | 400 | Auth middleware |
| Implemented | POST | `/api/developer/me/email-change/otp/request` | Developer console | Cookie session | `email`, `currentPassword` | OTP sent | 400/401/409 | Auth middleware |
| Implemented | POST | `/api/developer/me/email-change/otp/verify` | Developer console | Cookie session | `email`, `code` | Email changed | 400 | Auth middleware |
| Implemented | POST | `/api/developer/me/password/change` | Developer console | Cookie session | `currentPassword`, `newPassword`, `confirmPassword` | Password changed | 400/401 | Auth middleware |
| Implemented | DELETE | `/api/developer/me/delete-request` | Developer console | Cookie session | `currentPassword` | Developer account delete flow | 400/401 | Auth middleware |
| Implemented | POST | `/api/developer/me/delete-request/otp/request` | Developer console | Cookie session | `currentPassword` | Deletion OTP sent | 400/401 | Auth middleware |
| Implemented | POST | `/api/developer/me/delete-request/otp/verify` | Developer console | Cookie session | `code` | Account deleted | 400 | Auth middleware |
| Implemented | GET | `/api/developer/overview` | Developer console | Cookie session role `developer` | None | Developer app overview | 401/403 | Global limiter |
| Implemented | GET | `/api/developer/profile` | Developer console | Cookie session role `developer` | None | Developer profile | 401/403/404 | Global limiter |
| Implemented | PUT | `/api/developer/profile` | Developer console | Cookie session role `developer` | Optional `name`, `email`, `currentPassword` | Profile update or email verification requirement | 400/401/409 | Global limiter |
| Implemented | POST | `/api/developer/profile/verify-email-change` | Developer console | Cookie session role `developer` | `email`, `code` | Profile email changed | 400/404 | Global limiter |
| Implemented | POST | `/api/developer/profile/change-password` | Developer console | Cookie session role `developer` | `currentPassword`, `newPassword`, `confirmPassword` | Password changed | 400/401 | Global limiter |
| Implemented | GET | `/api/developer/sessions` | Developer console | Cookie session role `developer` | None | Active/recent sessions | 401/403 | Global limiter |
| Implemented | POST | `/api/developer/sessions/{publicSessionId}/revoke` | Developer console | Cookie session role `developer` | Path public session id | Session and refresh family revoked | 404 | Global limiter |

---

## 5. Developer Console Application Management

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/applications` | Developer console | Cookie session role `developer` | None | Applications with setup progress | 401/403 | Global limiter |
| Implemented | POST | `/api/developer/applications` | Developer console | Cookie session role `developer` | App name/type/support flags/auth mode/TTL/base URL/email setup flags | Created draft/configuring application | 400/409 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}` | Developer console | Cookie session role `developer` | Path app id | Application detail and setup progress | 404 | Global limiter |
| Implemented | PUT | `/api/developer/applications/{appId}` | Developer console | Cookie session role `developer` | App fields, auth mode, TTLs, support flags, status/setup updates | Updated application | 400/404/409 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/activate` | Developer console | Cookie session role `developer` | Path app id | Active app plus one-time API Key Secret when generated | 400/404/409 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/api-credentials/rotate` | Developer console | Cookie session role `developer` | Path app id plus `environment` (`production` or `test`) | Rotated only the requested one-time API Key Secret | 400/404/409 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/api-credentials/verify` | Developer console | Cookie session role `developer` | `environment`, `apiKeySecret` | Boolean secret match result without revealing stored secret | 400/404/409 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}` | Developer console | Cookie session role `developer` | Path app id | Application deleted/archived; sessions revoked | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/verification-guide` | Developer console | Cookie session role `developer` | Path app id | Issuer/audience/JWKS/validation/revocation URLs and middleware metadata | 404 | Cache headers |
| Implemented | GET | `/api/developer/applications/{appId}/social-providers` | Developer console | Cookie session role `developer` | Path app id | App-owned social provider configs with secrets masked | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/social-providers` | Developer console | Cookie session role `developer` | `providers` object for only the credentials entered | Provider credentials saved encrypted; real verification happens during client-domain login | 400/404 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}/social-providers/{provider}` | Developer console | Cookie session role `developer` | Provider path id | Provider credentials deleted | 400/404 | Global limiter |

### Application domains

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/applications/{appId}/urls/domains` | Developer console | Cookie session role `developer` | Path app id | Domain list | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/urls/domains` | Developer console | Cookie session role `developer` | `domain`, optional `isPrimary` | Domain created/reactivated | 400/404/409 | Global limiter |
| Implemented | PATCH | `/api/developer/applications/{appId}/urls/domains/{domainId}/primary` | Developer console | Cookie session role `developer` | Path ids | Primary domain updated | 404 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}/urls/domains/{domainId}` | Developer console | Cookie session role `developer` | Path ids | Domain disabled | 404 | Global limiter |

### Tenant roles and users

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/applications/{appId}/tenant-roles` | Developer console | Cookie session role `developer` | Path app id | Tenant roles | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/tenant-roles` | Developer console | Cookie session role `developer` | `roleName` | Role with generated `publicRoleId` | 400/403/404/409 | Global limiter |
| Implemented | PUT | `/api/developer/applications/{appId}/tenant-roles/{publicRoleId}` | Developer console | Cookie session role `developer` | Role name/status/timeouts/signup OTP/TOTP MFA policy | Updated role; disabling revokes sessions | 400/404 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}/tenant-roles/{publicRoleId}` | Developer console | Cookie session role `developer` | Path public role id | Role deleted, fallback metadata | 400/404/409 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/tenant-users` | Developer console | Cookie session role `developer` | Optional `publicRoleId` query | Tenant users | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/tenant-users` | Developer console | Cookie session role `developer` | `publicRoleId`, `email`, `password`, optional `name` | Tenant user created | 400/403/404/409 | Global limiter |
| Implemented | PATCH | `/api/developer/applications/{appId}/tenant-users/{tenantUserId}/status` | Developer console | Cookie session role `developer` | `status`, optional `reason` | User status updated; revocation emitted as needed | 400/404 | Global limiter |

### API keys

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/applications/{appId}/api-keys` | Developer console | Cookie session role `developer` | Path app id | Additional API keys without secrets | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/api-keys` | Developer console | Cookie session role `developer` | `name`, `environment`, `permissionScopes` | API key plus one-time secret | 400/404/409 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/api-keys/{apiKeyId}/rotate` | Developer console | Cookie session role `developer` | Path ids | New one-time API key secret | 404/409 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}/api-keys/{apiKeyId}` | Developer console | Cookie session role `developer` | Path ids | API key revoked | 404 | Global limiter |

### Email configuration

The email-config router is mounted at both `/api/developer/email-config` for the developer's primary application and `/api/developer/applications/{appId}/email-config` for explicit application scope.

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/email-config` | Developer console | Cookie session role `developer` | None | Primary app email config with masked secrets | 401/403/404 | Global limiter |
| Implemented | PUT | `/api/developer/email-config` | Developer console | Cookie session role `developer` | Send mode, sender, outgoing SMTP/normal email settings | Saved config with masked secrets | 400/404 | Global limiter |
| Implemented | DELETE | `/api/developer/email-config` | Developer console | Cookie session role `developer` | None | Skip custom email setup | 404 | Global limiter |
| Implemented | GET | `/api/developer/email-config/template` | Developer console | Cookie session role `developer` | None | Five-template draft | 404 | Global limiter |
| Implemented | PUT | `/api/developer/email-config/template` | Developer console | Cookie session role `developer` | Five template HTML fields | Saved templates | 400/404 | Global limiter |
| Implemented | POST | `/api/developer/email-config/template/preview` | Developer console | Cookie session role `developer` | `templateKey`, `templateHtml`, optional `previewContext` | Sanitized preview HTML | 400 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/email-config` | Developer console | Cookie session role `developer` | Path app id | App email config with masked secrets | 404 | Global limiter |
| Implemented | PUT | `/api/developer/applications/{appId}/email-config` | Developer console | Cookie session role `developer` | Send mode and outgoing settings | Saved config with masked secrets | 400/404 | Global limiter |
| Implemented | DELETE | `/api/developer/applications/{appId}/email-config` | Developer console | Cookie session role `developer` | Path app id | Skip custom email setup | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/email-config/template` | Developer console | Cookie session role `developer` | Path app id | Five-template draft | 404 | Global limiter |
| Implemented | PUT | `/api/developer/applications/{appId}/email-config/template` | Developer console | Cookie session role `developer` | Five template HTML fields | Saved templates | 400/404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/email-config/template/preview` | Developer console | Cookie session role `developer` | `templateKey`, `templateHtml`, optional `previewContext` | Sanitized preview HTML | 400 | Global limiter |

### Billing

The billing router is mounted at both `/api/developer/billing` and `/api/developer/applications/{appId}/billing`. App-scoped calls require ownership of `{appId}`.

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/api/developer/billing` | Developer console | Cookie session role `developer` | None | Tenant billing overview | 401/403 | Global limiter |
| Implemented | GET | `/api/developer/billing/summary` | Developer console | Cookie session role `developer` | None | Billing summary | 401/403 | Global limiter |
| Implemented | GET | `/api/developer/billing/usage` | Developer console | Cookie session role `developer` | Optional `billingYear`, `billingMonth` | Usage overview | 400 | Global limiter |
| Implemented | GET | `/api/developer/billing/applications/{targetAppId}/api-usage` | Developer console | Cookie session role `developer` | Path app id | Endpoint usage for app | 404 | Global limiter |
| Implemented | GET | `/api/developer/billing/applications/{targetAppId}/payment-state` | Developer console | Cookie session role `developer` | Path app id | Payment/service-stop state | 404 | Global limiter |
| Implemented | GET | `/api/developer/billing/invoices` | Developer console | Cookie session role `developer` | None | Invoice list | 401/403 | Global limiter |
| Implemented | GET | `/api/developer/billing/invoices/{tenantInvoiceId}` | Developer console | Cookie session role `developer` | Path invoice id | Invoice detail and line items | 404 | Global limiter |
| Implemented | POST | `/api/developer/billing/invoices/{tenantInvoiceId}/payment/order` | Developer console | Cookie session role `developer` | Path invoice id | Razorpay order payload | 400/404/502/503 | Global limiter |
| Implemented | POST | `/api/developer/billing/invoices/{tenantInvoiceId}/payment/verify` | Developer console | Cookie session role `developer` | Razorpay order/payment/signature | Invoice paid/service restore result | 400/404 | Global limiter |
| Implemented | POST | `/api/developer/billing/restore` | Developer console | Cookie session role `developer` | None | Attempt service restore | 401/403 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing` | Developer console | Cookie session role `developer` | Path app id | App-owned billing overview alias | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/summary` | Developer console | Cookie session role `developer` | Path app id | App-owned billing summary alias | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/usage` | Developer console | Cookie session role `developer` | Optional period | Usage alias scoped by app ownership | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/applications/{targetAppId}/api-usage` | Developer console | Cookie session role `developer` | Path app ids | Endpoint usage alias scoped by app ownership | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/applications/{targetAppId}/payment-state` | Developer console | Cookie session role `developer` | Path app ids | Payment/service-stop state alias scoped by app ownership | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/invoices` | Developer console | Cookie session role `developer` | Path app id | Invoice list alias | 404 | Global limiter |
| Implemented | GET | `/api/developer/applications/{appId}/billing/invoices/{tenantInvoiceId}` | Developer console | Cookie session role `developer` | Path ids | Invoice detail alias | 404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/billing/invoices/{tenantInvoiceId}/payment/order` | Developer console | Cookie session role `developer` | Path ids | Payment order alias | 400/404/502/503 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/billing/invoices/{tenantInvoiceId}/payment/verify` | Developer console | Cookie session role `developer` | Razorpay verification body | Payment verify alias | 400/404 | Global limiter |
| Implemented | POST | `/api/developer/applications/{appId}/billing/restore` | Developer console | Cookie session role `developer` | Path app id | Service restore alias | 404 | Global limiter |

---

## 6. Platform Admin Routes

These are internal-only production endpoints. They should not appear in public customer docs except with explicit internal labels.

| Status | Method | Route | Audience | Auth | Request | Success | Errors | Rate/cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Internal-only | POST | `/api/admin/sessions/login` | Platform admin | Public | `email`, `password` | Admin auth success | 401/423/403 | Auth limiter |
| Internal-only | POST | `/api/admin/sessions/login/otp/request` | Platform admin | Public | `email`, `role=admin` | Admin OTP sent | 400/401/403 | Auth limiter |
| Internal-only | POST | `/api/admin/sessions/login/otp/verify` | Platform admin | Public | `email`, `code`, `role=admin` | Admin auth success | 400/401/403 | Auth limiter |
| Internal-only | GET | `/api/admin/overview` | Platform admin | Cookie session role `admin` | None | Platform totals | 401/403 | Global limiter |
| Internal-only | GET | `/api/admin/issues` | Platform admin | Cookie session role `admin` | None | Recent audit issue rows | 401/403 | Global limiter |
| Internal-only | POST | `/api/admin/sessions/{sessionId}/revoke` | Platform admin | Cookie session role `admin` | Path session id | Session and refresh family revoked | 404 | Global limiter |
| Internal-only | PATCH | `/api/admin/tenants/{tenantId}/status` | Platform admin | Cookie session role `admin` | `status`, optional `reason` | Tenant status changed, revocations emitted | 400/404 | Global limiter |

---

## 7. Hosted UI Routes

These are frontend routes served by the SPA, not JSON API endpoints. They preserve `client_id`, `role_id`, `returnTo`, `auth_mode`, `state`, `nonce`, `code_challenge`, `code_challenge_method`, and `redirect_uri` where applicable.

| Status | Method | Route | Audience | Auth | Notes |
| --- | --- | --- | --- | --- | --- |
| Implemented | GET | `/tenant/signup` | Browser | Public | Hosted role-user signup page |
| Implemented | GET | `/tenant/signup/verify` | Browser | Public | Hosted role-user signup OTP page |
| Implemented | GET | `/tenant/login` | Browser | Public | Hosted passwordless OTP login page |
| Implemented | GET | `/api/...` | Browser | Public | Public documentation UI routes |
| Implemented | GET | `/developer/...` | Browser | Cookie session | Developer console routes |
| Internal-only | GET | `/admin/...` | Platform admin | Cookie session | Admin console routes |

---

## 8. Post-v1 And Deprecated Routes

| Status | Method | Route | Audience | Auth | Notes |
| --- | --- | --- | --- | --- | --- |
| Deprecated | POST | `/public/api/v1/users/me/delete-request` | Browser | Cookie session | Compatibility alias; prefer `DELETE /public/api/v1/users/me/delete-request`. |

No internal-worker-only HTTP endpoints are mounted under `/public/api/v1` in the current backend.
