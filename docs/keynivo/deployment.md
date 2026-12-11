# Keynivo builds and deployment

The Keynivo mobile app lives in `mobile/keynivo-app`. Its iOS bundle identifier and Android application ID are both `org.example.keynivo`. Use a simulator or a separate test device for development builds with these identifiers. Back up the vault before replacing a test installation. Independent distribution uses your own app and signing identities. Update the phone and companion identifiers, provider registrations, and callback schemes together when rebranding a build.

## Mobile environment and release versions

Copy `mobile/keynivo-app/.env.example` to `.env` to configure connected features or add a signing team. A fresh checkout uses an offline vault. Set `MOBILE_EXPO_PUBLIC_API_BASE_URL` to your Nexera HTTPS origin to enable accounts. For EAS, set `EXPO_PUBLIC_EAS_PROJECT_ID` and `EXPO_PUBLIC_EAS_PROJECT_OWNER` to your Expo project and account. Configure those values in the corresponding EAS environment for cloud builds. [Expo environment variables](https://docs.expo.dev/eas/environment-variables/)

For a native release, update `MOBILE_APP_VERSION` in `.env` and run `npm run sync:release-version` in `mobile/keynivo-app`. The command synchronizes the Expo version, package metadata, and native build numbers.

For store distribution, create your own build and submission profiles with your provider accounts and signing credentials.

## Checks and local build commands

The [Nexera CI workflow](../../.github/workflows/ci.yml) runs `npm ci` and `npm run check`. Use the [mobile development guide](../../mobile/keynivo-app/README.md) to build locally and verify vault behavior on physical phones. With a configured EAS project, the `preview` profile builds a standalone app and `development` builds a client that loads the project from Metro. [Expo internal distribution](https://docs.expo.dev/build/internal-distribution/)

## Test sign-in

To test email and password, point `MOBILE_EXPO_PUBLIC_API_BASE_URL` at a device-reachable HTTPS origin serving the Keynivo account API with its Test configuration. The welcome, unlock, and settings screens open the Keynivo account UI. The app can use a local vault without signing in. Google and Apple still need provider registration and linking flows for the dedicated Keynivo account described in the [backend guide](backend.md).

## Nexera backend

Keynivo’s account API deploys as part of Nexera. Start with the [Nexera setup](../../README.md) and run the [Keynivo migrations](backend.md#test-database-setup) before enabling account or vault features. Use a separate database and synthetic records for development and migration checks.
