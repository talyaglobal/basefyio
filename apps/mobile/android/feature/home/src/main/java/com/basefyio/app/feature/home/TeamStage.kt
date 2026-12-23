package com.basefyio.app.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.basefyio.app.core.design.IconText
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.RadiusTokens
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.network.TeamSummary
import com.basefyio.app.core.network.UnreadCounts
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.LoadingRow
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.icon
import com.basefyio.app.core.workspace.numberText
import com.basefyio.app.core.workspace.stageColor
import com.basefyio.app.core.workspace.title

/** The top of Home: how many projects the team has and how they are. */
@Composable
internal fun TeamStage(summary: TeamSummary, onOpenInbox: () -> Unit) {
    val parts = listOf(
        ProjectState.Active to summary.projects.active,
        ProjectState.SettingUp to summary.projects.settingUp,
        ProjectState.Asleep to summary.projects.asleep,
        ProjectState.Failed to summary.projects.failed,
    ).filter { it.second > 0 }
    Column(Modifier.padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        ProjectCount(summary.projects.listed)
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            StateBar(parts)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                parts.forEach { (state, count) -> LegendItem(state, count) }
            }
        }
        UnreadRow(summary.unread, onOpenInbox)
    }
}

/** "7 projects", with the number as the largest thing on the screen. */
@Composable
private fun ProjectCount(count: Int) {
    val text = pluralStringResource(StringsR.plurals.home_projects_count, count, count)
    val number = numberText(count.toLong(), currentLocale())
    val at = text.indexOf(number)
    Text(
        text = buildAnnotatedString {
            append(text)
            if (at >= 0) addStyle(SpanStyle(fontSize = 68.sp), at, at + number.length)
        },
        style = MaterialTheme.typography.headlineMedium.copy(fontSize = 26.sp, lineHeight = 72.sp),
        color = LocalColorTokens.current.onStage,
        modifier = Modifier
            .testTag("home.projects.count")
            .semantics { heading() },
    )
}

/** One line, divided like the projects of the team. */
@Composable
private fun StateBar(parts: List<Pair<ProjectState, Int>>) {
    val tokens = LocalColorTokens.current
    val shape = RoundedCornerShape(5.dp)
    Row(
        Modifier
            .fillMaxWidth()
            .height(18.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        parts.forEach { (state, count) ->
            Box(
                Modifier
                    .weight(count.toFloat())
                    .fillMaxHeight()
                    .background(state.stageColor(tokens), shape)
                    // The track colour of a sleeping project is close to the stage.
                    .then(if (state == ProjectState.Asleep) Modifier.border(1.5.dp, tokens.stageMuted, shape) else Modifier),
            )
        }
    }
}

@Composable
private fun LegendItem(state: ProjectState, count: Int) {
    val tokens = LocalColorTokens.current
    Row(
        modifier = Modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Icon(
            painter = painterResource(state.icon),
            contentDescription = null,
            tint = if (state == ProjectState.Asleep) tokens.stageMuted else state.stageColor(tokens),
            modifier = Modifier.size(18.dp),
        )
        val style = MaterialTheme.typography.bodyMedium
        Text(numberText(count.toLong(), currentLocale()), style = style, fontWeight = FontWeight.Bold, color = tokens.onStage)
        Text(state.title(), style = style, color = tokens.stageMuted)
    }
}

@Composable
private fun UnreadRow(unread: UnreadCounts, onOpen: () -> Unit) {
    val tokens = LocalColorTokens.current
    val style = MaterialTheme.typography.labelLarge
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(RadiusTokens.md))
            .background(tokens.stageChip)
            .clickable(onClickLabel = stringResource(StringsR.string.home_unread_open), onClick = onOpen)
            .heightIn(min = 48.dp)
            .padding(horizontal = 14.dp, vertical = 10.dp)
            .testTag("home.unread"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FlowRow(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (unread.critical > 0) {
                IconText(
                    pluralStringResource(StringsR.plurals.home_unread_critical, unread.critical, unread.critical),
                    DesignR.drawable.ic_failed, tokens.stageDanger, style = style, color = tokens.onStage,
                )
            }
            if (unread.warning > 0) {
                IconText(
                    pluralStringResource(StringsR.plurals.home_unread_warning, unread.warning, unread.warning),
                    DesignR.drawable.ic_warning, tokens.onStage, style = style, color = tokens.onStage,
                )
            }
            if (unread.critical + unread.warning == 0) {
                IconText(
                    stringResource(StringsR.string.home_unread_none),
                    DesignR.drawable.ic_check_circle, tokens.stageMuted, style = style, color = tokens.onStage,
                )
            }
        }
        Icon(painterResource(DesignR.drawable.ic_chevron), null, Modifier.size(22.dp), tint = tokens.stageMuted)
    }
}

internal enum class StageMessageKind { LOADING, EMPTY, FAILED, NO_TEAM }

/** Home without projects, while they load, and when that failed. All of them keep the stage. */
@Composable
internal fun StageMessage(kind: StageMessageKind, onRetry: () -> Unit = {}) {
    val tokens = LocalColorTokens.current
    Column(
        modifier = Modifier
            .heightIn(min = 184.dp)
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.Bottom),
    ) {
        when (kind) {
            StageMessageKind.LOADING -> LoadingRow(
                stringResource(StringsR.string.home_loading), Modifier.testTag("home.loading"), tokens.stageMuted,
            )
            StageMessageKind.EMPTY -> {
                StageTitle(stringResource(StringsR.string.home_empty_title), "home.empty")
                Text(
                    text = stringResource(StringsR.string.home_empty_message, "app.basefyio.com"),
                    style = MaterialTheme.typography.bodyLarge,
                    color = tokens.stageMuted,
                )
            }
            StageMessageKind.NO_TEAM -> StageTitle(stringResource(StringsR.string.account_no_teams), "home.noTeam")
            StageMessageKind.FAILED -> {
                StageTitle(stringResource(StringsR.string.home_load_failed), "home.loadFailed")
                Button(
                    onClick = onRetry,
                    colors = ButtonDefaults.buttonColors(containerColor = tokens.onStage, contentColor = tokens.stage),
                    modifier = Modifier.testTag("home.retry"),
                ) { Text(stringResource(StringsR.string.common_retry)) }
            }
        }
    }
}

@Composable
private fun StageTitle(text: String, tag: String) = Text(
    text = text,
    style = MaterialTheme.typography.headlineLarge,
    color = LocalColorTokens.current.onStage,
    modifier = Modifier
        .testTag(tag)
        .semantics { heading() },
)
