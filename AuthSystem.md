# AuthSystem.md

# Standalone Multi-Tenant Authentication Platform

## 1. Product Overview

This document defines a production-level standalone authentication platform intended to work as a developer-friendly alternative to services like AWS Cognito.

Billzen can be the first relying application/client, but the authentication platform must not be designed only for Billzen. It should be built as an independent auth infrastructure product that can be used by multiple SaaS apps, web apps, mobile apps, backend APIs, internal admin panels, and third-party client applications.

The platform should support:

- Email/username + password authentication
- Social login
- Multi-tenant client/application configuration
- Hosted authentication pages
- Custom UI/API-based authentication
- JWT/OIDC-compatible token flows
- JWKS-based token verification
- Refresh-token rotation
- Session management
- Logout all devices
- Account linking
- Email verification
- Password reset
- Tenant-level email sending configuration
- Built-in HTML email customization
- Audit logs
- Webhooks
- Developer/admin console
- Production-grade security defaults

The aim is not just to build login/signup. The aim is to build a reusable authentication infrastructure product.

---

## 1.1 Current Nexera Implementation Status

The codebase now has a working first-pass implementation of the core auth model described in this document.

Implemented so far:

- Tenant signup creates the tenant account and identity only.
- Applications are tenant-created, not auto-created on tenant signup.
- Tenant roles are stored in `TenantRoles`.
- Tenant users are stored in `TenantUsers`.
- Public login uses a client ID, role ID, email, and password; the backend resolves database scope server-side.
- Sessions carry `tenant_role_id` for tenant-user logins.
- Session validation happens on every protected request through the auth middleware.
- Login OTP tokens and revoked sessions are cleaned up daily by backend cleanup jobs.
- Pending developer signups, password reset tokens, and verification tokens are also cleaned up daily once they are expired or resolved.
- Usage events, monthly role MAU counters, endpoint usage counters, billing profiles, payment methods, invoices, and invoice line items now exist in the backend schema.
- Usage aggregates are retained for 10 years and then cleaned up by the backend cleanup job using the India billing timezone.
- Usage aggregation now runs from the backend worker path and rolls auth activity into `RoleMonthlyUsage` while protected requests feed `EndpointUsageCounters`.
- Billing maintenance now covers Razorpay customer references, payment-method storage, monthly invoice generation, and service suspension/restoration hooks.
- MAU counting is user-centric: one active user equals one MAU, and the login method does not change that count.
- Fresh OTP rows are kept long enough to avoid breaking a just-requested login attempt.
- Applications now expose `supports_web`, `supports_mobile`, and `setup_status`, and API keys are blocked until setup is active.
- Application setup now supports draft progress, activation, and one-time API credential generation at activation time.
- Application activation is explicit: saving or skipping email config does not generate credentials or activate the app.
- `setupProgress.readyForActivation` now means active roles, valid trusted base URL, and completed/skipped email setup; API credentials are generated only by activation or rotation.
- The application wizard now treats optional app-owned social-login credentials as Step 4 and API credentials as the final Step 5, showing the API Key Secret only immediately after generation/rotation.
- The primary wizard credential stored on `Applications.client_id/client_secret_*` is accepted by API-key middleware, while `ApplicationApiKeys` rows remain additional developer-created keys.
- `apiKeyAuth` is now mounted on `GET /public/api/v1/integration/api-key/validate` for public integration validation.
- Central validation backend endpoints now exist for server-to-server session validation, access-token validation, OAuth introspection, session status, user status, authorization checks, validation health, and app status.
- Central validation endpoints are protected by application credentials/API keys, with scoped checks for `sessions:validate`, `tokens:validate`, `tokens:introspect`, `users:status`, `apps:status`, and `authorize`.
- Central validation now fails closed with stable machine-readable reason codes when session, user, role, app, app setup, tenant, billing, or service-stop state is not active.
- Successful central validation returns a short `cache_ttl_seconds`, inactive/suspicious validation returns `cache_ttl_seconds: 0`, and validation attempts are recorded in `ValidationAuditLogs`.
- OIDC discovery, JWKS, OAuth authorize/token/userinfo/revoke, signing-key public status, and developer verification-guide endpoints now exist for the local RS256/JWKS verification flow.
- OAuth authorization code creation validates exact registered redirect URIs, requires PKCE S256 plus `state` and `nonce`, stores only hashed authorization codes, and marks codes as one-time use during token exchange.
- Revocation-feed polling and single revocation checks now exist at `GET /public/api/v1/integration/revocations` and `POST /public/api/v1/integration/revocations/check`.
- Session, refresh-token family, user status, role disable, app disable/archive/service-stop, tenant service-stop/disable/suspend, billing stop, logout, logout-all, and OAuth revoke paths now write durable `RevocationEvents`.
- Local RS256 access tokens remain stateless after issue, so already-issued access tokens may verify until expiry unless the customer also uses introspection or the revocation feed. The recommended local access-token TTL remains 5 to 15 minutes.
- Normal backend server startup no longer runs database bootstrap automatically; schema/bootstrap work is explicit through the `backend` `db:init` script.
- Disabled or non-active application setup states revoke active application sessions and refresh tokens, and request/refresh validation re-checks `Applications.setup_status`.
- Role updates now verify `tenantRoleId` ownership before returning a role by id.
- Tenant roles now store role-level web and mobile timeout settings plus `require_signup_otp`.
- Tenant role codes are now generated as non-editable 4-digit numeric values.
- Public tenant-user signup now supports pending OTP flows via `PendingTenantUserSignups`.
- Tenant-user passwordless login OTP endpoints now exist for developer applications.
- Hosted tenant-user signup, verification, and passwordless login pages now exist for application-driven UI flows.
- Successful auth flows now write usage events with idempotency keys for monthly MAU tracking.
- Application email configs now expose explicit incoming and outgoing email fields and enforce `{pushed_value}` across five custom HTML templates: signup OTP, login OTP, forgot password, email verification, and email change OTP.
- Developer signup now requires explicit acceptance of the Privacy Policy and Terms and Conditions before the account request is submitted.
- The developer console now includes the application listing page and the guided new-application wizard.
- The developer console now also includes role management and email configuration/template pages for each application.
- The developer console now also includes the billing page for payment methods, invoices, usage, and pricing.

Current implementation scope:

- Keep the five-template email setup. Do not collapse it back into a single template.
- Keep email configuration sending-only. Nexera uses supplied credentials only for transactional auth email delivery and does not read inbox/mailbox contents.
- Keep invoice-based billing as the active payment structure. Application activation is not currently blocked by a saved card/payment method requirement.
- Keep card-mandatory activation as deferred product policy unless it is explicitly reintroduced later.

Current implementation gaps and plan:

- Google, Facebook/Meta, and Apple social login now complete through Nexera after the customer backend receives the provider callback from its own registered domain.
- Social-login usage emission is implemented through the same monthly-active-user path as password and OTP login.
- Remaining Phase 5 work is concentrated in role-code race/exhaustion handling, role-disable session/refresh-token policy, tenant signup/login OTP re-checks, invoice edge cases, email-delivery fallback clarity, frontend wizard polish, and startup/schema operational hardening.
- OIDC/JWKS public verification examples and customer-backend verification guides remain planned.

This means the current implementation is already moving toward the multi-tenant auth product described here, but the product spec remains the source of truth for future expansion.

---

## 2. Main Goal

The main goal is to allow client applications/startups/developers to integrate authentication into their systems without building identity, token, session, and social-login infrastructure from scratch.

A customer application should be able to:

1. Create an account on the auth platform.
2. Create a tenant/project.
3. Register one or more applications.
4. Configure allowed redirect URLs and origins.
5. Enable email/password and social login methods.
6. Use hosted auth pages or custom APIs.
7. Receive signed JWTs from the platform.
8. Verify tokens using JWKS in their own backend.
9. Store the stable user ID from the auth platform in their own database.
10. Manage users, sessions, providers, logs, and security settings from the developer console.
11. Configure application-owned email sending method and the five reusable auth email templates.

---

## 3. High-Level Product Positioning

The system should sit between:

- AWS Cognito: powerful but complex
- Firebase Auth: easy but not always backend/SaaS-oriented
- Clerk/Auth0-style hosted auth: polished but can be opinionated or expensive
- DIY JWT auth: flexible but risky and often incomplete

The platform should be:

- Simpler than Cognito
- More production-ready than DIY JWT
- Backend-friendly
- Standards-aware
- Multi-tenant from the start
- Practical for startups and SaaS teams
- Flexible for hosted UI and custom UI integrations

---

## 4. V1 Philosophy

Even if this is called V1, it should still be designed with production-level scalability and security from the beginning.

V1 does not mean temporary or insecure. It means the first usable production version.

V1 should include strong foundations for:

- Multi-tenancy
- Tenant isolation
- JWT signing and verification
- JWKS
- Refresh-token rotation
- Session revocation
- Secure password storage
- Account linking
- Social login
- Tenant-scoped email delivery configuration
- Built-in HTML email editor with preview
- Audit logging
- Admin/user management
- Environment separation
- Secure redirect/origin validation

However, some advanced features can still be planned carefully and added later if they are not needed immediately, such as:

- SAML
- SCIM
- Advanced enterprise SSO
- Full passkey ecosystem
- Very advanced authorization engine
- Massive-scale event streaming infrastructure

---

## 5. Core Authentication Methods

The platform should support these login methods:

### 5.1 Email/Username + Password

Users should be able to sign up and log in with:

- Email + password
- Username + password, if enabled by the customer app

Passwords must never be stored in plaintext.

Recommended hashing options:

- Argon2id
- bcrypt
- scrypt

The system should support:

- Signup
- Login
- Password reset
- Password change
- Email verification
- Optional passwordless login OTP, if the developer chooses to expose that flow in their own app
- Account lock/suspension
- Failed login tracking
- Rate limiting

For tenant application users, the developer's own application should call Nexera signup and auth endpoints. Nexera should not assume that end users are manually created from the developer console in the normal production flow.

If a role requires signup email OTP verification, the tenant application user must remain pending and must not be inserted into the final active user table until the correct OTP is entered.

---

### 5.2 Google Login

Google login is supported as a social login provider.

The platform should:

- Redirect users to Google
- Validate the callback
- Verify Google identity data
- Store Google provider subject ID
- Link the Google identity to the correct platform user
- Issue platform-owned tokens after successful login

Important:

Google is used only to verify identity. The platform should still issue its own access tokens, ID tokens, refresh tokens, and sessions.

---

### 5.3 Apple Login

Apple login should be supported.

Important Apple-specific edge cases:

- Apple may provide private relay email.
- Apple may provide full name only once.
- Apple email may not be the best permanent identifier.
- Apple provider subject ID must be stored.
- The user should be able to add and verify an official email later.

The Apple `sub`/provider subject should be treated as the stable social identity anchor.

---

### 5.4 Facebook Login

Facebook login is supported as a social login provider.

Important Facebook-specific edge cases:

- Facebook may not always provide email.
- Facebook identity confidence can be weaker than verified Google email.
- Account linking should be handled carefully.
- Missing email returns a controlled callback error because role-user accounts require an email address.

---

## 6. Multi-Login-Method Account Model

One user account should support multiple linked login methods.

A single user can have:

- Email/username + password
- Google login
- Apple login
- Facebook login
- Future phone OTP
- Future passkey/WebAuthn

Example:

```txt
User: usr_8f4a9c2e

Linked identities:
- password: rohan@example.com
- google: google_sub_123
- apple: apple_sub_456
```

The user should remain the same person/account even when they add, remove, or change login methods.

---

## 7. Stable User ID for Customer Applications

Customer applications should not rely on email as the permanent user identifier.

The auth platform should provide a stable user ID.

Example:

```txt
sub = usr_8f4a9c2e-xxxx-xxxx-xxxx
```

Customer applications can store this ID in their own database.

Example:

```txt
orders.user_id = usr_8f4a9c2e
invoices.user_id = usr_8f4a9c2e
profiles.user_id = usr_8f4a9c2e
```

This ID should not change if:

- User changes email
- User changes username
- User links Google
- User links Apple
- User adds password login
- User removes a social login
- User changes primary email

For OIDC/JWT, this stable ID should be sent as the `sub` claim.

Recommended approach:

- Internally keep a global user ID.
- Externally expose stable app-level or tenant-level user ID as `sub`.
- Ensure the customer app can safely use that value as a foreign key.

---

## 8. Multi-Tenant Architecture

The platform should support many customers/clients using the same authentication system.

A client/startup/company should be represented as a tenant.

A tenant can have multiple applications.

Example:

```txt
Tenant: WriteSpace
Applications:
- Billzen Web App
- Billzen Mobile App
- Billzen Admin Panel
```

Another customer can have:

```txt
Tenant: Startup ABC
Applications:
- Customer App
- Vendor App
- Internal Admin Dashboard
```

For the current Nexera implementation, tenant roles are application-scoped rather than tenant-wide:

- `TenantRoles` stores the role definitions for a specific application.
- `TenantUsers` stores the app-scoped users for that tenant.
- `Sessions` stores `tenant_role_id` so the role context survives login and session refresh.
- `UserIdentities` remains the cross-cutting identity table, but tenant-user authorization is anchored to `TenantUsers` and `TenantRoles`.

Product decision:

- tenant roles remain scoped by `tenant_id` and `app_id`
- `role_code` should be auto-generated by Nexera
- `role_code` should be non-editable by the developer
- because role codes are app-scoped, a 4-digit numeric code is enough
- the first role for an application should be `0001`, the second `0002`, and so on
- role lookup must always check `tenant_id`, `app_id`, and `role_code` together
- each role owns its own signup verification rule and session timeout rules

---

## 9. One Database vs Separate Database Per Client

The platform does not need a separate database for every client in the beginning.

Recommended model:

- Use one shared database.
- Add tenant IDs and app IDs to relevant records.
- Enforce strict tenant isolation in application logic.
- Add database indexes for tenant/app/user lookups.
- Never allow one tenant to access another tenant’s data.

This is called a shared-database multi-tenant architecture.

Important:

Every tenant-scoped table should include `tenant_id` where appropriate.

Every app-scoped table should include `app_id` where appropriate.

Security checks must always verify tenant ownership.

---

## 10. Core Entities / Tables Overview

A full production-level auth system may need tables like:

1. Tenants
2. Applications
3. Users
4. User Identities
5. Credentials / Password Credentials
6. Sessions
7. Refresh Tokens / Refresh Token Families
8. Verification Tokens
9. Password Reset Tokens
10. OAuth Authorization Codes
11. Signing Keys
12. Social Provider Configurations
13. Redirect URIs
14. Allowed Origins
15. Roles
16. Memberships
17. Audit Logs
18. Webhooks
19. Webhook Deliveries
20. Rate Limit / Security Events
21. Email Templates
22. Environment Configurations
23. Application Email Configurations

The first minimum schema can start smaller, but the architecture should allow adding these cleanly.

### 10.1 Minimum Schema Direction Based On The Sample Schema

The sample schema direction is valid as a starting point, but production auth should expand it slightly so tenant-level email delivery and template customization work cleanly.

For the current Nexera V1 implementation, the tenant record also carries the primary developer-auth fields, so there is no separate `Developers` table. The raw tenant ID stays internal; developer-facing account identity uses the masked `public_developer_id` / `publicUserId`.

Recommended additions to the minimum schema:

- `Applications` should remain tenant-owned.
- `Applications` should support web, mobile, or both through explicit platform flags instead of a single mutually exclusive app type.
- `Applications` should support draft/configuring/active-style lifecycle states so API credentials are generated only after activation.
- Application-level session timeout and email verification fields should be removed from the product model.
- `TenantRoles` should store role-level session timeout and signup OTP requirements.
- `TenantRoles.role_code` should be auto-generated as an internal 4-digit numeric code per tenant/application and must not be manually editable or shown as the developer-facing role ID.
- `TenantRoles.public_role_id` should be the developer-facing/public role reference.
- `Users` should keep `tenant_id` for tenant isolation in the first version.
- `UserIdentities` should include at least:
  - `password`
  - `google`
  - `apple`
  - `facebook`
- For tenant users, the permanent social provider ID belongs in `UserIdentities.provider_subject`; that row links back to `TenantUsers` with `user_role = 'tenant_user'` and `user_id = TenantUsers.tenant_user_id`.
- `ApplicationSocialProviders` is only the application-level provider credential/config table and should not contain `tenant_user_id`.
- `Sessions` should store more than status over time:
  - tenant
  - app
  - login method
  - user agent
  - IP
  - expiry
- `RefreshTokens` should ideally become token-family aware later, even if the earliest version starts smaller.
- `AuditLogs` should include tenant and app context where relevant.
- Application-level email delivery and the five auth email templates should live together in one application-owned config record instead of being split across multiple template tables.
- Billing and usage should be tracked at tenant level, with MAU counted per role per application.

Recommended new tables:

1. `TenantEmailConfigs`
2. `PendingTenantUserSignups`
3. `UsageEvents`
4. `RoleMonthlyUsage`
5. `EndpointUsageCounters`
6. `TenantBillingProfiles`
7. `TenantPaymentMethods`
8. `TenantInvoices`
9. `TenantInvoiceLineItems`

### 10.2 Application Email Config Table

This table should store how an application sends auth-related emails.

Recommended fields:

- `tenant_email_config_id`
- `tenant_id`
- `app_id`
- `send_mode`
  - `normal_email`
  - `smtp`
- `from_name`
- `from_email`
- `reply_to_email`
- `incoming_email`
- `incoming_host`
- `incoming_port`
- `incoming_password_encrypted`
- `outgoing_email`
- `smtp_host`
- `smtp_port`
- `smtp_username`
- `smtp_password_encrypted`
- `smtp_encryption`
- `status`
- `created_at`
- `updated_at`

Behavior rules:

- One active email config per application is enough for v1.
- `normal_email` mode requires:
  - email ID
  - password
- `smtp` mode requires separate incoming and outgoing configuration:
  - incoming email
  - incoming host
  - incoming port
  - incoming password
  - outgoing email
  - outgoing host
  - outgoing port
  - outgoing username
  - outgoing password
- Passwords must never be stored in plaintext.
- Credentials should be encrypted at rest.
- Access to these values should be tightly restricted in admin tooling.
- Nexera is acting as an email sender for transactional auth emails, not as a mailbox reader.
- Provided email/SMTP credentials must be used only to send transactional emails on the developer's behalf, such as OTP, verification, reset, and security emails.
- Nexera must not read mailbox contents, inspect inboxes, fetch personal emails, or use credentials for mailbox access.
- If any incoming-looking fields are stored, they are only configuration/compatibility metadata and must not imply inbox reading.
- Privacy policy and product copy should clearly state that credentials are strictly used for sending transactional emails and that mailbox access or personal email reading is not performed.

### 10.3 Application Email Template Storage Inside Email Config

Because the current product uses five fixed auth-template slots per application, the templates do not need a separate table.

Instead, the reusable auth email templates should live inside `TenantEmailConfigs`.

Recommended additional fields on `TenantEmailConfigs`:

- `template_html_signup`
- `template_html_login`
- `template_html_forgot_password`
- `template_html_email_verification`
- `template_html_email_change_otp`

Recommended model:

- Store the editable HTML directly in the five `template_html_*` columns.
- Each populated template must include `{pushed_value}`.
- The active template set belongs to the application email config.

Behavior rules:

- Only one active custom email template should be allowed per application in v1.
- This same template should be reused for OTP, password reset, email verification, and similar auth emails.
- File upload should not be supported.
- The tenant configurer must type or paste content directly into the built-in code editor.
- The template must include `{pushed_value}` exactly.
- Both frontend and backend validation must reject a saved template if `{pushed_value}` is missing.
- `{pushed_value}` is the single dynamic body line controlled by Nexera for all supported auth email flows.

### 10.4 SQL-Style Schema Addition Example

If the project wants to stay close to the sample schema style, the email-related additions can look like this conceptually:

```sql
CREATE TABLE TenantEmailConfigs (
    email_config_id INT PRIMARY KEY AUTO_INCREMENT,
    tenant_id INT NOT NULL,
    app_id INT NOT NULL,
    mode ENUM('normal_email', 'smtp') NOT NULL,

    sender_email VARCHAR(255),
    sender_password_encrypted TEXT,

    smtp_incoming_email VARCHAR(255),
    smtp_incoming_host VARCHAR(255),
    smtp_incoming_port INT,
    smtp_incoming_password_encrypted TEXT,

    smtp_outgoing_email VARCHAR(255),
    smtp_outgoing_host VARCHAR(255),
    smtp_outgoing_port INT,
    smtp_outgoing_password_encrypted TEXT,

    template_html_signup LONGTEXT,
    template_html_login LONGTEXT,
    template_html_forgot_password LONGTEXT,
    template_html_email_verification LONGTEXT,
    template_html_email_change_otp LONGTEXT,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id),
    FOREIGN KEY (app_id) REFERENCES Applications(app_id)
);
```

Also, if the sample identity table is used, the provider enum should expand to include Facebook:

```sql
provider ENUM('password', 'google', 'apple', 'facebook')
```

---

## 11. Tenant and Application Configuration

Each tenant should be able to create one or more applications.

Each application should define:

- App name
- Platform mode:
  - web
  - mobile
  - both web and mobile
- Client ID
- Client secret, only for confidential clients
- API Key ID for server-to-server and management API usage
- API Key Secret for server-to-server and management API usage
- Allowed redirect URIs
- Allowed origins
- Logout redirect URLs
- Primary application domain or base URL for user-facing auth return links
- Enabled login methods
- Session lifetime settings
- Refresh token lifetime settings
- Branding
- Social provider configuration
- Environment: development, staging, production

Each application should also be able to configure sending-only email delivery settings and five reusable custom HTML email templates:

- signup OTP
- login OTP
- forgot password
- email verification
- email change OTP

### 11.0 Application Creation And Activation Wizard

Developer signup should create the verified developer account and the internal tenant account. After email OTP verification, Nexera may create normal auth infrastructure records such as `UserIdentities`, `Sessions`, `RefreshTokens`, and `AuditLogs`, but it must not create an application, role, API key, email config, billing usage record, or endpoint counter until the developer starts the application flow.

Expected application creation flow:

1. Developer clicks `New Application`.
2. Developer chooses whether the application supports:
   - web
   - mobile
   - both web and mobile
3. Developer enters the application name and trusted domain/base URL.
4. Developer adds one or more roles.
5. Nexera auto-generates each role code as a 4-digit numeric value scoped to that tenant/application.
6. Developer configures each role's session timeout:
   - duration value
   - duration unit: hours, days, or months
   - platform scope: web, mobile, or both depending on the application platform mode
7. Developer configures each role's signup email OTP requirement.
8. Developer optionally configures custom email delivery and the five reusable auth email templates.
9. If the developer skips custom email delivery, Nexera's default email service is used.
10. Nexera keeps invoice-based billing as the active payment structure for this phase and does not require saved card/payment-method details for activation.
11. Nexera marks the application setup active.
12. Nexera generates the API Key ID and API Key Secret only after explicit activation.

Important activation rules:

