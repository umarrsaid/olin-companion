plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "id.co.posdigi.olin.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "id.co.posdigi.olin.tv"
        minSdk = 28
        targetSdk = 35
        versionCode = System.getenv("OLIN_VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = System.getenv("OLIN_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.leanback:leanback:1.0.0")
    implementation("androidx.webkit:webkit:1.12.1")
}
