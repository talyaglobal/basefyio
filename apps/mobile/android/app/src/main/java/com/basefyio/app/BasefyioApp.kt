package com.basefyio.app

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Badge
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.BrandScaffold
import com.basefyio.app.core.design.EmptyState
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.session.AccountState
import com.basefyio.app.core.session.Session
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SignInBrowser
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.LoadState
import com.basefyio.app.core.workspace.WorkspaceModel
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.inboxBadge
import com.basefyio.app.core.workspace.numberText
import com.basefyio.app.feature.home.HomeRoute
import com.basefyio.app.feature.home.HomeTeams
import com.basefyio.app.feature.home.HomeViewModel
import com.basefyio.app.feature.inbox.InboxScreen
import com.basefyio.app.feature.project.ProjectScreen
import kotlinx.coroutines.flow.MutableStateFlow

enum class Destination(val tag: String, @param:StringRes val label: Int, @param:DrawableRes val icon: Int) {
    HOME("tab.home", StringsR.string.common_tabs_home, R.drawable.ic_home),
    INBOX("tab.inbox", StringsR.string.common_tabs_inbox, DesignR.drawable.ic_inbox),
    USAGE("tab.usage", StringsR.string.common_tabs_usage, R.drawable.ic_usage),
    ACCOUNT("tab.account", StringsR.string.common_tabs_account, R.drawable.ic_account),
}

/** Shows the screen that belongs to the state of the session. */
@Composable
fun BasefyioApp(
    sessionModel: SessionModel,
    workspace: WorkspaceModel,
    homeViewModel: HomeViewModel,
    browser: SignInBrowser,
    modifier: Modifier = Modifier,
) {
    val phase by sessionModel.phase.collectAsStateWithLifecycle()
    val state by sessionModel.uiState.collectAsStateWithLifecycle()
    LaunchedEffect(phase) { if (phase == Session.Phase.SIGNED_OUT) workspace.clear() }
    when (phase) {
        Session.Phase.STARTING -> Surface(modifier.fillMaxSize()) {}
        Session.Phase.SIGNED_OUT -> SignInScreen(state.signIn, { sessionModel.signIn(browser) }, modifier)
        Session.Phase.SIGNED_IN -> {
            val account = state.account
            MainTabs(
                homeViewModel = homeViewModel,
                workspace = workspace,
                teams = HomeTeams(
                    teams = (account as? AccountState.Loaded)?.account?.teams,
                    selected = state.teamId,
                    loadFailed = account == AccountState.Failed,
                ),
                onRetryAccount = sessionModel::loadAccount,
                onSelectTeam = sessionModel::selectTeam,
                modifier = modifier,
            ) { AccountScreen(state, sessionModel::loadAccount, sessionModel::selectTeam, sessionModel::signOut) }
        }
        Session.Phase.UPDATE_REQUIRED -> UpdateRequiredScreen(modifier)
    }
}

