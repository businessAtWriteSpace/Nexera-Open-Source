plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val releaseSigning = listOf(
    "KEYNIVO_WEAR_KEYSTORE",
    "KEYNIVO_WEAR_STORE_PASSWORD",
    "KEYNIVO_WEAR_KEY_ALIAS",
    "KEYNIVO_WEAR_KEY_PASSWORD",
).associateWith { providers.environmentVariable(it).orNull?.takeIf(String::isNotBlank) }

android {
    namespace = "org.example.keynivo.wear"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.example.keynivo"
        minSdk = 30
        targetSdk = 35
        // Wear and phone bundles share a Google Play listing and version codes must be unique.
        versionCode = providers.gradleProperty("wearVersionCode").orElse("100000001").get().toInt()
        versionName = providers.gradleProperty("wearVersionName").orElse("1.0.0").get()
    }

    if (releaseSigning.values.any { it != null }) {
        val missing = releaseSigning.filterValues { it == null }.keys
        require(missing.isEmpty()) { "Missing Wear OS signing environment variables: ${missing.joinToString()}" }
        signingConfigs.create("release") {
            storeFile = file(releaseSigning.getValue("KEYNIVO_WEAR_KEYSTORE")!!)
            storePassword = releaseSigning.getValue("KEYNIVO_WEAR_STORE_PASSWORD")
            keyAlias = releaseSigning.getValue("KEYNIVO_WEAR_KEY_ALIAS")
            keyPassword = releaseSigning.getValue("KEYNIVO_WEAR_KEY_PASSWORD")
        }
    }

    buildTypes.named("release") {
        signingConfig = signingConfigs.findByName("release")
        isMinifyEnabled = true
        isShrinkResources = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
    }

    buildFeatures {
        compose = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation("androidx.activity:activity-compose:1.12.4")
    implementation("androidx.compose.foundation:foundation:1.10.0")
    implementation("androidx.compose.runtime:runtime:1.10.0")
    implementation("androidx.compose.ui:ui:1.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.10.0")
    implementation("androidx.wear.compose:compose-material3:1.6.2")
    implementation("androidx.wear:wear-remote-interactions:1.2.0")
    implementation("androidx.work:work-runtime-ktx:2.11.2")
    implementation("com.google.android.gms:play-services-wearable:20.0.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
}
