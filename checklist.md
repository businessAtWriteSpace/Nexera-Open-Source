# Nexera Implementation Checklist

This file turns the Nexera auth spec into a practical execution checklist grouped by database, backend, frontend, billing, usage tracking, validation modes, API documentation, and production readiness.

The goal is to make the next implementation pass unambiguous: developer signup remains as it is, application creation becomes a guided activation wizard, role-level auth rules replace app-level fallbacks, billing/usage is designed from the beginning, and central validation plus local JWT verification can be shipped safely.

Production-readiness rule:

- [ ] The project is production-ready only when Sections 2 through 8 are complete, verified, and deployed through staging, including app-owned Google/Facebook/Apple social-login browser-flow verification from the customer callback domain.
- [x] Google, Facebook/Meta, and Apple social login in Section 3.9 now complete through Nexera after the customer backend receives the provider callback from its own registered domain; provider-console testing and production publish remain separate release checks.
- [x] No generated schema snapshot should be hand-edited. Update `backend/dbSchema.js`, run the schema generator, then commit the regenerated snapshot file. `node backend/dbSchema.js` writes one combined `backend/schema-snapshot.json` with production first and test below it.

---

## 1. Accepted Product Decisions

- [x] Developer signup creates the verified developer/tenant account.
- [x] Developer OTP verification may create normal auth infrastructure records such as `UserIdentities`, `Sessions`, `RefreshTokens`, and `AuditLogs`.
- [x] Developer signup must not auto-create an application.
- [x] Before application creation, no application, role, email config, API key, billing usage record, or endpoint counter should be created.
- [x] Applications can support web, mobile, or both.
- [x] Session timeout belongs to individual roles, not the application.
- [x] Signup email OTP requirement belongs to individual roles, not the application.
- [x] App-level timeout/email verification fallbacks should be removed from the product model.
- [x] Role code should remain auto-generated, non-editable, and internal.
- [x] Public role references should use masked `publicRoleId` values, not 4-digit role codes.
- [x] The first role for an app can still use internal role code `0001`, but developer-facing UI/API responses should show the masked role ID.
- [x] Tenant users should normally be created through the developer's own app calling Nexera APIs.
- [x] If a role requires signup OTP, the final tenant user should not be created until OTP succeeds.
- [x] Login OTP is optional passwordless login functionality developers can expose separately from signup OTP.
- [x] One reusable email template per application.
- [x] Email template must include `{pushed_value}` exactly.
- [x] Frontend and backend must reject email templates missing `{pushed_value}`.
- [x] Custom email setup can be skipped.
- [x] Skipped custom email setup means Nexera default email service is used.
- [x] Application can become active when custom email setup is skipped.
- [x] API Key ID and API Key Secret should be generated only after application activation.
- [x] Razorpay billing profile/payment method records live at tenant level.
- [x] `CARD_MANDATORY=YES` should require saved payment method before app activation.
- [x] `CARD_MANDATORY=NO` should allow activation without saved payment method.
- [x] If `CARD_MANDATORY` changes from `NO` to `YES`, existing tenants without payment methods get a 30-day grace period.
- [x] If the 30-day card grace period expires without saved payment method, service should stop until card setup is completed.
- [x] Base monthly fee and MAU tier pricing should be environment-configurable.
- [x] MAU should be counted per tenant/application/role/month.
- [x] MAU pricing should be calculated per application, not as one pooled tenant total.
- [x] One active user = one MAU.
- [x] Login method does not matter for MAU counting.
- [x] Monthly invoices should be generated on the 5th day of each month.
- [x] Monthly invoices should be due by the 15th day of the same month.
- [x] If card is not mandatory and fixed monthly fee is zero, unpaid outstanding usage bills should still stop service after the 15th.
- [x] A user becomes active for MAU on the first successful auth-related action in that month.
- [x] Endpoint counters should be tracked even before endpoint-based billing is priced.
- [x] Usage tracking should use event aggregation from the beginning.
- [x] Usage records should be retained for 10 years.
- [x] Usage cleanup should fully delete records older than 10 years.
- [x] Billing timezone should be `Asia/Kolkata` only.

---

## 2. One-Time Database Change Phase

Complete every production schema change in this section before starting the central/local validation backend work. The current schema reference is `backend/schema-snapshot.json`; schema changes are applied by the backend bootstrap/migration path and the snapshot is regenerated by `backend/dbSchema.js`.

### 2.1 Current Core Tables

- [x] `Tenants`
- [x] `Applications`
- [x] `Admins`
- [x] `UserIdentities`
- [x] `Sessions`
- [x] `RefreshTokens`
- [x] `PasswordResetTokens`
- [x] `VerificationTokens`
- [x] `PendingDeveloperSignups`
- [x] `PendingEmailChanges`
- [x] `LoginOtpTokens`
- [x] `TenantRoles`
- [x] `TenantUsers`
- [x] `ApplicationRedirectUris`
- [x] `ApplicationAllowedOrigins`
- [x] `ApplicationLogoutRedirectUris`
- [x] `ApplicationDomains`
- [x] `ApplicationApiKeys`
- [x] `TenantEmailConfigs`
- [x] `AuditLogs`
- [x] `SecurityEvents`
- [x] `WebhookDeliveries`

### 2.2 Application Schema Changes

- [x] Replace or deprecate single `app_type` dependency for web/mobile selection.
- [x] Add explicit platform support fields:
  - `supports_web`
  - `supports_mobile`
- [x] Add application lifecycle/status fields for wizard flow:
  - draft/configuring
  - active
  - disabled
- [x] Ensure API credentials are unavailable before active status.
- [x] Remove product dependency on `Applications.web_session_timeout_hours`.
- [x] Remove product dependency on `Applications.mobile_session_timeout_months`.
- [x] Remove product dependency on `Applications.require_email_verification`.
- [x] Add migration/backfill plan from existing app-level timeout values into the first created role.
- [x] Add migration/backfill plan from existing app-level email verification value into the first created role.

### 2.3 Tenant Role Schema Changes

- [x] Add role-level web timeout config:
  - value
  - unit
- [x] Add role-level mobile timeout config:
  - value
  - unit
- [x] Allow timeout unit values:
  - hours
  - days
  - months
- [x] Add role-level signup OTP requirement.
- [x] Keep `role_code` unique by `tenant_id`, `app_id`, and `role_code`.
- [x] Enforce generated 4-digit numeric role codes.
- [x] Prevent manual role code edits.
- [x] Replace current `DEFAULT` role code behavior with generated role code behavior.
- [x] Add indexes for role timeout/signup lookups if needed.

### 2.4 Tenant User Signup Pending State

- [x] Add `PendingTenantUserSignups`.
- [x] Store pending signup by:
  - `tenant_id`
  - `app_id`
  - `tenant_role_id`
  - email
- [x] Store password hash while pending.
- [x] Store OTP token hash or link to `VerificationTokens`.
- [x] Store expiry/status fields.
- [x] Enforce cleanup for expired/resolved pending signups.
- [x] Ensure final `TenantUsers` row is only created after OTP success when role requires signup OTP.

### 2.5 Email Config Schema Changes

- [x] One email config per application exists through `TenantEmailConfigs`.
- [x] Encrypted password fields exist.
- [x] One reusable template can be stored in the config.
- [x] Add or confirm explicit incoming email field.
- [x] Add or confirm explicit outgoing email field.
- [x] Keep outgoing username optional.
- [x] Store outgoing username as outgoing email by default where possible.
- [x] Add backend validation that template HTML includes `{pushed_value}`.

### 2.6 Billing And Razorpay Tables

- [x] Add `TenantBillingProfiles`.
- [x] Store tenant-level Razorpay customer reference.
- [x] Store billing status.
- [x] Store billing currency.
- [x] Store billing timezone as `Asia/Kolkata`.
- [x] Store card-mandatory grace period start/end timestamps where needed.
- [x] Store billing suspension/service-stop state.
- [x] Add `TenantPaymentMethods`.
- [x] Store Razorpay payment method/card reference only.
- [x] Never store raw card numbers, CVV, or full card details.
- [x] Track default payment method.
- [x] Add `TenantInvoices`.
- [x] Add `TenantInvoiceLineItems`.
- [x] Include `app_id` on invoice line items.
- [x] Store application-wise MAU totals on invoice line items.
- [x] Include minimum monthly fee line item.
- [x] Include MAU tier line items.
- [x] Keep pricing snapshot on invoice rows so historical invoices do not change when env pricing changes.

### 2.7 Usage And Endpoint Tables

- [x] Add `UsageEvents` as append-first source of truth.
- [x] Include idempotency key in `UsageEvents`.
- [x] Include tenant/app/role/user context in `UsageEvents`.
- [x] Include endpoint key in `UsageEvents` where applicable.
- [x] Include processed/aggregated timestamp.
- [x] Add `RoleMonthlyUsage`.
- [x] Enforce unique monthly bucket by tenant/application/role/year/month.
- [x] Count MAU per role per application.
- [x] Add `EndpointUsageCounters`.
- [x] Aggregate endpoint call counts by tenant/application/role/endpoint/month.
- [x] Add 10-year cleanup support for usage aggregates.

### 2.8 Application Auth-Mode Schema

