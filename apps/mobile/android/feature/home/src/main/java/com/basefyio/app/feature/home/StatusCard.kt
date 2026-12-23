package com.basefyio.app.feature.home

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.design.BrandCard
import com.basefyio.app.core.design.IconText
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.SectionTitle
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.LoadingRow
import com.basefyio.app.core.workspace.availabilityStrip
import com.basefyio.app.core.workspace.currentLocale
import java.util.Locale

/**
 * The platform in short: its state, the last thirty days and the weakest part. Tapping it lists every part. The rules
 * of this card are in `apps/mobile/SPEC.md`, sections 1 to 5.
 */
@Composable
internal fun StatusCard(content: StatusContent, loading: Boolean, onRetry: () -> Unit, onShowDetails: () -> Unit) {
    BrandCard(Modifier.testTag("home.status.card")) {
        SectionTitle(stringResource(StringsR.string.home_status_title))
        when (content) {
            StatusContent.Loading -> LoadingRow(stringResource(StringsR.string.home_status_loading))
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
                StatusDetails(content.status, onShowDetails)
            }
        }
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
        IconText(
            text = stringResource(StringsR.string.home_status_refresh_failed),
            icon = DesignR.drawable.ic_warning,
            tint = LocalColorTokens.current.warning,
            modifier = Modifier
                .weight(1f)
                .testTag("home.status.refreshFailed"),
        )
        RetryButton(loading, onRetry)
    }
}

@Composable
private fun StatusDetails(status: PlatformStatus, onShowDetails: () -> Unit) {
    val locale = currentLocale()
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        StateLine(
            state = status.overall,
            text = stringResource(status.overall.overallTitle),
            style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
            modifier = Modifier.testTag("home.status.overall"),
        )
        status.generatedAt?.let {
            Text(
                text = stringResource(StringsR.string.home_status_updated, timeText(it, locale)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("home.status.updated"),
            )
        }
    }
    val strip = availabilityStrip(status.components)
    if (strip.isNotEmpty()) AvailabilityChart(strip)
    if (status.components.isEmpty()) return
    val lowest = status.components.filter { it.availability30d != null }.minByOrNull { it.availability30d!! }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClickLabel = stringResource(StringsR.string.home_status_details), onClick = onShowDetails)
            .heightIn(min = 48.dp)
            .testTag("home.status.details"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = if (lowest == null) {
                stringResource(StringsR.string.home_status_details)
            } else {
                stringResource(
                    StringsR.string.home_status_lowest, lowest.label, availabilityText(lowest.availability30d, locale),
                )
            },
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f),
        )
        Icon(
            painterResource(DesignR.drawable.ic_chevron), contentDescription = null,
            tint = LocalColorTokens.current.outline, modifier = Modifier.size(22.dp),
        )
    }
}

/** Every part of the platform. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StatusSheet(status: PlatformStatus, onClose: () -> Unit) {
    val locale = currentLocale()
    ModalBottomSheet(onDismissRequest = onClose, containerColor = LocalColorTokens.current.card) {
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            SectionTitle(stringResource(StringsR.string.home_status_details))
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
            Text(component.label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
            StateLine(component.state, state, MaterialTheme.typography.bodyMedium)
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
    IconText(text = text, icon = icon, tint = color, style = style, modifier = modifier)
}