- Application creation should support a draft/configuring state.
- API credentials must not be generated for incomplete draft applications.
- Saving or skipping email setup must not generate API credentials and must not activate the app by itself.
- `setupProgress.readyForActivation` should mean the app has at least one active role, a valid trusted base URL, and configured/skipped email setup. It must not require credentials that are generated during activation.
- The application can become active even if custom email delivery is skipped.
- Skipped custom email delivery means Nexera default email service, not blocked activation.
- The current Phase 5 scope is invoice-based billing without saved-card activation gating.
- Saved-card or card-mandatory activation gating is deferred policy and must not be reintroduced without an explicit product decision.
- API Key Secret must be shown only once after activation and must not be recoverable later.

API credential rules:

- `Client ID` and `Client Secret` are for OAuth/OIDC-style client identification.
- `API Key ID` and `API Key Secret` are for platform management APIs, server-side automation, and app provisioning workflows.
- The primary wizard API Key ID/Secret lives on `Applications.client_id/client_secret_*`.
- Additional developer-created API keys live in `ApplicationApiKeys`.
- `apiKeyAuth` must accept both the primary wizard credential and active `ApplicationApiKeys` rows.
- API-key middleware must reject applications unless both `Applications.status` and `Applications.setup_status` are active.
- Public frontend or mobile apps must never receive an API Key Secret.
- API Key Secret must be shown only once at creation time where possible.
- API Key Secret must be hashed or encrypted at rest and never stored as plaintext in logs.
- API keys should support:
  - creation
  - rotation
  - revocation
  - last-used timestamp
  - optional environment scoping
  - optional permission scoping

### 11.1 Tenant/App Domain Requirement For Auth Emails

For flows like password reset and email verification, the platform needs a trusted destination domain or base URL so that it can generate correct user-facing links.

Recommended rule:

- each application should store a primary domain or base URL
- the platform should use this configured domain when generating password reset and email verification destinations
- raw untrusted URLs must never be accepted from arbitrary request input for these email flows

Practical product behavior:

- if a tenant/app uses hosted auth pages only, the platform can generate links using the platform-hosted auth domain
- if a tenant/app wants links to return users to their own product domain, the tenant/app should configure that domain explicitly
- if no custom domain is configured, the system can still work by falling back to a platform-owned default domain

So the answer is:

- a tenant domain is not always strictly required
- but a trusted configured domain or base URL is required somewhere for password reset and verification flows
- if the tenant wants branded app-specific links, then yes, they should provide their domain/base URL

### 11.2 Tenant Email Delivery Configuration

Each tenant should be able to choose one email sending mode for v1:

1. Normal email mode
2. SMTP mode

#### Normal Email Mode

If the tenant selects normal email mode, the platform should ask for:

- email
- password

This mode is intended to stay simple for tenants who do not want to configure full SMTP details.

#### SMTP Mode

If the tenant selects SMTP mode, the platform should ask for the following for both incoming and outgoing:

- email
- password
- mail server URL
- port

That means SMTP configuration should include:

- incoming email
- incoming password
- incoming mail server URL
- incoming port
- outgoing email
- outgoing password
- outgoing mail server URL
- outgoing port

If outgoing username differs from outgoing email, the backend can support an optional outgoing username field. The default product UX should ask for two emails, two servers, two ports, and two passwords, and can map the outgoing email to the SMTP username unless the developer explicitly overrides it later.

Nexera's role in this flow is sending-only:

- credentials are used to send transactional auth emails on behalf of the developer's application
- credentials must not be used to access, read, index, or inspect the developer's mailbox
- Nexera is not an email inbox client and should not expose mailbox-reading functionality
- privacy policy must state that email credentials are strictly used for transactional sending and that no personal email reading is performed

Important product rule:

- v1 should support one active email configuration per application.
- Switching configuration should keep the old config disabled rather than silently overwriting history where possible.
- Email credentials must be encrypted at rest and masked in the admin UI after save.

### 11.3 Application HTML Email Customization

Each application should be able to customize five reusable HTML email templates.

This customization should be used across auth email flows such as:

- signup OTP email
- login OTP email
- password reset email
- email verification email
- email change OTP email

V1 customization rules:

- only the five supported auth-template slots are editable in the current phase
- no template file upload is allowed
- the configurer must use a built-in code editor
- a real-time rendered email preview should appear beside or below the editor
- the preview should update as the HTML is edited
- the system should not allow arbitrary backend logic in the template
- the stored templates are raw HTML and must render as professional auth emails
- because the template slots are fixed per application, they should be stored in the application email config rather than in a separate template table

### 11.4 Required Placeholder Behavior

The primary supported placeholder for dynamic auth content must be:

```txt
{pushed_value}
```

This placeholder should be replaced by the platform with the correct fixed auth content for the email type.

Examples:

- OTP email:

```txt
The OTP for the recent login request is 012345
```

- Password reset email:

```txt
Click the following link to reset your password: https://app.example.com/reset-password/abc123
```

- Email verification email:

```txt
Click the following link to verify your email: https://app.example.com/verify-email/xyz456
```

Important rule:

- The tenant controls the surrounding HTML design.
- The platform controls the value injected into `{pushed_value}`.
- The platform must guarantee that `{pushed_value}` is always available for supported email flows.
- Frontend validation must block saving templates that do not contain `{pushed_value}`.
- Backend validation must also reject templates that do not contain `{pushed_value}`.
- The platform should reserve the right to internally map different email-event payloads into this single placeholder.
- The platform should inject already-formatted professional content rather than forcing tenants to manually compose raw reset or verification URLs.

For link-based flows:

- the platform should generate a trusted destination URL internally
- the platform should inject hyperlink-ready HTML content into `{pushed_value}`
- the tenant should not receive a raw unescaped URL and be expected to manually format it

Example rendered content:

- Password reset:

```html
Click <a href="https://app.example.com/reset-password/abc123">here</a> to reset your password.
```

- Email verification:

```html
Click <a href="https://app.example.com/verify-email/xyz456">here</a> to verify your email.
```

This keeps the presentation professional and reduces the risk of tenants handling auth links incorrectly.

### 11.5 Email Template Editor UX

The admin/developer console should provide:

- HTML code editor
- real-time rendered preview
- preview reset option
- validation for missing `{pushed_value}`
- save and publish action

If the implementation chooses JSON-backed storage, the console can still expose:

- visual/code editing mode
- JSON-backed persistence under the hood
- rendered HTML preview for the tenant

The preview should support sample states such as:

- OTP preview
- password reset preview
- verification preview

At least one preview mode must inject a realistic sample `{pushed_value}` so the tenant can see how the email will actually look.

---

## 12. Application Types

The platform should support multiple app types.

For the application creation wizard, the product model should not force web and mobile into a single mutually exclusive `app_type`.

Recommended V1 product model:

- `supports_web`
- `supports_mobile`
- optional later flags for backend API and machine-to-machine flows

This allows one application to support:

- web only
- mobile only
- both web and mobile

Role timeout settings should follow the selected platform support. If an application supports both web and mobile, every role can define separate timeout rules for web and mobile.

Timeout rules should store:

- duration value
- duration unit:
  - hours
  - days
  - months
- platform scope:
  - web
  - mobile

No product rule should hard-code web to hours or mobile to months. The defaults can still be:

- web default: 10 hours
- mobile default: 6 months

but the developer should be allowed to choose hours, days, or months for either platform.

### 12.1 Web SPA

Examples:

- React
- Vue
- Angular

Rules:

- Public client
- No trusted client secret
- Must use Authorization Code + PKCE
- Strict redirect URI validation
- Strict allowed origin validation

---

### 12.2 Traditional Server Web App

Examples:

- Express server-rendered app
- Laravel app
- Django app

Rules:

- Confidential client
- Can use client secret
- Can use secure HTTP-only cookies
- Requires CSRF protection for cookie-based flows

---

### 12.3 Mobile App

Examples:

- React Native
- iOS
- Android
- Expo

Rules:

- Public client
- No client secret
- Must use PKCE
- Use secure browser-based auth flow
- Use deep links/universal links carefully
- Store tokens in secure storage/keychain/keystore

---

### 12.4 Backend API

Rules:

- Validates JWT access tokens
- Checks issuer
- Checks audience
- Checks expiry
- Checks token type
- Uses JWKS to verify signature

---

### 12.5 Machine-to-Machine

Can be added when needed.

Rules:

- Confidential client
- Uses client credentials flow
- No user login
- Short-lived service tokens
- Strong secret rotation

---

## 13. Hosted Auth UI

The platform should provide hosted auth pages.

Hosted pages should include:

- Login
- Signup
- Forgot password
- Reset password
- Verify email
- Social login buttons
- Consent screen if needed
- Error screen
- Logout confirmation
- Session/device management

Hosted UI should support:

- Tenant/app branding
- Logo
- Theme colors
- Product name
- Custom domain later
- Mobile responsive layout
- Accessibility
- Clear error messages
- Safe redirects only

Hosted auth pages are useful because developers can integrate faster and avoid common security mistakes.

---

## 14. Custom UI / API-Based Auth

Developers should also be able to build their own UI and call the auth APIs directly.

This should support:

- Custom login form
- Custom signup form
- Custom password reset UI
- Custom social-login button that redirects through the auth platform
- Backend verification using JWKS
- Frontend SDK helpers
- Mobile SDK helpers

Important:

Custom UI must still follow platform security rules:

- Rate limits
- CSRF where cookies are used
- PKCE for public clients
- Secure redirect validation
- Token lifetime rules
- Safe error messages

---

## 15. JWT and OIDC Token Model

The platform should issue its own tokens.

### 15.1 Access Token

Access tokens should be:

- JWT
- Short-lived
- Signed by platform keys
- Verifiable through JWKS
- Used by customer APIs
- Scoped to app/audience
- Expire quickly

Recommended lifetime:

```txt
5 to 15 minutes
```

Access token should include claims like:

```json
{
  "iss": "https://auth.yourdomain.com",
  "sub": "usr_8f4a9c2e",
  "aud": "app_123",
  "exp": 1710000000,
  "iat": 1709999100,
  "jti": "jwt-id-value",
  "token_type": "access_token",
  "role_code": "0001",
  "session_id": "128"
}
```

---

### 15.2 ID Token

ID tokens are for identity information in OIDC flows.

They can include:

- subject/user ID
- email
- email verified status
- name
- picture
- auth time
- nonce

ID tokens should not be used as API authorization tokens.

---

### 15.3 Refresh Token

Refresh tokens should be:

- Long-lived
- Opaque/random
- Hashed in database
- Rotated on every use
- Tied to a session
- Tied to a token family
- Revocable
- Monitored for reuse

Refresh token rotation is required for production-level security.

---

## 16. JWKS and Key Rotation

The platform should expose JWKS so customer backends can verify JWTs.

The platform needs:

- Signing keys
- Key IDs (`kid`)
- JWKS endpoint
- Active key
- Previous keys during grace period
- Key rotation process

JWT headers should include:

```json
{
  "alg": "RS256",
  "kid": "key_2026_01"
}
```

Customer apps verify JWTs using:

- Issuer
- Audience
- Expiry
- Signature
- `kid` matched through JWKS

---

## 17. Refresh Token Reuse Detection

When refresh-token rotation is enabled, each refresh token should be usable only once.

Flow:

1. User logs in.
2. Platform issues refresh token A.
3. Client uses refresh token A.
4. Platform validates A.
5. Platform marks A as used.
6. Platform issues refresh token B.
7. If refresh token A is used again, treat it as suspicious.

If an old refresh token is reused, the platform should:

- Treat it as possible token theft/replay
- Revoke the affected token family
- Revoke the affected session
- Temporarily block/rate-limit the IP/device
- Alert the user and/or tenant admin
- Add an audit log/security event
- Require re-login if needed

Example status:

```txt
refresh_token_family.status = compromised
```

---

## 18. Session Management

The platform should maintain a session store.

Session records should track:

- User
- Tenant
- App
- Device/client
- IP address
- User agent
- Login method
- Created time
- Last used time
- Expiry
- Status: active/revoked/expired/compromised
- Refresh token family

Example:

```txt
sessions
- id
- user_id
- tenant_id
- app_id
- status
- created_at
- last_used_at
- revoked_at
```

Sessions enable:

- Logout
- Logout all devices
- Admin-forced logout
- Session inspection
- Suspicious activity detection
- Device management

For tenant application users, session expiry must be resolved from the authenticated role, not from the application record.

Required behavior:

- Tenant user login receives a client ID and role ID.
- Nexera resolves the application scope server-side before resolving the role.
- Nexera reads that role's platform-specific timeout configuration.
- Nexera selects the correct timeout based on whether the login flow is web or mobile.
- Nexera stores the resulting `expires_at` on the session.
- Updating a role timeout should affect future sessions, not silently mutate existing session expiry unless a specific force-expire/revoke action is triggered.

---

## 19. Logout

Normal logout should:

- Revoke the current session
- Revoke the current refresh token family
- Clear cookies if cookie-based
- Return success even if already logged out

Access tokens may remain valid until they expire, unless API-side session checks are enabled.

Because of this, access tokens should be short-lived.

---

## 20. Logout All Devices

The platform should support a logout-all-devices feature.

When triggered:

1. Find all active sessions for the user/app/tenant, depending on selected scope.
2. Mark those sessions as revoked.
3. Revoke all related refresh token families.
4. Clear current cookies if browser flow.
5. Remove session cache from Redis if Redis is used.
6. Add audit log entry.
7. Notify user if appropriate.

Access tokens should be short-lived. For sensitive APIs, customer apps can call introspection/session-check or verify session status.

---

## 21. Password Reset Behavior

Password reset should not automatically revoke all active sessions by default.

The user should be given an option:

```txt
Log me out from all other devices
```

Recommended behavior:

| Scenario | Recommended Behavior |
|---|---|
| Normal forgot-password reset | Ask whether to revoke all sessions |
| Suspicious reset | Recommend revoking all sessions |
| Admin-forced password reset | Revoke all sessions by default |
| User changes password while logged in | Offer logout-all-devices option |

Password reset tokens must be:

- Random
- Short-lived
- Hashed in DB
- Single-use
- Revoked after use
- Not exposed in logs

---

## 22. Account Suspension / Ban / Disable

If an admin suspends, bans, or disables a user:

1. User status should be changed.
2. Login attempts should check account status.
3. Existing sessions should be revoked.
4. Refresh tokens should be revoked.
5. The user should receive a notification where appropriate.
6. An audit log should be created.
7. Tenant/admin should see the action in logs.

Possible user statuses:

```txt
active
pending_verification
locked
suspended
banned
disabled
deleted
```

Important:

Access tokens are stateless JWTs and may remain technically valid until expiry. Therefore:

- Keep access tokens short-lived.
- Revoke refresh tokens immediately.
- For highly sensitive endpoints, check current session/user status.

---

## 23. Account Linking Edge Cases

### 23.1 Email/Password First, Google Later

If an email/password account exists and the user tries Google login with the same verified email:

Recommended behavior:

- Do not create a duplicate account.
- Prompt the user to link Google to the existing account.
- Confirm ownership through password login or OTP.
- Link Google provider subject to the same user.

---

### 23.2 Google First, Password Later

If a user signs up with Google first and later wants email/password:

Recommended behavior:

- Add a password credential to the same user account.
- Do not create a new user.
- Require email verification if needed.
- Keep the same stable user ID.

---

### 23.3 Apple Relay Email

If Apple provides a private relay email:

Recommended behavior:

- Store Apple provider subject as the stable identity.
- Allow user to add official email later.
- Verify official email before using it as primary.
- Keep Apple linked to the same user.

---

### 23.4 Provider Email Changes

Google/Apple/Facebook may not notify the platform when a user changes email.

Recommended behavior:

- Do not rely on email as permanent identity anchor.
- Use provider + provider subject ID.
- Update email as profile data only after safe verification.
- Prevent duplicate accounts by checking linked identities.

---

### 23.5 Unverified Social Email

If social provider returns an unverified email:

Recommended behavior:

- Do not auto-link solely by email.
- Require verification.
- Require user confirmation.
- Treat identity confidence as lower.

---

### 23.6 Missing Email from Social Provider

If provider does not return email:

Recommended behavior:

- Create/link using provider subject ID.
- Ask user to add and verify email.
- Do not block login if email is not mandatory for that tenant/app.
- If app requires email, enforce email collection before completing onboarding.

---

## 24. Authorization Code and Token Interception Protection

For hosted auth/OIDC-style flows, the platform should protect against authorization-code theft.

Use:

- Authorization Code flow
- PKCE
- One-time-use authorization codes
- Short code expiry
- Exact redirect URI matching
- `state`
- `nonce`
- Original request/session binding where possible

Authorization codes should:

- Expire quickly
- Be usable only once
- Be stored hashed or protected if persisted
- Be bound to client/app/redirect URI
- Require correct PKCE verifier during exchange

This prevents stolen codes from being useful.

---

## 25. CSRF Protection

CSRF protection is required for cookie-based browser flows.

Use CSRF protection when:

- Browser cookies are used for authentication
- Hosted UI uses sessions
- Traditional server apps use secure cookies

CSRF may not be needed in the same way for pure bearer-token API flows, but state/nonce are still required for OAuth/OIDC redirect flows.

Cookie settings should include:

- `HttpOnly`
- `Secure`
- `SameSite=Lax` or `SameSite=Strict` depending on flow
- Correct domain/path
- Short session lifetimes where needed

---

## 26. Redirect URI and Origin Validation

Production security requires strict redirect URI validation.

Rules:

- No wildcard redirects in production.
- No open redirects.
- Exact redirect matching wherever possible.
- Localhost allowed only for development apps.
- App-specific redirect URI allowlist.
- App-specific allowed origin allowlist.
- Logout URLs should also be validated.

Bad:

```txt
https://example.com/*
```

Good:

```txt
https://app.example.com/auth/callback
```

---

## 27. Rate Limiting and Abuse Protection

The platform should include rate limits for:

- Login attempts
- Signup attempts
- Password reset requests
- Email verification requests
- OTP requests if added later
- Refresh token attempts
- Social callback abuse
- Authorization code exchange
- Webhook retries where relevant

Rate limits can be based on:

- IP address
- User ID
- Email
- Tenant ID
- App ID
- Device fingerprint/session
- Combination of these

Redis is useful for fast distributed rate limits.

---

## 28. Audit Logs

Audit logging is required for production.

Audit events should include:

- Login succeeded
- Login failed
- Signup completed
- Email verified
- Password reset requested
- Password reset completed
- Password changed
- User suspended
- User reactivated
- Session revoked
- Logout all devices
- Refresh token reuse detected
- Social identity linked
- Social identity unlinked
- App settings changed
- Redirect URI changed
- Secret rotated
- Signing key rotated
- Webhook created/updated/deleted

Audit log fields should include:

- Tenant ID
- App ID
- User ID
- Actor ID
- Event type
- IP address
- User agent
- Metadata JSON
- Created timestamp

---

## 29. Webhooks

The platform should emit webhook events for customer apps.

Example events:

```txt
user.created
user.updated
user.verified
identity.linked
identity.unlinked
login.succeeded
login.failed
session.created
session.revoked
password.reset_requested
password.reset_completed
refresh_token.reuse_detected
app.secret.rotated
```

Webhook requirements:

- Signed webhooks
- Retry support
- Delivery logs
- Idempotency key/event ID
- Replay from console
- Timeout handling
- Dead-letter/failure visibility

Webhook signatures are important so customer apps can verify events came from the auth platform.

---

## 29.1 Usage, Billing, Razorpay, And MAU Tracking

Nexera should use a pay-as-you-go billing model.

There should be:

- no fixed feature plans
- no security upsells
- a configurable minimum monthly tenant bill
- MAU-based pricing tiers
- endpoint-call counters for future billing, PDF creation, webhook auth, and analytics

Billing ownership:

- billing profile lives at tenant/developer level
- Razorpay customer ID lives at tenant/developer level
- saved payment method/card reference lives at tenant/developer level
- invoices live at tenant level
- invoice line items must be grouped per application
- MAU tier billing must be calculated per application, not by pooling all tenant applications together
- role usage rolls up into its application first, then application totals are added to the tenant invoice

The backend `.env.example` currently includes invoice and usage billing switches and tier defaults:

```txt
BILLING_TIMEZONE=Asia/Kolkata
BILLING_MINIMUM_MONTHLY_FEE_INR=999
BILLING_INVOICE_GENERATION_DAY=5
BILLING_INVOICE_DUE_DAY=15
BILLING_SUSPEND_ON_OVERDUE=YES
BILLING_MAU_TIER_1_LIMIT=10000
BILLING_MAU_TIER_1_PRICE_INR=0.40
BILLING_MAU_TIER_2_LIMIT=40000
BILLING_MAU_TIER_2_PRICE_INR=0.30
BILLING_MAU_TIER_3_LIMIT=50000
BILLING_MAU_TIER_3_PRICE_INR=0.20
BILLING_MAU_TIER_4_LIMIT=100000
BILLING_MAU_TIER_4_PRICE_INR=0.15
BILLING_MAU_TIER_5_LIMIT=UNLIMITED
BILLING_MAU_TIER_5_PRICE_INR=0.10
USAGE_RETENTION_YEARS=10
```

Current payment and activation scope:

- invoice-based billing is the active payment structure
- application activation must not require saved card/payment-method details in the current phase
- card details must not be stored directly by Nexera
- Nexera may store Razorpay customer/payment/order/payment references for invoice payment and reconciliation
- saved-card or card-mandatory activation gating is deferred and should only be reintroduced after an explicit product decision

Invoice and overdue rules:

- bills should be generated on the 5th day of every month in `Asia/Kolkata`
- invoice due date should be the 15th day of that same month
- even when no saved-card mandate is active and `BILLING_MINIMUM_MONTHLY_FEE_INR=0`, unpaid usage invoices are still due by the 15th
- if the outstanding invoice is not cleared by the 15th, Nexera should stop service until the dues are cleared
- service stop should disable auth service for the affected tenant/applications while preserving data for reactivation after payment
- once dues are cleared, service can be restored without forcing the developer to recreate applications

Monthly Active User rules:

- MAU is counted per tenant, per application, per role, per month
- a user is counted once in that tenant/application/role/month bucket
- billing totals should be calculated per application
- if one tenant has three applications with 10,000 MAUs each, pricing is calculated as 10,000 MAUs for each application, not as one pooled 30,000 MAU tenant total
- the event that counts a user as active is the first successful auth-related action in that month
- auth-related action examples:
  - successful signup verification
  - successful password login
  - successful passwordless OTP login
  - successful social login
  - successful refresh/session continuation if this is the first auth activity for the month

Recommended usage tables:

- `UsageEvents`
- `RoleMonthlyUsage`
- `EndpointUsageCounters`
- `TenantBillingProfiles`
- `TenantPaymentMethods`
- `TenantInvoices`
- `TenantInvoiceLineItems`

`UsageEvents` should be append-first and used for event aggregation.

Recommended fields:

- `usage_event_id`
- `tenant_id`
- `app_id`
- `tenant_role_id`
- `tenant_user_id`
- `event_type`
- `endpoint_key`
- `idempotency_key`
- `event_month`
- `event_year`
- `occurred_at`
- `meta_json`
- `processed_at`

`RoleMonthlyUsage` should store the monthly aggregate.

Recommended fields:

- `role_monthly_usage_id`
- `tenant_id`
- `app_id`
- `tenant_role_id`
- `billing_year`
- `billing_month`
- `active_user_count`
- `first_event_at`
- `last_event_at`
- `created_at`
- `updated_at`

`EndpointUsageCounters` should store endpoint counts for analytics and future billing.

Recommended fields:

