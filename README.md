# Nexera

Nexera is a self-hostable, multi-tenant authentication service. It includes a Node.js API, a React developer console, and MySQL migrations. This repository also includes Keynivo for iOS, Android, and watches, and its optional account and cloud vault service.

## Run Nexera locally

Use Node.js 22, npm, and MySQL 8 with a Unix socket accessible to Nexera. For developer signup and password resets, run a local SMTP sink such as Mailpit with SMTP on port `1025` and its inbox on port `8025`.

1. With a MySQL administrative account, create an empty schema and a user with privileges limited to that schema. Replace `<your-db-password>` with a new password.

   ```sql
   CREATE DATABASE nexera_local CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'nexera_local'@'localhost' IDENTIFIED BY '<your-db-password>';
   GRANT ALL PRIVILEGES ON nexera_local.* TO 'nexera_local'@'localhost';
   ```

2. Copy `backend/.env.example` to `backend/.env` and set `DB_PASSWORD` and the absolute `DB_SOCKET_PATH` reported by `SHOW VARIABLES LIKE 'socket';` on your MySQL server. Generate a separate value for each of `JWT_SECRET`, `SIGNING_KEY_ENCRYPTION_SECRET`, and `EMAIL_CREDENTIALS_KEY` by running `node -p "require('node:crypto').randomBytes(32).toString('hex')"` three times. Keep the values private and preserve the signing key encryption secret and email credentials key when restoring the database.

3. Run the following from the repository root.

   ```sh
   npm ci --prefix backend
   npm ci --prefix frontend
   npm --prefix backend run db:init
   npm --prefix frontend run build
   npm --prefix backend start
   ```

4. Open `http://localhost:5005`. Create a developer account with a synthetic address such as `operator@example.invalid`, enter the confirmation code from the local SMTP inbox, and create an application in the console.

The API and built console share the same origin. To check the API and issuer, run the following commands. The issuer should match your local origin.

```sh
curl -fsS http://localhost:5005/public/api/v1/health
curl -fsS http://localhost:5005/public/api/v1/.well-known/openid-configuration
```

The [API specification](openapi.yaml), [Postman collection](postman_collection.json), and [integration guide](backend/NexeraSetup.md) cover requests from your own application. Use your instance's origin for examples that show the managed Nexera service.

## Deploy an independent instance

Set `NODE_ENV=production`, give the service its own MySQL schema and credentials, and set `APP_URL`, `FRONTEND_URL`, `PUBLIC_APP_URL`, and `JWT_ISSUER` to your public HTTPS origin for a same-origin deployment. Use the same secrets for database initialization and server startup. The example `LISTEN_HOST=127.0.0.1` works with a reverse proxy on the same host. Set `LISTEN_HOST` and `TRUST_PROXY` to match your proxy network when the proxy runs elsewhere.

For a MySQL connection over TCP, clear `DB_SOCKET_PATH` and set `DB_HOST` to the DNS name on the server certificate, `DB_PORT` to the listener port, and `DB_TLS_CA_FILE` to the absolute path of your trusted CA certificate in PEM format. Use the same transport settings when running the Keynivo migrations. The separate test connection also accepts `DB_TEST_SOCKET_PATH` or `DB_TEST_TLS_CA_FILE`.

Configure the SMTP host, port, encryption and a verified sender for your own provider. The backend supports implicit TLS (`SMTP_ENCRYPTION=ssl`) and STARTTLS (`SMTP_ENCRYPTION=starttls`). The example's `none` value is for a local test inbox. Store all credentials in a private environment file or secret manager. Set the absolute `VITE_ENDPOINT_URL` at frontend build time if you want your domain shown in the console's endpoint examples. The console uses its current origin for API requests in a same-origin deployment.

The development runtime runs without billable tenant invoices. For a production deployment with paid billing, set the `BILLING_MINIMUM_MONTHLY_FEE_INR` and `BILLING_MAU_TIER_*` settings to your own published rates and provide your own Razorpay credentials. For a free deployment, leave rates and the base fee at zero. See [billing configuration](backend/services/billingService.js) for the available settings and the invoice calculation.

UPI AutoPay is optional and defaults to off. On an existing instance, run `npm --prefix backend run db:migrate:billing-autopay` with your production database configuration. After verifying support for decoupled UPI pre-debit notices and same-order manual fallback on your Razorpay account, set `NEXERA_BILLING_AUTOPAY_ENABLED=true`. Tenant owners can then opt in under **Profile Settings → AutoPay**.

## Keynivo

The [mobile guide](mobile/keynivo-app/README.md) covers iOS and Android development builds and the offline vault. Use your own signing identities and, for connected features, set `MOBILE_EXPO_PUBLIC_API_BASE_URL` to your device-reachable HTTPS origin. [Wear OS build instructions](mobile/keynivo-wear-os/README.md) cover the watch companion.

To enable accounts and sync on your server, configure the additional Keynivo environment variables and run the guarded migrations in the [backend guide](docs/keynivo/backend.md). Supply distinct `DB_TEST_NAME` and `DB_PROD_NAME` values for the database guards. Set `DB_ENV=production` for the production migration and set `DB_PROD_NAME` to the same schema as `DB_NAME`. For a test migration, set `DB_ENV=test` and point `DB_TEST_NAME` to your own test schema. Substitute your selected production schema for `nexera_prod` below. Check the migration first, then apply it.

```sh
npm --prefix backend run db:migrate:keynivo:prod -- --database nexera_prod --include-vault
npm --prefix backend run db:migrate:keynivo:prod -- --database nexera_prod --include-vault --apply
```

For email accounts, configure an authenticated SMTP relay reachable by the backend. Generate distinct values for the matching `KEYNIVO_*_AUTH_SECRET` and `KEYNIVO_*_CLOUD_BACKUP_KEY`. Preserve the cloud key separately from database backups so you can restore encrypted vaults. [Cloud sync and key handling](docs/keynivo/backend.md#cloud-sync-and-provider-linking)

## Checks

```sh
npm --prefix backend test
npm --prefix frontend run build
npm ci --prefix mobile/keynivo-app
npm --prefix mobile/keynivo-app run check
```

See [Licensing](LICENSING.md) for the code licenses, [SECURITY.md](SECURITY.md) for private security reporting, and the [public release guide](docs/public-release.md) for exporting the source.
