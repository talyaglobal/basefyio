package com.basefyio.app.feature.home

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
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
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.core.design.R as DesignR

@Composable
fun HomeRoute(viewModel: HomeViewModel, modifier: Modifier = Modifier) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    HomeScreen(state = state, onRefresh = viewModel::refresh, modifier = modifier)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(state: HomeUiState, onRefresh: () -> Unit, modifier: Modifier = Modifier) {
    Scaffold(
        modifier = modifier,
        topBar = { TopAppBar(title = { Text(stringResource(R.string.home_title)) }) },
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
                StatusCard(state = state, onRetry = onRefresh)
            }
        }
    }
}

@Composable
private fun StatusCard(state: HomeUiState, onRetry: () -> Unit) {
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
                text = stringResource(R.string.home_status_title),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() },
            )
            if (state.failed) LoadError(onRetry)
            val status = state.status
            when {
                status != null -> StatusDetails(status)
                state.loading -> Loading()
            }
        }
    }
}

@Composable
private fun Loading() {
    val description = stringResource(R.string.home_status_loading)
    CircularProgressIndicator(
        modifier = Modifier.semantics { contentDescription = description },
    )
}

@Composable
private fun LoadError(onRetry: () -> Unit) {
    val description = stringResource(R.string.home_status_retry_description)
    Text(stringResource(R.string.home_status_error), style = MaterialTheme.typography.bodyLarge)
    OutlinedButton(
        onClick = onRetry,
        modifier = Modifier.semantics { contentDescription = description },
    ) {
        Text(stringResource(R.string.home_status_retry))
    }
}

@Composable
private fun StatusDetails(status: PlatformStatus) {
    StateLine(
        state = status.overallState,
        modifier = Modifier.testTag("home.status.overall"),
    )
    status.components.forEach { component ->
        HorizontalDivider()
        ComponentRow(component)
    }
}

@Composable
private fun ComponentRow(component: StatusComponent) {
    val locale = LocalConfiguration.current.locales[0]
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {},
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(component.label.ifBlank { component.probe }, style = MaterialTheme.typography.titleMedium)
        StateLine(state = component.serviceState)
        val percent = component.last30d?.availabilityPct
        Text(
            text = if (percent != null) {
                stringResource(R.string.home_status_availability, formatAvailability(percent, locale))
            } else {
                stringResource(R.string.home_status_availability_unknown)
            },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

private data class StatePresentation(@StringRes val label: Int, @DrawableRes val icon: Int, val color: Color)

@Composable
private fun presentation(state: ServiceState): StatePresentation {
    val colors = LocalColorTokens.current
    return when (state) {
        ServiceState.OPERATIONAL ->
            StatePresentation(R.string.state_operational, DesignR.drawable.ic_check_circle, colors.success)
        ServiceState.DEGRADED ->
            StatePresentation(R.string.state_degraded, DesignR.drawable.ic_warning, colors.warning)
        ServiceState.DOWN ->
            StatePresentation(R.string.state_down, DesignR.drawable.ic_error, colors.danger)
        ServiceState.UNKNOWN ->
            StatePresentation(R.string.state_unknown, DesignR.drawable.ic_help, colors.textSecondary)
    }
}

/** Icon plus text, so the state never depends on colour alone. */
@Composable
private fun StateLine(state: ServiceState, modifier: Modifier = Modifier) {
    val presentation = presentation(state)
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painter = painterResource(presentation.icon),
            contentDescription = null,
            tint = presentation.color,
            modifier = Modifier.size(20.dp),
        )
        Text(
            text = stringResource(presentation.label),
            style = MaterialTheme.typography.bodyLarge,
            color = presentation.color,
        )
    }
}
