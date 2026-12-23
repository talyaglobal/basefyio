package com.basefyio.app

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
import com.basefyio.app.feature.home.HomeViewModel

class MainActivity : ComponentActivity() {
    @OptIn(ExperimentalComposeUiApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val api = (application as BasefyioApplication).api
        val homeViewModel =
            ViewModelProvider(this, HomeViewModel.factory(api::platformStatus))[HomeViewModel::class.java]
        setContent {
            BasefyioTheme {
                BasefyioApp(
                    homeViewModel = homeViewModel,
                    modifier = Modifier.semantics { testTagsAsResourceId = true },
                )
            }
        }
    }
}