- [x] Add application-level auth mode settings:
  - `auth_mode` or equivalent enum with `central_session`, `local_jwt`, and `hybrid`
  - allow central validation
  - issue JWT access tokens
  - issue ID tokens
  - allow revocation feed
  - access-token TTL
  - ID-token TTL
  - refresh-token TTL
- [x] Add backend-enforced safe limits for token TTL values.
- [x] Add defaults so existing applications remain compatible during migration.
- [x] Add indexes needed for tenant/app auth-mode lookup during login, refresh, and validation.

### 2.9 Signing Key And JWKS Schema

- [x] Add a `SigningKeys` table or equivalent secure key store for RS256 signing keys.
- [x] Store signing key metadata:
  - key id / `kid`
  - algorithm
  - purpose
  - status
  - active timestamp
  - retired timestamp
  - grace-period expiry timestamp
  - public key material
  - encrypted private key material or secure external key reference
- [x] Add indexes for deterministic active-key lookup.
- [x] Add indexes for public JWKS lookup by status and `kid`.
- [x] Ensure retired keys remain discoverable until every token signed by them has expired plus grace period.
- [x] Ensure private key material can never be returned by normal public/developer/admin API queries.

### 2.10 Session, Refresh Token, And OIDC Storage

- [x] Confirm or add session fields required by central, local, and hybrid validation:
  - session id
  - tenant id
  - app id
  - tenant role id
  - role code context
  - tenant user id
  - platform
  - status
  - expiry
  - revoked timestamp/reason
  - last-used timestamp
- [x] Add or confirm refresh-token-family support.
- [x] Store refresh tokens as hashes only.
- [x] Store refresh-token family id, session id, status, expiry, last-used timestamp, rotation metadata, and reuse-detection metadata.
- [x] Add authorization-code storage for OIDC hosted flows.
- [x] Store authorization-code PKCE challenge, redirect URI, nonce, state reference, tenant/app/role context, expiry, and one-time-use status.
- [x] Add indexes for refresh-token lookup, token-family revocation, authorization-code lookup, and expired-code cleanup.

### 2.11 Revocation Feed And Validation State

- [x] Add revocation feed storage or a durable revocation event source for:
  - session revoked
  - user banned/suspended/disabled/deleted/locked
  - role disabled
  - application disabled/archived/service-stopped
  - tenant suspended/disabled/service-stopped
  - billing/service stop
  - refresh-token family compromised/revoked
- [x] Add cursor/index support for revocation feed polling by tenant/application/since/cursor.
- [x] Add indexes for central validation lookups across session, token, user, role, app, tenant, billing, and service status.
- [x] Add any validation audit/event tables needed to record introspection and validation failures without storing secrets.

### 2.12 Social Login Schema

These schema items support Google/Facebook social login now and Apple later.

- [x] Confirm `UserIdentities` supports `google`, `apple`, and `facebook` providers.
- [x] Add provider subject/id fields if missing.
- [x] Add provider email and email-verified fields if missing.
- [x] Store permanent social provider subjects in `UserIdentities.provider_subject`, linked to `TenantUsers` by `user_role = 'tenant_user'` and `user_id = tenant_user_id`.
- [x] Keep `ApplicationSocialProviders` as app-level OAuth client configuration only; do not attach tenant users to provider config rows.
- [x] Add provider metadata JSON only for non-secret identity metadata.
- [x] Add unique indexes to prevent duplicate provider identity links.
- [x] Add linking state storage if social account linking requires a temporary transaction.
- [x] Do not store provider client secrets in user identity rows.

### 2.13 Production Migration And Regeneration Workflow

- [x] Compare `backend/schema-snapshot.json` against the required Section 2 schema changes.
- [x] Update the bootstrap schema source with every table, column, index, enum, and migration/backfill change.
- [x] Add safe migration/backfill logic for existing tenants, applications, sessions, roles, API keys, and usage rows.
- [x] Preserve existing production data during migration.
- [x] Add rollback notes for every destructive or irreversible schema step.
- [x] Run the schema generation workflow with `node backend/dbSchema.js`.
- [x] Regenerate `backend/schema-snapshot.json` only through the generator.
- [x] Review the regenerated snapshot diff before backend implementation continues.
- [x] Confirm server bootstrap applies the schema changes before accepting traffic.
- [x] Confirm bootstrap failures fail startup closed.

Implementation notes:

- Migration/backfill rollback is documented in Section 8.4 and `AuthSystem.md`: snapshot production before migration, keep the previous app build deployable, run changes in transactions or resumable batches where possible, and restore from the snapshot if integrity checks fail.
- Destructive cleanup is limited to known legacy tables (`ApplicationPaymentMethods`, `TenantPaymentMethods`, `Developers`) during bootstrap/backfill. Test-data cleanup is row-marked and only removes rows created through test credentials after the seven-day window.
- Bootstrap failure behavior is covered by schema integrity tests and was verified through a production-mode startup check: missing required validation tables blocked listener startup before the sandbox schema was fixed.

---

## 3. Backend Checklist

### 3.1 Developer Auth

- [x] Complete developer signup.
- [x] Complete developer OTP verification.
- [x] Create tenant/developer account only after developer email OTP succeeds.
- [x] Keep current identity/session/audit behavior after OTP verification.
- [x] Complete developer login.
- [x] Complete hidden admin login at `/api/admin/sessions/login`.
- [x] Forgot password and reset password endpoints.
- [x] Developer profile endpoints.
- [x] Developer sessions and logout all devices.

### 3.2 Application Wizard Backend

- [x] Create draft application endpoint.
- [x] Accept web/mobile/both platform selection.
- [x] Accept application name.
- [x] Accept trusted domain/base URL during creation.
- [x] Validate domain/base URL strictly.
- [x] Block cross-tenant domain/base URL collision.
- [x] Add application setup-progress response.
- [x] Add activation endpoint.
- [x] Activation should require at least one role.
- [x] Activation should require valid domain/base URL.
- [x] Activation should require payment method only when `CARD_MANDATORY=YES`.
- [x] Activation should allow skipped custom email config and use Nexera default email service.
- [x] Generate API Key ID and API Key Secret only during activation.
- [x] Show raw API Key Secret only once.

### 3.3 Role Backend

- [x] Tenant role endpoints exist.
- [x] Remove manual role code input from create-role API.
- [x] Generate next 4-digit role code per tenant/application.
- [x] Return generated role code to developer.
- [x] Make role code non-editable.
- [x] Replace `DEFAULT` role creation with generated code.
- [x] Add web timeout value/unit.
- [x] Add mobile timeout value/unit.
- [x] Add role signup OTP requirement.
- [x] Validate timeout values and units.
- [x] Use role timeout when issuing tenant-user sessions.
- [x] Existing sessions should keep their original expiry unless explicitly revoked/expired.

### 3.4 Tenant User Signup And Auth APIs

- [x] Tenant login endpoint exists using client ID, role ID, email, and password.
- [x] Add public tenant-user signup endpoint for developer applications.
- [x] Resolve application scope from client ID before resolving the role.
- [x] If role requires signup OTP, create pending signup only.
- [x] Send signup OTP using app email config or Nexera default email service.
- [x] Add verify tenant-user signup OTP endpoint.
- [x] Create final `TenantUsers` row only after correct OTP.
- [x] If role does not require signup OTP, create final tenant user immediately after validation.
- [x] Add resend signup OTP endpoint.
- [x] Add pending tenant-user signup cleanup job.
- [x] Add optional passwordless login OTP endpoints for tenant users.
- [x] Record usage event on first successful auth-related action.

### 3.5 Email Backend

- [x] Application email config endpoints exist.
- [x] HTML template save endpoint exists.
- [x] Email preview endpoint exists.
- [x] Credentials are encrypted.
- [x] Support explicit incoming email and outgoing email fields.
- [x] Keep outgoing username optional.
- [x] Default outgoing username to outgoing email if not provided.
- [x] Add Nexera default email service fallback when app has no custom email config.
- [x] Reject template saves missing `{pushed_value}`.
- [x] Render OTP/password-reset/email-verification content through `{pushed_value}`.
- [x] Do not read developer mailbox contents.
- [x] Use developer email/SMTP credentials only for transactional email sending.
- [x] Do not build inbox access, mailbox reading, email fetching, or personal email inspection.
- [x] Add privacy-policy wording that credentials are strictly used to send transactional auth emails and not to read mailboxes.
- [x] Mask all saved email credentials in responses.

### 3.6 API Keys

- [x] API key creation/list/rotation/revocation endpoints exist.
- [x] API Key Secret is shown only once.
- [x] API key secrets are hashed.
- [x] Last-used tracking exists.
- [x] Move API key creation behind application activation.
- [x] Block API key generation for draft/configuring apps.
- [x] Keep rotation/revocation available after activation.

### 3.7 Usage Aggregation

- [x] Add usage event writer service.
- [x] Add idempotency-key handling.
- [x] Emit v1 usage events from:
  - [x] successful tenant-user signup verification
  - [x] successful tenant-user password login
  - [x] successful tenant-user passwordless OTP login
  - [ ] Post-v1 social login: successful tenant-user social login later
  - [x] successful refresh/session continuation if it is first auth activity that month
