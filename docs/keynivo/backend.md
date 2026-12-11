# Keynivo backend and Nexera integration

## Foundation behavior

The Keynivo namespace is `/public/api/v1/keynivo`, using Nexera's existing `PUBLIC_API_PREFIX`. `KEYNIVO_CAPABILITIES_ENABLED=true` exposes `GET /public/api/v1/keynivo/capabilities` for the offline vault. Account capabilities, sign-in, and cloud sync live under `/public/api/v1/keynivo/account`. The module runs after shared CORS and rate limiting and before the public auth event recorder.

Run the route checks with `node --test backend/tests/keynivoFoundation.test.js backend/tests/keynivoAccounts.test.js` from the repository root. The tests exercise account requests and the physical database guard without opening the shared Nexera connection.

## Local development

Follow the [self-host setup](../../README.md#run-nexera-locally), then apply the Keynivo Test migration to your own Test database. The default local API origin is `http://127.0.0.1:5005`.

The local network listener serves unauthenticated `GET` requests for health. It also accepts encrypted email account requests from Android Expo Go on the same subnet. The development server pins the relay's public key in the Expo development manifest and keeps its private key on the developer machine. The relay forwards signup, email verification, sign-in, profile, email and password changes, password reset, sign-out, and deletion to the verified Test API. The full API and realtime socket are available on loopback. USB Test mode can access cloud backup through the same guarded loopback server. Native builds use an HTTPS Test API origin for account testing.

## Test database setup

The [Keynivo migrations](../../backend/modules/keynivo/migrations) create product-specific tables in the shared Nexera test schema. The runner accepts `DB_NAME` lines labeled `# DB for Test` and `# DB for Prod` in the private `backend/.env`. Either line may be commented out. For a separate test connection, set `DB_TEST_NAME`, `DB_TEST_HOST`, `DB_TEST_PORT`, `DB_TEST_USER`, and `DB_TEST_PASSWORD` in a private `backend/.env.test` file or supply a private file with `--env-file`. Use a database user with grants limited to the test schema. For an isolated local MySQL instance, use `DB_TEST_SOCKET_PATH` and its test user credentials.

Run from the Nexera repository root.

```sh
npm --prefix backend run db:migrate:keynivo:test
npm --prefix backend run db:migrate:keynivo:test -- --apply
```

The first command checks the selected database and schema without writing. Apply mode verifies the selected database, locks the operation, and creates or verifies the Keynivo tables. For an existing empty draft `KeynivoVaults` table, it replaces the old tenant owner foreign key with a `KeynivoUsers` foreign key. It stops for manual review if the draft already holds tenant-owned vault data. Repeating the command validates the current schema.

The command requires an explicit test database name or the Test label, and rejects any match with the production configuration. Run the migration separately from server startup. [Test database guard](../../backend/modules/keynivo/testDatabase.js)

## Keynivo accounts and vault ownership

| Table | Data |
| --- | --- |
| `KeynivoUsers` | Immutable public account ID, login email, display name, email verification time and optional password hash. |
| `KeynivoSocialIdentities` | Google and Apple subjects linked to the corresponding Keynivo account. |
| `KeynivoVerificationTokens` | Expiring, hashed email verification challenges. |
| `KeynivoCredentialChallenges` | Expiring email change and password reset challenges with attempt and delivery limits. |
| `KeynivoSessions` | Hashed account session tokens and their expiry and revocation state. |
| `KeynivoSocialFlows` | Expiring browser sign-in flows with hashed state and app proof. |
| `KeynivoVaults` | Encrypted account snapshot and sync revision. `owner_keynivo_user_id` references `KeynivoUsers` and cascades on account deletion. |

Keynivo has its own sign-in and user ID. Nexera developer, admin, and tenant credentials continue to use their existing account stores. The same email may belong to independent accounts in both systems. The app keeps its local vault encrypted on the device.

The Test email and password flow includes signup, email verification, login, profile retrieval, and sign-out. Enable it with `KEYNIVO_TEST_ACCOUNTS_ENABLED=true`, a dedicated random `KEYNIVO_TEST_AUTH_SECRET` of at least 32 bytes, and configured mail delivery. The account service reads Nexera's `SMTP_*` settings or its existing `EMAIL_USER` and `EMAIL_PASS` credentials. Keynivo independently checks the physical Test database on its connections. Point the Expo app at the HTTPS origin serving this test configuration. The mobile session stays in SecureStore and the local vault opens independently of account sign-in.

### Email and password settings

Apply the existing Keynivo schema migration in each environment before releasing the app with credential management. The added table is created by migration 006. Account capabilities report `credentialManagement` when the email and password service and its schema are available.

| Account API method | Verification |
| --- | --- |
| `POST /email-change/start` and `POST /email-change/confirm` | Active session, current password, and a code sent to the new address. |
| `POST /password/change` | Active session and current password. |
| `POST /password-reset/start` and `POST /password-reset/confirm` | Code sent to the verified login email of a password-based account. Start returns the same response shape for eligible and ineligible addresses. |

An email change keeps the account ID, linked providers, and vault. Email and password changes keep the requesting session and revoke other sessions. Resetting by email revokes all sessions, so users sign in again with their new password. Each code is single-use and expires after 10 minutes.

## Sign in with Google or Apple

Enable production accounts on the Nexera instance you operate. The account runtime accepts one environment per deployment. A local or separately hosted Nexera instance can use Test mode with the same paths.

Set `DB_PROD_NAME` and `DB_TEST_NAME` to distinct physical schemas. Nexera’s active database must match `DB_PROD_NAME`. Run the production schema check with the production environment, then apply it to the same database. The migration creates only the account tables, verifies existing definitions, and can be rerun.

```sh
npm --prefix backend run db:migrate:keynivo:prod -- --database <physical-production-db>
npm --prefix backend run db:migrate:keynivo:prod -- --database <physical-production-db> --apply
```

### Account service configuration

Set `KEYNIVO_PROD_ACCOUNTS_ENABLED=true` and configure a dedicated random `KEYNIVO_PROD_AUTH_SECRET` of at least 32 bytes. Set `KEYNIVO_PROD_SOCIAL_ORIGIN=https://nexera.example.invalid` and add provider credentials in the private server environment.

Email signup also requires working SMTP settings. Use `KEYNIVO_PROD_EMAIL_PASSWORD_ENABLED=false` when enabling only Google and Apple. Optional `KEYNIVO_SMTP_HOST` and `KEYNIVO_SMTP_PORT` select a Keynivo-specific mail relay. When the relay is configured by IP, set `KEYNIVO_SMTP_SERVER_NAME` for TLS certificate verification and `KEYNIVO_SMTP_HELO_NAME` for the SMTP greeting.

| Provider | Private server settings | Callback path to register at the provider |
| --- | --- | --- |
| Google | `KEYNIVO_PROD_GOOGLE_CLIENT_ID`, `KEYNIVO_PROD_GOOGLE_CLIENT_SECRET` | `/public/api/v1/keynivo/account/social/google/callback` |
| Apple | `KEYNIVO_PROD_APPLE_CLIENT_ID` (Services ID), `KEYNIVO_PROD_APPLE_TEAM_ID`, `KEYNIVO_PROD_APPLE_KEY_ID`, `KEYNIVO_PROD_APPLE_PRIVATE_KEY` (PEM with literal `\n` or line breaks) | `/public/api/v1/keynivo/account/social/apple/callback` |

For Test mode, use the corresponding `KEYNIVO_TEST_*` settings and the Test database. Use dedicated provider credentials for each environment. `GET /public/api/v1/keynivo/account/capabilities` reports which methods are available to the app. Google and Apple become available independently as their credentials are configured.

Register each full callback URL at its provider. Keynivo opens provider consent in the system browser. Google uses authorization code with PKCE S256. Apple returns the authorization code as a form POST. Both exchanges verify the signed ID token, configured issuer and audience, expiry, and per-flow nonce. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Sign in with Apple REST API](https://developer.apple.com/documentation/signinwithapplerestapi)

The callback completes a ten-minute flow. The mobile app redeems it once using the private verifier that originated in Keynivo. The browser return link carries no account or vault data. Setting up a new account requires a verified provider email. Returning sign-ins resolve by provider subject. When an email already belongs to a Keynivo account, use that account's current sign-in method.

## Account deletion

In Keynivo 1.0.5 and later, open **Settings → Manage account → Delete account** and confirm the popup. When Nexera advertises `directAccountDeletion: true`, the signed-in app sends `{userId, challenge, confirmed: true}` to `POST /public/api/v1/keynivo/account/delete-account/direct`. Nexera checks the active bearer session for that exact account and deletes the account in the same transaction as recording the receipt. Deploy the endpoint before releasing the mobile build.

The public web page and older versions of the mobile app use `POST /public/api/v1/keynivo/account/delete-account/start` and `POST /public/api/v1/keynivo/account/delete-account/confirm`. The web page supplies the registered address, which can be an Apple relay. Older app versions use their bearer session to select the account. Both confirm with `{challenge, code}` within ten minutes. The account service uses SMTP to deliver the code. [Keynivo account deletion page](https://nexera.example.invalid/keynivo-delete-account.html)

The app saves the challenge before submitting its request. For up to ten minutes after deletion, `POST /public/api/v1/keynivo/account/delete-account/status` checks `{challenge}` against the original bearer and returns whether the deletion committed. The receipt lets the phone finish clearing the local vault after a lost response or a restart.

Deletion removes the Keynivo account and associated server data, including its account backup if present. An account API call can revoke sessions on other devices, but a local vault on an offline device can persist there. Users who signed in with Apple can also remove Keynivo from the apps connected to their Apple Account. [Manage Sign in with Apple](https://support.apple.com/en-us/102571)

Use the published page in Google Play's **Delete account URL** field. Verify direct deletion and public web code delivery with separate disposable accounts. [Google Play account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)


## Cloud sync and provider linking

To add or verify the account-owned vault table in production, run the guarded migration with `--include-vault`.

```sh
npm --prefix backend run db:migrate:keynivo:prod -- --database <physical-production-db> --include-vault
npm --prefix backend run db:migrate:keynivo:prod -- --database <physical-production-db> --include-vault --apply
```

Set `KEYNIVO_PROD_CLOUD_BACKUP_ENABLED=true` with `KEYNIVO_PROD_CLOUD_BACKUP_KEY` in the private production environment. The encryption key is a random 32-byte key encoded as 64 hexadecimal characters, distinct from the account authentication secret and the Test encryption key. Retain the original key for the lifetime of its snapshots and keep it outside Git and database backups.

Use the existing Test migration and `KEYNIVO_TEST_CLOUD_BACKUP_ENABLED` and `KEYNIVO_TEST_CLOUD_BACKUP_KEY` in non-production Test runtimes. Each environment authenticates against its own physical database and uses its own encryption key. The mobile app uses the corresponding HTTPS backend, or the existing USB Test path for local Android development.

`GET /public/api/v1/keynivo/account/capabilities` advertises `cloudBackup: true` when the feature and schema are available. Nexera encrypts snapshots at rest with AES-256-GCM, binding each snapshot to the account, vault identifier, and revision. The backend decrypts snapshots after account authentication so a device can restore its account's vault. A new device with the same Google or Apple provider identity resolves the same Keynivo user ID. Sync can transfer existing local entries after the device holding them connects and uploads a snapshot.

The operations below are relative to `/public/api/v1/keynivo/account` and require the normal mobile version headers and a Keynivo bearer session.

| Operation | Behavior |
| --- | --- |
| `GET /vault` | Return `{revision, entries}`. Revision zero means the account has no backup. |
| `PUT /vault` | Save a snapshot with `{expectedRevision, entries}`. Stale revisions return HTTP `409`. |
| `POST /providers/:provider/start` and `/preview` | The app asks the user to choose merge or replace before starting the Google or Apple browser flow. After authorization, it previews the incoming account’s vault with the proof bound to the active session. |
| `POST /providers/:provider/link` | Check both revisions and the incoming account ID, then merge distinct entries or replace with the incoming backup in the same transaction as linking the sign-in methods. |
| `POST /providers/:provider/unlink` | Revoke the selected sign-in method. Production users can remove their final sign-in method through the verified account deletion flow. |

If the verified provider already owns a separate Keynivo account, linking moves its compatible social sign-in methods to the active account and retires the incoming account. Accounts with an incoming password credential or conflicting provider methods stay separate. Keynivo completes a selected merge after an eligible provider returns. For a selected replacement, the app asks for confirmation once it has found a nonempty backup. If there is no replacement backup, the user can explicitly choose to merge. The cloud operations bypass Nexera's public endpoint event recorder.

## Future password linking

The table below describes intended account settings for linking additional methods.

| Starting method | What the user can add from account settings |
| --- | --- |
| Email and password | Link Google, Apple, or both. Verify the sign-up email before enabling password sign-in. |
| Google | Set a password for a verified login email and link Apple. |
| Apple | Set a password for a verified login email and link Google. |

A social-first user can verify the email they want to use for password sign-in, including a different address from the one returned by the provider. Keep the provider's email as metadata, including an Apple private relay address. Linking a provider must leave the existing login email and its verification state intact. Identify returning social users by the provider's verified stable identifier. If social signup finds an existing account with the same email, direct the user to sign in to that account and link from its settings. An existing user adding a password must choose an email that belongs to their account or is available. An email match alone never joins accounts. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Apple identity tokens](https://developer.apple.com/documentation/signinwithapple/receiving-a-users-identity-token)

Require recent authentication to add a password or link a provider. Bind provider callbacks to a short-lived, single-use transaction for the authenticated Keynivo account and requested provider. Set the first password only after verifying the chosen login email and confirming the account does not already have a password. Apply that check atomically.

Test password-first, Google-first, and Apple-first accounts on the Nexera test database. For each path, add the other two methods and confirm all three logins return the same account identifier and profile. Include Apple private relay, a different provider email, an email collision, a provider already linked elsewhere, and a callback initiated for a different session.

## Native sign-in readiness

- **Provider setup.** Use dedicated Keynivo Google and Apple registrations, the exact Keynivo callback URLs, and the Keynivo account service to resolve verified provider subjects and issue sessions.
- **Public mobile client.** Use the system browser, authorization code with PKCE S256, a cryptographically random state and OIDC nonce, and an exact registered redirect. Keep OAuth client secrets, Google credentials, and Apple private keys on the server. [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)
- **Cloud authorization.** Resolve the owner through the active Keynivo bearer session on every future cloud request. Require fresh Keynivo authentication to delete cloud data.

## Future device-managed cloud encryption

These design notes describe a future device-managed encryption model. Its recovery behavior differs from the account-backed encryption above.

| Operation | Expected behavior |
| --- | --- |
| Connection status | Anonymous capabilities are static. Authenticated status reports the scoped session and whether there is a current cloud bundle. |
| Fetch | Return an opaque versioned bundle and revision. Distinguish an absent vault from an empty encrypted vault or a request/decryption failure. |
| Create | Require explicit opt-in and a new vault ID, then commit ciphertext and its recovery envelope atomically. |
| Update | Require the current revision as a precondition. Bind the ciphertext to the authenticated owner, vault, format, key generation and revision. Reject stale revisions. |
| Retry | Record a bounded idempotency key bound to owner, vault, and request digest. Identical requests return the stored result. Reject reuse with different bytes. |
| Devices | Bind each enrolled installation to a revocable Keynivo session. List minimal device metadata and verify revocation before future access. |
| Delete cloud data | Require explicit confirmation and recent authentication. Fence stale sessions and writes so the deleted vault stays deleted. |

Define storage limits, application-specific rate limits, exact validation, audit fields, revocation state, and deletion tombstones for any new cloud bundle format. Reject malformed or oversized bundles before persistence and keep volatile values and request/response bodies out of event capture.

Cloud authentication authorizes ciphertext fetch. A new device still needs the recovery phrase or a future approved enrollment method. Keep local edits durable and partition connected vault state and pending requests by identity and vault. Recover the last valid local vault when a remote request or bundle fails verification.
