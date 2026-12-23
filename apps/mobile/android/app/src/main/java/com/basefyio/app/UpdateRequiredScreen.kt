package com.basefyio.app

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import com.basefyio.app.core.design.EmptyState
import com.basefyio.app.core.strings.R as StringsR

/** Blocks the app when the server no longer serves this version. */
@Composable
fun UpdateRequiredScreen(modifier: Modifier = Modifier) {
    val links = LocalUriHandler.current
    Scaffold(modifier = modifier) { padding ->
        EmptyState(
            icon = painterResource(R.drawable.ic_update),
            title = stringResource(StringsR.string.update_title),
            description = stringResource(StringsR.string.update_message),
            modifier = Modifier.padding(padding),
            titleModifier = Modifier.testTag("update.title"),
        ) {
            AppConfig.STORE_URL?.let { store ->
                Button(onClick = { links.openUri(store) }, modifier = Modifier.testTag("update.open")) {
                    Text(stringResource(StringsR.string.update_open))
                }
            }
        }
    }
}
