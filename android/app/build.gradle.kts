import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}


val appDefaultBaseUrl = providers.gradleProperty("tokyoPhone.defaultBaseUrl")
    .orElse(providers.environmentVariable("TOKYO_PUBLIC_BASE_URL")).orElse("").get().trim().trimEnd('/')
require(appDefaultBaseUrl.isEmpty() || runCatching {
    URI(appDefaultBaseUrl).let {
        it.scheme == "https" && it.host != null && it.userInfo == null && it.query == null && it.fragment == null
    }
}.getOrDefault(false)) { "Configure an HTTPS application endpoint" }

android {
    namespace = "org.tokyophone"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.tokyophone.open"
        minSdk = 26
        targetSdk = 35
        versionCode = 109
        versionName = "1.8.46"

        buildConfigField("String", "DEFAULT_BASE_URL", "\"$appDefaultBaseUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    sourceSets["main"].java.srcDir("../../client/src/main/kotlin")

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt.coil3:coil-compose:3.0.4")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.0.4")
}