- `endpoint_usage_counter_id`
- `tenant_id`
- `app_id`
- `tenant_role_id`
- `endpoint_key`
- `billing_year`
- `billing_month`
- `call_count`
- `success_count`
- `failure_count`
- `created_at`
- `updated_at`

Usage aggregation decision:

- use event aggregation from the beginning
- auth endpoints write usage events
- a worker/cron aggregates usage events into monthly counters
- endpoint counters should be aggregated from usage events, not incremented as the only source of truth
- event writes should use idempotency keys to avoid double counting retries

Retention:

- keep monthly MAU counters for 10 years
- delete records that are older than 10 years
- deletion should run by cleanup job on the 1st day of every month
- billing timezone is India timezone only: `Asia/Kolkata`
- on February 1, 2036, January 2026 usage records should be deleted for all tenants
- old usage records should be fully deleted, not archived

Pricing algorithm:

1. Find the tenant's monthly usage grouped by application and role.
2. For each application, sum the role-level MAU buckets for that application.
3. Apply MAU tier pricing separately to each application.
4. Add application-level invoice line items to the tenant invoice.
5. Apply tier pricing per application:
   - first 10,000 MAUs at configured tier 1 rate
   - next 40,000 MAUs at configured tier 2 rate
   - next 50,000 MAUs at configured tier 3 rate
   - next 100,000 MAUs at configured tier 4 rate
   - remaining unlimited MAUs at configured tier 5 rate
6. Add the configured minimum monthly fee according to product billing policy if usage-based total is lower than the minimum.
7. Generate invoice on the 5th day of the month.
8. Require payment by the 15th day of the same month.
9. Stop service for overdue tenants/applications if payment is not cleared by the due date.

The exact prices should remain environment-configurable so Nexera can change pricing without code changes.

---

## 30. Redis vs Kafka

### Redis

Redis is an in-memory data store.

Use Redis for:

- Caching
- Rate limiting
- Temporary blocks
- Session cache
- Revocation cache
- Short-lived OTP/auth transaction state
- Distributed locks
- Fast lookup data

Redis is very fast and works well for low-latency key-value use cases.

---

### Kafka

Kafka is a distributed event streaming platform.

Use Kafka for:

- High-volume event pipelines
- Real-time analytics
- Large-scale audit event processing
- Streaming logs
- Massive webhook/event delivery pipeline
- Multi-service event-driven architecture

Kafka is powerful but operationally heavier.

---

### Project Decision

For this auth platform:

- Kafka is not required initially.
- Node.js + MySQL can implement the full core system.
- Redis is optional but useful for performance, rate limiting, and session/revocation cache.
- Kafka or alternatives can be introduced later only if event volume becomes very high.

---

## 31. Kafka Alternatives

If large event streaming is needed later, possible options include:

- RabbitMQ
- NATS
- AWS SQS
- AWS SNS
- AWS EventBridge
- AWS Kinesis
- Google Pub/Sub
- Apache Pulsar
- Managed Kafka services

For early production, a simpler queue/job table may be enough for:

- Emails
- Webhook retries
- Cleanup jobs
- Audit processing

---

## 32. Infrastructure Recommendation

For a practical production-ready first version:

### Required

- Node.js/Express backend
- MySQL database
- JWT library
- Secure password hashing
- Email service
- HTTPS
- Proper environment variables
- Audit logging
- Secure secret handling

### Strongly Recommended

- Redis for rate limits/session cache
- Background worker for emails/webhooks
- Object storage only if needed for assets/log exports
- Monitoring and alerting
- Centralized logs
- Backup strategy

### Not Required Immediately

- Kafka
- Kubernetes
- Multi-region active-active
- Complex microservices
- SAML/SCIM
- Full enterprise IAM suite

---

## 33. Security Checklist

The system should implement:

- Password hashing with Argon2id/bcrypt/scrypt
- Refresh tokens hashed at rest
- Reset tokens hashed at rest
- Verification tokens hashed at rest
- App secrets hashed or strongly protected
- Social provider secrets encrypted/protected
- Access tokens short-lived
- Refresh token rotation
- Refresh token reuse detection
- JWKS endpoint
- Signing key rotation
- `kid` in JWT header
- Issuer validation
- Audience validation
- Expiry validation
- Token type validation
- PKCE for public clients
- CSRF protection for cookie flows
- `state` and `nonce` for OAuth/OIDC
- Strict redirect URI validation
- Strict origin validation
- Account status checks
- Session revocation
- Logout all devices
- Rate limits
- Audit logs
- Webhook signing
- Admin action logs

---

## 34. Production Edge Case Matrix

| Edge Case | Decision / Best Practice |
|---|---|
| Email/password user logs in with Google same email | Link after verification/confirmation |
| Google user later adds password | Add password credential to same user |
| Apple relay email | Store Apple subject; allow official verified email |
| Social provider email changes | Use provider subject, not email, as anchor |
| Social provider missing email | Ask user to add/verify email if required |
| Password reset | Keep sessions active by default; offer logout all devices |
| Admin suspends user | Revoke sessions/tokens and notify user |
| Refresh token reused | Revoke token family, flag suspicious, alert admin |
| User logs out all devices | Revoke all sessions and refresh token families |
| Auth code stolen | PKCE + one-time short-lived auth code |
| Public frontend app | No client secret; use PKCE |
| Cookie flow | Use CSRF protection |
| Customer app stores user | Store stable `sub`, not email |
| Multi-client platform | Use shared DB with tenant isolation |
| High event volume | Add queue/event system later if required |
| Developer verifies signup email | Create tenant account plus normal identity/session/audit records; do not create application or API credentials automatically |
| Developer never creates application | Keep tenant account valid with empty application list |
| Application creation abandoned midway | Keep application as draft/configuring; do not generate API credentials |
| Application supports web and mobile | Store platform support flags and collect role timeout values for both platforms |
| Role code collision | Generate next 4-digit role code inside tenant/application scope and enforce unique index |
| Developer tries to edit role code | Block in frontend and backend; role code is non-editable |
| First role for application | Use `0001`, not `DEFAULT` |
| Role timeout changed later | Apply to future sessions; do not mutate existing sessions unless developer explicitly revokes or expires sessions |
| Role requires signup OTP | Keep user pending and do not create final tenant user until OTP is correct |
| User requests passwordless login OTP | Allow if developer exposes that flow; it is separate from signup verification |
| App skips custom email setup | Mark email setup skipped and use Nexera default email service; do not auto-generate credentials until explicit activation |
| Custom email template missing `{pushed_value}` | Reject in frontend and backend |
| Email template count | Keep five application email templates: signup OTP, login OTP, forgot password, email verification, email change OTP |
| SMTP config has separate incoming/outgoing mailboxes | Store incoming email/password/server/port and outgoing email/password/server/port separately |
| Email config secrets displayed after save | Never reveal saved passwords; show configured/masked status only |
| Current billing scope | Use invoice-based billing; do not block activation on saved card/payment-method details |
| Future card-mandatory policy | Deferred until explicitly reintroduced; do not mix it into current Phase 5 activation work |
| API key requested before activation | Block; generate API Key ID and API Key Secret only after activation |
| API Key Secret viewed later | Block; show raw secret only once after generation/rotation |
| Primary wizard API key | Accept `Applications.client_id/client_secret_*` through API-key middleware |
| Additional API keys | Keep `ApplicationApiKeys` for extra developer-created keys, rotation, revocation, and list views |
| API key used while app is draft/disabled | Reject unless both application `status` and `setup_status` are active |
| Duplicate usage event retry | Use idempotency key so aggregation does not double count |
| User has multiple auth events in one month | Count MAU once per tenant/application/role/month |
| Same user has two roles | Count separately per role per application |
| Tenant has multiple applications | Calculate MAU pricing per application, not as one pooled tenant MAU total |
| One tenant has three apps with 10,000 MAUs each | Bill three separate 10,000-MAU application totals, not one 30,000-MAU tenant total |
| Endpoint billing not priced yet | Still record endpoint usage counters for future billing and webhook/PDF flows |
| Monthly usage older than 10 years | Fully delete by India-time monthly cleanup job |
| Billing timezone ambiguity | Use `Asia/Kolkata` only |
| Monthly fixed fee is zero and no card mandate is active | Generate usage invoice on the 5th; require payment by the 15th |
| Invoice unpaid after due date | Stop service until outstanding dues are cleared |
| Dues cleared after service stop | Restore service without requiring app recreation |
| Current app-level timeout fields exist | Migrate product plan to role-level fields and remove app-level fallbacks |
| Current app-level email verification flag exists | Migrate product plan to role-level signup OTP requirement and remove app-level fallback |

---

## 35. Suggested Initial Table List

A strong current-code-aligned schema can include:

1. `Tenants`
2. `Applications`
3. `Admins`
4. `UserIdentities`
5. `Sessions`
6. `RefreshTokens`
7. `VerificationTokens`
8. `PasswordResetTokens`
9. `LoginOtpTokens`
10. `PendingDeveloperSignups`
11. `PendingEmailChanges`
12. `TenantRoles`
13. `TenantUsers`
14. `PendingTenantUserSignups`
15. `ApplicationRedirectUris`
16. `ApplicationAllowedOrigins`
17. `ApplicationLogoutRedirectUris`
18. `ApplicationDomains`
19. `ApplicationApiKeys`
20. `TenantEmailConfigs`
21. `AuditLogs`
22. `SecurityEvents`
23. `WebhookDeliveries`
24. `UsageEvents`
25. `RoleMonthlyUsage`
26. `EndpointUsageCounters`
27. `TenantBillingProfiles`
28. `TenantPaymentMethods`
29. `TenantInvoices`
30. `TenantInvoiceLineItems`
31. `SigningKeys`
32. `SocialProviderConfigs`
33. `OAuthAuthorizationCodes`

This can be reduced later, but starting with a complete view helps avoid missing production concerns.

---

## 36. Important Design Warnings

Avoid these mistakes:

- Do not store passwords in plaintext.
- Do not store refresh tokens in plaintext.
- Do not use long-lived access tokens.
- Do not trust client secrets in frontend/mobile apps.
- Do not allow wildcard redirect URIs in production.
- Do not use email as the only stable identity anchor.
- Do not skip JWT issuer/audience checks.
- Do not allow account linking based only on unverified email.
- Do not ignore refresh token reuse.
- Do not build without audit logs.
- Do not mix tenant data without strict isolation.
- Do not rely only on cron jobs for urgent session revocation; mark sessions revoked immediately and optionally use workers for cleanup.

---

## 37. Recommended V1 Build Order

1. Tenant/developer signup and OTP verification
2. Draft application creation wizard
3. Web/mobile platform flags
4. Role model with auto-generated 4-digit role codes
5. Role-level session timeout and signup OTP rules
6. Tenant-user signup API with pending-user OTP flow
7. Email/password signup/login
8. Password hashing
9. Email verification
10. Application activation and API key generation
11. Usage event capture and aggregation foundation
12. Razorpay tenant billing profile/payment method foundation
13. JWT access token issuance
14. JWKS endpoint
15. Refresh token rotation
16. Session table
17. Logout and logout-all-devices
18. Password reset
19. Google login
20. Account linking
21. Apple login
22. Admin/user suspension
23. Audit logs
24. Redirect/origin validation
25. Basic hosted UI
26. Developer console
27. Webhooks
28. Redis-based rate limiting/session cache
29. Billzen integration

---

## 38. Summary of Decisions Made

The current agreed direction is:

- Build a standalone auth platform, not just Billzen auth.
- Support email/username + password.
- Support Google, Apple, and later other social providers.
- One user can have multiple linked login methods.
- Stable user ID should be given to customer apps.
- Customer apps should store stable user ID, not email.
- Apple private relay should be handled through Apple subject ID plus optional official verified email.
- Password reset should not automatically revoke all sessions by default.
- User should have a logout-all-devices option.
- Admin suspension should revoke sessions and notify the user.
- Refresh token reuse should be treated as suspicious token theft/replay.
- Authorization code flow should use PKCE, state, nonce, one-time codes, and strict redirect validation.
- Node.js + MySQL can implement the full system.
- Redis is useful but optional.
- Kafka is not required unless event streaming scale becomes very large.
- One shared database with tenant isolation is acceptable.
- The system should be designed production-level from the first usable version.
- Developer signup creates the verified tenant/developer account, but no application is created automatically.
- Applications support web, mobile, or both through explicit platform support.
- Role codes are auto-generated, non-editable, 4-digit numeric values scoped to tenant/application.
- Role-level session timeout and signup OTP rules replace application-level fallback settings.
- Tenant users are normally created through developer app API calls, not manual console entry.
- If role signup OTP is required, the tenant user is not created until OTP succeeds.
- Passwordless login OTP is optional functionality developers can expose separately from signup verification.
- Every custom auth email template must include `{pushed_value}` exactly.
- Applications can skip custom email configuration and use Nexera default email service.
- API Key ID and API Key Secret are generated only after application activation.
- Billing and Razorpay payment method records live at tenant level.
- MAU is counted per tenant/application/role/month.
- MAU pricing is calculated per application, not from one pooled tenant total.
- Bills are generated on the 5th of every month and due by the 15th in `Asia/Kolkata`.
- Current billing is invoice-based and must not block activation on saved card/payment-method details.
- Unpaid outstanding invoices still stop service after the due date according to billing settings.
- Usage capture should use event aggregation from the beginning.
- Usage retention is 10 years, India timezone only, and old rows are fully deleted.
- Monthly minimum fee and MAU tier pricing must be environment-configurable.

---

## 39. Final Product Direction

This auth system should be treated as infrastructure.

The most important production-level areas are:

- Token lifecycle
- Refresh-token rotation
- Session revocation
- Account linking
- Social provider identity handling
- Tenant isolation
- Secure redirects
- Audit logs
- Developer experience
- Stable IDs for customer apps
- Clear security defaults

The product becomes valuable if it helps developers avoid dangerous auth mistakes while still giving them flexibility to use hosted UI, custom UI, social login, JWT verification, and multi-tenant application management.

---

## 40. Implementation Checklist

This section converts the product direction into a practical implementation checklist for Nexera.

Items are grouped by system area so backend, frontend, database, and console work can be tracked clearly.

### 40.1 Foundation and Data Model

- [ ] Finalize the core database schema for:
  - `Tenants`
  - `Applications`
  - `Admins`
  - `UserIdentities`
  - `Sessions`
  - `RefreshTokens`
  - `AuditLogs`
- [ ] Add missing production tables:
  - `PasswordResetTokens`
  - `VerificationTokens`
  - `ApiKeys` or `ApplicationApiKeys`
  - `ApplicationDomains`
  - `ApplicationRedirectUris`
  - `ApplicationAllowedOrigins`
  - `TenantEmailConfigs`
  - `PendingTenantUserSignups`
  - `UsageEvents`
  - `RoleMonthlyUsage`
  - `EndpointUsageCounters`
  - `TenantBillingProfiles`
  - `TenantPaymentMethods`
  - `TenantInvoices`
  - `TenantInvoiceLineItems`
  - optional `SecurityEvents`
- [ ] Keep developer account fields on `Tenants` for current V1 unless a future tenant-members model is introduced.
- [ ] Move app-level session timeout and email verification settings into `TenantRoles`.
- [ ] Replace single application `app_type` dependency with web/mobile platform support flags.
- [ ] Add application lifecycle state for draft/configuring/active behavior.
- [ ] Add role-code generation support for 4-digit numeric tenant/application-scoped codes.
- [ ] Add indexes for:
  - `tenant_id`
  - `app_id`
  - `email`
  - `session_id`
  - `token_family`
  - `api_key_id`
- [ ] Add unique indexes for:
  - tenant/application role code
  - tenant/application/role/month usage bucket
  - usage event idempotency key
- [ ] Ensure every tenant-scoped and app-scoped lookup is ownership-checked in application logic.

### 40.2 Authentication Core

- [ ] Complete developer signup flow end-to-end.
- [ ] Complete developer login flow end-to-end.
- [ ] Complete admin login flow end-to-end on `/api/admin/sessions/login`.
- [ ] Add password hashing policy enforcement.
- [ ] Add account status checks for:
  - active
  - suspended
  - disabled
- [ ] Add failed login tracking and rate limiting.
- [ ] Add login audit events for:
  - success
  - failure
  - logout
  - logout all devices

### 40.3 Forgot Password and Password Reset

- [ ] Build forgot-password request endpoint.
- [ ] Build password reset token generation and storage.
- [ ] Build password reset email sending flow.
- [ ] Build reset-password confirmation endpoint.
- [ ] Ensure reset tokens are:
  - one-time use
  - expiry-bound
  - hashed or strongly protected at rest
- [ ] Add frontend forgot-password page.
- [ ] Add frontend reset-password page.
- [ ] Add reset flow audit logs.
- [ ] Add optional session revocation prompt/behavior after password reset.

### 40.4 Email Verification

- [ ] Build email verification token generation.
- [ ] Build verify-email endpoint.
- [ ] Add resend verification flow.
- [ ] Add verification email template rendering.
- [ ] Add verification state to developer account profile.
- [ ] Add verification gating rules where required.

### 40.5 Session and Token Lifecycle

- [ ] Finalize access-token issuance.
- [ ] Finalize refresh-token issuance.
- [ ] Finalize refresh-token rotation.
- [ ] Add refresh-token family tracking.
- [ ] Add refresh-token reuse detection.
- [ ] Add logout current session.
- [ ] Add logout all devices for developers.
- [ ] Add admin-triggered session revocation.
- [ ] Add `/public/api/v1/users/me` and current-session introspection consistency checks.
- [ ] Add session listing for developer profile view.

### 40.6 Developer Profile Management

- [ ] Build developer profile details screen.
- [ ] Allow developer to update:
  - display name
  - email, with safe verification flow
  - password, through change-password flow
- [ ] Do not allow normal developer-side editing of admin profile data.
- [ ] Add audit logs for developer profile changes.
- [ ] Add session/device visibility for the developer.

### 40.7 Admin Profile Rules

- [ ] Keep admin login completely separate from the public developer flow.
- [ ] Decide whether admin profile editing is:
  - disabled in v1
  - internal-only
- [ ] Ensure admin is not exposed in public signup, profile, or onboarding surfaces.

### 40.8 Multi-Project / Multi-Application Management

- [ ] Allow one developer account to create multiple projects/applications under the same tenant.
- [ ] Add draft application creation flow in backend.
- [ ] Add web/mobile/both platform selection.
- [ ] Ask for application name and trusted domain/base URL during creation.
- [ ] Add role setup step before activation.
- [ ] Auto-generate non-editable 4-digit role codes per tenant/application.
- [ ] Add role-level timeout settings:
  - web duration value and unit
  - mobile duration value and unit
  - allowed units: hours, days, months
- [ ] Add role-level signup email OTP requirement.
- [ ] Remove app-level timeout and email verification fallbacks from product flow.
- [ ] Add application activation endpoint that validates required setup.
- [ ] Generate API Key ID and API Key Secret only after activation.
- [ ] Add project/application listing in developer dashboard.
- [ ] Add project/application detail page.
- [ ] Add project/application update flow.
- [ ] Add project/application disable/delete rules.
- [ ] Decide whether one developer can later join multiple tenants or only one tenant in v1.

### 40.8.1 Tenant User Signup API

- [x] Build public tenant-user signup endpoint for developer applications.
- [x] Accept client ID, role ID, email, password, and optional profile fields.
- [x] Resolve internal application scope from the client ID before resolving the role.
- [x] If role requires signup OTP, create pending signup only.
- [x] Create final tenant user only after correct OTP is entered.
- [x] If role does not require signup OTP, create tenant user immediately after validation.
- [x] Add resend signup OTP support.
- [x] Add expiry and cleanup for pending tenant-user signups.
- [ ] Record usage event on successful signup verification or successful immediate signup.

### 40.9 Multiple Domains and URL Configuration

- [x] Allow each application to store one or more trusted domains/base URLs.
- [x] Add support for:
  - primary base URL
  - allowed redirect URIs
  - allowed logout redirect URIs
  - allowed origins
- [x] Add domain validation rules.
- [x] Add conflict checks so one app cannot misuse another app’s URLs.
- [x] Use configured domains when generating:
  - password reset links
  - email verification links
  - hosted auth return links
- [ ] Add developer UI for domain and redirect management.

### 40.10 API Key ID and Key Secret

- [x] Add database support for application API credentials.
- [x] Define fields such as:
  - `api_key_id`
  - `api_key_secret_hash` or encrypted secret storage
  - `tenant_id`
  - `app_id`
  - `name`
  - `status`
  - `last_used_at`
  - `created_at`
  - `rotated_at`
- [x] Build API key creation endpoint.
- [x] Build API key rotation endpoint.
- [x] Build API key revocation endpoint.
- [x] Build API key listing endpoint, without exposing raw secrets after creation.
- [x] Show the raw secret only once after creation.
- [x] Make the wizard-generated primary API Key ID/Secret usable through API-key middleware.
- [x] Mount public API-key validation at `GET /public/api/v1/integration/api-key/validate`.
- [x] Reject API-key use when application `status` or `setup_status` is not active.
- [x] Add audit logs for:
  - key created
  - key rotated
  - key revoked
- [ ] Add developer console UI for:
  - create additional API keys
  - copy API Key ID
  - reveal/download one-time secret
  - revoke additional API keys
- [x] Distinguish clearly between:
  - `Client ID / Client Secret`
  - `API Key ID / API Key Secret`

### 40.11 Username Support

- [ ] Decide whether developer login in v1 uses:
  - email only
  - email plus optional username
- [ ] If username is supported, add:
  - uniqueness rules
  - validation rules
  - availability checks
  - profile update constraints
- [ ] Make sure username is never treated as the permanent stable identity anchor.

### 40.12 Social Login

- [x] Implement Google login.
- [x] Implement Apple login.
- [x] Implement Facebook login.
- [x] Add account-linking logic.
- [x] Add provider callback validation:
  - `state`
  - `nonce`
  - provider subject verification
- [x] Add provider config storage per tenant/app where required.
- [x] Isolate customer social login to app-owned provider credentials only; Nexera env-level social provider credentials are not used as fallback for customer apps.

### 40.13 Hosted Auth UI

- [ ] Finalize public developer login page.
- [ ] Finalize public developer signup page.
- [ ] Finalize hidden admin login page.
- [ ] Build forgot-password page.
- [ ] Build reset-password page.
- [ ] Build verify-email success/failure pages.
- [ ] Build session-expired / invalid-link error states.
- [ ] Ensure hosted auth pages respect the configured app context where needed.

### 40.14 Developer Dashboard and Console

- [ ] Build left-sidebar dashboard shell.
- [ ] Add developer dashboard overview cards.
- [ ] Add projects/applications list page.
- [ ] Add domains/redirects/origins config page.
- [ ] Add API keys page.
- [ ] Add application email config page.
- [ ] Add Billing page:
  - payment method status and setup/update flow
  - outstanding dues
  - invoice list and invoice details
  - invoice generation day and due day
  - per-application MAU usage
  - endpoint usage
  - service-stop warnings and restore-after-payment state
  - no card-mandatory activation copy unless that policy is explicitly reintroduced
- [ ] Add profile page.
- [ ] Add security page:
  - change password
  - sessions
  - logout all devices

### 40.15 Admin Dashboard and Internal Console

