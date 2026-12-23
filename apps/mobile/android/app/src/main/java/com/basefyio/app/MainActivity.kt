package com.basefyio.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.lifecycle.ViewModelProvider
import com.basefyio.app.core.design.BasefyioTheme
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.feature.home.HomeViewModel

class MainActivity : ComponentActivity() {
    private val app get() = application as BasefyioApplication
    private val sessionModel: SessionModel get() = app.sessionModel

    @OptIn(ExperimentalComposeUiApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        app.replacements = app.replacements ?: replacements(this, intent)
        val browser = AuthTabBrowser(this, app.signInCallback, sessionModel)
        val homeViewModel = ViewModelProvider(
            this,
            HomeViewModel.factory(sessionModel::platformStatus),
        )[HomeViewModel::class.java]
        // A recreated activity still has the link it was started with.
        if (savedInstanceState == null) receive(intent)
        setContent {
            BasefyioTheme {
                BasefyioApp(
                    sessionModel = sessionModel,
                    workspace = app.workspaceModel,
                    homeViewModel = homeViewModel,
                    browser = browser,
                    modifier = Modifier.semantics { testTagsAsResourceId = true },
                )
            }
        }
    }

    override fun onStart() {
        super.onStart()
        sessionModel.start()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    /** The end of a sign-in in a browser without Auth Tab. */
    private fun receive(intent: Intent) {
        intent.data?.let { sessionModel.onCallback(it.toString()) }
    }
}