- [x] Emit endpoint usage events from protected API key/auth middleware.
- [x] Add usage aggregation worker/cron.
- [x] Aggregate MAU into `RoleMonthlyUsage`.
- [x] Aggregate endpoint counts into `EndpointUsageCounters`.
- [x] Mark usage events processed.
- [x] Avoid double-counting retried events.
- [x] Add monthly cleanup job for records older than 10 years.
- [x] Run cleanup using `Asia/Kolkata`.

### 3.8 Billing And Razorpay

- [x] Add backend `.env.example` entries:
  - `CARD_MANDATORY`
  - `CARD_MANDATORY_GRACE_DAYS`
  - `BILLING_TIMEZONE`
  - `BILLING_MINIMUM_MONTHLY_FEE_INR`
  - `BILLING_INVOICE_GENERATION_DAY`
  - `BILLING_INVOICE_DUE_DAY`
  - `BILLING_SUSPEND_ON_OVERDUE`
  - `BILLING_MAU_TIER_1_LIMIT`
  - `BILLING_MAU_TIER_1_PRICE_INR`
  - `BILLING_MAU_TIER_2_LIMIT`
  - `BILLING_MAU_TIER_2_PRICE_INR`
  - `BILLING_MAU_TIER_3_LIMIT`
  - `BILLING_MAU_TIER_3_PRICE_INR`
  - `BILLING_MAU_TIER_4_LIMIT`
  - `BILLING_MAU_TIER_4_PRICE_INR`
  - `BILLING_MAU_TIER_5_LIMIT`
  - `BILLING_MAU_TIER_5_PRICE_INR`
  - `USAGE_RETENTION_YEARS`
- [x] Add `.env.example` comment recommending `CARD_MANDATORY=YES` when `BILLING_MINIMUM_MONTHLY_FEE_INR` is greater than zero.
- [x] Add Razorpay customer creation/update flow.
- [x] Add payment method save/reference flow.
- [x] Add default payment method handling.
- [x] Add card-mandatory activation check.
- [x] Add card-mandatory setting-change detector.
- [x] When `CARD_MANDATORY` changes from `NO` to `YES`, start a 30-day grace period for existing tenants without payment methods.
- [x] Keep existing tenant applications active during the grace period.
- [x] Stop service after grace period if payment method is still missing.
- [x] Add monthly billing calculation service.
- [x] Generate bills on the 5th of every month using `Asia/Kolkata`.
- [x] Set due date to the 15th of the same month.
- [x] Apply minimum monthly fee from env.
- [x] Apply MAU tiers per application.
- [x] Support tier 1-4 limits and tier 5 as the unlimited/open-ended tier.
- [x] Do not pool MAU across applications for pricing.
- [x] Generate invoice rows and line items.
- [x] Keep pricing snapshot on invoice line items.
- [x] If card is not mandatory and fixed monthly fee is zero, still enforce outstanding usage invoice due date.
- [x] Stop service if outstanding dues are not cleared by the 15th.
- [x] Restore service after dues are cleared without requiring application recreation.

### 3.9 Social Login

Google, Facebook/Meta, and Apple login now use client-domain start/callback routes plus Nexera completion endpoints. Customer apps must use app-owned provider credentials saved in `ApplicationSocialProviders`; Nexera env credentials are not used as fallback, provider scopes are fixed by Nexera instead of developer-editable, and any credentials submitted during completion must match the saved Nexera credentials.

#### Stage 1: Google

- [x] Document Google social login start route on the customer domain, for example `GET https://example.com/public/api/v1/sessions/social/google/start`.
- [x] Add Google social login completion endpoint, for example `POST /public/api/v1/sessions/social/google/complete`.
- [x] Verify Google ID token / authorization code on the backend.
- [x] Upsert the Google identity into `UserIdentities` using `provider = 'google'`.
- [x] Link Google login to the existing user account when the email already exists and Google email is verified.
- [x] Create a new user only when no matching account exists.
- [x] Treat Google sign-in as the same MAU as password or OTP sign-in for that active user/month.
- [ ] Support testing mode with Google Cloud test users before production publish.
- [ ] Support production mode once the Google OAuth consent screen is published and verified.

How to get the Google API keys for Nexera:

1. Create or select a Google Cloud project.
2. Open the OAuth consent screen / Google Auth platform and configure the app name, support email, privacy policy, terms, and authorized domains.
3. Choose `External` for a public product and add test users while the app is in testing.
4. Go to Credentials and create an OAuth 2.0 Client ID.
5. Choose `Web application` as the client type.
6. Add the authorized JavaScript origins for the frontend.
7. Add the authorized redirect URI for the customer-domain callback endpoint.
8. Copy the Client ID and Client Secret into the developer console Social Logins step for that application.
9. Publish the consent screen for live production once the app is verified and ready.

#### Stage 2: Apple

- [x] Document Apple social login start route on the customer domain, for example `GET https://example.com/public/api/v1/sessions/social/apple/start`.
- [x] Add Apple social login completion endpoint, for example `POST /public/api/v1/sessions/social/apple/complete`.
- [x] Verify the Apple identity token on the backend.
- [x] Upsert the Apple identity into `UserIdentities` using `provider = 'apple'`.
- [x] Link Apple login to the existing user account when the email already exists.
- [x] Create a new user only when no matching account exists.
- [x] Treat Apple sign-in as the same MAU as password, OTP, or Google sign-in for that active user/month.
- [ ] Support staging with a separate Apple Services ID or staging return URL setup.
- [ ] Support production through Apple Developer Team credentials and the published Services ID.

How to get the Apple API credentials for Nexera:

1. Join or sign in to the Apple Developer Program as an Account Holder or Admin.
2. Enable Sign in with Apple on the primary App ID in Certificates, Identifiers & Profiles.
3. For web, create a Services ID and associate the website/return URLs with that App ID.
4. Create the Sign in with Apple key in Keys and download the `.p8` private key once.
5. Record the Apple Team ID and the Key ID.
6. Add the redirect URI that will point back to the customer-domain callback endpoint.
7. Use a staging Services ID and staging return URL for test environments.
8. Use the production Services ID, Team ID, Key ID, and private key in live deploys.

#### Stage 3: Facebook

- [x] Document Facebook social login start route on the customer domain, for example `GET https://example.com/public/api/v1/sessions/social/facebook/start`.
- [x] Add Facebook social login completion endpoint, for example `POST /public/api/v1/sessions/social/facebook/complete`.
- [x] Verify the Facebook access token or user identity on the backend.
- [x] Upsert the Facebook identity into `UserIdentities` using `provider = 'facebook'`.
- [x] Block automatic Facebook email linking by default unless `FACEBOOK_AUTO_LINK_EMAIL=true`.
- [x] Create a new user only when no matching account exists.
- [x] Treat Facebook sign-in as the same MAU as password, OTP, Google, or Apple sign-in for that active user/month.
- [ ] Support development mode with Meta app roles and testers before public release.
- [ ] Support production through a published Meta app with the Facebook Login product enabled.

How to get the Facebook API credentials for Nexera:

1. Create a Meta for Developers account.
2. Create a Meta app for the login use case.
3. Add the Facebook Login product to the app.
4. Copy the App ID and App Secret for backend OAuth exchange.
5. Set the authorized OAuth redirect URI to the customer-domain callback endpoint.
6. Enable the OAuth/web login settings required by the app.
7. Use app roles and test users while the app is in development mode.
8. Publish the app for production once review and business requirements are satisfied.

Implementation note:

- [x] Add matching backend endpoints and provider-specific verification/linking code for Facebook after Google is in place.
- [ ] Add matching backend endpoints and provider-specific verification/linking code for Apple later.

---

## 4. Frontend Checklist

### 4.1 Developer Dashboard Shell

- [x] Keep Billzen-style left sidebar shell.
- [x] Keep dark-only dashboard look.
- [x] Add application listing page.
- [x] Add empty state for developers with no applications.
- [x] Add application setup progress state.

### 4.2 Application Wizard UI

- [x] Add `New Application` wizard.
- [x] Step 1: choose web, mobile, or both.
- [x] Step 2: enter app name and trusted domain/base URL.
- [x] Step 3: add roles.
- [x] Auto-display generated non-editable role codes.
- [x] Add role-level timeout value and unit controls.
- [x] Show web timeout controls when app supports web.
- [x] Show mobile timeout controls when app supports mobile.
- [x] Allow timeout units:
  - hours
  - days
  - months
- [x] Add role-level signup OTP checkbox.
- [x] Step 4: optional app-owned social-login credentials.
- [x] Allow skip custom email setup.
- [x] Clearly explain skipped setup uses Nexera default email service.
- [x] Step 5: payment method if `CARD_MANDATORY=YES`.
- [x] Step 5: activate app and reveal API Key ID/API Key Secret once.

### 4.3 Role Management UI

- [x] List roles for an application.
- [x] Show generated role code.
- [x] Prevent editing role code.
- [x] Allow editing role name.
- [x] Allow editing role timeout values.
- [x] Allow editing role signup OTP setting.
- [x] Warn that timeout edits affect future sessions by default.

### 4.4 Email Config And Template UI