- [ ] Build admin dashboard overview.
- [ ] Add audit log viewer.
- [ ] Add developer account lookup.
- [ ] Add project/application lookup.
- [ ] Add session inspection and forced revocation tools.
- [ ] Add user suspension/disable controls.
- [ ] Add issue/security event monitoring surface.

### 40.16 Application Email Configuration

- [x] Build backend support for one application email configuration.
- [x] Support `normal_email` mode.
- [x] Support `smtp` mode.
- [x] Encrypt stored email credentials.
- [x] Add validation for required fields in each mode.
- [x] Add `incoming_email` and `outgoing_email` support for SMTP mode.
- [x] Keep outgoing username optional and default it to outgoing email where possible.
- [x] Support Nexera default email service when custom email config is skipped.
- [x] Ensure skipped custom email config does not block app activation.
- [ ] Add test-email or preview-email flow if desired.

### 40.17 Five Application Email Templates

- [x] Store five reusable auth email templates in the application email configuration:
  - signup OTP
  - login OTP
  - forgot password
  - email verification
  - email change OTP
- [x] Support raw HTML templates.
- [ ] Add built-in code editor in developer console.
- [ ] Add real-time preview for:
  - signup OTP
  - login OTP
  - forgot password
  - email verification
  - email change OTP
- [x] Enforce `{pushed_value}` in frontend validation.
- [x] Enforce `{pushed_value}` in backend validation.
- [ ] Ensure raw URLs are not exposed directly when formatted message content should be injected instead.

### 40.17.1 Usage, Billing, And Razorpay

- [x] Add `.env.example` switches for:
  - `BILLING_TIMEZONE`
  - invoice generation day
  - invoice due day
  - overdue service stop behavior
  - minimum monthly fee
  - MAU tier limits
  - MAU tier prices
  - usage retention years
- [x] Keep card-mandatory activation out of the current `.env.example` and active implementation scope.
- [x] Add tenant-level billing profile table.
- [x] Add tenant-level Razorpay customer/payment reference support for invoice payment.
- [x] Add tenant invoice and invoice line item tables.
- [x] Add application-scoped invoice line items.
- [x] Add usage event table as append-first source of truth.
- [x] Add role monthly usage aggregate table.
- [x] Add endpoint usage counter table.
- [x] Count MAU per tenant/application/role/month.
- [x] Calculate MAU pricing per application, not as one pooled tenant total.
- [x] Count a user as active on the first successful auth-related action in that month.
- [x] Record endpoint call events for future billing and analytics.
- [x] Build aggregation worker/cron for usage events.
- [x] Add idempotency handling so retries do not double-count usage.
- [x] Generate monthly invoices on the 5th day of each month.
- [x] Require invoice payment by the 15th day of the same month.
- [x] Stop service for overdue accounts after the due date.
- [x] Add monthly cleanup job that fully deletes usage records older than 10 years.
- [x] Use `Asia/Kolkata` as the billing timezone.
- [ ] Finish invoice edge cases from Phase 5.6:
  - aggregation-before-invoice ordering
  - past-period manual invoice due dates
  - duplicate invoice correction/cancel/reissue rules
  - Razorpay order/payment failure retry states
  - service restoration only after outstanding dues are cleared

### 40.18 Security and Guardrails

- [x] Finalize CORS allowlist behavior.
- [ ] Finalize redirect URI allowlist behavior.
- [x] Add CSRF protections where cookie-based hosted auth requires them.
- [x] Add brute-force and abuse protection.
- [ ] Add suspicious session/token event tracking.
- [ ] Add consistent audit coverage across all sensitive actions.
- [x] Ensure secrets are never returned in logs or normal API responses.

Production security status:
- Production CORS is exact-origin and HTTPS-only; localhost and HTTP fallbacks are development-only.
- Login/signup/OTP/password-reset/public auth routes use the auth limiter, the app uses a global limiter, and integration/API-key validation routes use a dedicated API-key limiter.
- Browser cookie-based state-changing auth routes require a signed double-submit CSRF token from `GET /public/api/v1/security/csrf`; bearer, mobile, and API-key flows skip browser CSRF.
- Production startup rejects placeholder/weak core secrets and HTTP/localhost production origins before opening the HTTP listener.
- Response and error sanitizers strip hashes, encrypted credentials, private key material, JWT-like values, and API key IDs from normal responses and logs.

Backend correctness status:
- Central validation fails closed for revoked, expired, disabled, banned/suspended user, role-disabled, app-disabled, tenant-disabled, service-stopped, billing-overdue, scope-mismatch, and role-context mismatch cases.
- Protected cookie/session requests enforce the same tenant, tenant-account, tenant-service, billing, app, role, user, session, and expiry checks before allowing protected access.
- Logout, logout-all, admin/developer session revoke, user/role/app/tenant/billing stop flows revoke sessions and refresh-token families and emit revocation/audit records.

Verification status:
- Backend tests cover RS256 signing and JWKS verification, public tenant signup/login, OTP, password reset, refresh, logout, central validation, OAuth introspection, revocation checks, service-stop behavior, API-key scopes, and Section 2 schema integrity.
- Refresh-token continuation is blocked for tenant-disabled, tenant-suspended, tenant-service-stopped, and billing-overdue states before any token rotation occurs.
- Backend syntax checks, backend automated tests, and the frontend production build pass locally; final staging smoke remains a deployment-environment gate.

### 40.19 OIDC / JWT / Verification Surface

- [ ] Add JWT claim finalization.
- [ ] Add stable `sub` behavior for customer apps.
- [ ] Build JWKS endpoint.
- [ ] Build issuer metadata endpoint.
- [ ] Add audience and issuer configuration checks.
- [ ] Add customer-backend verification examples later in docs.

### 40.20 Suggested Build Sequence From Here

1. Keep the completed platform model in place: web/mobile/both support, role-level timeouts, generated role codes, draft setup, explicit activation, one-time API credentials, five email templates, usage aggregation, invoice billing, and billing console surfaces.
2. Finish Phase 5.4 role and tenant-user edge cases:
   - role-code concurrency retry and controlled exhaustion error
   - role-disable session/refresh-token policy
   - product decision for the same email under multiple roles
   - tenant signup/login OTP verification re-checks after pending records were created
   - migration/login rule for existing tenant users with `email_verified = false`
3. Finish Phase 5.5 session and auth guard edge cases:
   - role-disable refresh-token handling
   - developer/admin protected-request usage writes when application scope context is missing
   - retry/idempotency guidance for protected endpoint usage
4. Finish Phase 5.6 invoice edge cases:
   - aggregation-before-invoice ordering
   - manual past-period invoice due dates
   - duplicate invoice correction/cancel/reissue rules
   - Razorpay order/payment failure retry states
   - service restoration only after outstanding dues are cleared
5. Finish Phase 5.7 email delivery edge cases without changing the five-template model:
   - default Nexera email failure visibility
   - disabled custom email config fallback/blocking rule
   - preview safety for secrets and raw URLs
   - legacy `{{message_body}}` rejection/migration behavior
6. Finish Phase 5.8 frontend polish:
   - wizard step wording
   - refresh/back recovery
   - persisted-vs-unsaved role edit states
   - one-time secret copy/masking UX
   - clear draft/configuring/active/disabled/service-stopped status labels
7. Finish Phase 5.9 startup/schema/ops hardening:
   - bootstrap race and fail-closed decision
   - duplicate/backup source file audit
   - continue regenerating `schema-snapshot.json` from `backend/dbSchema.js`
8. Continue social login, starting with Google and then Apple/Facebook.
9. Continue OIDC/JWKS public verification surface hardening and customer-backend verification examples.


---

## 41. Complete Production Endpoint Catalog For Central Session Validation And RS256/JWKS Local Verification

This section is an additive implementation guide for Codex and backend/frontend planning.

Do not delete or rewrite the previous sections of this document. The previous sections remain the product source of truth. This section adds a complete endpoint map for two integration modes:

1. **Central session validation mode**
   - Customer applications call Nexera endpoints to validate a user session or token.
   - The customer app does not need to decode JWTs locally.
   - This is the easiest integration mode for developers.
   - Nexera keeps stronger central control because every validation can check live session, account, role, application, and billing/service status.
   - Tradeoff: every protected request, or at least every protected backend check, may call Nexera unless the customer caches the result for a short period.

2. **RS256/JWKS local verification mode**
   - Nexera issues signed JWT access tokens.
   - Customer backends verify the token locally using Nexera's public JWKS endpoint.
   - The customer does not receive Nexera's private signing key.
   - The customer should not upload or store Nexera's private signing key on their server.
   - The customer may cache public keys from the JWKS endpoint and refresh them when the JWT header `kid` changes or the cache expires.
   - This mode has lower per-request latency because customer APIs do not need to call Nexera for every request.
   - Tradeoff: immediate revocation is harder for pure local JWT validation, so high-risk endpoints should optionally call Nexera introspection/session-status or consume revocation feeds.

A third **hybrid mode** should also be supported:

```txt
Normal protected API request       → customer backend verifies JWT locally through JWKS
Sensitive operation/payment/admin  → customer backend also calls Nexera introspection/session-status
Logout/ban/suspension              → Nexera revokes sessions and refresh tokens immediately
Short-lived access token           → local JWT expires quickly even if a backend does not call Nexera
```

### 41.1 Endpoint Naming Principles

Use versioned APIs wherever possible:

```txt
/public/api/v1/...
```

Use resource names for Nexera-owned APIs:

```txt
/public/api/v1/users/...             tenant application users
/public/api/v1/sessions/...          login, logout, and session lifecycle
/public/api/v1/tokens/...            refresh-token and token lifecycle
/public/api/v1/integration/...       customer backend server-to-server checks
/api/developer/...         Nexera developer/tenant dashboard APIs
/api/admin/...    Nexera internal platform admin APIs
/public/api/v1/oauth2/...               OAuth/OIDC standard protocol endpoints
/public/api/v1/.well-known/...          OIDC discovery and JWKS public keys
/public/api/v1/hosted/...               Nexera-hosted auth pages
```

Canonical login examples:

```txt
Tenant app end user signup       POST /public/api/v1/users/signup
Tenant app end user login        POST /public/api/v1/sessions/login
Tenant app CSRF token            GET  /public/api/v1/security/csrf
Tenant app token refresh         POST /public/api/v1/tokens/refresh
Nexera developer dashboard login POST /api/developer/sessions/login
Nexera platform admin login      POST /api/admin/sessions/login
```

Use the versioned integration validation route for documentation and SDKs:

```txt
GET /public/api/v1/integration/api-key/validate
```

Do not create physically separate backend handlers for each role name such as `/public/api/v1/customer/users/signup`, `/public/api/v1/vendor/users/signup`, `/public/api/v1/delivery/users/signup`, and `/public/api/v1/admin/users/signup` unless they are only aliases. The canonical backend should be role-code based:

```txt
POST /public/api/v1/users/signup
POST /public/api/v1/sessions/login
```

with:

```json
{
  "client_id": "client_example",
  "role_id": "0001"
}
```

Optional role-friendly aliases may be generated for developer experience, but they must call the same internal handler:

```txt
POST /public/api/v1/roles/{role_code}/users/signup
POST /public/api/v1/roles/{role_code}/sessions/login
```

Example:

```txt
Customer role code = 0001
Vendor role code   = 0002
Delivery role code = 0003
Admin role code    = 0004
```

The customer app may label role `0001` as `customer` in its own UI, but Nexera should resolve the role from the public client and role identifiers.

### 41.2 Common Request Headers

Public browser/mobile auth endpoints:

```txt
Content-Type: application/json
X-Nexera-Request-Id: optional client-generated idempotency/debug id
X-Nexera-Client-Platform: web | mobile | backend | hosted
X-Nexera-Client-Version: optional SDK/app version
```

Server-to-server integration endpoints:

```txt
Content-Type: application/json
X-Nexera-Api-Key-Id: app_api_key_id
X-Nexera-Api-Key-Secret: app_api_key_secret
```

Alternative server-to-server authorization header:

```txt
Authorization: NexeraApiKey <api_key_id>:<api_key_secret>
```

Bearer token endpoints:

```txt
Authorization: Bearer <access_token_or_session_token>
```

Cookie-based hosted auth endpoints:

```txt
Cookie: nexera-access-token=...
Cookie: nexera-refresh-token=...
Cookie: nexera-csrf-token=...
X-CSRF-Token: required for state-changing browser form/API calls when cookies are used
```

### 41.3 Common Response Envelope

All JSON endpoints should return a consistent envelope.

Success:

```json
{
  "success": true,
  "request_id": "req_123",
  "data": {}
}
```

Error:

```json
{
  "success": false,
  "request_id": "req_123",
  "error": {
    "code": "invalid_credentials",
    "message": "The email or password is incorrect.",
    "details": {},
    "retry_after_seconds": null
  }
}
```

### 41.4 Common Error Codes

Use stable machine-readable error codes.

```txt
invalid_request
invalid_credentials
invalid_email
invalid_password
weak_password
email_already_exists
username_already_exists
role_not_found
role_disabled
role_code_exhausted
role_code_collision_retry_failed
app_not_found
app_inactive
app_not_activated
app_disabled
app_service_stopped
app_setup_incomplete
tenant_not_found
tenant_suspended
tenant_disabled
tenant_service_stopped
user_not_found
user_pending_verification
user_suspended
user_banned
user_disabled
user_locked
session_not_found
session_expired
session_revoked
session_compromised
token_missing
token_invalid
token_expired
token_revoked
token_reused
token_family_compromised
refresh_token_required
access_token_required
api_key_missing
api_key_invalid
api_key_revoked
api_key_expired
api_key_app_inactive
otp_required
otp_invalid
otp_expired
otp_rate_limited
verification_required
redirect_uri_not_allowed
origin_not_allowed
csrf_required
csrf_invalid
state_invalid
nonce_invalid
pkce_required
pkce_invalid
provider_not_enabled
provider_callback_invalid
account_linking_required
account_linking_conflict
email_template_missing_pushed_value
email_delivery_not_configured
email_delivery_failed
invoice_overdue
rate_limited
permission_denied
not_implemented
```

### 41.5 Common Status Values

User/account statuses:

```txt
active
pending_verification
locked
suspended
banned
disabled
deleted
```

Session statuses:

```txt
active
revoked
expired
compromised
logged_out
admin_revoked
user_revoked
role_revoked
app_revoked
tenant_revoked
```

Application setup statuses:

```txt
draft
configuring
ready_for_activation
active
disabled
service_stopped
archived
```

Application service statuses:

```txt
active
disabled
suspended
service_stopped
archived
```

Refresh-token family statuses:

```txt
active
rotated
revoked
compromised
expired
```

### 41.6 Auth Success Response Shapes

#### 41.6.1 Central Session Validation Mode Success Response

Use this when the application wants Nexera to validate sessions centrally.

```json
{
  "success": true,
  "data": {
    "auth_mode": "central_session",
    "session": {
      "session_id": "ses_123",
      "session_token": "opaque_session_token_returned_once_or_cookie_only",
      "status": "active",
      "expires_at": "2026-05-18T18:30:00.000Z",
      "platform": "web",
      "tenant_id": "tenant_123",
      "app_id": "app_456",
      "tenant_role_id": "role_789",
      "role_code": "0001"
    },
    "user": {
      "tenant_user_id": "tusr_123",
      "sub": "usr_public_stable_123",
      "email": "user@example.com",
      "email_verified": true,
      "status": "active"
    },
    "refresh_token": "opaque_refresh_token_if_used_by_this_client",
    "expires_in": 36000
  }
}
```

#### 41.6.2 RS256/JWKS Local Verification Mode Success Response

Use this when the application wants signed JWTs that its backend can verify locally.

```json
{
  "success": true,
  "data": {
    "auth_mode": "local_jwt",
    "token_type": "Bearer",
    "access_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6ImtleV8yMDI2XzA1In0...",
    "id_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6ImtleV8yMDI2XzA1In0...",
    "refresh_token": "opaque_refresh_token_returned_once",
    "expires_in": 900,
    "refresh_expires_in": 2592000,
    "session": {
      "session_id": "ses_123",
      "status": "active",
      "expires_at": "2026-05-18T18:30:00.000Z"
    },
    "user": {
      "tenant_user_id": "tusr_123",
      "sub": "usr_public_stable_123",
      "email": "user@example.com",
      "email_verified": true,
      "status": "active"
    }
  }
}
```

#### 41.6.3 Hybrid Mode Success Response

Hybrid mode can return JWTs and still allow central validation.

```json
{
  "success": true,
  "data": {
    "auth_mode": "hybrid",
    "token_type": "Bearer",
    "access_token": "signed_jwt",
    "id_token": "signed_jwt",
    "refresh_token": "opaque_refresh_token",
    "session": {
      "session_id": "ses_123",
      "central_validation_url": "https://auth.nexera.example.com/public/api/v1/integration/sessions/validate"
    },
    "jwks_url": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json"
  }
}
```

---

## 42. Public Tenant-User Auth API Endpoints

These endpoints are for the users of a tenant's application: customers, vendors, delivery users, app admins, staff, or any other role configured inside a tenant application.

### 42.1 Signup Endpoints

#### 42.1.1 Start Signup

```txt
POST /public/api/v1/users/signup
```

Purpose:

- Create a tenant-user account or a pending signup depending on the role's signup OTP rule.
- Works for customer/vendor/delivery/admin/staff roles by passing `role_code`.
- Should be callable by the tenant's application frontend or backend.

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "platform": "web",
  "email": "user@example.com",
  "username": "optional_username",
  "password": "StrongPassword#123",
  "profile": {
    "first_name": "Rohan",
    "last_name": "Hadvani",
    "phone": "+910000000000"
  },
  "redirect_uri": "https://app.example.com/auth/callback",
  "metadata": {}
}
```

Response when signup OTP is required:

```json
{
  "success": true,
  "data": {
    "status": "pending_signup_verification",
    "pending_signup_id": "psu_123",
    "otp_required": true,
    "otp_delivery": "email",
    "expires_at": "2026-05-18T18:45:00.000Z"
  }
}
```

Response when signup OTP is not required:

```json
{
  "success": true,
  "data": {
    "status": "created",
    "tenant_user_id": "tusr_123",
    "sub": "usr_public_stable_123",
    "otp_required": false,
    "session": {},
    "tokens": {}
  }
}
```

Implementation rules:

- Always resolve internal application scope from client ID, then resolve role by role ID.
- If the role requires signup OTP, do not create the final tenant user until OTP succeeds.
- If the role does not require signup OTP, create the final tenant user immediately after validation.
- Password must be hashed before storage.
- Emit usage event only after successful final signup, not for abandoned pending signup.
- Check tenant status, app status, app setup status, role status, billing/service status, and domain/origin rules.

Optional aliases:

```txt
POST /public/api/v1/roles/{role_code}/users/signup
```

#### 42.1.2 Verify Signup OTP

```txt
POST /public/api/v1/users/signup/verify
```

Purpose:

- Complete a pending tenant-user signup.
- Create the final tenant user after OTP success.
- Optionally create a session and return central session or JWT tokens depending on app auth mode.

Request:

```json
{
  "client_id": "client_example",
  "role_id": "0001",
  "email": "user@example.com",
  "otp": "012345",
  "platform": "web",
  "auth_mode": "central_session | local_jwt | hybrid"
}
```

Response:

```json
{
  "success": true,
  "data": {
    "status": "verified",
    "tenant_user_id": "tusr_123",
    "sub": "usr_public_stable_123",
    "session": {},
    "tokens": {}
  }
}
```

Implementation rules:

- Re-check tenant, app, setup, billing, role, email config, and role signup OTP settings at verification time.
- OTP must be single-use and expiry-bound.
- On success, mark pending signup as used/resolved.
- Emit usage event with idempotency key for MAU.

#### 42.1.3 Resend Signup OTP

```txt
POST /public/api/v1/users/signup/resend-otp
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "pending_signup_id": "psu_123",
  "email": "user@example.com"
}
```

Rules:

- Rate limit by tenant/app/role/email/IP.
- Do not reveal whether an email exists outside the pending signup context.
- Keep fresh OTP rows long enough to avoid breaking a just-requested login attempt.
- Use custom signup OTP template if configured; otherwise use Nexera default email service.

#### 42.1.4 Cancel Pending Signup

```txt
POST /public/api/v1/users/signup/cancel
```

Purpose:

- Allow a user or app to cancel a pending signup attempt.
- Useful for UX cleanup and abuse control.

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "pending_signup_id": "psu_123",
  "email": "user@example.com"
}
```

### 42.2 Password Login Endpoints

#### 42.2.1 Login With Email/Username And Password

```txt
POST /public/api/v1/sessions/login
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "identifier": "user@example.com",
  "password": "StrongPassword#123",
  "platform": "web",
  "auth_mode": "central_session | local_jwt | hybrid",
  "redirect_uri": "https://app.example.com/auth/callback",
  "remember_device": false
}
```

Response:

- Central mode: return session object and optionally opaque refresh token.
- Local mode: return signed access token, ID token, refresh token, and session id.
- Hybrid mode: return JWTs and central session id.

Implementation rules:

- Check tenant, app, role, user, account status, service status, and password credential.
- Resolve session lifetime from role-level platform timeout.
- Emit login succeeded/failed audit events.
- Emit usage event on successful login.
- Rate limit failed attempts.
- If account is suspended/banned/disabled, deny login.
- If role is disabled, deny login.

Optional aliases:

```txt
POST /public/api/v1/roles/{role_code}/sessions/login
POST /public/api/v1/apps/{app_id}/roles/{role_code}/sessions/login
```

#### 42.2.2 Login Status Check For Login Transaction

```txt
GET /public/api/v1/sessions/login-transactions/{transaction_id}
```

Purpose:

- Optional endpoint for polling a login transaction state.
- Useful if login requires OTP, risk challenge, consent, or account linking.

Response:

```json
{
  "success": true,
  "data": {
    "transaction_id": "ltx_123",
    "status": "pending_otp | pending_linking | completed | expired | failed",
    "next_step": "verify_otp"
  }
}
```

### 42.3 Passwordless / OTP Login Endpoints

#### 42.3.1 Request Login OTP

```txt
POST /public/api/v1/sessions/login/otp/request
```

Purpose:

- Start passwordless login for a tenant user where developer exposes this flow.
- Separate from signup OTP.

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "email": "user@example.com",
  "platform": "web",
  "auth_mode": "central_session | local_jwt | hybrid"
}
```

Rules:

- Check role exists and is active.
- Check tenant/app/service status.
- If user does not exist, return a safe generic response unless product intentionally allows discoverability.
- Use login OTP template.
- Rate limit by IP/email/tenant/app/role.

#### 42.3.2 Verify Login OTP

```txt
POST /public/api/v1/sessions/login/otp/verify
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "email": "user@example.com",
  "otp": "012345",
  "login_otp_token_id": "lotp_123",
  "platform": "web",
  "auth_mode": "central_session | local_jwt | hybrid"
}
```

Rules:

- OTP must be single-use.
- Re-check tenant/app/role/user status before creating session.
- Emit usage event after successful login.

#### 42.3.3 Resend Login OTP

```txt
POST /public/api/v1/sessions/login/otp/resend
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "email": "user@example.com",
  "login_otp_token_id": "lotp_123"
}
```

### 42.4 Current User / Profile Endpoints

#### 42.4.1 Get Current User

```txt
GET /public/api/v1/users/me
```

Auth:

- Central mode: session cookie, session token, or bearer opaque session token.
- Local mode: bearer JWT.
- Hybrid mode: bearer JWT or central session.

Response:

```json
{
  "success": true,
  "data": {
    "tenant_user_id": "tusr_123",
    "sub": "usr_public_stable_123",
    "tenant_id": "tenant_123",
    "app_id": "app_456",
    "role_code": "0001",
    "email": "user@example.com",
    "email_verified": true,
    "status": "active",
    "profile": {}
  }
}
```

#### 42.4.2 Update Current User Profile

```txt
PATCH /public/api/v1/users/me
```

Request:

```json
{
  "profile": {
    "first_name": "Rohan",
    "last_name": "Hadvani",
    "phone": "+910000000000"
  }
}
```

Rules:

- Do not update email through this endpoint. Use the change-email flow.
- Do not update password through this endpoint. Use the change-password flow.
- Audit profile changes.

#### 42.4.3 Get Current User Auth Methods

```txt
GET /public/api/v1/users/me/identities
```

Purpose:

- Show linked login methods: password, Google, Apple, Facebook, future phone/passkey.

#### 42.4.4 Delete / Close Own Account Request

```txt
POST /public/api/v1/users/me/delete-request
```

Purpose:

- Optional self-service account deletion request.
- Actual behavior depends on tenant policy and legal retention.

### 42.5 Email Verification Endpoints

#### 42.5.1 Send Email Verification

```txt
POST /public/api/v1/users/email-verification/send
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "email": "user@example.com"
}
```

Rules:

- Use trusted app base URL for verification link.
- Do not accept arbitrary redirect URLs from request body unless they are allowlisted.
- Use email verification template with `{pushed_value}`.

#### 42.5.2 Verify Email Token

```txt
POST /public/api/v1/users/email-verification/verify
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "token": "verification_token_from_link"
}
```

Alternative link-style endpoint:

```txt
GET /public/api/v1/users/email-verification/verify?token=...
```

Rules:

- Token must be hashed/protected at rest.
- Token must be single-use.
- Token must be expiry-bound.

#### 42.5.3 Resend Email Verification

```txt
POST /public/api/v1/users/email-verification/resend
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "email": "user@example.com"
}
```

### 42.6 Change Email Endpoints

#### 42.6.1 Request Email Change

```txt
POST /public/api/v1/users/email-change/request
```

Request:

```json
{
  "new_email": "new@example.com",
  "password": "required_if_policy_requires_reauthentication",
  "redirect_uri": "https://app.example.com/email-change/complete"
}
```

Rules:

- Require active session.
- For sensitive roles, require recent login or password re-authentication.
- If role or tenant requires OTP for email change, send email change OTP.
- Do not update the primary email until verification succeeds.
- Store pending email changes separately.

#### 42.6.2 Verify Email Change OTP

```txt
POST /public/api/v1/users/email-change/verify
```

Request:

```json
{
  "pending_email_change_id": "pec_123",
  "otp": "012345"
}
```

Rules:

- OTP must be single-use.
- Re-check user status/session status.
- On success, update email and mark verified according to policy.
- Emit audit event and optional webhook.

#### 42.6.3 Resend Email Change OTP

```txt
POST /public/api/v1/users/email-change/resend-otp
```

#### 42.6.4 Cancel Email Change

```txt
POST /public/api/v1/users/email-change/cancel
```

Request:

```json
{
  "pending_email_change_id": "pec_123"
}
```

### 42.7 Password Reset And Password Change Endpoints

#### 42.7.1 Forgot Password Request

```txt
POST /public/api/v1/users/password/forgot
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "email": "user@example.com",
  "redirect_uri": "https://app.example.com/reset-password"
}
```

Rules:

- Always return a safe generic success response.
- Use trusted configured base URL or allowlisted redirect URI.
- Use forgot password template with `{pushed_value}`.
- Store reset token hashed/protected at rest.
- Rate limit by email/IP/tenant/app.

#### 42.7.2 Validate Reset Password Token

```txt
POST /public/api/v1/users/password/reset/validate-token
```

Purpose:

- Optional endpoint for frontend UX before showing reset form.
- Do not leak sensitive details.

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "token": "reset_token"
}
```

#### 42.7.3 Reset Password Confirm

```txt
POST /public/api/v1/users/password/reset
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "token": "reset_token",
  "new_password": "NewStrongPassword#123",
  "logout_all_devices": false
}
```

Rules:

- Token must be single-use and expiry-bound.
- Hash new password.
- If `logout_all_devices=true`, revoke all sessions and refresh-token families for this user/app/tenant scope.
- For suspicious/admin-forced reset, logout all sessions by default.
- Emit audit event.

#### 42.7.4 Change Password While Logged In

```txt
POST /public/api/v1/users/password/change
```

Request:

```json
{
  "current_password": "OldStrongPassword#123",
  "new_password": "NewStrongPassword#123",
  "logout_all_devices": false
}
```

Rules:

- Require active session.
- Require current password unless user has no password credential and is adding a password through identity linking.
- Optionally require recent authentication.
- Audit event.

#### 42.7.5 Add Password To Social-Only Account

```txt
POST /public/api/v1/users/password/add
```

Purpose:

- Allow a Google/Apple/Facebook-only user to add password login without creating a duplicate account.

Request:

```json
{
  "new_password": "StrongPassword#123",
  "verification_token_or_otp": "optional_policy_value"
}
```

### 42.8 Session Endpoints For End Users

#### 42.8.1 Get Current Session

```txt
GET /public/api/v1/sessions/current
```

Purpose:

- Return current session details for UI/session status checks.

Response:

```json
{
  "success": true,
  "data": {
    "session_id": "ses_123",
    "status": "active",
    "created_at": "2026-05-18T10:00:00.000Z",
    "last_used_at": "2026-05-18T11:00:00.000Z",
    "expires_at": "2026-05-18T20:00:00.000Z",
    "ip_address": "masked_or_full_depending_policy",
    "user_agent": "browser summary",
    "platform": "web",
    "login_method": "password"
  }
}
```

#### 42.8.2 Validate Current Session For Frontend

```txt
POST /public/api/v1/sessions/validate
```

Purpose:

- Lightweight user-facing validation endpoint.
- Useful for central session mode.
- For backend-to-backend validation, prefer `/public/api/v1/integration/sessions/validate`.

Request:

```json
{
  "session_token": "optional_if_not_cookie_based",
  "include_user": true
}
```

#### 42.8.3 List My Sessions / Devices

```txt
GET /public/api/v1/sessions
```

Purpose:

- Let users see active sessions/devices.

#### 42.8.4 Revoke One Of My Sessions

```txt
POST /public/api/v1/sessions/{session_id}/revoke
```

Request:

```json
{
  "reason": "user_revoked"
}
```

Rules:

- User can revoke their own sessions.
- Do not allow one user to revoke another user's sessions.

#### 42.8.5 Logout Current Session

```txt
POST /public/api/v1/sessions/logout
```

Request:

```json
{
  "session_id": "ses_123_optional",
  "refresh_token": "optional_refresh_token",
  "everywhere": false
}
```

Rules:

- Revoke current session.
- Revoke current refresh-token family.
- Clear cookies if cookie-based.
- Return success even if already logged out.
- Access tokens may remain valid until expiry unless central session check is used.

#### 42.8.6 Logout All Devices

```txt
POST /public/api/v1/sessions/logout-all
```

Request:

```json
{
  "scope": "current_app | current_role | current_tenant | all_nexera",
  "reason": "user_requested"
}
```

Rules:

- Revoke matching active sessions.
- Revoke related refresh-token families.
- Add audit log.
- Notify user where appropriate.

#### 42.8.7 Heartbeat / Keep Session Fresh

```txt
POST /public/api/v1/sessions/heartbeat
```

Purpose:

- Optional endpoint to update `last_used_at`.
- Should not extend expiry unless product explicitly allows sliding sessions.

Request:

```json
{
  "session_id": "ses_123"
}
```

### 42.9 Refresh Token Endpoints

#### 42.9.1 Refresh Tokens

```txt
POST /public/api/v1/tokens/refresh
```

Request:

```json
{
  "refresh_token": "opaque_refresh_token",
  "auth_mode": "central_session | local_jwt | hybrid"
}
```

Response for local JWT mode:

```json
{
  "success": true,
  "data": {
    "token_type": "Bearer",
    "access_token": "new_signed_jwt",
    "id_token": "new_signed_id_token_if_needed",
    "refresh_token": "new_opaque_refresh_token",
    "expires_in": 900,
    "refresh_expires_in": 2592000
  }
}
```

Rules:

- Rotate refresh token on every successful use.
- Mark old refresh token as used/rotated.
- If old refresh token is reused, mark family compromised, revoke session, and emit security event.
- Re-check tenant/app/role/user/session/service status during refresh.
- Emit usage event if this is the first auth activity for the user in the month.

#### 42.9.2 Revoke Refresh Token

```txt
POST /public/api/v1/tokens/revoke
```

Request:

```json
{
  "refresh_token": "opaque_refresh_token",
  "reason": "user_logout | suspected_compromise | admin_revoked"
}
```

#### 42.9.3 Revoke Refresh Token Family

```txt
POST /public/api/v1/token-families/{token_family_id}/revoke
```

Purpose:

- Optional endpoint for account/device management and admin actions.

### 42.10 Social Login Endpoints

These endpoints are implemented for Google, Facebook/Meta, and Apple.

#### 42.10.1 Client-Owned Social Login Start

```txt
GET https://example.com/public/api/v1/sessions/social/{provider}/start
```

Supported providers:

```txt
google
facebook
apple
```

Query params:

```txt
clientId=nexera_client_...
roleId=nexera_role_...
platform=web
redirect_uri=https://app.example.com/auth/callback
state=client_state_optional
```

Purpose:

- Customer backend redirects user to the provider authorization page.
- Customer backend stores state and any provider nonce transaction context.

Rules:

- Provider must be enabled for the app.
- Client callback URI must be allowlisted in Nexera and registered in the provider console.
- Use state and nonce.

#### 42.10.2 Client-Owned Social Login Callback

```txt
GET https://example.com/public/api/v1/sessions/social/{provider}/callback
```

Purpose:

- Provider redirects back to the customer backend.
- Customer backend sends the authorization code and exact callback URL to Nexera.

#### 42.10.3 Complete Social Login Transaction

```txt
POST /public/api/v1/sessions/social/{provider}/complete
```

Purpose:

- Nexera exchanges the provider code using credentials saved in `ApplicationSocialProviders`.
- Nexera links/creates user based on provider subject and safe account linking rules.
- Nexera issues central session or JWTs depending on auth mode.

Rules:

- Any provider credentials sent in the request must match the saved Nexera credentials; otherwise no session is created.
- Google verified email can be used for safe linking after confirmation policy.
- Apple subject is stable anchor; relay email is not permanent identity anchor.
- Facebook may not return email; Nexera returns a controlled callback error because role-user accounts require email.

#### 42.10.4 Link Social Identity Start

```txt
POST /public/api/v1/users/identities/{provider}/link/start
```

Purpose:

- Link Google/Apple/Facebook to an already logged-in user.

#### 42.10.5 Link Social Identity Callback

```txt
GET /public/api/v1/users/identities/{provider}/link/callback
```

#### 42.10.6 Unlink Social Identity

```txt
POST /public/api/v1/users/identities/{provider}/unlink
```

Request:

```json
{
  "provider_subject": "provider_sub_123",
  "password_or_recent_auth_token": "required_if_policy_requires"
}
```

Rules:

- Do not allow unlinking the last login method unless user adds another method first.
- Audit event.

### 42.11 Account Linking Endpoints

#### 42.11.1 Get Pending Account Linking Decision

```txt
GET /public/api/v1/users/account-linking/{linking_transaction_id}
```

Purpose:

- Used when Nexera detects possible existing account during social login.

#### 42.11.2 Confirm Account Linking With Password

```txt
POST /public/api/v1/users/account-linking/confirm-password
```

Request:

```json
{
  "linking_transaction_id": "lnk_123",
  "password": "ExistingAccountPassword#123"
}
```

#### 42.11.3 Confirm Account Linking With OTP

```txt
POST /public/api/v1/users/account-linking/confirm-otp
```

Request:

```json
{
  "linking_transaction_id": "lnk_123",
  "otp": "012345"
}
```

#### 42.11.4 Cancel Account Linking

```txt
POST /public/api/v1/users/account-linking/cancel
```

### 42.12 Risk Challenge / CAPTCHA / Step-Up Endpoints Optional

#### 42.12.1 Start Risk Challenge

```txt
POST /public/api/v1/sessions/challenges/start
```

Purpose:

- Optional future endpoint for suspicious login, high-risk IP, brute-force defense, or CAPTCHA.

#### 42.12.2 Verify Risk Challenge

```txt
POST /public/api/v1/sessions/challenges/verify
```

### 42.13 MFA Endpoints Optional Future

These are not required for current Phase 5 but should be reserved.

```txt
GET  /public/api/v1/users/mfa/methods
POST /public/api/v1/users/mfa/totp/enroll/start
POST /public/api/v1/users/mfa/totp/enroll/verify
POST /public/api/v1/users/mfa/totp/verify
POST /public/api/v1/users/mfa/sms/request
POST /public/api/v1/users/mfa/sms/verify
POST /public/api/v1/users/mfa/email/request
POST /public/api/v1/users/mfa/email/verify
POST /public/api/v1/users/mfa/recovery-codes/generate
GET  /public/api/v1/users/mfa/recovery-codes
POST /public/api/v1/users/mfa/recovery-codes/verify
POST /public/api/v1/users/mfa/methods/{method_id}/disable
```

### 42.14 Passkey / WebAuthn Endpoints Optional Future

```txt
POST /public/api/v1/users/passkeys/register/options
POST /public/api/v1/users/passkeys/register/verify
POST /public/api/v1/users/passkeys/login/options
POST /public/api/v1/users/passkeys/login/verify
GET  /public/api/v1/users/passkeys
PATCH /public/api/v1/users/passkeys/{passkey_id}
DELETE /public/api/v1/users/passkeys/{passkey_id}
```

---

## 43. Central Session Validation Mode Endpoints

These endpoints make Nexera responsible for validation. This is the easiest integration model for tenants because they do not need to decode JWTs or manage JWKS caching.

Implementation status:

- The backend exposes the Section 43.1 through 43.8 central validation endpoints.
- Every server-to-server validation endpoint requires valid application credentials/API keys.
- Additional `ApplicationApiKeys` enforce validation scopes when scopes are configured; primary application credentials remain full integration credentials.
- Session and token validation re-check session expiry/status, user status, role status, app status, app setup status, tenant status, billing status, and service-stop status.
- Positive validation returns a short `cache_ttl_seconds`; inactive, suspicious, revoked, banned, service-stopped, overdue, or scope-mismatched responses return `cache_ttl_seconds: 0`.
- Machine-readable reason codes are stable snake_case values such as `active`, `session_revoked`, `session_expired`, `token_invalid`, `token_expired`, `role_disabled`, `user_banned`, `app_service_stopped`, `tenant_service_stopped`, `invoice_overdue`, and `api_key_scope_denied`.

### 43.1 Validate Session Server-To-Server

```txt
POST /public/api/v1/integration/sessions/validate
```

Auth:

```txt
X-Nexera-Api-Key-Id
X-Nexera-Api-Key-Secret
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "session_id": "ses_123",
  "session_token": "opaque_session_token_optional",
  "required_role_codes": ["0001", "0004"],
  "required_status": "active",
  "include_user": true,
  "include_role": true,
  "include_permissions": true,
  "include_claims": true
}
```

Response active:

```json
{
  "success": true,
  "data": {
    "active": true,
    "cache_ttl_seconds": 30,
    "reason": "active",
    "tenant_id": "tenant_123",
    "app_id": "app_456",
    "session": {
      "session_id": "ses_123",
      "status": "active",
      "expires_at": "2026-05-18T18:30:00.000Z",
      "last_used_at": "2026-05-18T12:00:00.000Z"
    },
    "user": {
      "tenant_user_id": "tusr_123",
      "sub": "usr_public_stable_123",
      "email": "user@example.com",
      "status": "active"
    },
    "role": {
      "tenant_role_id": "role_123",
      "role_code": "0001",
      "name": "Customer",
      "status": "active"
    },
    "claims": {
      "sub": "usr_public_stable_123",
      "aud": "app_456",
      "tenant_id": "tenant_123",
      "app_id": "app_456",
      "role_code": "0001"
    }
  }
}
```

Response inactive:

```json
{
  "success": true,
  "data": {
    "active": false,
    "cache_ttl_seconds": 0,
    "reason": "user_banned | session_revoked | role_disabled | app_service_stopped | invoice_overdue | token_expired"
  }
}
```

Implementation rules:

- This endpoint must check session status, session expiry, user status, role status, app status, app setup status, tenant status, and billing/service stop.
- It should update `last_used_at` if policy allows.
- It may return a short `cache_ttl_seconds` so customer backends can cache validation for a few seconds.
- For banned/suspended users, return inactive immediately.
- For disabled applications or overdue invoices that stop service, return inactive.

### 43.2 Validate Bearer Access Token Centrally

```txt
POST /public/api/v1/integration/tokens/validate
```

Purpose:

- Central validation for either opaque tokens or JWT access tokens.
- Useful when a customer does not want local JWT verification.

Request:

```json
{
  "token": "access_token_or_opaque_session_token",
  "token_type_hint": "access_token | session_token | id_token",
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "include_user": true,
  "include_session": true
}
```

Response:

```json
{
  "success": true,
  "data": {
    "active": true,
    "reason": "active",
    "sub": "usr_public_stable_123",
    "session_id": "ses_123",
    "expires_at": "2026-05-18T18:30:00.000Z",
    "claims": {}
  }
}
```

### 43.3 OAuth-Style Token Introspection

```txt
POST /public/api/v1/oauth2/introspect
```

Purpose:

- Standard-compatible introspection endpoint.
- Can be used by tenants who want central validation but use OAuth-style tooling.

Auth:

- Client secret for confidential clients.
- API key for server-to-server integrations.
- Never require public frontend/mobile apps to hold secrets.

Request form body:

```txt
token=<access_or_refresh_token>
token_type_hint=access_token|refresh_token|id_token
```

Response active:

```json
{
  "active": true,
  "iss": "https://auth.nexera.example.com",
  "sub": "usr_public_stable_123",
  "aud": "app_456",
  "exp": 1770000000,
  "iat": 1769999100,
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001",
  "session_id": "ses_123",
  "token_type": "access_token"
}
```

Response inactive:

```json
{
  "active": false
}
```

### 43.4 Session Revocation Status Lookup

```txt
GET /public/api/v1/integration/sessions/{session_id}/status
```

Purpose:

- Quick server-to-server status lookup.
- Useful in hybrid mode for sensitive endpoints.

Response:

```json
{
  "success": true,
  "data": {
    "session_id": "ses_123",
    "status": "active",
    "expires_at": "2026-05-18T18:30:00.000Z",
    "user_status": "active",
    "role_status": "active",
    "app_status": "active",
    "service_status": "active"
  }
}
```

### 43.5 User Status Lookup For Sensitive Operations

```txt
GET /public/api/v1/integration/users/{sub}/status
```

Query params:

```txt
tenant_id=tenant_123
app_id=app_456
role_code=0001
```

Purpose:

- Let customer backends check if a locally verified JWT user is still active before sensitive operations.

Response:

```json
{
  "success": true,
  "data": {
    "sub": "usr_public_stable_123",
    "tenant_user_id": "tusr_123",
    "status": "active",
    "banned": false,
    "suspended": false,
    "disabled": false,
    "role_status": "active",
    "session_revoked_after": "2026-05-18T12:00:00.000Z"
  }
}
```

### 43.6 Central Authorization Check

```txt
POST /public/api/v1/integration/authorize
```

Purpose:

- Optional central authorization helper.
- Customer backend sends user/session/token and required role/scope.
- Nexera replies allow/deny.

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "session_id": "ses_123",
  "access_token": "optional_jwt",
  "required_role_codes": ["0004"],
  "required_scopes": ["orders:write"],
  "resource": "order_123",
  "action": "refund"
}
```

Response:

```json
{
  "success": true,
  "data": {
    "allowed": true,
    "reason": "role_allowed",
    "cache_ttl_seconds": 15
  }
}
```

### 43.7 Central Validation Health Endpoint

```txt
GET /public/api/v1/integration/health
```

Purpose:

- Tenant backend can verify Nexera validation service is reachable.

### 43.8 API-Key-Scoped Application Status Endpoint

```txt
GET /public/api/v1/integration/application/status
```

Purpose:

- Server-to-server check for app status, setup status, service stop, and billing block.

Response:

```json
{
  "success": true,
  "data": {
    "tenant_id": "tenant_123",
    "app_id": "app_456",
    "status": "active",
    "setup_status": "active",
    "service_status": "active",
    "billing_status": "current"
  }
}
```

---

## 44. RS256/JWKS Local Verification Endpoints

These endpoints allow customer backends to verify Nexera tokens locally without calling Nexera on every API request.

Implementation status:

- The backend exposes OIDC discovery at `/public/api/v1/.well-known/openid-configuration` and client-specific discovery at `/public/api/v1/clients/{clientId}/.well-known/openid-configuration`.
- JWKS is exposed at `/public/api/v1/.well-known/jwks.json` and `/public/api/v1/oauth2/jwks`, with active keys and still-valid retired keys returned from the public signing-key store only.
- OAuth authorize requires exact registered redirect URI matching, PKCE S256, `state`, and `nonce`; unauthenticated hosted-browser requests are redirected to the tenant login page with the authorize URL as `returnTo`.
- Authorization codes are stored as hashes, expire quickly, and are marked used during token exchange.
- The OAuth token endpoint supports `authorization_code` and `refresh_token` grants, re-checks application, tenant, role, user, session, billing, and service state, and issues RS256 access/ID tokens plus opaque refresh tokens.
- Userinfo and revoke endpoints are available, and developer applications now expose `/api/developer/applications/{app_id}/verification-guide`.

Important rule:

```txt
Nexera never gives tenants the private signing key.
Tenants only receive signed JWTs and public keys through JWKS.
```

The tenant backend verifies:

```txt
JWT signature
issuer
hostname/domain
kid
algorithm
expiry
audience
subject
token_type
app_id
tenant_id
role_code if required
```

### 44.1 OIDC Discovery Metadata

```txt
GET /public/api/v1/.well-known/openid-configuration
```

Alternative app-specific discovery:

```txt
GET /public/api/v1/clients/{clientId}/.well-known/openid-configuration
```

Response:

```json
{
  "issuer": "https://auth.nexera.example.com",
  "authorization_endpoint": "https://auth.nexera.example.com/public/api/v1/oauth2/authorize",
  "token_endpoint": "https://auth.nexera.example.com/public/api/v1/oauth2/token",
  "userinfo_endpoint": "https://auth.nexera.example.com/public/api/v1/oauth2/userinfo",
  "jwks_uri": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json",
  "revocation_endpoint": "https://auth.nexera.example.com/public/api/v1/oauth2/revoke",
  "introspection_endpoint": "https://auth.nexera.example.com/public/api/v1/oauth2/introspect",
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token", "client_credentials"],
  "code_challenge_methods_supported": ["S256"],
  "id_token_signing_alg_values_supported": ["RS256"],
  "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post", "none"]
}
```

Rules:

- Must be publicly accessible.
- Must not reveal private keys or secrets.
- Should include cache headers.

### 44.2 JWKS Public Keys

```txt
GET /public/api/v1/.well-known/jwks.json
```

Alternative:

```txt
GET /public/api/v1/oauth2/jwks
```

Response:

```json
{
  "keys": [
    {
      "kty": "RSA",
      "use": "sig",
      "kid": "key_2026_05_active",
      "alg": "RS256",
      "n": "public_modulus",
      "e": "AQAB"
    }
  ]
}
```

Rules:

- Public endpoint.
- Include active key and previous keys during grace period.
- Use `kid` in JWT header.
- Add cache headers such as `Cache-Control: max-age=3600`.
- Do not expose private key material.

### 44.3 Authorization Code Start

```txt
GET /public/api/v1/oauth2/authorize
```

Purpose:

- OIDC hosted login entrypoint.
- Redirects to hosted login/signup/consent if needed.

Query params:

```txt
response_type=code
client_id=app_client_id
redirect_uri=https://app.example.com/auth/callback
scope=openid profile email
state=random_client_state
nonce=random_nonce
code_challenge=pkce_challenge
code_challenge_method=S256
tenant_id=tenant_123
app_id=app_456
role_code=0001
platform=web
```

Rules:

- Require exact redirect URI allowlist match.
- Require PKCE for public clients.
- Require state and nonce for OIDC flows.
- Authorization code must be short-lived and one-time use.

### 44.4 Authorization Code Callback For Hosted Login

```txt
GET /public/api/v1/oauth2/callback
```

Purpose:

- Nexera internal hosted UI callback continuation.
- Usually not called directly by customer backends.

### 44.5 Token Exchange

```txt
POST /public/api/v1/oauth2/token
```

Supported grants:

```txt
authorization_code
refresh_token
client_credentials optional future
```

Authorization code request:

```txt
grant_type=authorization_code
client_id=app_client_id
client_secret=optional_for_confidential_clients
code=auth_code_123
redirect_uri=https://app.example.com/auth/callback
code_verifier=plain_pkce_verifier
```

Response:

```json
{
  "token_type": "Bearer",
  "access_token": "rs256_signed_access_token",
  "id_token": "rs256_signed_id_token",
  "refresh_token": "opaque_refresh_token",
  "expires_in": 900,
  "refresh_expires_in": 2592000
}
```

Rules:

- Validate code is one-time and not expired.
- Validate redirect URI exactly matches authorization request.
- Validate PKCE verifier.
- Re-check app, tenant, role, user, billing, and service status.
- Access token should be short-lived.
- Refresh token must be opaque, hashed at rest, and rotated.

### 44.6 Userinfo

```txt
GET /public/api/v1/oauth2/userinfo
```

Auth:

```txt
Authorization: Bearer <access_token>
```

Response:

```json
{
  "sub": "usr_public_stable_123",
  "email": "user@example.com",
  "email_verified": true,
  "name": "Example User",
  "picture": "https://...",
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "role_code": "0001"
}
```

Rules:

- Do not expose sensitive internal IDs unless needed.
- ID token is for identity; access token is for API authorization.

### 44.7 Revoke OAuth Token

```txt
POST /public/api/v1/oauth2/revoke
```

Request form body:

```txt
token=<refresh_token_or_access_token>
token_type_hint=refresh_token|access_token
```

Rules:

- Refresh token revocation should revoke refresh token family/session as appropriate.
- Access-token revocation cannot remove already-issued stateless JWT from customer caches unless central checks/revocation feeds are used.
- Always revoke server-side session state immediately.

### 44.8 Token Introspection For Local JWT Fallback

```txt
POST /public/api/v1/oauth2/introspect
```

Purpose:

- Optional fallback for high-risk operations in local verification mode.
- Allows customer to verify that a JWT/session has not been revoked centrally.

### 44.9 Revocation Feed For Hybrid Local Verification

```txt
GET /public/api/v1/integration/revocations
```

Query params:

```txt
since=2026-05-18T00:00:00.000Z
limit=100
cursor=optional_cursor
```

Purpose:

- Let customer backends periodically pull revoked sessions/users/roles and cache them locally.
- Useful when they verify JWTs locally but still want faster ban/suspension enforcement.
- The API key scopes the feed to its tenant and application. Tenant-wide events are included with `appId: null`.
- Requires an application credential/API key with `revocations:read`, `integration:*`, or primary application credentials.

Response:

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "revocationEventId": 991,
        "cursor": "991",
        "tenantId": 123,
        "appId": 456,
        "tenantRoleId": 88,
        "tenantUserId": 771,
        "publicSessionId": "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
        "refreshTokenFamily": "session:9901",
        "jti": "jwt-id-if-known",
        "eventType": "session_revoked",
        "reasonCode": "user_banned",
        "reasonDetail": "policy_violation",
        "occurredAt": "2026-05-18T12:00:00.000Z",
        "meta": {
          "publicRoleId": "nexera_role_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6"
        }
      }
    ],
    "next_cursor": "991",
    "limit": 100
  }
}
```

### 44.10 Single Revocation Check

```txt
POST /public/api/v1/integration/revocations/check
```

Request:

```json
{
  "session_id": "ses_123",
  "sub": "usr_public_stable_123",
  "jti": "jwt-id-if-known",
  "iat": 1769999100
}
```

Application scope comes from the API key. The check matches direct `session_id`, direct `jti`, `IssuedTokens` context for that `jti`, user `sub`, application-wide events, and account-wide events. If `iat` is supplied, only revocation events that occurred after token issue time are considered.

Response:

```json
{
  "success": true,
  "data": {
    "revoked": false,
    "reason": null,
    "cache_ttl_seconds": 30,
    "checked_at": "2026-05-18T12:00:02.000Z",
    "event": null
  }
}
```

### 44.11 Signing Key Rotation Public Status

```txt
GET /public/api/v1/oauth2/signing-keys/status
```

Purpose:

- Optional public/support endpoint showing active `kid`, next scheduled rotation, and previous key grace period without exposing secrets.

Response:

```json
{
  "success": true,
  "data": {
    "active_kid": "key_2026_05_active",
    "previous_kids": ["key_2026_04_previous"],
    "next_rotation_not_before": "2026-06-01T00:00:00.000Z"
  }
}
```

### 44.12 Local JWT Verification Guide Endpoint Optional

```txt
GET /api/developer/applications/{app_id}/verification-guide
```

Purpose:

- Return SDK snippets and values the developer needs:
  - issuer
  - audience
  - JWKS URL
  - expected claims
  - cache settings
  - example middleware

Response:

```json
{
  "success": true,
  "data": {
    "issuer": "https://auth.nexera.example.com",
    "audience": "app_456",
    "jwks_url": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json",
    "algorithms": ["RS256"],
    "required_claims": ["iss", "sub", "aud", "exp", "iat", "jti", "token_type", "role_code", "session_id"],
    "recommended_access_token_ttl_seconds": 900
  }
}
```

---

## 45. Hosted Auth Page Endpoints

Hosted auth pages let developers avoid building login/signup UI.

### 45.1 Hosted Login Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/login
```

Query params:

```txt
role_code=0001
redirect_uri=https://app.example.com/auth/callback
auth_mode=central_session|local_jwt|hybrid
platform=web
state=random_state
```

Purpose:

- Show Nexera-hosted login page with app branding and enabled login methods.

### 45.2 Hosted Signup Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/signup
```

### 45.3 Hosted Signup OTP Verification Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/signup/verify
```

### 45.4 Hosted Passwordless Login OTP Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/login/otp
```

### 45.5 Hosted Forgot Password Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/forgot-password
```

### 45.6 Hosted Reset Password Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/reset-password
```

Query params:

```txt
token=reset_token
```

### 45.7 Hosted Verify Email Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/verify-email
```

Query params:

```txt
token=verification_token
```

### 45.8 Hosted Change Email Verification Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/change-email/verify
```

### 45.9 Hosted Consent Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/consent
POST /public/api/v1/hosted/{tenant_id}/{app_id}/consent
```

Purpose:

- Optional OIDC consent page when scopes or third-party apps require explicit consent.

### 45.10 Hosted Logout Confirmation Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/logout
POST /public/api/v1/hosted/{tenant_id}/{app_id}/logout
```

### 45.11 Hosted Error Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/error
```

### 45.12 Hosted Session / Device Management Page

```txt
GET /public/api/v1/hosted/{tenant_id}/{app_id}/sessions
```

---

## 46. Public Application Configuration Endpoints

These endpoints expose safe public app configuration for SDKs and hosted/custom UI. They must never expose secrets.

### 46.1 Get Public App Config

```txt
GET /public/api/v1/public/apps/{app_id}/config
```

Optional query params:

```txt
tenant_id=tenant_123
role_code=0001
platform=web
```

Response:

```json
{
  "success": true,
  "data": {
    "tenant_id": "tenant_123",
    "app_id": "app_456",
    "app_name": "Example App",
    "supports_web": true,
    "supports_mobile": true,
    "setup_status": "active",
    "enabled_login_methods": ["password", "google", "apple"],
    "passwordless_login_enabled": true,
    "roles": [
      {
        "role_code": "0001",
        "display_name": "Customer",
        "signup_otp_required": true
      }
    ],
    "branding": {
      "logo_url": "https://...",
      "primary_color": "#000000"
    },
    "auth_modes_supported": ["central_session", "local_jwt", "hybrid"],
    "jwks_url": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json"
  }
}
```

### 46.2 Get Public Role Config

```txt
GET /public/api/v1/public/apps/{app_id}/roles/{role_code}/config
```

Purpose:

- Let frontend know if signup OTP/passwordless login/social login is enabled for that role.

### 46.3 Get Password Policy

```txt
GET /public/api/v1/public/apps/{app_id}/password-policy
```

Response:

```json
{
  "success": true,
  "data": {
    "min_length": 8,
    "require_uppercase": true,
    "require_lowercase": true,
    "require_number": true,
    "require_symbol": true,
    "prevent_common_passwords": true
  }
}
```

---

## 47. Tenant Developer Account Endpoints

These endpoints are for the developer/tenant owner using the Nexera developer console.

### 47.1 Developer Signup Request

```txt
POST /api/developer/signup/request
```

Request:

```json
{
  "name": "Developer Name",
  "company_name": "Company Name",
  "email": "developer@example.com",
  "password": "StrongPassword#123",
  "accepted_terms": true,
  "accepted_privacy_policy": true
}
```

Rules:

- Must require Privacy Policy and Terms acceptance.
- Creates pending developer signup only.
- Does not create an application, role, API key, billing usage record, or endpoint counter.

### 47.2 Developer Signup Verify OTP

```txt
POST /api/developer/signup/verify
```

Purpose:

- Verify developer email OTP.
- Create tenant account and identity/session/audit records.
- Do not create app automatically.

### 47.3 Developer Signup Resend OTP

```txt
POST /api/developer/signup/resend-otp
```

### 47.4 Developer Login

```txt
POST /api/developer/sessions/login
```

### 47.5 Developer Logout

```txt
POST /public/api/v1/sessions/logout
```

### 47.6 Developer Logout All Devices

```txt
POST /public/api/v1/sessions/logout-all
```

### 47.7 Developer Refresh Token

```txt
POST /api/developer/tokens/refresh
```

### 47.8 Developer Current Profile

```txt
GET /api/developer/me
```

### 47.9 Update Developer Profile

```txt
PATCH /api/developer/me
```

### 47.10 Developer Change Email Request

```txt
POST /api/developer/email/change/request
```

### 47.11 Developer Change Email Verify

```txt
POST /api/developer/email/change/verify
```

### 47.12 Developer Forgot Password

```txt
POST /api/developer/password/forgot
```

### 47.13 Developer Reset Password

```txt
POST /api/developer/password/reset
```

### 47.14 Developer Change Password

```txt
POST /api/developer/password/change
```

### 47.15 Developer Sessions List

```txt
GET /api/developer/sessions
```

Response rows expose `publicSessionId` / `public_session_id`; the internal numeric `session_id` stays server-only.

### 47.16 Developer Revoke Session

```txt
POST /api/developer/sessions/{publicSessionId}/revoke
```

### 47.17 Developer Security Events

```txt
GET /api/developer/security-events
```

---

## 48. Application Wizard And Developer Console Management Endpoints

These endpoints let a tenant/developer create and configure applications.

### 48.1 List Applications

```txt
GET /api/developer/applications
```

### 48.2 Create Draft Application

```txt
POST /api/developer/applications
```

Request:

```json
{
  "name": "Example App",
  "supports_web": true,
  "supports_mobile": false,
  "primary_base_url": "https://app.example.com"
}
```

Rules:

- Creates draft/configuring app.
- Does not generate API credentials.
- Does not activate app.

### 48.3 Get Application Detail

```txt
GET /api/developer/applications/{app_id}
```

### 48.4 Update Draft/Application Basics

```txt
PATCH /api/developer/applications/{app_id}
```

Request:

```json
{
  "name": "Updated App Name",
  "supports_web": true,
  "supports_mobile": true,
  "primary_base_url": "https://app.example.com"
}
```

### 48.5 Get Setup Progress

```txt
GET /api/developer/applications/{app_id}/setup-progress
```

Response:

```json
{
  "success": true,
  "data": {
    "has_active_role": true,
    "has_valid_trusted_base_url": true,
    "email_setup_completed_or_skipped": true,
    "ready_for_activation": true,
    "credentials_generated": false
  }
}
```

### 48.6 Save Wizard Step Progress

```txt
PATCH /api/developer/applications/{app_id}/wizard-progress
```

Purpose:

- Persist draft wizard progress so refresh/back navigation does not lose state.

### 48.7 Activate Application

```txt
POST /api/developer/applications/{app_id}/activate
```

Purpose:

- Explicit activation step.
- Generates primary API Key ID and API Key Secret only after validation succeeds.

Rules:

- Saving/skipping email config must not call this automatically.
- `readyForActivation` means active roles, valid trusted base URL, and completed/skipped email setup.
- Do not require saved card/payment method in current scope.
- Show raw API Key Secret only once.

Response:

```json
{
  "success": true,
  "data": {
    "app_id": "app_456",
    "setup_status": "active",
    "api_credentials": {
      "live": {
        "api_key_id": "nexera_live_hbe931dibie",
        "api_key_secret": "sk_live_raw_secret_show_once"
      },
      "test": {
        "api_key_id": "nexera_test_bnlp83ij9nf",
        "api_key_secret": "sk_test_raw_secret_show_once"
      }
    }
  }
}
```

### 48.8 Disable Application

```txt
POST /api/developer/applications/{app_id}/disable
```

Rules:

- Revoke active application sessions and refresh tokens.
- API-key middleware must reject disabled app.

### 48.9 Re-enable Application

```txt
POST /api/developer/applications/{app_id}/enable
```

### 48.10 Archive/Delete Application

```txt
POST /api/developer/applications/{app_id}/archive
DELETE /api/developer/applications/{app_id}
```

Rules:

- Prefer archive/soft delete in production.
- Do not physically delete data that is needed for audit, billing, or legal retention.

### 48.11 Rotate Primary Application Credentials

```txt
POST /api/developer/applications/{app_id}/api-credentials/rotate
```

Request:

```json
{
  "environment": "production"
}
```

Rules:

- `production` rotates only the live primary API Key Secret.
- `test`, `testing`, or `staging` rotates only the testing API Key Secret.
- The non-target environment keeps its existing stored secret and is not revealed again.

Response:

```json
{
  "success": true,
  "data": {
    "rotated_environment": "production",
    "api_credentials": {
      "live": {
        "api_key_id": "nexera_live_hbe931dibie",
        "api_key_secret": "sk_live_new_raw_secret_show_once"
      },
      "test": {
        "api_key_id": "nexera_test_bnlp83ij9nf",
        "api_key_secret": null
      }
    }
  }
}
```

### 48.11.1 Verify Primary Application Credential Secret

```txt
POST /api/developer/applications/{app_id}/api-credentials/verify
```

Request:

```json
{
  "environment": "test",
  "apiKeySecret": "sk_test_candidate_secret"
}
```

Rules:

- Verification accepts a developer-supplied candidate secret and compares it to the stored hash.
- Verification returns only a boolean match result.
- Verification must not reveal or recover the stored secret.
- `production` checks only the live primary API Key Secret.
- `test`, `testing`, or `staging` checks only the testing API Key Secret.

Response:

```json
{
  "valid": true,
  "environment": "test",
  "apiKeyId": "nexera_test_bnlp83ij9nf"
}
```

### 48.12 Get Integration Settings

```txt
GET /api/developer/applications/{app_id}/integration-settings
```

Response:

```json
{
  "success": true,
  "data": {
    "auth_modes_supported": ["central_session", "local_jwt", "hybrid"],
    "default_auth_mode": "hybrid",
    "issuer": "https://auth.nexera.example.com",
    "jwks_url": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json",
    "session_validation_url": "https://auth.nexera.example.com/public/api/v1/integration/sessions/validate",
    "token_introspection_url": "https://auth.nexera.example.com/public/api/v1/oauth2/introspect"
  }
}
```

### 48.13 Update Integration Settings

```txt
PATCH /api/developer/applications/{app_id}/integration-settings
```

Request:

```json
{
  "default_auth_mode": "central_session | local_jwt | hybrid",
  "allow_central_validation": true,
  "issue_jwt_access_tokens": true,
  "access_token_ttl_seconds": 900,
  "id_token_ttl_seconds": 900,
  "refresh_token_ttl_seconds": 2592000,
  "allow_revocation_feed": true
}
```

Rules:

- Do not allow unsafe long-lived access tokens.
- Public/mobile clients must use PKCE and cannot require client secret.

### 48.14 Test Integration Settings

```txt
POST /api/developer/applications/{app_id}/integration-settings/test
```

---

## 49. Role Management Endpoints

Tenant roles are application-scoped.

### 49.1 List Roles

```txt
GET /api/developer/applications/{appId}/tenant-roles
```

### 49.2 Create Role

```txt
POST /api/developer/applications/{appId}/tenant-roles
```

Request:

```json
{
  "display_name": "Customer",
  "description": "Default customer role",
  "status": "active",
  "require_signup_otp": true,
  "web_session_timeout": {
    "value": 10,
    "unit": "hours"
  },
  "mobile_session_timeout": {
    "value": 6,
    "unit": "months"
  }
}
```

Rules:

- Backend auto-generates `role_code` such as `0001`.
- Developer cannot manually set or edit `role_code`.
- Generate role code inside tenant/application scope.
- Use unique index on tenant/app/role_code.
- Handle race/collision by retrying inside transaction.
- Handle exhaustion after `9999`.

### 49.3 Get Role

```txt
GET /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}
```

Rules:

- Verify tenantRoleId ownership before returning.

### 49.4 Update Role

```txt
PATCH /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}
```

Request:

```json
{
  "display_name": "Customer",
  "description": "Updated description",
  "require_signup_otp": false,
  "web_session_timeout": {
    "value": 12,
    "unit": "hours"
  },
  "mobile_session_timeout": {
    "value": 90,
    "unit": "days"
  }
}
```

Rules:

- Do not allow role code changes.
- Timeout changes apply to future sessions only unless explicit session revocation is requested.

### 49.5 Disable Role

```txt
POST /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/disable
```

Request:

```json
{
  "revoke_active_sessions": true,
  "revoke_refresh_tokens": true,
  "reason": "role_disabled_by_developer"
}
```

Rules:

- If `revoke_active_sessions=true`, revoke active sessions for users in this role.
- Login and refresh must reject disabled role.
- Local JWT access tokens may remain valid until expiry unless customer uses introspection/revocation feed.

### 49.6 Enable Role

```txt
POST /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/enable
```

### 49.7 Revoke Sessions For Role

```txt
POST /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/sessions/revoke
```

Request:

```json
{
  "reason": "role_policy_changed",
  "include_refresh_tokens": true
}
```

### 49.8 Get Role Usage

```txt
GET /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/usage
```

Query params:

```txt
year=2026
month=5
```

---

## 50. Tenant User Management, Suspension, Ban, And Account Status Endpoints

These endpoints are required for scenarios like an e-commerce app where the tenant application has admin, delivery, vendor, and customer roles, and an admin needs to suspend or ban a customer/vendor/delivery user.

They can be exposed in two ways:

1. **Developer console management API**: tenant owner/developer manages users from Nexera console.
2. **Application admin management API**: the tenant's own app admin role calls Nexera through API key or a privileged admin session.

Use strict authorization. A normal customer must never be able to call these endpoints to ban another user.

### 50.1 List Tenant Users For Application

```txt
GET /api/developer/applications/{appId}/tenant-users
```

Query params:

```txt
role_code=0001
status=active|suspended|banned|disabled|pending_verification
email=user@example.com
sub=usr_public_stable_123
page=1
limit=50
```

Alternative integration route for tenant app admin/API key:

```txt
GET /public/api/v1/management/apps/{app_id}/users
```

Auth:

- Developer session, or
- App API key with `tenant_users:read`, or
- App admin user session with role permission `tenant_users:read`.

### 50.2 Get Tenant User Detail

```txt
GET /api/developer/applications/{appId}/tenant-users/{tenant_user_id}
```

Alternative:

```txt
GET /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}
```

### 50.3 Get Tenant User By Stable Subject

```txt
GET /public/api/v1/management/apps/{app_id}/users/by-sub/{sub}
```

Purpose:

- Customer backend can map stable JWT `sub` to Nexera tenant user record.

### 50.4 Update Tenant User Profile As Admin

```txt
PATCH /api/developer/applications/{appId}/tenant-users/{tenant_user_id}
```

Alternative:

```txt
PATCH /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}
```

Request:

```json
{
  "profile": {
    "first_name": "Updated",
    "last_name": "Name"
  }
}
```

### 50.5 Set Tenant User Status Generic

```txt
PATCH /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/status
```

Alternative:

```txt
PATCH /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/status
```

Request:

```json
{
  "status": "active | locked | suspended | banned | disabled",
  "reason": "policy_violation",
  "revoke_active_sessions": true,
  "revoke_refresh_tokens": true,
  "notify_user": true,
  "metadata": {}
}
```

Rules:

- Status update must be audited.
- `suspended`, `banned`, and `disabled` should deny login.
- Existing sessions should be revoked when requested; for ban/disable, default should be revoke.
- Refresh tokens should be revoked for ban/disable/suspension.
- Notify user where appropriate.
- Emit webhook such as `user.suspended`, `user.banned`, `user.disabled`, or `user.reactivated`.

### 50.6 Suspend Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/suspend
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/suspend
```

Request:

```json
{
  "reason": "temporary_policy_violation",
  "until": "2026-06-18T00:00:00.000Z",
  "revoke_active_sessions": true,
  "notify_user": true
}
```

Behavior:

- User cannot login during suspension.
- Existing sessions and refresh tokens are revoked by default.
- If `until` is set, scheduled job may reactivate or mark eligible for review.

### 50.7 Ban Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/ban
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/ban
```

Request:

```json
{
  "reason": "fraud_or_abuse",
  "revoke_active_sessions": true,
  "revoke_refresh_tokens": true,
  "notify_user": true,
  "ban_scope": "current_app | tenant_all_apps"
}
```

Rules:

- Login must be denied on all devices for the selected scope.
- Sessions and refresh-token families must be revoked immediately.
- Local JWT access tokens may remain cryptographically valid until expiry, so customer apps using local JWT must use short-lived tokens and optionally revocation feed/introspection for sensitive endpoints.

### 50.8 Disable Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/disable
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/disable
```

