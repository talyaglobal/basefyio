plugins {
    alias(libs.plugins.android.library)
}

android {
    namespace = "com.basefyio.app.core.session"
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
    // BuildConfig.DEBUG keeps the custom scheme of the sign-in out of release builds.
    buildFeatures { buildConfig = true }

    // Fixtures shared with the iOS tests.
    sourceSets { getByName("test") { resources.directories.add(rootDir.resolve("../fixtures").path) } }
}

dependencies {
    api(project(":core:network"))
    implementation(project(":core:strings"))
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.coroutines.android)

    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.serialization.json)
}
