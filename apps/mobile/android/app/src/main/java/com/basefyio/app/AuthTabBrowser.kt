package com.basefyio.app

import androidx.activity.result.ActivityResultCaller
import androidx.browser.auth.AuthTabIntent
import androidx.core.net.toUri
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SignInBrowser
import com.basefyio.app.core.session.SignInCallback

/**
 * Opens the sign-in page in an Auth Tab. A browser that has none shows a Custom Tab instead: that one reports only that
 * it closed, and the callback arrives as a link at [MainActivity].
 *
 * Create it before the activity is started.
 */
class AuthTabBrowser(
    activity: ActivityResultCaller,
    private val callback: SignInCallback,
    private val model: SessionModel,
) : SignInBrowser {
    private val launcher = AuthTabIntent.registerActivityResultLauncher(activity, ::onResult)

    override fun open(page: String) {
        val tab = AuthTabIntent.Builder().build()
        val scheme = callback.customScheme
        if (scheme != null) {
            tab.launch(launcher, page.toUri(), scheme)
        } else {
            tab.launch(launcher, page.toUri(), callback.host, SignInCallback.PATH)
        }
    }

    private fun onResult(result: AuthTabIntent.AuthResult) {
        val address = result.resultUri
        when {
            result.resultCode == AuthTabIntent.RESULT_OK && address != null -> model.onCallback(address.toString())
            result.resultCode == AuthTabIntent.RESULT_CANCELED -> model.onBrowserClosed()
            // For example: the dashboard does not name this app.
            else -> model.onBrowserFailed()
        }
    }
}