Purpose:

- Administrative account disable, often less punitive than ban.

### 50.9 Lock Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/lock
```

Purpose:

- Lock after suspicious activity or failed login attempts.

### 50.10 Unlock Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/unlock
```

### 50.11 Reactivate Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/reactivate
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/reactivate
```

Rules:

- Reactivation does not automatically recreate old sessions.
- User must log in again.
- Audit and webhook required.

### 50.12 Force Logout Tenant User From All Devices

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/sessions/revoke-all
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/sessions/revoke-all
```

Request:

```json
{
  "reason": "admin_forced_logout",
  "include_refresh_tokens": true
}
```

### 50.13 List Tenant User Sessions

```txt
GET /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/sessions
```

Alternative:

```txt
GET /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/sessions
```

### 50.14 Revoke One Tenant User Session

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/sessions/{session_id}/revoke
```

Alternative:

```txt
POST /public/api/v1/management/apps/{app_id}/users/{tenant_user_id}/sessions/{session_id}/revoke
```

### 50.15 Force Password Reset For Tenant User

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/password/force-reset
```

Request:

```json
{
  "reason": "security_policy",
  "revoke_sessions": true,
  "send_reset_email": true
}
```

### 50.16 Admin Set Temporary Password Optional

```txt
POST /api/developer/applications/{appId}/tenant-users/{tenant_user_id}/password/set-temporary
```

Rules:

- Optional and risky; prefer force reset email.
- If implemented, require strong permission and audit.

### 50.17 Bulk User Status Update

```txt
POST /api/developer/applications/{appId}/tenant-users/bulk-status
```

Request:

```json
{
  "tenant_user_ids": ["tusr_1", "tusr_2"],
  "status": "suspended",
  "reason": "bulk_policy_action",
  "revoke_active_sessions": true,
  "notify_users": true
}
```

### 50.18 Bulk Revoke Sessions By Role

```txt
POST /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/users/sessions/revoke-all
```

### 50.19 Import Tenant Users Optional

```txt
POST /api/developer/applications/{appId}/tenant-users/import
```

Purpose:

- Optional migration/import endpoint.
- Must be carefully designed for password migration.

### 50.20 Export Tenant Users Optional

```txt
GET /api/developer/applications/{appId}/tenant-users/export
```

Rules:

- Strong permission required.
- Audit export.
- Mask or exclude secrets.

---

## 51. Domain, Redirect URI, Origin, And Logout URL Endpoints

### 51.1 List Trusted Domains / Base URLs

```txt
GET /api/developer/applications/{app_id}/domains
```

### 51.2 Add Trusted Domain / Base URL

```txt
POST /api/developer/applications/{app_id}/domains
```

Request:

```json
{
  "base_url": "https://app.example.com",
  "is_primary": true,
  "environment": "production"
}
```

Rules:

- Validate URL format.
- No wildcards in production.
- Check conflicts so one app cannot misuse another app's URLs.

### 51.3 Update Trusted Domain

```txt
PATCH /api/developer/applications/{app_id}/domains/{domain_id}
```

### 51.4 Delete Trusted Domain

```txt
DELETE /api/developer/applications/{app_id}/domains/{domain_id}
```

### 51.5 List Redirect URIs

```txt
GET /api/developer/applications/{app_id}/redirect-uris
```

### 51.6 Add Redirect URI

```txt
POST /api/developer/applications/{app_id}/redirect-uris
```

Request:

```json
{
  "redirect_uri": "https://app.example.com/auth/callback",
  "environment": "production"
}
```

### 51.7 Delete Redirect URI

```txt
DELETE /api/developer/applications/{app_id}/redirect-uris/{redirect_uri_id}
```

### 51.8 Validate Redirect URI Utility

```txt
POST /api/developer/applications/{app_id}/redirect-uris/validate
```

Request:

```json
{
  "redirect_uri": "https://app.example.com/auth/callback"
}
```

### 51.9 List Allowed Origins

```txt
GET /api/developer/applications/{app_id}/allowed-origins
```

### 51.10 Add Allowed Origin

```txt
POST /api/developer/applications/{app_id}/allowed-origins
```

Request:

```json
{
  "origin": "https://app.example.com",
  "environment": "production"
}
```

### 51.11 Delete Allowed Origin

```txt
DELETE /api/developer/applications/{app_id}/allowed-origins/{origin_id}
```

### 51.12 List Logout Redirect URIs

```txt
GET /api/developer/applications/{app_id}/logout-redirect-uris
```

### 51.13 Add Logout Redirect URI

```txt
POST /api/developer/applications/{app_id}/logout-redirect-uris
```

### 51.14 Delete Logout Redirect URI

```txt
DELETE /api/developer/applications/{app_id}/logout-redirect-uris/{logout_redirect_uri_id}
```

---

## 52. API Key Management Endpoints

The primary wizard API Key ID/Secret lives on `Applications.client_id/client_secret_*`. Additional developer-created API keys live in `ApplicationApiKeys`.

### 52.1 Validate API Key

```txt
GET /public/api/v1/integration/api-key/validate
```

Headers:

```txt
X-Nexera-Api-Key-Id: nexera_live_hbe931dibie
X-Nexera-Api-Key-Secret: raw_secret
```

Response:

```json
{
  "success": true,
  "data": {
    "valid": true,
    "tenant_id": "tenant_123",
    "app_id": "app_456",
    "key_type": "primary | additional",
    "scopes": ["sessions:validate", "tenant_users:read"]
  }
}
```

Rules:

- Accept primary wizard credential and active `ApplicationApiKeys` rows.
- Reject if application `status` or `setup_status` is not active.
- Update `last_used_at`.

### 52.2 List Application API Keys

```txt
GET /api/developer/applications/{app_id}/api-keys
```

### 52.3 Create Additional API Key

```txt
POST /api/developer/applications/{app_id}/api-keys
```

Request:

```json
{
  "name": "Production backend key",
  "scopes": ["sessions:validate", "tokens:introspect", "tenant_users:read"],
  "environment": "production",
  "expires_at": null
}
```

Response:

```json
{
  "success": true,
  "data": {
    "api_key_id": "nexera_live_6d9s21kpa4m",
    "api_key_secret": "raw_secret_show_once",
    "name": "Production backend key"
  }
}
```

### 52.4 Rotate Additional API Key

```txt
POST /api/developer/applications/{app_id}/api-keys/{api_key_id}/rotate
```

### 52.5 Revoke Additional API Key

```txt
POST /api/developer/applications/{app_id}/api-keys/{api_key_id}/revoke
```

### 52.6 Delete Additional API Key

```txt
DELETE /api/developer/applications/{app_id}/api-keys/{api_key_id}
```

### 52.7 Update API Key Metadata/Scopes

```txt
PATCH /api/developer/applications/{app_id}/api-keys/{api_key_id}
```

### 52.8 Get API Key Usage

```txt
GET /api/developer/applications/{app_id}/api-keys/{api_key_id}/usage
```

---

## 53. Email Delivery And Template Endpoints

### 53.1 Get Email Config

```txt
GET /api/developer/applications/{app_id}/email-config
```

### 53.2 Save Normal Email Config

```txt
PUT /api/developer/applications/{appId}/email-config
```

Request:

```json
{
  "from_name": "Example App",
  "from_email": "auth@example.com",
  "reply_to_email": "support@example.com",
  "email": "auth@example.com",
  "password": "app_specific_password"
}
```

Rules:

- Encrypt credentials at rest.
- Never return saved password.
- Nexera uses credentials only for transactional sending.
- Nexera must not read mailbox contents.

### 53.3 Save SMTP Config

```txt
PUT /api/developer/applications/{appId}/email-config
```

Request:

```json
{
  "from_name": "Example App",
  "from_email": "auth@example.com",
  "reply_to_email": "support@example.com",
  "incoming_email": "auth@example.com",
  "incoming_host": "imap.example.com",
  "incoming_port": 993,
  "incoming_password": "encrypted_on_save",
  "outgoing_email": "auth@example.com",
  "smtp_host": "smtp.example.com",
  "smtp_port": 587,
  "smtp_username": "auth@example.com",
  "smtp_password": "encrypted_on_save",
  "smtp_encryption": "tls"
}
```

Rules:

- Incoming-looking fields are compatibility/config metadata only.
- Nexera must not fetch, inspect, index, or read inbox contents.

### 53.4 Mark Email Setup Skipped

```txt
DELETE /api/developer/applications/{appId}/email-config
```

Rules:

- Skipped means use Nexera default email service.
- Must not activate app or generate credentials automatically.

### 53.5 Test Email Delivery

```txt
POST /api/developer/applications/{appId}/email-config/template/preview
```

Request:

```json
{
  "to": "developer@example.com",
  "template_type": "signup_otp"
}
```

### 53.6 Disable Custom Email Config

```txt
DELETE /api/developer/applications/{appId}/email-config
```

Rules:

- Product must decide fallback behavior: fallback to Nexera default or block sending.
- Current plan should make fallback clarity explicit.

### 53.7 Get Email Templates

```txt
GET /api/developer/applications/{appId}/email-config/template
```

### 53.8 Save All Five Email Templates

```txt
PUT /api/developer/applications/{appId}/email-config/template
```

Request:

```json
{
  "template_html_signup": "<html>{pushed_value}</html>",
  "template_html_login": "<html>{pushed_value}</html>",
  "template_html_forgot_password": "<html>{pushed_value}</html>",
  "template_html_email_verification": "<html>{pushed_value}</html>",
  "template_html_email_change_otp": "<html>{pushed_value}</html>"
}
```

Rules:

- All populated templates must include `{pushed_value}` exactly.
- Frontend and backend must reject missing placeholder.
- Reject/migrate legacy `{{message_body}}` if encountered.
- No file upload.

### 53.9 Save One Email Template

```txt
PUT /api/developer/applications/{appId}/email-config/template/{template_type}
```

Template types:

```txt
signup_otp
login_otp
forgot_password
email_verification
email_change_otp
```

### 53.10 Preview Email Template

```txt
POST /api/developer/applications/{appId}/email-config/template/{template_type}/preview
```

Request:

```json
{
  "html": "<html>{pushed_value}</html>",
  "sample_value_type": "otp | reset_link | verification_link | email_change_otp"
}
```

### 53.11 Reset Template To Default

```txt
POST /api/developer/applications/{appId}/email-config/template/{template_type}/reset-default
```

### 53.12 Publish Email Templates

```txt
POST /api/developer/applications/{appId}/email-config/template/publish
```

---

## 54. Social Provider Configuration Endpoints

### 54.1 List Social Providers

```txt
GET /api/developer/applications/{app_id}/social-providers
```

### 54.2 Save Social Providers

```txt
POST /api/developer/applications/{app_id}/social-providers
```

Request:

```json
{
  "providers": {
    "google": {
      "clientId": "google_client_id",
      "clientSecret": "google_client_secret"
    },
    "apple": {
      "clientId": "apple_service_id",
      "teamId": "apple_team_id",
      "keyId": "apple_key_id",
      "privateKey": "apple_private_key"
    }
  }
}
```

Rules:

- Only provider objects included in the request are saved.
- Provider scopes are fixed by Nexera and ignored from client input.
- Do not run a provider credential health probe from Nexera.
- Verify credentials through a real client-domain provider callback flow.
- Encrypt provider secrets/private keys.
- Never return provider secret after save.

### 54.3 Delete Social Provider Credentials

```txt
DELETE /api/developer/applications/{app_id}/social-providers/{provider}
```

Supported providers:

```txt
google
facebook
apple
```

Rules:

- There is no disable state in the developer flow; credentials are usable if present.
- Deleting credentials removes that provider from the app.
- Store Apple subject as stable provider identity anchor.
- Handle relay emails.

---

## 55. Webhook Endpoints

### 55.1 List Webhooks

```txt
GET /api/developer/applications/{app_id}/webhooks
```

### 55.2 Create Webhook

```txt
POST /api/developer/applications/{app_id}/webhooks
```

Request:

```json
{
  "name": "Primary production webhook",
  "url": "https://app.example.com/webhooks/nexera",
  "eventTypes": [
    "*"
  ],
  "status": "active"
}
```

Response:

```json
{
  "webhook": {
    "webhookId": "wh_123",
    "eventTypes": ["*"],
    "status": "active"
  },
  "secret": "whsec_raw_secret_show_once"
}
```

### 55.3 Get Webhook

```txt
GET /api/developer/applications/{app_id}/webhooks/{webhook_id}
```

### 55.4 Update Webhook

```txt
PATCH /api/developer/applications/{app_id}/webhooks/{webhook_id}
```

### 55.5 Disable Webhook

```txt
POST /api/developer/applications/{app_id}/webhooks/{webhook_id}/disable
```

### 55.6 Delete Webhook

```txt
DELETE /api/developer/applications/{app_id}/webhooks/{webhook_id}
```

### 55.7 Rotate Webhook Signing Secret

```txt
POST /api/developer/applications/{app_id}/webhooks/{webhook_id}/rotate-secret
```

### 55.8 Send Test Webhook

```txt
POST /api/developer/applications/{app_id}/webhooks/{webhook_id}/test
```

### 55.9 List Webhook Deliveries

```txt
GET /api/developer/applications/{app_id}/webhooks/deliveries
```

### 55.10 Get Webhook Delivery

```txt
GET /api/developer/applications/{app_id}/webhooks/deliveries/{delivery_id}
```

### 55.11 Redeliver Webhook Event

```txt
POST /api/developer/applications/{app_id}/webhooks/deliveries/{delivery_id}/redeliver
```

### 55.12 Realtime Socket Endpoint

```txt
wss://{nexera_host}/public/api/v1/realtime/socket
```

Session sockets authenticate with the Nexera access cookie or bearer token. Server-side application sockets authenticate with API-key headers or Basic auth. The socket publishes the same durable `AuthEvents` used by webhook delivery and supports replay with `{"type":"replay","lastEventId":"evt_..."}`.

### 55.13 Webhook Event Types To Support

```txt
user.created
user.updated
user.verified
user.suspended
user.banned
user.disabled
user.reactivated
identity.linked
identity.unlinked
login.succeeded
login.failed
session.created
session.revoked
session.expired
password.reset_requested
password.reset_completed
email.change_requested
email.change_completed
refresh_token.reuse_detected
role.created
role.updated
role.disabled
role.enabled
app.activated
app.disabled
app.service_stopped
app.service_restored
app.secret.rotated
signing_key.rotated
invoice.created
invoice.paid
invoice.overdue
```

---

## 56. Audit Logs And Security Events Endpoints

### 56.1 List Application Audit Logs

```txt
GET /api/developer/applications/{app_id}/audit-logs
```

Query params:

```txt
event_type=login.succeeded
actor_id=...
user_id=...
from=2026-05-01T00:00:00.000Z
to=2026-05-18T23:59:59.000Z
page=1
limit=50
```

### 56.2 Get Audit Log Entry

```txt
GET /api/developer/applications/{app_id}/audit-logs/{audit_log_id}
```

### 56.3 Export Audit Logs

```txt
GET /api/developer/applications/{app_id}/audit-logs/export
```

### 56.4 List Security Events

```txt
GET /api/developer/applications/{app_id}/security-events
```

### 56.5 Get Security Event

```txt
GET /api/developer/applications/{app_id}/security-events/{security_event_id}
```

### 56.6 Mark Security Event Reviewed

```txt
POST /api/developer/applications/{app_id}/security-events/{security_event_id}/review
```

---

## 57. Billing, Usage, Razorpay, And Service Status Endpoints

### 57.1 Get Billing Profile

```txt
GET /api/developer/billing/profile
```

### 57.2 Update Billing Profile

```txt
PATCH /api/developer/billing/profile
```

### 57.3 Create Razorpay Customer Reference

```txt
POST /api/developer/billing/razorpay/customer
```

### 57.4 List Payment Methods

```txt
GET /api/developer/billing/payment-methods
```

### 57.5 Add Payment Method Reference

```txt
POST /api/developer/billing/payment-methods
```

Rules:

- Do not store raw card details directly in Nexera.
- Store Razorpay references only.
- Current activation flow must not require saved card/payment method.

### 57.6 Remove Payment Method

```txt
DELETE /api/developer/billing/payment-methods/{payment_method_id}
```

### 57.7 List Invoices

```txt
GET /api/developer/billing/invoices
```

### 57.8 Get Invoice

```txt
GET /api/developer/billing/invoices/{invoice_id}
```

### 57.9 Get Invoice Line Items

```txt
GET /api/developer/billing/invoices/{invoice_id}/line-items
```

### 57.10 Create Razorpay Order For Invoice Payment

```txt
POST /api/developer/billing/invoices/{invoice_id}/razorpay-order
```

### 57.11 Confirm Invoice Payment

```txt
POST /api/developer/billing/invoices/{invoice_id}/payment/confirm
```

### 57.12 Get Usage Summary

```txt
GET /api/developer/usage/summary
```

Query params:

```txt
year=2026
month=5
```

### 57.13 Get Application Usage

```txt
GET /api/developer/applications/{app_id}/usage
```

### 57.14 Get Role Monthly Usage

```txt
GET /api/developer/applications/{appId}/tenant-roles/{tenant_role_id}/usage/monthly
```

### 57.15 Get Endpoint Usage Counters

```txt
GET /api/developer/applications/{app_id}/usage/endpoints
```

### 57.16 Get Service Status

```txt
GET /api/developer/service-status
```

Response:

```json
{
  "success": true,
  "data": {
    "tenant_id": "tenant_123",
    "service_status": "active | service_stopped",
    "billing_status": "current | overdue",
    "overdue_invoice_ids": []
  }
}
```

### 57.17 Request Service Restoration Check

```txt
POST /api/developer/service-status/restore-check
```

Purpose:

- After dues are cleared, verify restoration eligibility and restore service.

---

## 58. Usage Event And Internal Aggregation Endpoints

These should usually be internal-worker endpoints or backend functions, not public user endpoints.

### 58.1 Internal Record Usage Event

```txt
POST /public/api/v1/internal/usage/events
```

Request:

```json
{
  "tenant_id": "tenant_123",
  "app_id": "app_456",
  "tenant_role_id": "role_123",
  "tenant_user_id": "tusr_123",
  "event_type": "login.succeeded",
  "endpoint_key": "auth.login.password",
  "idempotency_key": "tenant_123:app_456:role_123:tusr_123:2026-05:login.succeeded",
  "occurred_at": "2026-05-18T12:00:00.000Z",
  "meta_json": {}
}
```

### 58.2 Internal Run Usage Aggregation

```txt
POST /public/api/v1/internal/usage/aggregate
```

Request:

```json
{
  "year": 2026,
  "month": 5,
  "tenant_id": "optional",
  "app_id": "optional"
}
```

### 58.3 Internal Cleanup Old Usage

```txt
POST /public/api/v1/internal/usage/cleanup-old
```

Rules:

- Use `Asia/Kolkata` billing timezone.
- Delete monthly usage older than 10 years.

---

## 59. Platform Admin Endpoints

These endpoints are for Nexera internal/platform admins, not customer app admins.

### 59.1 Platform Admin Login

```txt
POST /api/admin/sessions/login
```

### 59.2 Platform Admin Logout

```txt
POST /api/admin/sessions/logout
```

### 59.3 List Tenants

```txt
GET /api/admin/tenants
```

### 59.4 Get Tenant

```txt
GET /api/admin/tenants/{tenant_id}
```

### 59.5 Suspend Tenant

```txt
POST /api/admin/tenants/{tenant_id}/suspend
```

Rules:

- Suspend tenant service.
- Revoke sessions depending on reason/policy.
- Auth endpoints should reject tenant if suspended.

### 59.6 Restore Tenant

```txt
POST /api/admin/tenants/{tenant_id}/restore
```

### 59.7 Stop Tenant Service For Billing

```txt
POST /api/admin/tenants/{tenant_id}/service-stop
```

### 59.8 Restore Tenant Service After Payment

```txt
POST /api/admin/tenants/{tenant_id}/service-restore
```

### 59.9 List All Applications

```txt
GET /api/admin/applications
```

### 59.10 Force Disable Application

```txt
POST /api/admin/applications/{app_id}/disable
```

### 59.11 Force Restore Application

```txt
POST /api/admin/applications/{app_id}/restore
```

### 59.12 Platform Billing Invoice Generation

```txt
POST /api/admin/billing/generate-invoices
```

Rules:

- Runs on 5th of month in `Asia/Kolkata`.

### 59.13 Platform Billing Overdue Sweep

```txt
POST /api/admin/billing/overdue-sweep
```

Rules:

- Runs on/after 15th of month.
- Stops service for overdue tenants according to settings.

### 59.14 Platform Cleanup Jobs

```txt
POST /api/admin/jobs/cleanup-expired-tokens
POST /api/admin/jobs/cleanup-login-otp
POST /api/admin/jobs/cleanup-pending-signups
POST /api/admin/jobs/cleanup-usage-retention
```

### 59.15 Platform Audit Logs

```txt
GET /api/admin/audit-logs
```

---

## 60. Signing Key Management Endpoints

Public JWKS endpoints are listed in section 44. These management endpoints are internal/platform-admin only.

### 60.1 List Signing Keys

```txt
GET /api/admin/signing-keys
```

### 60.2 Create New Signing Key

```txt
POST /api/admin/signing-keys
```

Request:

```json
{
  "alg": "RS256",
  "purpose": "access_token_and_id_token",
  "activate_immediately": false
}
```

Rules:

- Private key must be encrypted/protected.
- Never return private key through normal API responses.
- Prefer KMS/HSM/secure secret storage later.

### 60.3 Activate Signing Key

```txt
POST /api/admin/signing-keys/{kid}/activate
```

Rules:

- New JWTs use activated key.
- Keep previous key in JWKS during grace period.

### 60.4 Retire Signing Key

```txt
POST /api/admin/signing-keys/{kid}/retire
```

Rules:

- Do not remove from JWKS until all tokens signed by it have expired plus grace period.

### 60.5 Emergency Rotate Signing Key

```txt
POST /api/admin/signing-keys/rotate-emergency
```

Rules:

- Used if signing key compromise is suspected.
- Emit security events and webhooks.
- May require revoking sessions/refresh tokens depending on severity.

### 60.6 Get Signing Key Public Metadata

```txt
GET /api/admin/signing-keys/{kid}/metadata
```

---

## 61. OAuth Client And Machine-To-Machine Endpoints Optional Future

### 61.1 Client Credentials Token

```txt
POST /public/api/v1/oauth2/token
```

Request:

```txt
grant_type=client_credentials
client_id=service_client_id
client_secret=service_client_secret
scope=machine:read machine:write
```

Rules:

- Only for confidential backend clients.
- No user session.
- Short-lived service tokens.

### 61.2 List Machine Clients

```txt
GET /api/developer/applications/{app_id}/machine-clients
```

### 61.3 Create Machine Client

```txt
POST /api/developer/applications/{app_id}/machine-clients
```

### 61.4 Rotate Machine Client Secret

```txt
POST /api/developer/applications/{app_id}/machine-clients/{client_id}/rotate-secret
```

### 61.5 Revoke Machine Client

```txt
POST /api/developer/applications/{app_id}/machine-clients/{client_id}/revoke
```

---