- [x] Build email config page.
- [x] Support Nexera default email service state.
- [x] Support normal email mode.
- [x] Support SMTP mode with:
  - incoming email
  - incoming server
  - incoming port
  - incoming password
  - outgoing email
  - outgoing server
  - outgoing port
  - outgoing password
- [x] Keep outgoing username advanced/optional if exposed.
- [x] Mask saved secrets.
- [x] Add built-in HTML code editor.
- [x] Add real-time preview.
- [x] Reject save if `{pushed_value}` is missing.
- [x] Add preview modes for:
  - signup OTP
  - login OTP
  - forgot password
  - email verification

### 4.5 Billing Page

- [x] Add dedicated Billing page in the developer dashboard.
- [x] Show tenant billing profile.
- [x] Show saved payment method state.
- [x] Add saved payment method setup/update flow.
- [x] Show card requirement state based on backend config.
- [x] Show 30-day card grace period countdown when `CARD_MANDATORY` changes from `NO` to `YES`.
- [x] Show service-stop warning if grace period is close to expiry.
- [x] Show service-stopped state if payment method is missing after grace period.
- [x] Show monthly invoice generation day as the 5th.
- [x] Show invoice due day as the 15th.
- [x] Show outstanding dues.
- [x] Show overdue/service-stop warning when dues are unpaid after the 15th.
- [x] Add usage overview by application/role/month.
- [x] Show per-application MAU totals.
- [x] Explain that MAU pricing is calculated per application, not pooled across all applications.
- [x] Add endpoint usage overview.
- [x] Add invoice list page.
- [x] Add invoice detail page with application-wise line items.
- [x] Add pricing explanation using env-driven base fee and tiers from backend.

### 4.6 Auth Pages

- [x] Developer login page.
- [x] Developer signup page.
- [x] Developer signup requires Privacy Policy and Terms acceptance.
- [x] Developer email OTP step.
- [x] Forgot password page.
- [x] Reset password page.
- [x] Hidden admin login page.
- [x] Tenant-user hosted signup pages if hosted UI is added for apps.
- [x] Tenant-user OTP verification pages if hosted UI is added for apps.
- [x] Tenant-user passwordless login OTP pages if hosted UI is added for apps.

---

## 5. Edge Case Checklist

Phase 5 is now a code-grounded edge-case tracker for the current implementation. Do not collapse the implemented five-template email setup back into one template. Do not reintroduce card-mandate/payment-method gating here; billing edge cases below refer to the current invoice-based structure only.

### 5.1 Accepted Current-State Guards

- [x] Keep the implemented five-template email setup:
  - signup OTP
  - login OTP
  - forgot password
  - email verification
  - email change OTP
- [x] Keep `{pushed_value}` validation for all custom email templates.
- [x] Keep skipped custom email config as a valid state that uses Nexera default email delivery.
- [x] Keep invoice-based billing as the active billing structure for this phase.
- [x] Do not add card-mandatory or saved-payment-method activation checks in Phase 5.
- [x] Existing app-level timeout and `require_email_verification` values are backfilled into first roles.
- [x] Existing default-role assumptions are migrated into generated 4-digit role codes.

### 5.2 Application Wizard And Activation Edge Cases

- [x] Explicit activation route blocks activation when no active role exists.
- [x] Explicit activation route blocks activation when a valid trusted domain/base URL is missing.
- [x] Explicit activation route allows skipped custom email config through the default email service.
- [x] Email-config save/skip no longer generates credentials or activates the app before the explicit activation route is used.
- [x] `setupProgress.readyForActivation` no longer depends on API credentials; credentials are generated only during activation/rotation.
- [x] Developer abandons app setup midway; draft/configuring apps remain visible as resumable setup, not broken active apps.
- [x] Developer switches an existing app from web-only to mobile/both after roles exist; role mobile timeout defaults remain explicit.
- [x] Developer removes web or mobile support after timeout values exist; hidden timeout values no longer drive unsupported platform/session behavior.
- [x] Updating primary base URL after activation re-runs collision checks and keeps auth email links on the resolved app base URL.
- [x] Disabled or non-active setup applications revoke active app sessions/refresh tokens, not only block the next protected request.
- [x] Deleting applications revokes sessions first and keeps app id audit context in metadata when app foreign keys become `NULL`.

### 5.3 API Key And Credential Edge Cases

- [x] Activation credentials on `Applications.client_id/client_secret_*` are the primary wizard key, while `ApplicationApiKeys` rows are additional generated keys.
- [x] API Key ID/Secret revealed in the wizard is accepted by the API-key middleware through the primary application credential fallback.
- [x] `apiKeyAuth` is mounted on `GET /public/api/v1/integration/api-key/validate` for public integration validation.
- [x] API-key middleware rejects apps that are not fully active by both `status` and `setup_status`.
- [x] Existing API keys are blocked by middleware and create/rotate guards when an application is moved back to draft/configuring or disabled.
- [x] Re-generated wizard credentials use the `nexera_` primary-key namespace and do not conflict with separately created `ApplicationApiKeys`.
- [x] One-time secret behavior is enforced consistently; app detail fetches no longer reveal a stored secret after first display.

### 5.4 Role And Tenant-User Edge Cases

- [x] Role code generation can race under concurrent create requests; create now retries duplicate role-code collisions and returns a clean conflict if retries are exhausted.
- [x] Role code exhaustion at `9999` returns a controlled `ROLE_CODE_EXHAUSTED` API error.
- [x] Manual `role_code` is not accepted by the create-role API.
- [x] Deleting the last role for an application is blocked.
- [x] Deleting a role with existing tenant users is blocked.
- [x] Deleting a role with pending tenant-user signups is blocked.
- [x] Role update verifies `tenantRoleId` ownership before returning a role by id.
- [x] Disabling a role revokes active sessions and refresh tokens for that tenant/application/role.
- [x] Same email under two different roles in the same application is allowed because `role_code` is part of the login scope; the same email remains unique within one role.
- [x] Same email signing up for the same role while pending OTP updates the pending signup instead of creating duplicates.
- [x] Pending signup OTP expiry is enforced and covered by cleanup.
- [x] Tenant signup OTP verification re-checks application status, setup status, service status, and role status after the pending signup was created.
- [x] Tenant login OTP verification re-checks role status, tenant-user account status, and email verification before issuing a session.
- [x] Existing tenant users with `email_verified = false` are blocked from password and OTP login until they complete verification or are corrected by migration/admin action.

### 5.5 Session And Auth Guard Edge Cases

- [x] Auth middleware revalidates session status, expiry, app status, app service status, role status, and tenant-user account status on protected requests.
- [x] Auth middleware also checks `Applications.setup_status` for tenant-user app sessions.
- [x] Refresh-token rotation re-checks app status, setup status, service status, role status, and account status before issuing new tokens.
- [x] App disable handles existing refresh tokens, not only access-token middleware checks.
- [x] Role disable handles existing refresh tokens, not only access-token middleware checks.
- [x] Developer/admin protected-request usage writes are skipped unless the request has tenant/application context required by usage tables.
- [x] Protected endpoint usage requires a stable request/idempotency key before writing endpoint usage, preventing automatic retry over-counting.

### 5.6 Usage And Invoice Edge Cases

- [x] Auth usage idempotency counts the same tenant user once per role/app/month for MAU.
- [x] Usage cleanup is scheduled with the India billing timezone.
- [x] Usage aggregation runs daily and invoice generation now forces aggregation completion for the target billing period before creating invoice rows.
- [x] Manual invoice generation for a past billing period sets the due date from that billing period's invoice cycle, not the current month.
- [x] Invoice generation intentionally skips tenants where billing policy says billing is not required; this covers development mode and unlimited-access tenants.
- [x] Minimum monthly fee is intentionally applied per active application under the invoice model.
- [x] Pricing env changes mid-month do not alter already-generated invoices because invoice rows and line items store pricing snapshots.
- [x] Duplicate invoice generation is blocked by tenant/year/month uniqueness and returns the existing immutable invoice; corrections should use cancel/reissue or adjustment line items rather than mutating historical pricing.
- [x] Invoice order creation failure leaves the invoice retryable and stores a clear `payment_error`.
- [x] Invoice verification failure records `payment_error` and does not mark invoices paid or restore service.
- [x] Service stopped for overdue invoice restores only after outstanding dues across invoices are cleared.
- [x] Month-boundary records are bucketed by `Asia/Kolkata`, including late-night UTC traffic.
- [x] 10-year cleanup deletes only records older than the configured retention cutoff and preserves the current cutoff month.

### 5.7 Email Delivery Edge Cases

- [x] Custom email config is sending-only; there is no mailbox-reading path.
- [x] Saved email credentials are masked in normal responses.
- [x] Default Nexera email delivery failure surfaces as a clear `EMAIL_DELIVERY_FAILED` 502 when an app skipped custom config.
- [x] Custom email config marked disabled falls back to Nexera default delivery and the console labels it as default-service fallback.
- [x] Normal-email mode and SMTP mode preserve outgoing sender identity without requiring mailbox access.
- [x] Preview rendering strips credential-like preview context fields and never returns raw saved secret fields.
- [x] Existing legacy `{{message_body}}` templates are migrated to `{pushed_value}` without changing the five-template model.

### 5.8 Frontend And Console Edge Cases

