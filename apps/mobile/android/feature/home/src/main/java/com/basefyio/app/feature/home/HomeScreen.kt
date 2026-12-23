package com.basefyio.app.feature.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.BrandScaffold
import com.basefyio.app.core.design.CardColumn
import com.basefyio.app.core.design.Header
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.stage
import com.basefyio.app.core.network.Team
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.Content
import com.basefyio.app.core.workspace.LoadState
import com.basefyio.app.core.workspace.StaleNotice
import com.basefyio.app.core.workspace.Workspace
import com.basefyio.app.core.workspace.WorkspaceModel
import kotlinx.coroutines.flow.MutableStateFlow

/** The teams of the user as far as Home needs them. [teams] is null until the account is loaded. */
data class HomeTeams(val teams: List<Team>?, val selected: String?, val loadFailed: Boolean)

/** The rules of this screen are in `apps/mobile/SPEC.md`, sections 1 to 5 and 12 to 14. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeRoute(
    viewModel: HomeViewModel,
    workspace: WorkspaceModel,
    teams: HomeTeams,
    onRetryAccount: () -> Unit,
    onSelectTeam: (String) -> Unit,
    onOpenInbox: () -> Unit,
    onOpenProject: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val tokens = LocalColorTokens.current
    val status by viewModel.uiState.collectAsStateWithLifecycle()
    val team = teams.selected?.let(workspace::team)
    val state by remember(team) { team?.state ?: MutableStateFlow(LoadState<Workspace>()) }.collectAsStateWithLifecycle()
    var showsParts by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(viewModel) { viewModel.loadIfNeeded() }
    LaunchedEffect(team) { team?.loadIfNeeded() }

    BrandScaffold(
        title = { TeamMenu(teams, onSelectTeam) },
        barColor = tokens.stage,
        onBar = tokens.onStage,
        modifier = modifier,
    ) { padding ->
        PullToRefreshBox(
            // The first load has its own indicator on the stage and in the card.
            isRefreshing = (status.loading && status.status != null) || (state.loading && state.value != null),
            onRefresh = {
                viewModel.refresh()
                team?.refresh()
            },
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState()),
            ) {
                val content = state.content
                Header(Modifier.stage(tokens)) {
                    when {
                        teams.loadFailed -> StageMessage(StageMessageKind.FAILED, onRetryAccount)
                        teams.teams != null && team == null -> StageMessage(StageMessageKind.NO_TEAM)
                        content is Content.Failed -> StageMessage(StageMessageKind.FAILED) { team?.refresh() }
                        content is Content.Loaded && content.value.rows.isEmpty() -> StageMessage(StageMessageKind.EMPTY)
                        content is Content.Loaded -> TeamStage(content.value.summary, onOpenInbox)
                        else -> StageMessage(StageMessageKind.LOADING)
                    }
                }
                CardColumn {
                    if (content is Content.Loaded) {
                        if (content.couldNotRefresh) {
                            StaleNotice(content.at, workspace.now(), state.loading) { team?.refresh() }
                        }
                        if (content.value.rows.isNotEmpty()) {
                            ProjectsList(content.value.rows, content.value.summary.projects.deactivated, onOpenProject)
                        }
                        content.value.summary.usage?.takeIf { it.items.isNotEmpty() }?.let { UsageCard(it) }
                    }
                    StatusCard(status.content, status.loading, viewModel::refresh) { showsParts = true }
                }
            }
        }
    }
    val loaded = status.status
    if (showsParts && loaded != null) StatusSheet(loaded) { showsParts = false }
}

/** The mark, the name of the team and, with more than one team, the choice of another. */
@Composable
private fun TeamMenu(teams: HomeTeams, onSelect: (String) -> Unit) {
    val tokens = LocalColorTokens.current
    val team = teams.teams?.firstOrNull { it.id == teams.selected }
    val isMenu = teams.teams.orEmpty().size > 1
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            modifier = Modifier
                .then(
                    if (isMenu) {
                        Modifier.clickable(
                            onClickLabel = stringResource(StringsR.string.home_switch_team), role = Role.DropdownList,
                        ) { open = true }
                    } else {
                        Modifier
                    },
                )
                .heightIn(min = 48.dp)
                .testTag("home.team"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(painterResource(DesignR.drawable.ic_mark), null, Modifier.size(26.dp), tint = tokens.onStage)
            if (team != null) {
                Text(
                    text = team.name,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
            if (isMenu) {
                Icon(painterResource(DesignR.drawable.ic_unfold), null, Modifier.size(20.dp), tint = tokens.stageMuted)
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            teams.teams.orEmpty().forEach { item ->
                val isSelected = item.id == teams.selected
                DropdownMenuItem(
                    text = { Text(item.name) },
                    onClick = {
                        open = false
                        onSelect(item.id)
                    },
                    trailingIcon = {
                        if (isSelected) Icon(painterResource(DesignR.drawable.ic_done), null, tint = tokens.brand)
                    },
                    modifier = Modifier
                        .testTag("home.team.${item.id}")
                        .semantics { selected = isSelected },
                )
            }
        }
    }
}
