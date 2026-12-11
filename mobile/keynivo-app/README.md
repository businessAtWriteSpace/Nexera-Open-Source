# Keynivo Authenticator

Keynivo is an authenticator for iPhone and Android. It keeps an encrypted local vault that generates codes offline. Settings provides optional device authentication, device-to-device QR transfer, and account management. Devices signed in to the same Keynivo account share their authenticators when the configured backend has cloud sync enabled.

## Run locally

Install dependencies from this directory with Node.js 22.

```sh
npm ci
npm run check
```

Run `npm start` and scan the Metro QR code in Expo Go for a JavaScript preview. The app starts offline on a fresh checkout. Use a native build for platform storage and authentication checks.

For account features, copy `.env.example` to `.env` and set `MOBILE_EXPO_PUBLIC_API_BASE_URL` to a trusted HTTPS origin for your Nexera instance that's reachable by the phone. [Keynivo backend setup](../../docs/keynivo/backend.md)

On Android, install the Android SDK and development tooling, enable USB debugging, and connect a phone.

```sh
npm run android -- --device
```

The native run command starts Metro after building and installing the app. To reopen Metro for an installed development client, run `npm run start:dev-client`. With Xcode, use `npm run ios` for the iOS Simulator. For an iPhone build, set `KEYNIVO_APPLE_TEAM_ID`, enable Developer Mode, and run `npm run ios -- --device`. An Apple team also enables the Watch targets. [Compile an Expo app locally](https://docs.expo.dev/guides/local-app-development/)

## Independent builds

The sample app identifier is `org.example.keynivo`. The phone, watch, and Nexera callback configuration must use matching identifiers if you change it. The development and preview profiles in `eas.json` use the Expo project ID and account owner you supply through `.env`. Configure your own credentials through the platform when signing a device build.

## Firebase native configuration

Firebase is optional for independent builds. To use it, place `google-services.json` and `GoogleService-Info.plist` in this directory. Both files must belong to your Firebase project and use a matching Android package or iOS bundle identifier. Rebuild the native app when adding Firebase or replacing its configuration. [Expo Firebase setup](https://docs.expo.dev/guides/using-firebase/)

For EAS cloud builds, provide the same files as project file variables named `GOOGLE_SERVICES_JSON` and `GOOGLE_SERVICE_INFO_PLIST` in the applicable development and preview environments. Expo reads each file path at build time. Keep both native configuration files out of Git. [EAS file variables](https://docs.expo.dev/eas/environment-variables/faq/#can-i-use-file-environment-variables-in-my-expo-services-project)

## Add the Keynivo logo

`assets/icon.png` supplies the iOS launcher icon. `assets/adaptive-icon.png` supplies the Android launcher artwork on a square 1024 × 1024 canvas. Rebuild the native app to update its launcher icon.

## Verify on a phone

Use synthetic entries in an isolated test vault. Use a physical test phone with a device passcode or enrolled biometrics for app-lock checks. A development client needs Metro to load its bundle.

1. Open Keynivo on a fresh install and tap **Get started** to create the local vault. Background and reopen it with app lock disabled, then enable **Require device authentication** in Settings. Check that canceling the device prompt keeps the app locked and that successful authentication reopens it.
2. Add a synthetic TOTP entry. For manual entry, use issuer `Keynivo Test`, account `demo@example.invalid`, and secret `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ`. Manual setup uses SHA-1, six digits, and a 30-second period automatically.
3. Scan a QR that encodes the following URI. Verify that the parsed issuer and account match the manual example and review the duplicate prompt. Scan a standard URL or malformed URI to verify that the app shows an error and stays in the import flow.

   ```text
   otpauth://totp/Keynivo%20Test:demo%40example.invalid?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Keynivo%20Test&algorithm=SHA1&digits=6&period=30
   ```

4. Check that the code and countdown update at the next 30-second boundary. Relaunch a retained installation and verify that the vault opens automatically with app lock off. On a legacy test install, unlock once with the original biometrics and confirm the same entries open after the upgrade.
5. Search for the test entry and tap its row to copy the code. Swipe right on its row to edit its display label. Swipe left on a separate synthetic entry, confirm deletion, and restart the app to verify that the changes persisted.
6. On the old phone, open **Settings → Transfer authenticators**, choose the entries to move, and tap **Show transfer QR**. On the new phone, open **Add authenticator → Scan QR code**, scan the codes shown on the old phone, and confirm the import. Keep transfer QR codes private because they grant access to the selected authenticators.
7. Open the app switcher and verify that it hides Keynivo’s codes. From **Manage account** in a signed-out test vault, cancel and then confirm **Delete local data**. Relaunch and verify that the vault is empty.

Use a development or preview build for the native key and lifecycle checks. [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)

### Verify the Apple Watch companion

Install Keynivo on a paired iPhone and Apple Watch running watchOS 10 or later. Open the Watch app, then sign in on the iPhone and tap **Settings → Manage account → Apple Watch → Enable sync**. The iPhone sends an encrypted copy and confirms sync after the Watch saves it. If setup is still waiting while both apps are open, use **Retry sync**. With Cloud sync enabled, the Watch can refresh directly over Wi-Fi or the paired iPhone’s internet connection. Turning off sync, signing out, or clearing the iPhone vault queues removal of the Watch copy and revocation of its cloud access.

Add the Keynivo complication to the active watch face to allow scheduled background refresh. watchOS determines when refresh runs. Opening Keynivo on the Watch also checks for updates.

Add two synthetic authenticators on the iPhone and compare the codes and countdowns on both devices. Swipe or turn the Digital Crown to page between the two Watch cards. Disconnect the Watch and confirm that the codes still roll over offline. With the iPhone app closed, add and remove entries from a signed-in Android phone and verify that opening Keynivo on the Watch shows the latest cloud vault. [Apple Watch Connectivity](https://developer.apple.com/documentation/watchconnectivity/transferring-data-with-watch-connectivity)

## Verify local startup

Add a synthetic authenticator, close Keynivo, and relaunch in airplane mode. With App Lock off, check that the codes homepage opens and displays the saved entry as soon as the vault unlocks. Repeat with App Lock on and check that access requires device authentication. Verify that screenshots and screen recordings hide the codes on both platforms.

## Verify a Keynivo test account

Point the app at the HTTPS origin for an isolated Test account API, or connect a USB device and run `npm run start:test-accounts` with a compatible local Test API. Sign in under **Settings → Manage account** and save a synthetic authenticator. Open a second installation, sign in to the same test account, and confirm that the entry appears. Add a different entry on the second installation, then reopen the first and confirm that both entries are present. Verify that signing out leaves offline codes available and that signing into a different test account leaves the previous account's vault separate. When test OAuth providers are configured, verify the browser callback, linking, and unlinking. With a disposable account, open **Delete account**, cancel the popup and check that the vault is still available. Open it again, confirm, and verify that the account, cloud backup, and local vault are cleared. [Test account backend setup](../../docs/keynivo/backend.md)

With a disposable email and password account, open **Manage account → Email and password**. Confirm a new email with the current password and the code sent to the new address. Change the password using the current and new passwords. Then test **Forgot password?** from both Manage account and the login screen. After resetting by email, sign in again and verify that the vault is still there. A Google- or Apple-only profile should omit the email and password settings.

On version 1.0.1, use **Settings → Manage account → Set up cloud backup** on the phone holding the existing entries. Open **Manage account** on the other phone using the same Keynivo account and select **Merge and back up** to keep entries from both devices.