## 62. SDK, Docs, And Integration Helper Endpoints

### 62.1 Get App SDK Config

```txt
GET /public/api/v1/public/apps/{app_id}/sdk-config
```

Response:

```json
{
  "success": true,
  "data": {
    "app_id": "app_456",
    "tenant_id": "tenant_123",
    "auth_base_url": "https://auth.nexera.example.com",
    "hosted_login_url": "https://auth.nexera.example.com/public/api/v1/hosted/tenant_123/app_456/login",
    "central_validation_url": "https://auth.nexera.example.com/public/api/v1/integration/sessions/validate",
    "jwks_url": "https://auth.nexera.example.com/public/api/v1/.well-known/jwks.json",
    "issuer": "https://auth.nexera.example.com"
  }
}
```

### 62.2 Get OpenAPI Spec For Application

```txt
GET /api/developer/applications/{app_id}/docs/openapi.json
```

### 62.3 Get Postman Collection

```txt
GET /api/developer/applications/{app_id}/docs/postman.json
```

### 62.4 Get Integration Checklist

```txt
GET /api/developer/applications/{app_id}/docs/checklist
```

### 62.5 Generate Sample Middleware Snippet

```txt
GET /api/developer/applications/{app_id}/docs/middleware-snippet
```

Query params:

```txt
language=node|python|go|java|php
mode=central_session|local_jwt|hybrid
framework=express|fastapi|gin|spring|laravel
```

---

## 63. Operational And Health Endpoints

### 63.1 Public Health

```txt
GET /public/api/v1/health
```

Response:

```json
{
  "status": "ok"
}
```

### 63.2 Readiness

```txt
GET /api/auth/v1/ready
```

Checks:

- MySQL connectivity.
- Required environment variables.
- Section 2 validation schema integrity.
- Signing key availability.
- Active signing-key decryptability with the configured `SIGNING_KEY_ENCRYPTION_SECRET`.
- Cleanup-job schedule status.

The same readiness response is also available at:

```txt
GET /api/auth/v1/health/ready
```

### 63.3 Operational Metrics

```txt
GET /api/auth/v1/health/metrics
```

Tracks in-process counters and recent events for:

- API error rate.
- Login failures.
- OTP failures.
- Refresh failures.
- Central validation failures.
- DB errors.
- Email failures.
- Billing failures.
- Webhook failures.

Alerts are emitted in the readiness/metrics payload for:

- Signing-key errors.
- Missing active signing key.
- Key-rotation failures.
- Migration/schema failures.
- High validation failure rate.
- Service-stop restore failures.

### 63.4 Version

```txt
GET /public/api/v1/version
```

### 63.5 Production Operations Policy

Rules:

- Protect metrics endpoints at the network/proxy layer unless intentionally public to a monitoring network only.
- Server startup must fail closed if production security env validation fails, MySQL is unavailable, the Section 2 schema is missing, or no decryptable active RS256 signing key exists.
- Production database backups must be enabled by the database host and restore-tested before launch.
- Migration/backfill rollback plan: snapshot the production database before migration, run backfill in a transaction or resumable batches, keep the previous app build deployable, and restore from the snapshot if data integrity checks fail.
- Log retention policy: retain application/process logs for `LOG_RETENTION_DAYS` days.
- Audit-log retention policy: retain auth/audit logs for `AUDIT_LOG_RETENTION_YEARS` years unless a legal hold requires longer retention.
- Billing, usage retention, and cleanup jobs run on `Asia/Kolkata` billing logic by default.

---

## 64. Endpoint Behavior For Ban, Suspension, And Role Disable

When a tenant app admin bans a customer, vendor, delivery user, or any tenant user:

1. Update user status to `banned` or `suspended`.
2. Revoke all selected active sessions.
3. Revoke refresh-token families.
4. Add audit log.
5. Emit webhook.
6. Notify user if policy says yes.
7. Login endpoints must deny future login.
8. Refresh endpoint must deny token refresh.
9. Central validation endpoint must return inactive immediately.
10. Local JWT verification alone may not know about the ban until token expiry, so customers using local JWT should use short access-token TTLs and optionally call introspection/revocation feed for sensitive operations.

Recommended behavior by integration mode:

| Event | Central session validation | Local JWT verification | Hybrid |
|---|---|---|---|
| User banned | Validation immediately returns inactive | JWT may verify until expiry | Local verify plus revocation check for sensitive operations |
| Role disabled | Validation immediately returns inactive | Existing JWT may verify until expiry | Pull revocation feed or introspect |
| App disabled | Validation rejects | Existing JWT may verify until expiry | App backend should check app/service status periodically |
| Tenant invoice overdue/service stopped | Validation rejects | Existing JWT may verify until expiry | Use app status endpoint or revocation feed |
| Refresh token revoked | Refresh fails immediately | Refresh fails immediately | Refresh fails immediately |
| Logout current session | Validation rejects immediately | Access token may work until expiry | Sensitive endpoints check session status |

Access token lifetime recommendation for local JWT mode:

```txt
5 to 15 minutes
```

For central session validation mode, session validation can be live, but the customer backend can safely cache positive validation for a short period such as:

```txt
5 to 60 seconds
```

The cache TTL should be returned by Nexera and must be `0` for inactive/suspicious responses.

---

## 65. Minimal Endpoint Set For Production V1

If the team wants the smallest production-ready set while still supporting both modes, implement these first.

### 65.1 Public Tenant-User Auth Minimum

```txt
POST /public/api/v1/users/signup
POST /public/api/v1/users/signup/verify
POST /public/api/v1/users/signup/resend-otp
POST /public/api/v1/sessions/login
POST /public/api/v1/sessions/login/otp/request
POST /public/api/v1/sessions/login/otp/verify
GET  /public/api/v1/security/csrf
POST /public/api/v1/tokens/refresh
POST /public/api/v1/sessions/logout
POST /public/api/v1/sessions/logout-all
GET  /public/api/v1/users/me
GET  /public/api/v1/sessions/current
GET  /public/api/v1/sessions
POST /public/api/v1/sessions/{session_id}/revoke
POST /public/api/v1/users/password/forgot
POST /public/api/v1/users/password/reset
POST /public/api/v1/users/password/change
POST /public/api/v1/users/email-change/request
POST /public/api/v1/users/email-change/verify
POST /public/api/v1/users/email-verification/send
POST /public/api/v1/users/email-verification/verify
```

### 65.2 Central Validation Minimum

```txt
POST /public/api/v1/integration/sessions/validate
POST /public/api/v1/integration/tokens/validate
POST /public/api/v1/oauth2/introspect
GET  /public/api/v1/integration/application/status
GET  /public/api/v1/integration/users/{sub}/status
```

### 65.3 Local JWT Minimum

```txt
GET  /public/api/v1/.well-known/openid-configuration
GET  /public/api/v1/.well-known/jwks.json
GET  /public/api/v1/oauth2/authorize
POST /public/api/v1/oauth2/token
GET  /public/api/v1/oauth2/userinfo
POST /public/api/v1/oauth2/revoke
POST /public/api/v1/oauth2/introspect
GET  /public/api/v1/integration/revocations
POST /public/api/v1/integration/revocations/check
```

### 65.4 Admin Ban/Suspension Minimum

```txt
GET   /api/developer/applications/{appId}/tenant-users
POST  /api/developer/applications/{appId}/tenant-users
PATCH /api/developer/applications/{appId}/tenant-users/{tenantUserId}/status
GET   /api/developer/applications/{appId}/tenant-roles
POST  /api/developer/applications/{appId}/tenant-roles
PUT   /api/developer/applications/{appId}/tenant-roles/{tenantRoleId}
DELETE /api/developer/applications/{appId}/tenant-roles/{tenantRoleId}
POST  /public/api/v1/integration/revocations/check
GET   /public/api/v1/integration/revocations
```

### 65.5 Developer Console Minimum

```txt
POST /api/developer/signup/request
POST /api/developer/signup/verify
POST /api/developer/sessions/login
POST /public/api/v1/sessions/logout
GET  /api/developer/me
GET  /api/developer/applications
POST /api/developer/applications
GET  /api/developer/applications/{appId}
PUT  /api/developer/applications/{appId}
POST /api/developer/applications/{appId}/activate
POST /api/developer/applications/{appId}/api-credentials/rotate
DELETE /api/developer/applications/{appId}
GET  /api/developer/applications/{appId}/tenant-roles
POST /api/developer/applications/{appId}/tenant-roles
PUT  /api/developer/applications/{appId}/tenant-roles/{tenantRoleId}
DELETE /api/developer/applications/{appId}/tenant-roles/{tenantRoleId}
GET  /api/developer/applications/{appId}/tenant-users
POST /api/developer/applications/{appId}/tenant-users
PATCH /api/developer/applications/{appId}/tenant-users/{tenantUserId}/status
GET  /api/developer/applications/{appId}/email-config
PUT  /api/developer/applications/{appId}/email-config
DELETE /api/developer/applications/{appId}/email-config
GET  /api/developer/applications/{appId}/email-config/template
PUT  /api/developer/applications/{appId}/email-config/template
GET  /api/developer/applications/{appId}/api-keys
POST /api/developer/applications/{appId}/api-keys
POST /api/developer/applications/{appId}/api-keys/{apiKeyId}/rotate
DELETE /api/developer/applications/{appId}/api-keys/{apiKeyId}
GET  /api/developer/applications/{appId}/verification-guide
```

---

## 66. Verification SDK, OpenAPI, And Postman Notes

This section is the canonical implementation guide for central validation, local RS256/JWKS verification, and hybrid verification. `AuthSystem Updated.md` has been reconciled into this canonical file; future endpoint-catalog changes should update this file and the checklist together.

### 66.1 OpenAPI Coverage: Central Validation

```yaml
paths:
  /public/api/v1/integration/sessions/validate:
    post:
      summary: Validate a Nexera central session
      security:
        - ApiKeyIdSecret: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [session_id, tenant_id, app_id]
              properties:
                session_id: { type: integer }
                tenant_id: { type: integer }
                app_id: { type: integer }
                required_role_codes:
                  type: array
                  items: { type: string }
                include_user: { type: boolean, default: true }
                include_role: { type: boolean, default: true }
                include_claims: { type: boolean, default: true }
      responses:
        "200":
          description: Active or inactive validation result
  /public/api/v1/integration/tokens/validate:
    post:
      summary: Centrally validate a Nexera access token or session token
      security:
        - ApiKeyIdSecret: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [token]
              properties:
                token: { type: string }
                token_type_hint:
                  type: string
                  enum: [access_token, session_token]
                include_user: { type: boolean, default: true }
                include_session: { type: boolean, default: true }
      responses:
        "200":
          description: Active or inactive token validation result
  /public/api/v1/oauth2/introspect:
    post:
      summary: OAuth-compatible token introspection
      security:
        - ApiKeyIdSecret: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [token]
              properties:
                token: { type: string }
                token_type_hint:
                  type: string
                  enum: [access_token, refresh_token, session_token]
      responses:
        "200":
          description: RFC-style introspection response
  /public/api/v1/integration/revocations:
    get:
      summary: Poll revocation events
      security:
        - ApiKeyIdSecret: []
      parameters:
        - { in: query, name: cursor, schema: { type: string } }
        - { in: query, name: since, schema: { type: string, format: date-time } }
        - { in: query, name: limit, schema: { type: integer, maximum: 500 } }
      responses:
        "200":
          description: Cursor-based revocation feed
  /public/api/v1/integration/revocations/check:
    post:
      summary: Check one token/session/user scope for revocation
      security:
        - ApiKeyIdSecret: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [tenant_id, app_id]
              properties:
                tenant_id: { type: integer }
                app_id: { type: integer }
                session_id: { type: integer }
                sub: { type: string }
                jti: { type: string }
                iat: { type: string }
```

### 66.2 OpenAPI Coverage: OIDC, JWKS, And Local JWT Verification

```yaml
paths:
  /public/api/v1/.well-known/openid-configuration:
    get:
      summary: OIDC discovery metadata
      responses:
        "200":
          description: Issuer, JWKS, OAuth, and auth-mode metadata
  /public/api/v1/clients/{clientId}/.well-known/openid-configuration:
    get:
      summary: Application-scoped OIDC discovery metadata
      parameters:
        - { in: path, name: app_id, required: true, schema: { type: integer } }
  /public/api/v1/.well-known/jwks.json:
    get:
      summary: Public JWKS for RS256 verification
  /public/api/v1/oauth2/jwks:
    get:
      summary: OAuth namespace JWKS alias
  /public/api/v1/oauth2/authorize:
    get:
      summary: Authorization-code entrypoint with PKCE
  /public/api/v1/oauth2/token:
    post:
      summary: Exchange authorization code or refresh token
      requestBody:
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              properties:
                grant_type:
                  enum: [authorization_code, refresh_token]
                client_id: { type: string }
                code: { type: string }
                redirect_uri: { type: string }
                code_verifier: { type: string }
                refresh_token: { type: string }
  /api/developer/applications/{app_id}/verification-guide:
    get:
      summary: Generated app verification metadata and middleware hints
```

### 66.3 Postman Examples

Central session validation:

```http
POST {{base_url}}/public/api/v1/integration/sessions/validate
X-Nexera-API-Key-ID: {{api_key_id}}
X-Nexera-API-Key-Secret: {{api_key_secret}}
Content-Type: application/json

{
  "session_id": "{{session_id}}",
  "required_role_codes": ["1234"],
  "include_user": true,
  "include_claims": true
}
```

Local JWT verification metadata:

```http
GET {{base_url}}/public/api/v1/.well-known/jwks.json
```

Hybrid sensitive-operation check:

```http
POST {{base_url}}/public/api/v1/integration/revocations/check
X-Nexera-API-Key-ID: {{api_key_id}}
X-Nexera-API-Key-Secret: {{api_key_secret}}
Content-Type: application/json

{
  "session_id": "{{session_id}}",
  "sub": "{{access_token_sub}}",
  "jti": "{{access_token_jti}}",
  "iat": "{{access_token_iat}}"
}
```

### 66.4 Node/Express Middleware Examples

Local JWT verification means cryptographic verification of the RS256 signature and required claims. It is not JWT decoding. Decoding only reads untrusted JSON and must never authorize a request.

```js
const jwt = require("jsonwebtoken");
const jwksClient = require("jwks-rsa");

// Load this once from /integration/application/config. Use authClient.audience
// from that API-key-authenticated response; do not ask apps to store it by hand.
const localJwtConfig = {
  issuer: process.env.NEXERA_ISSUER,
  audience: setupConfig.authClient.audience,
};
const jwks = jwksClient({ jwksUri: process.env.NEXERA_JWKS_URL });

function getKey(header, callback) {
  jwks.getSigningKey(header.kid, (error, key) => {
    callback(error, key?.getPublicKey());
  });
}

async function verifyNexeraLocalJwt(req, res, next) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  jwt.verify(
    token,
    getKey,
    {
      algorithms: ["RS256"],
      issuer: localJwtConfig.issuer,
      audience: localJwtConfig.audience,
    },
    (error, payload) => {
      if (error || payload.token_type !== "access_token") {
        return res.status(401).json({ error: "invalid_token" });
      }

      req.nexera = payload;
      return next();
    }
  );
}
```

Central validation middleware:

```js
async function requireNexeraCentralSession(req, res, next) {
  const response = await fetch(`${process.env.NEXERA_BASE_URL}/public/api/v1/integration/sessions/validate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Nexera-API-Key-ID": process.env.NEXERA_API_KEY_ID,
      "X-Nexera-API-Key-Secret": process.env.NEXERA_API_KEY_SECRET,
    },
    body: JSON.stringify({
      session_id: req.headers["x-nexera-session-id"],
      tenant_id: process.env.NEXERA_TENANT_ID,
      app_id: process.env.NEXERA_APP_ID,
      include_user: true,
      include_claims: true,
    }),
  });

  const result = await response.json();
  if (!result.active) {
    return res.status(401).json({ error: result.reason || "inactive_session" });
  }

  req.nexera = result;
  return next();
}
```

Hybrid mode should verify the access token locally first, then call central token validation, introspection, or revocation check before sensitive operations such as payments, exports, role changes, profile changes, destructive writes, or account deletion.

### 66.5 JWKS Caching And `kid` Refresh

- Cache JWKS for the cache TTL returned by discovery or the developer verification guide.
- Refresh JWKS immediately when the JWT header has an unknown `kid`.
- Keep accepting old `kid` values while Nexera returns them in JWKS.
- Do not pin one public key forever; active and grace-period keys can coexist.
- Public JWKS must never include `private_key_encrypted`, PEM private keys, or private JWK fields like `d`, `p`, `q`, `dp`, `dq`, or `qi`.

### 66.6 Ban, Logout, Service Stop, And Invoice Behavior By Mode

- Central mode: every protected validation call checks live session, tenant, app, role, user, billing, and service-stop state. Bans, logout, role disable, app disable, tenant service stop, and overdue invoice service stop are enforced immediately on the next central validation.
- Local JWT mode: already-issued access tokens can remain cryptographically valid until expiry. Customer backends must keep short access-token TTLs and use introspection or revocation checks for high-risk actions.
- Hybrid mode: routine reads can use local RS256 verification, while sensitive operations must call central validation/introspection or revocation check before executing.
- Logout and logout-all revoke sessions and refresh-token families immediately. Local JWT access tokens still need short TTLs or hybrid checks for faster enforcement.
- App disable, tenant stop, role disable, user ban, and overdue invoice service stop emit revocation feed events so customer backends can react before token expiry.

### 66.7 Production API Documentation Artifacts

The launch documentation source of truth is now split across four synchronized artifacts:

- `Endpoint.md`: canonical production v1 endpoint catalog under `/public/api/v1/...`, including status, audience, auth, request, response, errors, and rate/cache notes.
- `openapi.yaml`: OpenAPI 3.1 spec for production v1 paths, shared schemas, cookie auth, API-key auth, bearer auth, JWKS, OIDC metadata, validation responses, revocation events, and pagination.
- `postman_collection.json`: safe placeholder-only examples for public auth, central validation, local JWT/OIDC checks, and hybrid revocation checks.
- `backend/examples/nexeraMiddlewareExamples.js`: syntax-checkable Node/Express examples for central validation, local RS256/JWKS verification, and hybrid sensitive-action checks.
- Public frontend docs under `/api/...`: browser-facing docs sections for public auth, central validation, local JWT verification, hybrid mode, and developer console integration.

The production app-scoped route families for launch are:

```txt
/api/developer/applications/{appId}/tenant-roles
/api/developer/applications/{appId}/tenant-users
/api/developer/applications/{appId}/email-config/template
```

Public docs must not publish platform-admin-only routes except when clearly labeled internal-only in the canonical endpoint catalog.

Google, Facebook/Meta, and Apple social login backend callbacks are implemented and require app-owned credentials. Documentation must keep central validation, local JWT verification, and hybrid mode distinct:

- Central validation calls Nexera for live allow/deny decisions.
- Local JWT verification validates RS256 signatures and required claims against JWKS without a live Nexera call.
- Hybrid mode uses local verification for routine work and central validation/introspection/revocation checks for sensitive work.

OpenAPI and Postman examples still need to be exercised against staging before production launch.

### 66.8 Single Database Test-Credential Retention

Nexera uses one active database selected by `DB_NAME`. Production and testing credentials remain separate, but the separation is now row-level instead of physical database-level. `DB_PROD_NAME` and `DB_TEST_NAME` are legacy migration inputs only.

Test retention rules:

- Developer-owned application configuration stays unified in the same database: `Applications`, `TenantRoles`, redirect/origin/logout/domain tables, webhook setup, email setup, billing records, and live credentials are not deleted by test cleanup.
- Testing API keys remain in `SandboxApplicationApiKeys`, but that table now lives in the single Nexera database.
- Requests authenticated with `nexera_test_*` credentials are allowed from any browser domain. Production credentials remain restricted to registered app origins/domains.
- `/integration/application/config` and `/integration/api-key/validate` return `security.testDataContext`. Custom frontends should pass that context to browser auth mutations using the returned header or body field so public auth rows can be marked as test-created.
- Runtime rows created through test credentials are marked with `created_via_test_credentials=1` and `test_data_expires_at`.
- `TEST_DATA_RETENTION_DAYS=7` is the default cleanup window. A test-created tenant user's expiry is the maximum lifetime for that user's child test data, so later sessions/tokens/events do not outlive the user.
- Cleanup deletes test-created `TenantUsers` after the window, along with their sessions, refresh/issued tokens, authorization codes, validation logs, audit/auth events, usage events, webhook deliveries, pending signups, social identity links, and other user-linked auth rows.
- `TEST_DATA_RETENTION_CONFIRM=CLEAN_TEST_DATA_OLDER_THAN_7_DAYS` is required before the job runs.
- `SigningKeys` are not age-deleted by the test-data retention job; the job can reseed a signing key if one is missing.
- Test API-key secrets must stay test-only and must never be reused for production.
- Database bootstrap does not create default admin accounts. Platform or developer accounts must come from the normal account flows or an intentional operator-managed process.

Manual commands:

```bash
npm --prefix backend run db:init
npm --prefix backend run db:cleanup:test-data
npm --prefix backend run db:merge:legacy-test -- --source-db=<old_test_db> --target-db=<DB_NAME>
npm --prefix backend run db:merge:legacy-test -- --source-db=<old_test_db> --target-db=<DB_NAME> --apply
npm --prefix backend run db:schema
```

`db:schema` writes one active-database `backend/schema-snapshot.json`.

### 66.9 API Credential Origin Guard

API-key middleware enforces a browser-origin safety layer before integration routes run:

- Live/production credentials are accepted from browser requests only when `Origin` or `Referer` matches the app's registered primary base URL, active allowed origins, or active registered domains.
- Testing credentials are accepted by the main Nexera API. They resolve from `SandboxApplicationApiKeys`, can come from any browser domain, and create rows marked for seven-day test-data retention.
- Origin enforcement is a browser-source guard. Backend-to-backend calls do not reliably carry a browser origin, so they still rely on API-key secrecy, scopes, environment separation, and app/service status checks.

---

## 67. Codex Implementation Notes

1. Keep endpoint handlers generic and role-code based.
2. Do not create separate database tables for customer/vendor/delivery/admin users. Use `TenantUsers` plus `TenantRoles`.
3. Do not let developers edit `role_code`.
4. Always check `tenant_id`, `app_id`, and `role_code` together.
5. Every protected route must check tenant/app ownership.
6. Every auth route must check tenant/app/role/user/service status.
7. Ban, suspend, disable, and service stop must revoke sessions and refresh tokens where required.
8. Central validation must fail closed if app/tenant/service status is not active.
9. Local JWT mode must use RS256 with `kid` and JWKS.
10. Never share private signing keys with tenants.
11. JWKS exposes public keys only.
12. Access tokens should be short-lived.
13. Refresh tokens should be opaque, hashed at rest, rotated, and token-family aware.
14. Use idempotency keys for usage events.
15. Use audit logs for login, logout, key rotation, user status changes, role changes, app activation/disable, and security events.
16. Use webhooks for important tenant-facing events.
17. Secrets must be shown only once where applicable and never logged.
18. Email config remains sending-only; Nexera must not read mailboxes.
19. Custom email templates must keep the five-template model and require `{pushed_value}`.
20. Invoice-based billing remains active and application activation must not require saved card/payment method unless product policy explicitly changes later.
