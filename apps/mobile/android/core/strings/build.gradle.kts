plugins {
    alias(libs.plugins.android.library)
}

// Only the generated text resources; see apps/mobile/README.md, "Text".
android {
    namespace = "com.basefyio.app.core.strings"
    compileSdk {
        version = release(libs.versions.compileSdk.get().toInt()) {
            minorApiLevel = libs.versions.compileSdkMinor.get().toInt()
        }
    }
    defaultConfig { minSdk = libs.versions.minSdk.get().toInt() }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
