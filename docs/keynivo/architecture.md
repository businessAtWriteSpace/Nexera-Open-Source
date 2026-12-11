# WriteSpace Keynivo architecture

Keynivo Authenticator is the offline-first iOS and Android authenticator from WriteSpace Infotech Private Limited. It lives in the WriteSpace Nexera repository and can be built independently. Each device keeps an encrypted local vault. Signing in to a Keynivo account lets devices synchronize that account's authenticators through Nexera.

## Repository map

| Location | Responsibility |
| --- | --- |
| [`mobile/keynivo-app`](../../mobile/keynivo-app) | Expo and React Native app with TypeScript, organized around the Billzen mobile layout. |
| [`backend/modules/keynivo`](../../backend/modules/keynivo) | Express module for Keynivo accounts and account-owned cloud vaults. |
| [`backend/config/app.js`](../../backend/config/app.js) | Nexera application routing, with the Keynivo namespace ahead of public authentication event capture. |
| [`backend/services/bootstrapService.js`](../../backend/services/bootstrapService.js) | Nexera's MySQL schema and additive bootstrap conventions. Keynivo DDL remains outside this bootstrap. |
| [`vault-format.md`](vault-format.md) | Client cryptography, recovery and file format. |
| [`backend.md`](backend.md) | Keynivo account model and cloud vault API. |
| [`deployment.md`](deployment.md) | Mobile and backend build and deployment configuration. |

Nexera's Express backend and Vite/React developer console use independent npm manifests and lockfiles. MySQL access uses `mysql2` and SQL, with no ORM. The backend starts from `server.js` and the test suite uses Node's built-in test runner. Keynivo uses its own mobile npm manifest and Expo configuration.

The mobile app follows Billzen's Expo SDK 58, React Native, React Navigation, and Plus Jakarta Sans conventions. It uses OTPAuth for TOTP, Expo Camera for local QR scanning, and Expo SQLite and SecureStore for encrypted persistence and key access. Nexera's `#1EA672` accent ties the app to the parent product. [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html) · [Authenticator URI format](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)

## Trust boundaries

- **Local vault.** The app parses QR codes and manual input, generates TOTP codes and encrypts authenticator records on device. The record payload includes service and account labels, secrets, and OTP settings. The app can unlock and generate codes independently of Nexera connectivity.
- **Recovery.** A signed-in device can recover the account's synced authenticators after authentication. Offline vaults can be moved directly between devices with a Keynivo transfer QR.
- **Keynivo identity.** Keynivo issues its own account sessions backed by `KeynivoUsers` in the shared Nexera database. Nexera developer and tenant credentials use their existing login systems. Keynivo sessions govern access to the vault snapshot for their account, including when two devices use the same Google or Apple identity.
- **Cloud storage.** The server encrypts each snapshot at rest using its environment's cloud vault key. It decrypts snapshots to return entries over HTTPS to authenticated devices. The local vault root key stays on the device. Writes specify the expected revision, since the cloud vault can change on another device.
- **MFA verification.** Nexera's TOTP verifier uses its own server-protected verification material. Adding a Nexera code to Keynivo's vault is a local import and has no effect on Nexera MFA enrollment.

## Threat model

The offline design protects persisted records when their decryption material remains private. A compromised unlocked device or previously copied secrets can defeat vault confidentiality. The cloud encryption key protects database snapshots from disclosure on their own. An attacker with access to the server and its key, or control of a Keynivo account, can obtain that account's synced setup keys. A device that retains an authenticated revision can detect a rollback below that revision.

Keep secrets, generated codes, recovery words, enrollment URIs, and decrypted labels out of telemetry and diagnostic reports. Review storage, authentication, platform controls, and build/update signing as part of release hardening. [OWASP MASVS](https://mas.owasp.org/MASVS/)

## Milestones

1. **Offline foundation and test accounts.** A separately buildable mobile app, encrypted local TOTP vault, file recovery, and optional Keynivo email and password accounts in Test.
2. **Connected backup and recovery.** Google, Apple, and email sign-ins can access the same vault when they belong to the same Keynivo account. Version 1.0.1 has a manual backup and restore flow in Manage account.
3. **Multi-device synchronization.** The updated client connects an existing vault when its account signs in or the app opens with a saved session. It checks for changes after vault saves and when the app returns to the foreground. Concurrent incompatible changes surface for review.
4. **Hardening and release.** Confirm native storage and lifecycle behavior, complete accessibility and privacy validation, exercise account and vault deletion, and review release signing and dependency controls. Obtain an independent assessment before making audit claims.

See the [mobile development guide](../../mobile/keynivo-app/README.md) for build commands and device checks.
