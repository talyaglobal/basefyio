import com.android.build.api.dsl.ApplicationBuildType
import java.net.URI

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val productionApi = "https://api.basefyio.com/api/"
val productionDashboard = "https://app.basefyio.com"

fun ApplicationBuildType.server(apiUrl: String, dashboardUrl: String) {
    buildConfigField("String", "API_URL", "\"$apiUrl\"")
    buildConfigField("String", "DASHBOARD_URL", "\"$dashboardUrl\"")
    // For the App Link in the manifest.
    manifestPlaceholders["dashboardHost"] = URI(dashboardUrl).host
}

android {
    namespace = "com.basefyio.app"
    compileSdk {
        version = release(libs.versions.compileSdk.get().toInt()) {
            minorApiLevel = libs.versions.compileSdkMinor.get().toInt()
        }
    }

    defaultConfig {
        applicationId = "com.basefyio.app"
        minSdk = libs.versions.minSdk.get().toInt()
        targetSdk = libs.versions.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        // The servers this build talks to. Release builds always use production; debug builds take another server from
        // -Pbasefyio.apiUrl=http://10.0.2.2:4000/api/ -Pbasefyio.dashboardUrl=http://10.0.2.2:3000
        debug {
            server(
                apiUrl = providers.gradleProperty("basefyio.apiUrl").getOrElse(productionApi),
                dashboardUrl = providers.gradleProperty("basefyio.dashboardUrl").getOrElse(productionDashboard),
            )
        }
        release {
            server(productionApi, productionDashboard)
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    // The data of the demo mode, shared with the iOS app. Only debug builds contain it.
    sourceSets { getByName("debug") { assets.directories.add(rootDir.resolve("../fixtures/demo").path) } }

    lint {
        // `:app:lintDebug` then covers the library modules too.
        checkDependencies = true
    }
}

dependencies {
    implementation(project(":core:design"))
    implementation(project(":core:network"))
    implementation(project(":core:session"))
    implementation(project(":core:strings"))
    implementation(project(":core:workspace"))
    implementation(project(":feature:home"))
    implementation(project(":feature:inbox"))
    implementation(project(":feature:project"))

    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.material3.navigation.suite)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.coroutines.android)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.okhttp.mockwebserver)
    androidTestImplementation(libs.androidx.test.runner)
    // The Compose rule pulls an older Espresso that does not run on new Android releases.
    androidTestImplementation(libs.androidx.test.espresso)
    debugImplementation(libs.compose.ui.test.manifest)
    debugImplementation(libs.serialization.json)
}
