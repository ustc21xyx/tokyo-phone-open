import java.net.URI

import org.jetbrains.compose.desktop.application.dsl.TargetFormat

plugins {
    kotlin("jvm") version "2.0.21"
    kotlin("plugin.compose") version "2.0.21"
    id("org.jetbrains.compose") version "1.7.3"
}

kotlin {
    jvmToolchain(17)
    sourceSets.main {
        kotlin.srcDir("../client/src/main/kotlin")
    }
}

val desktopVersion = "1.7.1"
val publicBaseUrl = providers.gradleProperty("tokyoPhone.defaultBaseUrl")
    .orElse(providers.environmentVariable("TOKYO_PUBLIC_BASE_URL")).orElse("")
tasks.processResources {
    from("../android/app/src/main/res/drawable-nodpi")
    inputs.property("tokyoPublicBaseUrl", publicBaseUrl)
    inputs.property("desktopVersion", desktopVersion)
    doLast {
        val address = publicBaseUrl.get().trim().trimEnd('/')
        require(address.isEmpty() || runCatching {
            URI(address).let {
                it.scheme == "https" && it.host != null && it.userInfo == null && it.query == null && it.fragment == null
            }
        }.getOrDefault(false)) { "Configure an HTTPS application endpoint" }
        destinationDir.resolve("tokyo-public-endpoint.txt").writeText(address)
        destinationDir.resolve("tokyo-desktop-version.txt").writeText(desktopVersion)
    }
}

dependencies {
    implementation(compose.desktop.currentOs)
    implementation(compose.material3)
    implementation(compose.materialIconsExtended)
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-swing:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt.coil3:coil-compose:3.0.4")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.0.4")
    implementation("org.json:json:20240303")
    testImplementation(kotlin("test"))
    testImplementation(compose.desktop.uiTestJUnit4)
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}

compose.desktop {
    application {
        mainClass = "org.tokyophone.MainKt"
        nativeDistributions {
            targetFormats(TargetFormat.Dmg)
            packageName = "Tokyo Phone Open"
            packageVersion = desktopVersion
            modules("java.net.http", "java.naming")
            macOS {
                bundleID = "org.tokyophone.open"
            }
        }
    }
}
