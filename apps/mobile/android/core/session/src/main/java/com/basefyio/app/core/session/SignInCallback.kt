package com.basefyio.app.core.session

import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder

/**
 * The address at which the browser hands the sign-in back to the app, and how it is read; the rules are in
 * `apps/mobile/SPEC.md`, section 8. The same address is in the intent filters of the app's manifests.
 *
 * Release builds accept only the page `/mobile-callback` of the dashboard, a link that no other app can claim. For
 * that the dashboard has to name the app: set `MOBILE_ANDROID_PACKAGE=com.basefyio.app` and
 * `MOBILE_ANDROID_CERT_SHA256`, the fingerprint of the signing certificate, there. Debug builds, which are not signed
 * with that certificate, use the custom scheme.
 */
class SignInCallback(dashboardUrl: String, acceptsCustomScheme: Boolean = BuildConfig.DEBUG) {
    sealed interface Result {
        data class Code(val code: String) : Result

        data object Denied : Result

        data class Failed(val reason: SignInFailure) : Result
    }

    private val dashboard = URI(dashboardUrl)

    val host: String = dashboard.host

    /** Null in release builds. */
    val customScheme: String? = if (BuildConfig.DEBUG && acceptsCustomScheme) "basefyio" else null

    /** Null when the address is not the callback. */
    fun parse(url: String): Result? {
        val uri = try {
            URI(url)
        } catch (_: URISyntaxException) {
            return null
        }
        if (!isCallback(uri)) return null
        val values = uri.rawQuery.orEmpty().split('&').associate { pair ->
            // A plus is a plus here, not a space.
            pair.substringBefore('=') to URLDecoder.decode(pair.substringAfter('=', "").replace("+", "%2B"), "UTF-8")
        }
        val code = values["code"]
        val error = values["error"]
        return when {
            !code.isNullOrEmpty() -> Result.Code(code)
            error == "access_denied" -> Result.Denied
            else -> Result.Failed(SignInFailure.fromCallback(error))
        }
    }

    private fun isCallback(uri: URI): Boolean {
        if (uri.rawUserInfo != null) return false
        if (customScheme != null && uri.scheme == customScheme) {
            return uri.host == "auth" && uri.path == "/callback" && uri.port == -1
        }
        return uri.scheme.equals(dashboard.scheme, ignoreCase = true) &&
            uri.host.equals(dashboard.host, ignoreCase = true) &&
            uri.port == dashboard.port &&
            uri.path == PATH
    }

    companion object {
        const val PATH = "/mobile-callback"
    }
}