- [x] Wizard step labels match the current flow: optional email setup and final activation/API keys.
- [x] Browser refresh/back navigation restores the correct `appId` and step through canonical wizard query params.
- [x] Role edits show as unsaved drafts and only become synced after the backend save succeeds.
- [x] Secret copy/masking UI matches backend one-time-secret behavior; existing secrets stay masked and regeneration is required for a fresh secret.
- [x] Application list status distinguishes draft/configuring/active/disabled/service-stopped states clearly.
- [x] Billing page shows invoice-based dues and service-stop states without implying card-mandate setup.
- [x] API usage page explains that usage data can be pending daily aggregation.

### 5.9 Startup, Schema, And Ops Edge Cases

- [x] `bootstrapDatabase()` completes before the server starts listening, preventing requests from racing schema changes.
- [x] Bootstrap failures now fail startup closed through the main startup catch instead of letting the server run half-ready.
- [x] `schema-snapshot.json` remains generated from `backend/dbSchema.js`; this pass did not hand-edit the snapshot.
- [x] Local/prod env values document invoice-based billing, sending-only email config, and Razorpay invoice checkout without reintroducing card-mandate behavior.

---

## 6. Central Validation And Local JWT Verification Checklist

This section tracks the work needed to offer both Nexera-controlled central validation and customer-backend local JWT verification. Treat "local validation" as local verification: customer apps may decode JWTs for reading claims, but authorization must verify the signature, issuer, audience, expiry, token type, subject, role context, session, and `jti`.

### 6.1 Product And Mode Decisions

- [x] Support three auth modes at the application level:
  - `central_session`
  - `local_jwt`
  - `hybrid`
- [x] Keep central validation as the simplest integration path for developers who do not want JWKS/token-verification logic in their backend.
- [x] Keep local JWT verification as the low-latency path for customer backends that can verify RS256 JWTs using JWKS.
- [x] Keep hybrid mode for normal local JWT verification plus central checks on sensitive actions.
- [x] Do not expose private signing keys to tenants, developers, frontend apps, mobile apps, or customer backends.
- [x] Use short-lived access tokens for local JWT mode so ban/logout/service-stop delays remain bounded.
- [x] Keep refresh tokens opaque, server-stored as hashes, rotated, and tied to session/token-family records.
- [x] Keep Nexera as the source of truth for sessions, account status, role status, app status, tenant status, billing status, and service-stop status.
- [x] Keep role resolution internally scoped to the API key/application context and `role_code`; do not add hard-coded role routes such as customer/vendor/admin as separate backend implementations.
- [x] Treat the current `JWT_SECRET`/HS256 token path as internal/legacy until the RS256/JWKS public token surface is implemented.

### 6.2 Database And Schema Updates

- [x] Complete Section 2 before implementing this validation layer.
- [x] Do not add scattered database work inside Section 6; put new schema requirements back into Section 2.
- [x] Confirm `backend/schema-snapshot.json` has been regenerated from `backend/dbSchema.js` after the Section 2 changes.
- [x] Confirm the backend starts from the regenerated schema and fails closed if required validation tables/columns are missing.

### 6.3 Token Issuance And Signing Backend

- [x] Build a signing-key service that loads the active RS256 key and signs access tokens and ID tokens with `kid`.
- [x] Build a JWKS service that exposes public keys only.
- [x] Make customer-facing access tokens RS256-signed JWTs.
- [x] Make customer-facing ID tokens RS256-signed JWTs for OIDC identity flows.
- [x] Keep refresh tokens opaque random strings, not JWTs.
- [x] Add `jti` to JWTs for traceability and optional revocation correlation.
- [x] Finalize required access-token claims:
  - `iss`
  - `sub`
  - `aud`
  - `exp`
  - `iat`
  - `jti`
  - `token_type`
  - `public_role_id`
  - `public_session_id`
- [x] Finalize ID-token claims separately from access-token authorization claims.
- [x] Ensure ID tokens are not accepted as API authorization tokens.
- [x] Add strict issuer/audience/token-type validation helpers for Nexera's own central token validation endpoints.
- [x] Add configurable issuer/base URL and TTL env values where runtime-configurable.
- [x] Update `backend/.env.example` only for actual runtime env values introduced by the implementation.
- [x] Add safe fallback behavior when no active signing key exists: startup or token issuance must fail closed.

### 6.4 Central Validation Backend Endpoints

- [x] Implement `POST /public/api/v1/integration/sessions/validate`.
- [x] Implement `POST /public/api/v1/integration/tokens/validate`.
- [x] Implement `POST /public/api/v1/oauth2/introspect`.
- [x] Implement `GET /public/api/v1/integration/sessions/{publicSessionId}/status`.
- [x] Implement `GET /public/api/v1/integration/users/{sub}/status`.
- [x] Implement `POST /public/api/v1/integration/authorize`.
- [x] Implement `GET /public/api/v1/integration/health`.
- [x] Implement `GET /public/api/v1/integration/application/status`.
- [x] Protect server-to-server validation endpoints with application credentials/API keys.
- [x] Add API-key scopes for central validation:
  - `sessions:validate`
  - `tokens:validate`
  - `tokens:introspect`
  - `users:status`
  - `apps:status`
  - `authorize`
- [x] Central validation must re-check session status, session expiry, user status, role status, app status, app setup status, tenant status, billing status, and service-stop status.
- [x] Central validation must fail closed when the app, tenant, role, user, session, billing state, or service state is not active.
- [x] Return `cache_ttl_seconds` for successful central validation.
- [x] Return `cache_ttl_seconds: 0` for inactive, suspicious, revoked, banned, service-stopped, or overdue responses.
- [x] Update `last_used_at` and usage counters only when validation policy allows.
- [x] Use stable machine-readable error/reason codes aligned with the canonical endpoint catalog in `AuthSystem.md`.

Implementation notes:

- `backend/services/centralValidationService.js` now owns the central validation rules, reason codes, validation audit logging, and successful-validation endpoint usage recording.
- `backend/routes/integrationRoutes.js` exposes the server-to-server validation, status, authorization, health, and application-status endpoints behind application credentials.
- `backend/routes/oauthRoutes.js` exposes OAuth-style token introspection behind application credentials and the `tokens:introspect` scope.
- `backend/middleware/apiKeyAuth.js` now accepts API-key headers, OAuth client-secret post, and HTTP Basic credentials, and enforces additional API-key scopes when scopes are configured.

### 6.5 Local RS256/JWKS Verification Endpoints

- [x] Implement `GET /public/api/v1/.well-known/openid-configuration`.
- [x] Implement optional client-specific discovery at `GET /public/api/v1/clients/{clientId}/.well-known/openid-configuration`.
- [x] Implement `GET /public/api/v1/.well-known/jwks.json`.
- [x] Implement `GET /public/api/v1/oauth2/jwks`.
- [x] Add cache headers to JWKS and discovery responses.
- [x] Include active and still-valid previous signing keys in JWKS during key-rotation grace periods.
- [x] Implement `GET /public/api/v1/oauth2/authorize` with exact redirect URI validation.
- [x] Require PKCE for public clients.
- [x] Require `state` and `nonce` for OIDC browser/hosted flows.
- [x] Implement authorization-code creation with short expiry and one-time use.
- [x] Implement `POST /public/api/v1/oauth2/token`.
- [x] Token exchange must validate authorization code, redirect URI, PKCE verifier, app status, tenant status, role status, user status, billing status, and service status.
- [x] Implement `GET /public/api/v1/oauth2/userinfo`.
- [x] Implement `POST /public/api/v1/oauth2/revoke`.
- [x] Implement `GET /public/api/v1/oauth2/signing-keys/status`.
- [x] Implement `GET /api/developer/applications/{app_id}/verification-guide`.
- [x] Verification guide must return issuer, audience, JWKS URL, algorithms, expected claims, cache settings, and sample middleware metadata.

Implementation notes:

- `backend/routes/oidcRoutes.js` now serves OIDC discovery and JWKS with cache headers.
- `backend/routes/oauthRoutes.js` now serves authorize, token, userinfo, revoke, OAuth JWKS alias, signing-key status, and introspection.
- `backend/services/oauthService.js` validates exact redirect URIs, requires PKCE S256 plus `state` and `nonce`, hashes authorization codes at rest, enforces one-time code use, and issues RS256 access/ID tokens plus opaque refresh tokens.
- `backend/roles/developer/routes/verificationGuideRoutes.js` now returns app-specific local-verification metadata for developer-console use.
- Normal `backend/server.js` startup no longer runs `bootstrapDatabase()`; schema/bootstrap work remains explicit through `npm run db:init`.

### 6.6 Revocation And Hybrid-Mode Behavior

- [x] Implement `GET /public/api/v1/integration/revocations`.
- [x] Implement `POST /public/api/v1/integration/revocations/check`.
- [x] Emit revocation-feed events when sessions are revoked.
- [x] Emit revocation-feed events when users are banned, suspended, disabled, deleted, or locked.
- [x] Emit revocation-feed events when roles are disabled.
- [x] Emit revocation-feed events when applications are disabled, archived, or service-stopped.
- [x] Emit revocation-feed events when tenants are suspended, disabled, or service-stopped.
- [x] Emit revocation-feed events when refresh-token families are compromised or revoked.
- [x] Ensure logout current session revokes the session and refresh-token family immediately.
- [x] Ensure logout all devices revokes all related sessions and refresh-token families immediately.
- [x] Ensure ban/suspend/disable operations revoke active sessions and refresh-token families before returning success.
- [x] Ensure role disable and app disable revoke active sessions and refresh-token families for that scope.
- [x] Document that already-issued local JWT access tokens may remain valid until expiry unless the customer uses introspection or revocation feed checks.
- [x] Keep recommended local access-token TTL between 5 and 15 minutes unless product policy explicitly changes.

