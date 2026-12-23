package com.basefyio.app

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.basefyio.app.core.design.SignedOutState
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.feature.home.HomeRoute
import com.basefyio.app.feature.home.HomeViewModel

enum class Destination(val tag: String, @StringRes val label: Int, @DrawableRes val icon: Int) {
    HOME("tab.home", StringsR.string.common_tabs_home, R.drawable.ic_home),
    INBOX("tab.inbox", StringsR.string.common_tabs_inbox, R.drawable.ic_inbox),
    USAGE("tab.usage", StringsR.string.common_tabs_usage, R.drawable.ic_usage),
    ACCOUNT("tab.account", StringsR.string.common_tabs_account, R.drawable.ic_account),
}

/** Bottom bar on phones, navigation rail on tablets and unfolded foldables. */
@Composable
fun BasefyioApp(homeViewModel: HomeViewModel, modifier: Modifier = Modifier) {
    var destination by rememberSaveable { mutableStateOf(Destination.HOME) }
    BackHandler(enabled = destination != Destination.HOME) { destination = Destination.HOME }

    // The navigation item builder is not composable, so names are resolved here.
    val names = Destination.entries.associateWith { stringResource(it.label) }

    NavigationSuiteScaffold(
        modifier = modifier,
        containerColor = MaterialTheme.colorScheme.background,
        contentColor = MaterialTheme.colorScheme.onBackground,
        navigationSuiteItems = {
            Destination.entries.forEach { item ->
                item(
                    selected = item == destination,
                    onClick = { destination = item },
                    icon = { Icon(painterResource(item.icon), contentDescription = null) },
                    label = { Text(stringResource(item.label)) },
                    modifier = Modifier.navigationTag(item.tag, names.getValue(item)),
                )
            }
        },
    ) {
        when (destination) {
            Destination.HOME -> HomeRoute(homeViewModel)
            Destination.INBOX -> SignedOutScreen(destination, StringsR.string.inbox_signed_out)
            Destination.USAGE -> SignedOutScreen(destination, StringsR.string.usage_signed_out)
            Destination.ACCOUNT -> SignedOutScreen(destination, StringsR.string.account_signed_out) {
                Text(
                    text = stringResource(
                        StringsR.string.account_version,
                        BuildConfig.VERSION_NAME,
                        BuildConfig.VERSION_CODE.toString(),
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("account.version"),
                )
            }
        }
    }
}

private fun Modifier.navigationTag(tag: String, description: String): Modifier =
    testTag(tag).semantics { contentDescription = description }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SignedOutScreen(
    destination: Destination,
    @StringRes message: Int,
    footer: @Composable () -> Unit = {},
) {
    Scaffold(
        topBar = { TopAppBar(title = { Text(stringResource(destination.label)) }) },
    ) { padding ->
        SignedOutState(
            icon = painterResource(destination.icon),
            title = stringResource(message),
            description = stringResource(StringsR.string.common_sign_in_unavailable),
            modifier = Modifier.padding(padding),
            footer = footer,
        )
    }
}
