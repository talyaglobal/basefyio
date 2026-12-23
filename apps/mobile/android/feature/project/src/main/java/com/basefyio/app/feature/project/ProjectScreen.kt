package com.basefyio.app.feature.project

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.BrandScaffold
import com.basefyio.app.core.design.CardColumn
import com.basefyio.app.core.design.ColorTokens
import com.basefyio.app.core.design.Header
import com.basefyio.app.core.design.IconText
import com.basefyio.app.core.design.LoadFailure
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.RadiusTokens
import com.basefyio.app.core.design.stage
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.Project
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.ActionState
import com.basefyio.app.core.workspace.Content
import com.basefyio.app.core.workspace.LoadState
import com.basefyio.app.core.workspace.LoadingRow
import com.basefyio.app.core.workspace.StaleNotice
import com.basefyio.app.core.workspace.StateChip
import com.basefyio.app.core.workspace.WorkspaceModel
import com.basefyio.app.core.workspace.about
import com.basefyio.app.core.workspace.inboxOf
import kotlinx.coroutines.flow.MutableStateFlow

/** The header takes the state: a lit stage while the project answers requests, a plain surface otherwise. */
private fun ProjectState?.headerColor(tokens: ColorTokens): Color = when (this) {
    ProjectState.Active -> tokens.stage
    ProjectState.SettingUp -> tokens.brandContainer
    ProjectState.Failed -> tokens.dangerContainer
    null -> tokens.ground
    else -> tokens.surfaceHighest
}

/** The rules of this screen are in `apps/mobile/SPEC.md`, section 15. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProjectScreen(id: String, workspace: WorkspaceModel, onBack: () -> Unit, onOpen: (String) -> Unit) {
    val tokens = LocalColorTokens.current
    val loader = remember(id) { workspace.project(id) }
    val state by loader.state.collectAsStateWithLifecycle()
    val known by workspace.known.collectAsStateWithLifecycle()
    val actions by workspace.actions.collectAsStateWithLifecycle()
    val notices by remember { workspace.inbox?.state ?: MutableStateFlow(LoadState<List<Notice>>()) }
        .collectAsStateWithLifecycle()
    LaunchedEffect(loader) { loader.loadIfNeeded() }

    val all = known.values.flatten()
    // The list knows the name and the state before the page has loaded.
    val project = state.value?.project ?: all.firstOrNull { it.id == id }
    val isStage = project?.state == ProjectState.Active
    val color = project?.state.headerColor(tokens)

    BrandScaffold(
        title = {},
        barColor = color,
        onBar = if (isStage) tokens.onStage else tokens.textPrimary,
        navigationIcon = {
            IconButton(onClick = onBack, modifier = Modifier.testTag("project.back")) {
                Icon(
                    painterResource(DesignR.drawable.ic_back),
                    contentDescription = stringResource(StringsR.string.common_back),
                )
            }
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = state.loading && state.value != null,
            onRefresh = { loader.refresh() },
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState()),
            ) {
                if (project != null) {
                    Header(if (isStage) Modifier.stage(tokens) else Modifier.background(color)) {
                        ProjectHeader(
                            project = project,
                            parent = all.firstOrNull { it.id == project.parentId }?.name,
                            action = (actions[id] ?: ActionState.IDLE)
                                .takeIf { workspace.canChangeProjects && state.value?.canManage == true },
                            onSetAwake = { workspace.setAwake(id, it) },
                        )
                    }
                }
                CardColumn {
                    when (val content = state.content) {
                        Content.Loading -> LoadingRow(stringResource(StringsR.string.project_loading))
                        Content.Failed -> LoadFailure(
                            message = stringResource(StringsR.string.project_load_failed),
                            retry = stringResource(StringsR.string.common_retry),
                            tag = "project.loadFailed",
                            onRetry = { loader.refresh() },
                        )
                        is Content.Loaded -> {
                            if (content.couldNotRefresh) {
                                StaleNotice(content.at, workspace.now(), state.loading) { loader.refresh() }
                            }
                            content.value.setup?.takeIf { it.steps.isNotEmpty() }?.let { SetupCard(it) }
                            val own = inboxOf(notices.value.orEmpty().filter { it.projectId == id }).groups.firstOrNull()
                            if (own != null) ProjectNotices(own.notices.take(3), workspace.now())
                            val branches = all.filter { it.parentId == id }
                            if (branches.isNotEmpty()) Branches(branches, onOpen)
                            Facts(content.value)
                        }
                    }
                }
            }
        }
    }
}

/** The name of the project, its state and what can be done about it. [action] is null while the app cannot do it. */
@Composable
private fun ProjectHeader(project: Project, parent: String?, action: ActionState?, onSetAwake: (Boolean) -> Unit) {
    val tokens = LocalColorTokens.current
    val isStage = project.state == ProjectState.Active
    val muted = if (isStage) tokens.stageMuted else tokens.textSecondary
    Column(Modifier.padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column {
            if (project.parentId != null && parent != null) {
                Text(
                    text = stringResource(StringsR.string.project_facts_branch_of, parent),
                    style = MaterialTheme.typography.bodyMedium,
                    color = muted,
                )
            }
            Text(
                text = if (project.parentId == null) project.name else project.branchName ?: project.name,
                style = MaterialTheme.typography.displaySmall,
                color = if (isStage) tokens.onStage else tokens.textPrimary,
                modifier = Modifier
                    .testTag("project.name")
                    .semantics { heading() },
            )
        }
        StateChip(project.state, Modifier.testTag("project.state"))
        project.state.about?.let { Text(stringResource(it), style = MaterialTheme.typography.bodyLarge, color = muted) }
        if (action != null) Action(project, action, onSetAwake)
    }
}