Implementation notes:

- `backend/services/revocationService.js` now owns revocation-feed inserts, cursor polling, and single revocation checks by session, subject, token `jti`, app scope, and tenant scope.
- `backend/routes/integrationRoutes.js` exposes `GET /revocations` and `POST /revocations/check` behind `revocations:read`.
- Session, refresh-token, logout, logout-all, OAuth revoke, developer/admin session revoke, tenant-user status, role disable, app disable/archive, billing service stop, and admin tenant status paths now emit durable `RevocationEvents`.
- Revocation helpers update `Sessions.revoked_reason` and `RefreshTokens.revoked_reason` while writing feed events before success responses.
- Local RS256 JWT access tokens remain stateless after issue; customers who need faster enforcement than token expiry should call introspection or consume the revocation feed. The recommended local access-token TTL remains 5-15 minutes.

### 6.7 Auth Flow Wiring

- [x] Add auth-mode selection to tenant-user signup verification success responses.
- [x] Add auth-mode selection to password-login success responses.
- [x] Add auth-mode selection to passwordless-login OTP verification success responses.
- [x] Post-v1 social login: add auth-mode selection to social-login callback/complete success responses when Section 3.9 ships.
- [x] Add auth-mode selection to refresh-token responses.
- [x] Central mode should return session data and opaque refresh token where applicable.
- [x] Local mode should return RS256 access token, RS256 ID token where applicable, opaque refresh token, and session id.
- [x] Hybrid mode should return JWTs plus central validation/revocation metadata.
- [x] Keep hosted UI cookie behavior compatible with central validation.
- [x] Ensure public frontend/mobile clients never receive API Key Secret or confidential client secrets.

Implementation notes:

- `backend/controllers/authController.js` now serializes login, signup verification, OTP verification, and refresh success payloads through one auth-mode aware response shape.
- Central mode returns live session metadata and keeps refresh delivery on the existing HttpOnly cookie for hosted web flows; mobile platform sessions can receive the opaque refresh token in the body.
- Local and hybrid mode responses include RS256 access tokens, optional RS256 ID tokens, session id, expiry data, and issuer/audience/JWKS/introspection/revocation metadata.
- The response serializer never includes API Key Secret, client secret hashes, raw client secrets, private signing keys, or stored secret material.
- Social login is still post-v1; when Section 3.9 lands it should call the same serializer used by password, OTP, signup verification, and refresh flows.

### 6.8 Developer Console And Frontend Updates

- [x] Add integration settings UI for auth mode:
  - central validation
  - local JWT verification
  - hybrid
- [x] Add controls for token TTLs within backend-enforced safe limits.
- [x] Show application issuer, audience, JWKS URL, introspection URL, revocation feed URL, and central validation URL.
- [x] Add copyable backend integration values without exposing private keys or raw stored secrets.
- [x] Show signing-key public metadata such as active `kid` and previous key grace status.
- [x] Add API-key scope management for validation/introspection/revocation-feed use cases.
- [x] Add verification-guide page or panel with generated middleware snippets.
- [x] Update hosted auth pages to preserve `auth_mode`, `state`, `nonce`, `code_challenge`, and redirect parameters.
- [x] Update frontend auth services to handle central, local, and hybrid success response shapes.
- [x] Ensure browser/mobile flows do not require API key secrets.

Implementation notes:

- The application wizard keeps the existing auth-mode and TTL controls, and the final credentials step now loads verification-guide metadata, signing-key public status, copyable endpoint values, scoped API keys, and a generated Node middleware snippet.
- Developer-created scoped API keys can be limited to central validation, token validation, OAuth introspection, revocation feed, app status, and user status scopes.
- Hosted tenant signup, signup verification, and passwordless login pages preserve `auth_mode`, `state`, `nonce`, PKCE challenge fields, client/redirect metadata, and `returnTo` across navigation and API calls.
- `frontend/src/services/authService.js` now normalizes central, local, and hybrid response shapes into consistent `authMode`, `session`, `tokens`, and `integration` fields.

### 6.9 Documentation, SDK, And Verification Updates

- [x] Merge or reconcile `AuthSystem Updated.md` into the canonical `AuthSystem.md` once the endpoint catalog is accepted.
- [x] Keep `checklist.md` synchronized as implementation progresses.
- [x] Add OpenAPI coverage for central validation endpoints.
- [x] Add OpenAPI coverage for OIDC/JWKS/local verification endpoints.
- [x] Add Postman collection examples for central validation.
- [x] Add Postman collection examples for local JWT verification.
- [x] Add backend middleware examples for Node/Express local JWT verification.
- [x] Add backend middleware examples for central session validation.
- [x] Add hybrid-mode examples for sensitive operations.
- [x] Add docs explaining that local JWT verification means signature/claim verification, not just JWT decoding.
- [x] Add docs for safe JWKS caching and `kid` refresh behavior.
- [x] Add docs for ban/logout/service-stop behavior differences across central, local, and hybrid modes.

Implementation notes:

- `AuthSystem.md` now includes canonical OpenAPI notes, Postman examples, local RS256 verification middleware, central validation middleware, hybrid-sensitive-operation guidance, JWKS cache/unknown-`kid` rules, and central/local/hybrid ban/logout/service-stop behavior.
- `AuthSystem Updated.md` remains reconciled into the canonical file and deleted from the working tree.

### 6.10 Testing And Operational Checks

- [x] Add unit tests for RS256 signing and `kid` headers.
- [x] Add unit tests for JWKS public-key output.
- [x] Add unit tests confirming private key material is never exposed by public endpoints.
- [x] Add unit tests for issuer, audience, expiry, token type, tenant/app, and role claim validation.
- [x] Add integration tests for central session validation active/inactive responses.
- [x] Add integration tests for central token validation and OAuth introspection.
- [x] Add integration tests for JWKS-based local verification.
- [x] Add integration tests for authorization-code + PKCE token exchange.
- [x] Add integration tests for refresh-token rotation and reuse detection.
- [x] Add integration tests for revocation feed and single revocation checks.
- [x] Add integration tests for user ban, role disable, app disable, tenant service stop, and overdue invoice behavior across central/local/hybrid modes.
- [x] Add key-rotation tests proving previous keys stay in JWKS until all signed tokens expire plus grace period.
- [x] Add startup/readiness checks for missing active signing key.
- [x] Add audit logs for signing-key creation, activation, retirement, emergency rotation, token revocation, introspection, and validation failures where appropriate.
- [x] Run backend syntax/tests after implementation.
- [x] Regenerate schema snapshot after schema changes.

Implementation notes:

- `backend/tests/tokenService.test.js` covers RS256 signing, `kid`, claim validation, JWKS public-only output, retired-key grace exposure, and missing active signing-key readiness without creating keys.
- `backend/tests/centralValidationAndOauth.test.js` covers central session active/inactive results, user ban, role disable, app disable, overdue invoice behavior, central token validation, OAuth introspection, and authorization-code + PKCE exchange.
- `backend/tests/revocationService.test.js` covers cursor revocation feed mapping, single revocation checks, and revocation reason/status normalization.
- `backend/package.json` now includes `npm test` using Node's built-in test runner. These tests mock the DB pool and do not start the server or run bootstrap.
- Signing-key auto-creation now writes creation/activation audit logs, central validation/introspection paths already write validation audit rows, and revocation paths emit durable revocation events. Retirement/emergency rotation audit events should be written by the future admin rotation endpoints when that management surface ships.
- No schema changes were required in this pass, so schema snapshot regeneration was not needed.

---

## 7. Production API Documentation Checklist

The API docs are launch-blocking. They should be good enough for a developer to integrate without asking the Nexera team for missing request fields, response shapes, or security rules.

### 7.1 Canonical Endpoint Catalog

- [x] Make `Endpoint.md` list every production v1 endpoint under `/public/api/v1/...`.
- [x] Mark endpoints as implemented, pending, internal-only, post-v1, or deprecated.
- [x] Remove any stale references to old route families.
- [x] Separate public tenant-user auth, developer console auth, platform admin auth, integration validation, OAuth/OIDC, JWKS, and hosted UI routes.
- [x] Include HTTP method, route, purpose, auth requirement, request body, success response, error response, and rate-limit notes for each endpoint.
- [x] Include whether each endpoint is browser-facing, customer-backend-facing, developer-console-facing, platform-admin-facing, or internal-worker-only.

### 7.2 OpenAPI And Postman

