// Galla for Android: a Trusted Web Activity, i.e. the Galla website in full screen with its own icon.
// Chrome shows it without an address bar once the site's /.well-known/assetlinks.json names this app's key.
plugins {
    id("com.android.application")
}

val siteUrl = (findProperty("galla.url") as String).trimEnd('/')
val siteHost = siteUrl.substringAfter("://").substringBefore("/")
val buildNumber = (System.getenv("GALLA_BUILD_NUMBER") ?: "1").toInt()

android {
    namespace = "com.gallabilling.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.gallabilling.app"
        minSdk = 23
        targetSdk = 35
        versionCode = buildNumber
        versionName = "1.0.$buildNumber"
        manifestPlaceholders["siteHost"] = siteHost
        manifestPlaceholders["launchUrl"] = "$siteUrl/"
        resValue("string", "asset_statements",
            """[{\"relation\": [\"delegate_permission/common.handle_all_urls\"], \"target\": {\"namespace\": \"web\", \"site\": \"$siteUrl\"}}]""")
    }

    // A fixed key kept in the repo on purpose: every build installs over the last one, and assetlinks.json names it.
    signingConfigs {
        create("app") {
            storeFile = file("galla.jks")
            storePassword = "galla-billing"
            keyAlias = "galla"
            keyPassword = "galla-billing"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("app")
        }
        debug {
            signingConfig = signingConfigs.getByName("app")
        }
    }

    buildFeatures {
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
}
