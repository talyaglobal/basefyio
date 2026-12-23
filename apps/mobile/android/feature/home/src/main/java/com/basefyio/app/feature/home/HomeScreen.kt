package com.basefyio.app.feature.home

import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.strings.R as StringsR
import java.util.Locale

@Composable
fun HomeRoute(viewModel: HomeViewModel, modifier: Modifier = Modifier) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    LaunchedEffect(viewModel) { viewModel.loadIfNeeded() }
    HomeScreen(state = state, onRefresh = viewModel::refresh, modifier = modifier)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(state: HomeUiState, onRefresh: () -> Unit, modifier: Modifier = Modifier) {
    Scaffold(
        modifier = modifier,
        topBar = { TopAppBar(title = { Text(stringResource(StringsR.string.common_tabs_home)) }) },
    ) { padding ->
        PullToRefreshBox(
            // The first load has its own indicator inside the card.
            isRefreshing = state.loading && state.status != null,
            onRefresh = onRefresh,
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .wrapContentWidth(Alignment.CenterHorizontally)
                    .widthIn(max = 640.dp)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            ) {
                StatusCard(content = state.content, loading = state.loading, onRetry = onRefresh)
            }
        }
    }
}

/** The rules of this card are in `apps/mobile/SPEC.md`. */
@Composable
private fun StatusCard(content: StatusContent, loading: Boolean, onRetry: () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home.status.card"),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = stringResource(StringsR.string.home_status_title),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() },
            )
            when (content) {
                StatusContent.Loading -> Loading()
                StatusContent.Failed -> {
                    Text(
                        text = stringResource(StringsR.string.home_status_load_failed),
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.testTag("home.status.loadFailed"),
                    )
                    RetryButton(loading, onRetry)
                }
                is StatusContent.Loaded -> {
                    if (content.couldNotRefresh) RefreshNotice(loading, onRetry)
                    StatusDetails(content.status)
                }
            }
        }
    }
}

@Composable
private fun Loading() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CircularProgressIndicator(Modifier.size(24.dp))
        Text(
            text = stringResource(StringsR.string.home_status_loading),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun RetryButton(loading: Boolean, onRetry: () -> Unit) {
    OutlinedButton(onClick = onRetry, enabled = !loading, modifier = Modifier.testTag("home.status.retry")) {
        Text(stringResource(StringsR.string.common_retry))
    }
}

/** Says that the status below is the last one that arrived. */
@Composable
private fun RefreshNotice(loading: Boolean, onRetry: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        IconLine(
            text = stringResource(StringsR.string.home_status_refresh_failed),
            icon = DesignR.drawable.ic_warning,
            tint = LocalColorTokens.current.warning,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier
                .weight(1f)
                .testTag("home.status.refreshFailed"),
        )
        RetryButton(loading, onRetry)
    }
}

@Composable
private fun StatusDetails(status: PlatformStatus) {
    val locale = LocalConfiguration.current.locales[0]
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        StateLine(
            state = status.overall,
            text = stringResource(status.overall.overallTitle),
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.testTag("home.status.overall"),
        )
        status.generatedAt?.let {
            Text(
                text = stringResource(StringsR.string.home_status_updated, timeText(it, locale)),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("home.status.updated"),
            )
        }
    }
    if (status.components.isEmpty()) return
    // Each row repeats this for TalkBack.
    Text(
        text = stringResource(StringsR.string.home_status_availability),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.End,
        modifier = Modifier
            .fillMaxWidth()
            .clearAndSetSemantics {},
    )
    status.components.forEach { component ->
        HorizontalDivider()
        ComponentRow(component, locale)
    }
}

@Composable
private fun ComponentRow(component: StatusComponent, locale: Locale) {
    val state = stringResource(component.state.title)
    val availability = availabilityText(component.availability30d, locale)
    val description = if (component.availability30d == null) {
        stringResource(StringsR.string.home_status_component_description_no_data, component.label, state)
    } else {
        stringResource(StringsR.string.home_status_component_description, component.label, state, availability)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home.status.component.${component.id}")
            .clearAndSetSemantics { contentDescription = description },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(component.label, style = MaterialTheme.typography.titleMedium)
            StateLine(component.state, state, MaterialTheme.typography.bodyLarge)
        }
        Text(availability, style = MaterialTheme.typography.bodyLarge)
    }
}

/** Icon plus text, so the state never depends on colour alone. */
@Composable
private fun StateLine(state: ServiceState, text: String, style: TextStyle, modifier: Modifier = Modifier) {
    val colors = LocalColorTokens.current
    val (icon, color) = when (state) {
        ServiceState.OPERATIONAL -> DesignR.drawable.ic_check_circle to colors.success
        ServiceState.DEGRADED -> DesignR.drawable.ic_warning to colors.warning
        ServiceState.DOWN -> DesignR.drawable.ic_error to colors.danger
        ServiceState.UNKNOWN -> DesignR.drawable.ic_help to colors.textSecondary
    }
    IconLine(text = text, icon = icon, tint = color, style = style, modifier = modifier, color = color)
}

@Composable
private fun IconLine(
    text: String,
    @DrawableRes icon: Int,
    tint: Color,
    style: TextStyle,
    modifier: Modifier = Modifier,
    color: Color = Color.Unspecified,
) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(20.dp),
        )
        Text(text = text, style = style, color = color)
    }
}