- [x] Create or update an OpenAPI spec for all production v1 endpoints.
- [x] Include schemas for users, sessions, tokens, API keys, validation responses, revocation events, JWKS, OIDC metadata, errors, and pagination.
- [x] Include cookie-based auth behavior where applicable.
- [x] Include API-key authentication headers for server-to-server endpoints.
- [x] Include bearer-token requirements for local JWT/OIDC endpoints where applicable.
- [x] Add Postman collection examples for public auth.
- [x] Add Postman collection examples for central validation.
- [x] Add Postman collection examples for local JWT/OIDC verification.
- [x] Add Postman collection examples for hybrid-mode revocation checks.

### 7.3 Central Validation Docs

- [x] Document `POST /public/api/v1/integration/sessions/validate`.
- [x] Document `POST /public/api/v1/integration/tokens/validate`.
- [x] Document `POST /public/api/v1/oauth2/introspect`.
- [x] Document `GET /public/api/v1/integration/revocations`.
- [x] Document `POST /public/api/v1/integration/revocations/check`.
- [x] Explain required API key headers and scopes.
- [x] Explain `cache_ttl_seconds`, failure codes, and fail-closed behavior.
- [x] Explain that central validation re-checks session, user, role, app, tenant, billing, and service-stop state.

### 7.4 Local JWT Verification Docs

- [x] Document `GET /public/api/v1/.well-known/openid-configuration`.
- [x] Document `GET /public/api/v1/.well-known/jwks.json`.
- [x] Document `GET /public/api/v1/oauth2/jwks`.
- [x] Explain that local validation means signature and claim verification, not simple JWT decoding.
- [x] Document required claim checks: issuer, audience, expiry, token type, tenant id, app id, role id/code, session id, and `jti`.
- [x] Document JWKS caching and `kid` refresh behavior.
- [x] Document key rotation behavior and previous-key grace periods.
- [x] Document the limits of local JWT verification after logout, ban, role disable, app disable, billing stop, or service stop.
- [x] Recommend short access-token TTLs between 5 and 15 minutes unless product policy changes.

### 7.5 Hybrid Mode And Middleware Examples

- [x] Document hybrid mode as local JWT verification plus central checks for sensitive operations.
- [x] Add Node/Express middleware example for central session validation.
- [x] Add Node/Express middleware example for local RS256 JWT verification.
- [x] Add Node/Express middleware example for hybrid mode.
- [x] Add clear pseudocode for other backend stacks if full SDKs are not ready.
- [x] Include copyable issuer, audience, JWKS URL, introspection URL, central validation URL, and revocation URL examples.
- [x] Include safe error-handling examples that fail closed.

### 7.6 Public Docs UI

- [x] Update the frontend public API docs to match the canonical endpoint catalog.
- [x] Ensure public docs use only `/public/api/v1/...` production route names.
- [x] Add tabs or sections for public auth, central validation, local JWT verification, hybrid mode, and developer console integration.
- [x] Avoid exposing internal-only/admin-only endpoints in public docs unless clearly labeled.
- [x] Ensure examples do not contain real secrets, private keys, production API keys, or raw refresh tokens.

Implementation notes:

- `Endpoint.md` is now the canonical production v1 route catalog and separates public tenant-user auth, Google/Facebook social login callbacks, developer console auth, platform-admin internal routes, server-to-server validation, OAuth/OIDC/JWKS, hosted UI routes, deprecated aliases, and Apple post-v1 social login.
- `openapi.yaml` now defines the production v1 OpenAPI 3.1 surface with shared schemas for users, sessions, tokens, API keys, validation responses, revocation events, JWKS, OIDC metadata, errors, and pagination, plus cookie, API-key, and bearer auth security schemes.
- `postman_collection.json` now includes placeholder-only examples for public auth, central validation, local JWT/OIDC, and hybrid revocation checks.
- `AuthSystem.md` now points to the synchronized production docs artifacts and calls out the production replacements for old route families: `tenant-roles`, `tenant-users`, and `email-config/template`.
- The public docs UI now includes `/api/public-auth`, `/api/central-validation`, `/api/local-jwt`, `/api/hybrid-mode`, and `/api/developer-integration` sections. It keeps platform-admin routes out of the public nav.
- Postman examples now use the same Nexera API backed by `DB_NAME`. Test data retention support lives in `backend/services/sandboxRetentionService.js`, with `db:cleanup:test-data` guarded by `TEST_DATA_RETENTION_CONFIRM=CLEAN_TEST_DATA_OLDER_THAN_7_DAYS`. Rows created through test credentials are marked with `created_via_test_credentials` and `test_data_expires_at`; test-created `TenantUsers` and their user-linked auth data are deleted after seven days, and child rows are capped to the user's expiry date.
- Developer-owned application configuration is now unified in the single database: `Applications`, `TenantRoles`, `ApplicationRedirectUris`, `ApplicationAllowedOrigins`, `ApplicationLogoutRedirectUris`, and `ApplicationDomains` rows work for both test-mode development and live production.
- Developer application Step 4 now manages optional app-owned Google/Facebook/Apple social-login credentials, and Step 5 generates/displays both production `nexera_live_*` and testing `nexera_test_*` API credentials; fake env-seeded sandbox tenants/admins/API keys are no longer required.
- `backend/dbSchema.js` now writes one active-database `schema-snapshot.json` by default.
- The single database schema is updated through `npm --prefix backend run db:init`; normal server startup still does not run database bootstrap automatically.
- API-key middleware now binds browser-origin live credential use to registered application origins/domains. Test credentials resolve from `SandboxApplicationApiKeys` in the same database, can be used from any browser domain, and create test-marked rows that are retained for seven days.

---

## 8. Production Readiness Gate

This is the launch gate. When Sections 2 through 8 are complete, verified, and deployed through staging, the project can be treated as production-ready. Google/Facebook/Apple social login still needs provider-console credentials and provider-mode testing before live use.

### 8.1 Security And Secrets

- [x] Store all production secrets outside the repo.
- [x] Verify `.env.example` documents every required runtime env key without real values.
- [x] Ensure JWT/private signing keys are encrypted or stored through a secure key mechanism.
- [x] Ensure API Key Secrets, refresh tokens, OTPs, password reset tokens, and verification tokens are stored only as hashes or encrypted values as appropriate.
- [x] Ensure private signing key material is never returned by public, developer, admin, docs, logs, or error responses.
- [x] Set secure cookie flags for production: `HttpOnly`, `Secure`, and appropriate `SameSite`.
- [x] Bind browser-origin production API key use to registered application domains/origins and allow test credentials from any browser domain while marking their data for seven-day retention.
- [x] Lock CORS to approved production origins.
- [x] Keep rate limits active for login, signup, OTP, password reset, refresh, validation, and API-key endpoints.
- [x] Verify error messages do not leak account existence, secrets, token contents, or internal stack traces.

Implementation notes:
- `backend/.env.prod` is removed from Git tracking and future `.env.*` files are ignored while keeping `backend/.env.example` tracked.
- Production startup now validates core secret strength and HTTPS-only runtime origins before connecting to the database.
- Production CORS accepts only exact approved HTTPS origins; localhost and HTTP fallbacks remain development-only.
- API-key validation/introspection routes now have a dedicated API-key rate limiter.
- Response/error sanitizers strip hashes, encrypted credentials, private signing material, JWT-like values, and API key IDs from normal responses/log output while preserving intentional one-time API key secret create/rotate responses.

### 8.2 Backend Correctness

- [x] Central validation works for active sessions and fails closed for inactive, expired, revoked, banned, disabled, service-stopped, and overdue states.
- [x] Local RS256 JWT verification works using JWKS and rejects invalid signature, wrong issuer, wrong audience, expired token, wrong token type, wrong subject/role/session context, and retired unknown `kid`.
- [x] Refresh-token rotation works and detects reuse.
- [x] Logout current session revokes current session and refresh-token family.
- [x] Logout all devices revokes every relevant session and refresh-token family.
- [x] User ban/suspend/disable, role disable, app disable, tenant stop, billing stop, and service stop revoke or block sessions according to policy.
- [x] API-key scopes are enforced on validation, introspection, and revocation endpoints.
- [x] Audit logs are emitted for login, logout, validation failures, signing-key changes, key rotation, API-key changes, sensitive admin/developer actions, and destructive account/app actions.

Implementation notes:
- Central validation now has regression coverage for active sessions plus revoked, expired, banned, suspended, disabled, role-disabled, app-disabled, app-service-stopped, tenant-disabled, tenant-suspended, tenant-service-stopped, billing-overdue, tenant/app scope mismatch, and role-context denial.
- Protected cookie/session middleware now also fails closed on tenant status, tenant account status, tenant service status, and tenant billing status, matching central validation policy.
- RS256 access-token verification now has regression coverage for invalid signature, wrong issuer, wrong audience, expired token, wrong token type, and unknown/retired `kid`; central token validation/authorization covers tenant/app/role context mismatches.
- Logout and logout-all have regression coverage for session revocation, refresh-family revocation, cookie clearing, revocation feed events, and `AuditLogs` records.
- Bulk revocation helpers have regression coverage for user, role, app, tenant, and billing-stop paths; API-key scope middleware has explicit allow/deny coverage for validation, introspection, and revocation scopes.
- Validation failures are recorded in `ValidationAuditLogs`; login/logout, signing-key lifecycle, credential/key rotation, developer/admin changes, and destructive account/app actions are recorded in `AuditLogs`.

### 8.3 Tests And Verification

