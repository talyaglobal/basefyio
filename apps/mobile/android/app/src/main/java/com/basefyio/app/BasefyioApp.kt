package com.basefyio.app

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.EmptyState
import com.basefyio.app.core.session.Session
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SignInBrowser
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.feature.home.HomeRoute
import com.basefyio.app.feature.home.HomeViewModel

enum class Destination(val tag: String, @StringRes val label: Int, @DrawableRes val icon: Int) {
    HOME("tab.home", StringsR.string.common_tabs_home, R.drawable.ic_home),
    INBOX("tab.inbox", StringsR.string.common_tabs_inbox, R.drawable.ic_inbox),
    USAGE("tab.usage", StringsR.string.common_tabs_usage, R.drawable.ic_usage),
    ACCOUNT("tab.account", StringsR.string.common_tabs_account, R.drawable.ic_account),
}

/** Shows the screen that belongs to the state of the session. */
@Composable
fun BasefyioApp(
    sessionModel: SessionModel,
    homeViewModel: HomeViewModel,
    browser: SignInBrowser,
    modifier: Modifier = Modifier,
) {
    val phase by sessionModel.phase.collectAsStateWithLifecycle()
    val state by sessionModel.uiState.collectAsStateWithLifecycle()
    when (phase) {
        Session.Phase.STARTING -> Surface(modifier.fillMaxSize()) {}
        Session.Phase.SIGNED_OUT -> SignInScreen(state.signIn, { sessionModel.signIn(browser) }, modifier)
        Session.Phase.SIGNED_IN -> MainTabs(homeViewModel, modifier) {
            AccountScreen(state, sessionModel::loadAccount, sessionModel::selectTeam, sessionModel::signOut)
        }
        Session.Phase.UPDATE_REQUIRED -> UpdateRequiredScreen(modifier)
    }
}

/** Bottom bar on phones, navigation rail on tablets and unfolded foldables. */
@Composable
fun MainTabs(homeViewModel: HomeViewModel, modifier: Modifier = Modifier, account: @Composable () -> Unit) {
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
            Destination.INBOX -> PlaceholderScreen(destination, StringsR.string.inbox_placeholder)
            Destination.USAGE -> PlaceholderScreen(destination, StringsR.string.usage_placeholder)
            Destination.ACCOUNT -> account()
        }
    }
}

private fun Modifier.navigationTag(tag: String, description: String): Modifier =
    testTag(tag).semantics { contentDescription = description }

/** A tab that is not built yet and only says so. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PlaceholderScreen(destination: Destination, @StringRes message: Int) {
    Scaffold(
        topBar = { TopAppBar(title = { Text(stringResource(destination.label)) }) },
    ) { padding ->
        EmptyState(
            icon = painterResource(destination.icon),
            title = stringResource(message),
            modifier = Modifier.padding(padding),
        )
    }
}
