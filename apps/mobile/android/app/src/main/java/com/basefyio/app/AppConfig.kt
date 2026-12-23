package com.basefyio.app

/** What is fixed for every build. The servers are in `app/build.gradle.kts`. */
object AppConfig {
    /**
     * The app's page in Google Play. Not known before the app is in Play; without it the "Update required" screen has
     * no button.
     */
    val STORE_URL: String? = null
}