- [x] Add unit tests for RS256 signing, `kid`, JWKS output, and private-key non-exposure.
- [x] Add unit tests for issuer, audience, expiry, token type, tenant/app/role, and session claim validation.
- [x] Add integration tests for public signup, login, OTP, refresh, logout, and password recovery.
- [x] Add integration tests for central session validation, token validation, and OAuth introspection.
- [x] Add integration tests for local JWKS verification.
- [x] Add integration tests for authorization-code + PKCE token exchange if OIDC hosted flow is part of v1.
- [x] Add integration tests for revocation feed and single revocation checks.
- [x] Add integration tests for billing/service-stop behavior across central, local, and hybrid modes.
- [x] Add migration/bootstrap tests for the Section 2 schema changes.
- [x] Run backend syntax checks.
- [x] Run backend automated tests.
- [x] Run frontend production build.
- [ ] Run a clean staging smoke test from signup through app activation, API key validation, tenant-user login, central validation, local verification, refresh, logout, and service-stop behavior.

Implementation notes:
- Backend tests now cover public tenant signup/login, OTP hash/consume, password-reset hash/consume, refresh fail-closed behavior, logout/logout-all, central validation, token validation, OAuth introspection, JWKS/local verification, authorization-code PKCE exchange, revocation feed/checks, bulk service-stop revocation, API-key scope denial, and Section 2 schema integrity checks.
- Refresh-token continuation now blocks tenant-disabled, tenant-suspended, tenant-service-stopped, and billing-overdue states before issuing a new access/refresh token pair.
- Backend syntax check ran across backend JavaScript files with `node --check`.
- Backend automated tests ran with `npm --prefix backend test` and passed 64/64.
- Frontend production build ran with `npm --prefix frontend run build` and completed successfully; Vite reported the existing large-chunk warning for the main JS bundle.
- The staging smoke test remains open because it requires a deployed staging environment and staging credentials, not just the local workspace.

### 8.4 Deployment And Operations

- [ ] Confirm production database backups are enabled and restore-tested.
- [x] Confirm migration/backfill has a rollback plan.
- [x] Confirm server startup fails closed when database bootstrap, signing keys, required env, or critical dependencies are missing.
- [x] Add readiness and health endpoints for production monitoring.
- [x] Add monitoring for API error rate, login failures, OTP failures, refresh failures, validation failures, DB errors, email failures, billing failures, and webhook failures.
- [x] Add alerting for signing-key errors, no active signing key, key-rotation failure, migration failure, high validation failure rate, and service-stop restore failures.
- [x] Add log retention policy.
- [x] Add audit-log retention policy.
- [x] Confirm usage retention and cleanup jobs run with `Asia/Kolkata` billing logic.
- [x] Confirm invoice generation, overdue sweep, usage aggregation, pending signup cleanup, OTP cleanup, token cleanup, and usage cleanup jobs are scheduled.

Implementation notes:
- Production backup/restore remains open because it must be confirmed with the actual database host or a restored copy outside this workspace.
- Startup now validates production security env, DB connectivity, Section 2 schema integrity, and a decryptable active RS256 signing key before listening.
- Liveness stays at `GET /public/api/v1/health`; readiness is available at `GET /api/auth/v1/ready` and `GET /api/auth/v1/health/ready`; operations metrics are available at `GET /api/auth/v1/health/metrics`.
- Operational counters now cover API errors, login failures, OTP failures, refresh failures, validation failures, DB errors, email failures, billing failures, webhook failure buckets, signing-key errors, migration failures, key-rotation failures, and service-stop restore failures.
- Public auth, OAuth/OIDC, and integration endpoints now emit durable `AuthEvents`; app webhooks receive signed deliveries with retry/delivery logs, and `/public/api/v1/realtime/socket` publishes the same events over WebSocket with Redis provisions bypassed by default.
- Cleanup scheduler status is exposed for monitoring, uses `Asia/Kolkata` by default, and schedules invoice/billing maintenance, overdue sweep, usage aggregation, pending signup cleanup, OTP cleanup, token cleanup, and usage retention cleanup on the production database.
- Retention policy knobs are documented in `.env.example`: `LOG_RETENTION_DAYS`, `AUDIT_LOG_RETENTION_YEARS`, `USAGE_RETENTION_YEARS`, and operations alert thresholds.

### 8.5 Frontend And Console

- [x] Developer console exposes auth mode, issuer, audience, JWKS URL, central validation URL, introspection URL, revocation URL, and API-key scopes.
- [x] Developer console never exposes raw stored secrets after one-time reveal.
- [x] Developer console clearly labels app status, setup status, service status, and billing/service-stop state.
- [x] Public docs and dashboard links point to the same canonical v1 route names.
- [x] Login/signup/recovery pages handle backend validation errors cleanly.
- [x] Protected frontend routes re-check session state through the current `/public/api/v1/users/me` flow.

Implementation notes:
- Developer application Step 5 now displays issuer, audience, JWKS, central validation, introspection, OAuth revocation, revocation feed/check URLs, auth mode, token TTLs, signing-key status, and scoped API-key scopes.
- Stored API Key Secrets remain one-time reveal only; existing stored secrets stay masked and can only be replaced by regeneration/rotation.
- Application cards now show separate App status, Setup status, Service status, and Billing state labels instead of compressing everything into one badge.
- Auth login, signup, OTP, forgot-password, reset-password, and tenant hosted auth pages now render backend validation `details[]` cleanly instead of only showing the generic top-level error.
- Protected console routes re-check `/public/api/v1/users/me` on route entry, so disabled/revoked/stopped sessions are not trusted from stale frontend state alone.

### 8.6 API Documentation Sign-Off

- [x] Section 7 is complete.
- [x] Endpoint examples have been manually reviewed against implemented backend routes.
- [ ] OpenAPI/Postman examples have been tested against staging.
- [x] Middleware examples have been tested or at least syntax-checked.
- [x] Docs clearly state that Google/Facebook/Apple social login requires app-owned configured provider credentials.
- [x] Docs clearly state the difference between central validation, local JWT verification, and hybrid mode.

Implementation notes:
- `backend/examples/nexeraMiddlewareExamples.js` now contains syntax-checkable Node/Express examples for central validation, local RS256/JWKS verification, and hybrid sensitive-action checks.
- Public docs, OpenAPI, and Postman now explicitly state that Google/Facebook/Apple social login requires app-owned configured provider credentials.
- Public docs include an explicit central-vs-local-vs-hybrid comparison.
- Docs artifact tests verify canonical v1 route coverage in OpenAPI/Postman and parse the middleware example file.
- Staging execution of the OpenAPI/Postman examples remains open until the production candidate is deployed to a staging URL with staging credentials.

### 8.7 Final Staging Burn-In

- [ ] Deploy the exact production candidate to staging.
- [ ] Run smoke tests for at least one developer account, one application, one role, and one tenant user.
- [ ] Run central validation from a simulated customer backend.
- [ ] Run local JWT verification from a simulated customer backend.
- [ ] Run hybrid sensitive-action validation from a simulated customer backend.
- [ ] Rotate signing key in staging and verify old/new token behavior.
- [ ] Disable a role/app/tenant in staging and verify session/token behavior.
- [ ] Trigger billing/service-stop behavior in staging and verify validation responses.
- [ ] Fix all critical/high issues before production deploy.

Implementation notes:
- This section remains open because it requires deploying the exact production candidate to staging and running the flows against staging credentials/data.
- Local artifacts are ready for the burn-in: public docs, OpenAPI, Postman, middleware examples, readiness endpoints, and automated backend/frontend verification have been updated through Section 8.6.
- The old `DB_ENV=staging` / `DB_TEST_NAME` startup note is obsolete after the move to one `DB_NAME`; repeat the staging burn-in against the single-database configuration.
- Do not mark this section complete until central, local JWT, hybrid sensitive-action, signing-key rotation, disable/revocation, and billing/service-stop behavior have all been exercised on staging.

---

## 9. Recommended Build Order

1. Finish the single database phase in Section 2.
2. Regenerate `backend/schema-snapshot.json` from `backend/dbSchema.js`.
3. Verify bootstrap applies the schema and fails closed on schema errors.
4. Implement auth-mode application settings for central, local JWT, and hybrid modes.
5. Implement signing-key service and RS256 key management.
6. Implement RS256 access-token and ID-token issuance with `kid`.
7. Implement opaque refresh-token family rotation and reuse detection hardening.
8. Implement JWKS and OIDC discovery public endpoints.
9. Implement central session/token validation and OAuth introspection endpoints.
10. Implement local OAuth authorize/token/userinfo/revoke endpoints with PKCE where needed for v1.
11. Implement revocation feed and single revocation-check endpoints.
12. Wire auth modes into signup, login, OTP, and refresh responses.
13. Implement ban/suspend/disable/service-stop revocation behavior across central, local, and hybrid modes.
14. Add developer-console integration settings, verification guide, and API-key scope UI.
15. Complete OpenAPI, Postman, public docs, and middleware examples for both validation modes.
16. Add central/local/hybrid integration tests, key-rotation tests, migration tests, and operational readiness checks.
17. Complete the production readiness gate in Section 8.
18. Ship social login later from Section 3.9 when v1 production auth is stable.
