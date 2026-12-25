import groovy.json.JsonSlurper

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

val mobileRelease by lazy {
    JsonSlurper().parse(rootProject.file("../keynivo-app/release-version.json")) as Map<*, *>
}

android {
    namespace = "org.example.keynivo.wear"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.example.keynivo"
        minSdk = 28 // Wear OS 2 watches based on Android 9, including Fossil Gen 5.
        targetSdk = 35
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Wear and phone bundles share a Google Play listing and version codes must be unique.
        versionCode = providers.gradleProperty("wearVersionCode").orNull?.toInt()
            ?: (100_000_000 + (mobileRelease["build"] as Int))
        versionName = providers.gradleProperty("wearVersionName").orNull ?: mobileRelease["version"] as String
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

    // Run the same vault, sync and code-generation tests with Android's own providers.
    sourceSets.getByName("androidTest").java.srcDir("src/test/java")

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
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("junit:junit:4.13.2")
}
