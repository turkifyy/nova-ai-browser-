plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val novaVersionCode = System.getenv("NOVA_VERSION_CODE")?.toIntOrNull() ?: 2
val novaSigningPassword = System.getenv("NOVA_SIGNING_PASSWORD")
val novaSigningStore = rootProject.file("ci-signing/nova-release.p12")
val useNovaPermanentSigning =
    !novaSigningPassword.isNullOrBlank() && novaSigningStore.isFile

android {
    namespace = "com.turkifyy.novawebview"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.turkifyy.novawebview"
        minSdk = 23
        targetSdk = 28
        versionCode = novaVersionCode
        versionName = "1.0.$novaVersionCode"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    signingConfigs {
        if (useNovaPermanentSigning) {
            create("novaPermanent") {
                storeFile = novaSigningStore
                storeType = "PKCS12"
                storePassword = novaSigningPassword
                keyAlias = "nova-release"
                keyPassword = novaSigningPassword
            }
        }
    }

    buildTypes {
        debug {
            isDebuggable = true
            if (useNovaPermanentSigning) {
                signingConfig = signingConfigs.getByName("novaPermanent")
            }
        }
        release {
            isMinifyEnabled = false
            if (useNovaPermanentSigning) {
                signingConfig = signingConfigs.getByName("novaPermanent")
            }
        }
    }
}