@Composable
private fun Action(project: Project, action: ActionState, onSetAwake: (Boolean) -> Unit) {
    val tokens = LocalColorTokens.current
    val running = action == ActionState.RUNNING
    var asks by rememberSaveable { mutableStateOf(false) }
    if (project.state == ProjectState.Asleep) {
        Button(
            onClick = { onSetAwake(true) },
            enabled = !running,
            contentPadding = ButtonDefaults.ContentPadding,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("project.wake"),
        ) {
            ActionLabel(
                stringResource(if (running) StringsR.string.project_waking else StringsR.string.project_wake),
                DesignR.drawable.ic_sun, running,
            )
        }
    } else if (project.state == ProjectState.Active) {
        Button(
            onClick = { asks = true },
            enabled = !running,
            colors = ButtonDefaults.buttonColors(
                containerColor = tokens.stageChip,
                contentColor = tokens.onStage,
                disabledContainerColor = tokens.stageChip,
                disabledContentColor = tokens.stageMuted,
            ),
            modifier = Modifier.testTag("project.sleep"),
        ) {
            ActionLabel(
                stringResource(if (running) StringsR.string.project_putting_to_sleep else StringsR.string.project_sleep),
                DesignR.drawable.ic_moon, running,
            )
        }
    }
    if (action == ActionState.FAILED) {
        IconText(
            text = stringResource(StringsR.string.project_action_failed),
            icon = DesignR.drawable.ic_failed,
            tint = tokens.danger,
            modifier = Modifier
                .background(tokens.dangerContainer, RoundedCornerShape(RadiusTokens.sm))
                .padding(10.dp)
                .testTag("project.actionFailed"),
        )
    }
    if (asks) {
        AlertDialog(
            onDismissRequest = { asks = false },
            title = {
                Text(
                    stringResource(StringsR.string.project_sleep_confirm, project.name),
                    style = MaterialTheme.typography.headlineSmall,
                )
            },
            text = { Text(stringResource(StringsR.string.project_sleep_confirm_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        asks = false
                        onSetAwake(false)
                    },
                    modifier = Modifier.testTag("project.sleepConfirm"),
                ) { Text(stringResource(StringsR.string.project_sleep)) }
            },
            dismissButton = { TextButton(onClick = { asks = false }) { Text(stringResource(StringsR.string.common_cancel)) } },
        )
    }
}

@Composable
private fun ActionLabel(text: String, icon: Int, running: Boolean) {
    if (running) {
        CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.outline)
    } else {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(20.dp))
    }
    Text(text, Modifier.padding(start = 8.dp))
}