/** Bottom bar on phones, navigation rail on tablets and unfolded foldables. */
@Composable
fun MainTabs(
    homeViewModel: HomeViewModel,
    workspace: WorkspaceModel,
    teams: HomeTeams,
    onRetryAccount: () -> Unit,
    onSelectTeam: (String) -> Unit,
    modifier: Modifier = Modifier,
    account: @Composable () -> Unit,
) {
    val tokens = LocalColorTokens.current
    var destination by rememberSaveable { mutableStateOf(Destination.HOME) }
    // The projects opened on top of a tab; each tab keeps its own.
    var homeProjects by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var inboxProjects by rememberSaveable { mutableStateOf(emptyList<String>()) }
    BackHandler(enabled = destination != Destination.HOME) { destination = Destination.HOME }

    val inbox = workspace.inbox
    val notices by remember(inbox) { inbox?.state ?: MutableStateFlow(LoadState<List<Notice>>()) }
        .collectAsStateWithLifecycle()
    // For the number on the tab.
    LaunchedEffect(inbox) { inbox?.loadIfNeeded() }
    val badge = inboxBadge(notices.value.orEmpty())
    val badgeText = numberText(badge.toLong(), currentLocale())

    // The navigation item builder is not composable, so names are resolved here.
    val names = Destination.entries.associateWith { stringResource(it.label) }
    val unread = pluralStringResource(StringsR.plurals.inbox_unread_count, badge, badge)
    val itemColors = NavigationSuiteDefaults.itemColors(
        navigationBarItemColors = NavigationBarItemDefaults.colors(
            selectedIconColor = tokens.onBrand, selectedTextColor = tokens.brandText, indicatorColor = tokens.brand,
        ),
        navigationRailItemColors = NavigationRailItemDefaults.colors(
            selectedIconColor = tokens.onBrand, selectedTextColor = tokens.brandText, indicatorColor = tokens.brand,
        ),
    )

    NavigationSuiteScaffold(
        modifier = modifier,
        containerColor = tokens.ground,
        contentColor = MaterialTheme.colorScheme.onBackground,
        navigationSuiteColors = NavigationSuiteDefaults.colors(
            navigationBarContainerColor = tokens.card, navigationRailContainerColor = tokens.card,
        ),
        navigationSuiteItems = {
            Destination.entries.forEach { item ->
                val hasBadge = item == Destination.INBOX && badge > 0
                val name = names.getValue(item)
                item(
                    selected = item == destination,
                    onClick = {
                        // Tapping the tab that is open goes back to its first screen.
                        if (item == destination && item == Destination.HOME) homeProjects = emptyList()
                        if (item == destination && item == Destination.INBOX) inboxProjects = emptyList()
                        destination = item
                    },
                    icon = { Icon(painterResource(item.icon), contentDescription = null) },
                    label = { TabText(name) },
                    badge = if (hasBadge) ({ Badge { TabText(badgeText) } }) else null,
                    colors = itemColors,
                    modifier = Modifier.navigationTag(item.tag, if (hasBadge) "$name, $unread" else name),
                )
            }
        },
    ) {
        when (destination) {
            Destination.HOME -> ProjectStack(homeProjects, { homeProjects = it }, workspace) { open ->
                HomeRoute(
                    viewModel = homeViewModel,
                    workspace = workspace,
                    teams = teams,
                    onRetryAccount = onRetryAccount,
                    onSelectTeam = onSelectTeam,
                    onOpenInbox = { destination = Destination.INBOX },
                    onOpenProject = open,
                )
            }
            Destination.INBOX -> if (inbox == null) {
                PlaceholderScreen(destination, StringsR.string.inbox_placeholder)
            } else {
                ProjectStack(inboxProjects, { inboxProjects = it }, workspace) { open -> InboxScreen(inbox, workspace, open) }
            }
            Destination.USAGE -> PlaceholderScreen(destination, StringsR.string.usage_placeholder)
            Destination.ACCOUNT -> account()
        }
    }
}

/** A name or number in the tab bar. Four tabs share the width, so the text stops growing before it touches the next. */
@Composable
private fun TabText(text: String) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(1.3f))) {
        Text(text, maxLines = 1, softWrap = false)
    }
}

/** The first screen of a tab and the projects opened from it. */
@Composable
private fun ProjectStack(
    projects: List<String>,
    onChange: (List<String>) -> Unit,
    workspace: WorkspaceModel,
    root: @Composable (open: (String) -> Unit) -> Unit,
) {
    val states = rememberSaveableStateHolder()
    val open: (String) -> Unit = { onChange(projects + it) }
    val back = { onChange(projects.dropLast(1)) }
    BackHandler(enabled = projects.isNotEmpty(), onBack = back)
    AnimatedContent(
        targetState = projects,
        contentKey = { it.size to it.lastOrNull() },
        transitionSpec = {
            val direction = if (targetState.size >= initialState.size) 1 else -1
            (slideInHorizontally { it / 6 * direction } + fadeIn()) togetherWith
                (slideOutHorizontally { -it / 6 * direction } + fadeOut())
        },
        label = "projects",
    ) { shown ->
        states.SaveableStateProvider("${shown.size} ${shown.lastOrNull()}") {
            val id = shown.lastOrNull()
            if (id == null) root(open) else ProjectScreen(id, workspace, back, open)
        }
    }
}

private fun Modifier.navigationTag(tag: String, description: String): Modifier =
    testTag(tag).semantics { contentDescription = description }

/** A tab that is not built yet and only says so. */
@Composable
private fun PlaceholderScreen(destination: Destination, @StringRes message: Int) {
    BrandScaffold(title = {
        Text(stringResource(destination.label), style = MaterialTheme.typography.headlineMedium)
    }) { padding ->
        EmptyState(
            icon = painterResource(destination.icon),
            title = stringResource(message),
            modifier = Modifier.padding(padding),
        )
    }
}
