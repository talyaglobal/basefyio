package com.basefyio.app.core.workspace

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItemColors
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.design.ColorTokens
import com.basefyio.app.core.design.IconText
import com.basefyio.app.core.design.IconTile
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.StaleNotice
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.NoticeSeverity
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.strings.R as StringsR
import java.time.Instant

// The parts that several screens draw the same way.

/** Every state has its own shape, so colour never carries the meaning alone. */
@get:DrawableRes
val ProjectState.icon: Int
    get() = when (this) {
        ProjectState.Active -> DesignR.drawable.ic_check_circle
        ProjectState.Asleep -> DesignR.drawable.ic_moon
        ProjectState.SettingUp -> DesignR.drawable.ic_clock
        ProjectState.Failed -> DesignR.drawable.ic_failed
        ProjectState.Deactivated -> DesignR.drawable.ic_off
        is ProjectState.Unknown -> DesignR.drawable.ic_help
    }

fun ProjectState.color(tokens: ColorTokens): Color = when (this) {
    ProjectState.Active -> tokens.success
    ProjectState.SettingUp -> tokens.brand
    ProjectState.Failed -> tokens.danger
    else -> tokens.textSecondary
}

fun ProjectState.container(tokens: ColorTokens): Color = when (this) {
    ProjectState.Active -> tokens.successContainer
    ProjectState.SettingUp -> tokens.brandContainer
    ProjectState.Failed -> tokens.dangerContainer
    else -> tokens.surfaceHigh
}

/** The part of the bar on the stage. */
fun ProjectState.stageColor(tokens: ColorTokens): Color = when (this) {
    ProjectState.Active -> tokens.onStage
    ProjectState.SettingUp -> tokens.stageAccent
    ProjectState.Failed -> tokens.stageDanger
    else -> tokens.stageChip
}

/** The state of a project as an icon on a tinted tile. */
@Composable
fun StateTile(state: ProjectState) {
    val tokens = LocalColorTokens.current
    IconTile(state.icon, state.color(tokens), state.container(tokens))
}

/** The state of a project as an icon and a word on a pill. */
@Composable
fun StateChip(state: ProjectState, modifier: Modifier = Modifier) {
    val tokens = LocalColorTokens.current
    IconText(
        text = state.title(),
        icon = state.icon,
        tint = state.color(tokens),
        style = MaterialTheme.typography.labelLarge,
        modifier = modifier
            .background(tokens.card, CircleShape)
            .padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

/** Rows of a list on the ground: Material's segmented list in the colours of the cards. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun cardListColors(): ListItemColors {
    val tokens = LocalColorTokens.current
    return ListItemDefaults.segmentedColors(
        containerColor = tokens.card,
        contentColor = tokens.textPrimary,
        supportingContentColor = tokens.textSecondary,
        trailingContentColor = tokens.textSecondary,
    )
}

/** While something loads for the first time. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun LoadingRow(text: String, modifier: Modifier = Modifier, color: Color = LocalColorTokens.current.textSecondary) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        LoadingIndicator(color = color)
        Text(text, style = MaterialTheme.typography.bodyLarge, color = color)
    }
}

@Composable
fun StaleNotice(at: Instant, now: Instant, loading: Boolean, onRetry: () -> Unit) = StaleNotice(
    title = stringResource(StringsR.string.common_refresh_failed),
    age = stringResource(StringsR.string.common_updated, relativeText(at, now)),
    retry = stringResource(StringsR.string.common_retry),
    loading = loading,
    onRetry = onRetry,
)

@get:DrawableRes
private val NoticeSeverity.icon: Int
    get() = when (this) {
        NoticeSeverity.CRITICAL -> DesignR.drawable.ic_failed
        NoticeSeverity.WARNING -> DesignR.drawable.ic_warning
        NoticeSeverity.INFO -> DesignR.drawable.ic_info
    }

private fun NoticeSeverity.color(tokens: ColorTokens) = when (this) {
    NoticeSeverity.CRITICAL -> tokens.danger
    NoticeSeverity.WARNING -> tokens.warning
    NoticeSeverity.INFO -> tokens.textSecondary
}

private fun NoticeSeverity.container(tokens: ColorTokens) = when (this) {
    NoticeSeverity.CRITICAL -> tokens.dangerContainer
    NoticeSeverity.WARNING -> tokens.warningContainer
    NoticeSeverity.INFO -> tokens.surfaceHigh
}

@Composable
fun NoticeTile(severity: NoticeSeverity) {
    val tokens = LocalColorTokens.current
    IconTile(severity.icon, severity.color(tokens), severity.container(tokens))
}

/** The text of a notification. Critical and warning also say so in words. */
@Composable
fun NoticeText(notice: Notice, now: Instant, modifier: Modifier = Modifier) {
    val tokens = LocalColorTokens.current
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (notice.severity != NoticeSeverity.INFO) {
                    Text(
                        text = stringResource(notice.severity.title),
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                        color = notice.severity.color(tokens),
                    )
                }
                notice.createdAt?.let {
                    Text(relativeText(it, now), style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
                }
            }
            Text(
                text = notice.title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = if (notice.isUnread) FontWeight.SemiBold else FontWeight.Normal,
                color = tokens.textPrimary,
            )
            notice.message?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = tokens.textSecondary) }
        }
        Box(
            Modifier
                .padding(top = 5.dp)
                .size(9.dp)
                .background(if (notice.isUnread) tokens.brand else Color.Transparent, CircleShape),
        )
    }
}

/** What a screen reader says for a notification. */
@Composable
fun noticeDescription(notice: Notice, now: Instant): String = listOfNotNull(
    if (notice.isUnread) stringResource(StringsR.string.inbox_unread) else null,
    if (notice.severity == NoticeSeverity.INFO) null else stringResource(notice.severity.title),
    notice.title,
    notice.message,
    notice.createdAt?.let { relativeText(it, now) },
).joinToString(". ")
