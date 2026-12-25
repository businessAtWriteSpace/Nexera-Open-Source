# Keynivo for Wear OS

This Kotlin and Compose app is the Wear OS companion to Keynivo for Android. Both use `org.example.keynivo` and must have the same Android signing certificate for Wear Data Layer pairing. The Wear OS build has its own launcher artwork and version code.

## Supported watches

Starting with Keynivo 1.0.11, the watch app requires Android 9 (API 28) or newer. This includes Wear OS 2 watches running Android 9, such as the Fossil Gen 5 Carlyle HR. Earlier Wear OS 2 devices running Android 8 are below the minimum. Pairing requires Google Play services and the Android phone app.

## Build and verify

Use JDK 17 and an Android SDK with API 36 installed. From this directory, run

```sh
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:bundleRelease
```

By default, Gradle reads [the mobile release version](../keynivo-app/release-version.json) and adds 100,000,000 to the phone build number for the watch version code. The `wearVersionCode` and `wearVersionName` Gradle properties override those defaults. For a signed release, set `KEYNIVO_WEAR_KEYSTORE`, `KEYNIVO_WEAR_STORE_PASSWORD`, `KEYNIVO_WEAR_KEY_ALIAS`, and `KEYNIVO_WEAR_KEY_PASSWORD` in the build environment.

Run `./gradlew :app:connectedDebugAndroidTest` on an API 28 Wear OS emulator and a newer watch or emulator. The device tests exercise code generation, encrypted phone snapshots and Android Keystore storage with synthetic data. Use a paired Android phone for the following end-to-end checks.

1. Install the native Keynivo Android phone build and Wear OS build with matching signatures on paired devices. The backend must have Keynivo Cloud and migration 007 enabled.
2. Sign in on the phone and sync a vault that contains synthetic authenticators. On the watch, open Keynivo and tap **Open on phone**. Keynivo opens **Manage account** on the phone after unlock. In **Wear OS**, enter the watch’s pairing code and approve the connection.
3. Compare the watch codes with the phone. With both devices offline and Bluetooth connected, add, edit, and delete entries on the phone. The watch should receive the encrypted vault update and continue generating codes. An empty vault should remove the previous codes.
4. Close the phone app, reorder the cloud vault from another device, and reopen Keynivo on the watch while it has internet. A fresh launch starts with the first service in the shared cloud order. When a sync moves the open card, it should stay selected. Delete that service and verify the watch shows its nearest surviving neighbor. An older phone snapshot cannot restore a cloud deletion or undo a confirmed order.
5. Check that zero or one service has no page indicator, two to five services show dots, and six or more show a counter. With TalkBack, the indicator should read “Service 2 of 20” when the second of twenty services is displayed.
6. In the phone’s **Wear OS** settings, tap **Disconnect Wear OS watches** and verify that the watch clears its vault. Try pairing again with a fresh code.
