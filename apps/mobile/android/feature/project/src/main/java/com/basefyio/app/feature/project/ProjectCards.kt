package com.basefyio.app.feature.project

import android.content.ClipData
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.basefyio.app.core.design.BrandCard
import com.basefyio.app.core.design.ColorTokens
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.MonoFont
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.RadiusTokens
import com.basefyio.app.core.design.SectionTitle
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.Project
import com.basefyio.app.core.network.ProjectDetail
import com.basefyio.app.core.network.ProjectSetup
import com.basefyio.app.core.network.SetupStep
import com.basefyio.app.core.network.SetupStepState
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.NoticeText
import com.basefyio.app.core.workspace.NoticeTile
import com.basefyio.app.core.workspace.StateTile
import com.basefyio.app.core.workspace.cardListColors
import com.basefyio.app.core.workspace.color
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.dayText
import com.basefyio.app.core.workspace.noticeDescription
import com.basefyio.app.core.workspace.numberText
import com.basefyio.app.core.workspace.title
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The steps of a setup, as one line of parts and a list. The running step is the gold one. */
@Composable
internal fun SetupCard(setup: ProjectSetup) {
    val tokens = LocalColorTokens.current
    val locale = currentLocale()
    BrandCard {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            SectionTitle(stringResource(StringsR.string.project_setup_title))
            Text(
                text = stringResource(
                    StringsR.string.project_setup_progress,
                    numberText(setup.steps.count { it.state == SetupStepState.DONE }.toLong(), locale),
                    numberText(setup.steps.size.toLong(), locale),
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = tokens.textSecondary,
            )
        }
        setup.error?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(tokens.dangerContainer, RoundedCornerShape(RadiusTokens.sm))
                    .padding(12.dp)
                    .testTag("project.setup.error"),
            )
        }
        Row(
            Modifier
                .fillMaxWidth()
                .height(10.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            setup.steps.forEach {
                Box(
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .background(it.state.barColor(tokens), RoundedCornerShape(4.dp)),
                )
            }
        }
        setup.steps.forEach { step ->
            Row(
                modifier = Modifier
                    .testTag("project.setup.${step.key}")
                    .semantics(mergeDescendants = true) {},
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Icon(painterResource(step.state.icon), null, Modifier.size(22.dp), tint = step.state.iconColor(tokens))
                Column(Modifier.weight(1f)) {
                    Text(step.title(), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                    step.about?.let {
                        Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
                    }
                }
                Text(stringResource(step.state.title), style = MaterialTheme.typography.labelMedium, color = tokens.textSecondary)
            }
        }
    }
}

@Composable
private fun SetupStep.title(): String = when (key) {
    "database" -> stringResource(StringsR.string.project_setup_step_database)
    "authentication" -> stringResource(StringsR.string.project_setup_step_authentication)
    "api" -> stringResource(StringsR.string.project_setup_step_api)
    else -> label ?: key
}

private val SetupStep.about: Int?
    get() = when (key) {
        "database" -> StringsR.string.project_setup_step_about_database
        "authentication" -> StringsR.string.project_setup_step_about_authentication
        "api" -> StringsR.string.project_setup_step_about_api
        else -> null
    }

private val SetupStepState.title: Int
    get() = when (this) {
        SetupStepState.DONE -> StringsR.string.project_setup_step_state_done
        SetupStepState.RUNNING -> StringsR.string.project_setup_step_state_running
        SetupStepState.PENDING -> StringsR.string.project_setup_step_state_pending
        SetupStepState.FAILED -> StringsR.string.project_setup_step_state_failed
    }

@get:DrawableRes
private val SetupStepState.icon: Int
    get() = when (this) {
        SetupStepState.DONE -> DesignR.drawable.ic_check_circle
        SetupStepState.RUNNING -> DesignR.drawable.ic_clock
        SetupStepState.PENDING -> DesignR.drawable.ic_waiting
        SetupStepState.FAILED -> DesignR.drawable.ic_failed
    }

private fun SetupStepState.barColor(tokens: ColorTokens): Color = when (this) {
    SetupStepState.DONE -> tokens.brand
    SetupStepState.RUNNING -> tokens.gold
    SetupStepState.PENDING -> tokens.surfaceHighest
    SetupStepState.FAILED -> tokens.danger
}

private fun SetupStepState.iconColor(tokens: ColorTokens): Color = when (this) {
    SetupStepState.DONE -> tokens.success
    SetupStepState.RUNNING -> tokens.brand
    SetupStepState.PENDING -> tokens.outline
    SetupStepState.FAILED -> tokens.danger
}

/** The newest notifications of the project. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun ProjectNotices(notices: List<Notice>, now: Instant) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(StringsR.string.project_notices), Modifier.padding(horizontal = 4.dp))
        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            notices.forEachIndexed { index, notice ->
                val description = noticeDescription(notice, now)
                SegmentedListItem(
                    shapes = ListItemDefaults.segmentedShapes(index, notices.size),
                    colors = cardListColors(),
                    verticalAlignment = Alignment.Top,
                    leadingContent = { NoticeTile(notice.severity) },
                    modifier = Modifier.clearAndSetSemantics { contentDescription = description },
                ) { NoticeText(notice, now) }
            }
        }
    }
}

/** The preview branches of the project. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun Branches(branches: List<Project>, onOpen: (String) -> Unit) {
    val tokens = LocalColorTokens.current
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(StringsR.string.project_facts_branches), Modifier.padding(horizontal = 4.dp))
        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            branches.forEachIndexed { index, branch ->
                SegmentedListItem(
                    onClick = { onOpen(branch.id) },
                    shapes = ListItemDefaults.segmentedShapes(index, branches.size),
                    colors = cardListColors(),
                    verticalAlignment = Alignment.CenterVertically,
                    leadingContent = { StateTile(branch.state) },
                    trailingContent = {
                        Text(branch.state.title(), style = MaterialTheme.typography.labelLarge, color = branch.state.color(tokens))
                    },
                ) { Text(branch.branchName ?: branch.name, fontFamily = MonoFont, fontSize = 15.sp) }
            }
        }
    }
}

/** What a developer looks up on the move. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun Facts(detail: ProjectDetail) {
    val project = detail.project
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(StringsR.string.project_facts_title), Modifier.padding(horizontal = 4.dp))
        val tiles = listOfNotNull(
            project.databaseType?.let {
                Triple(StringsR.string.project_facts_database, stringResource(it.title), DesignR.drawable.ic_database)
            },
            detail.region?.let {
                Triple(StringsR.string.project_facts_region, regionText(it), DesignR.drawable.ic_globe)
            },
        )
        if (LocalDensity.current.fontScale > 1.4f) {
            tiles.forEach { (label, value, icon) -> FactTile(stringResource(label), value, icon) }
        } else {
            Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                tiles.forEach { (label, value, icon) ->
                    FactTile(
                        stringResource(label), value, icon,
                        Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                    )
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            CopyRow(stringResource(StringsR.string.project_facts_slug), project.slug, 0, "project.copySlug")
            CopyRow(stringResource(StringsR.string.project_facts_id), project.id, 1, "project.copyId")
        }
        BrandCard {
            Fact(StringsR.string.project_facts_created, project.createdAt)
            Fact(StringsR.string.project_facts_imported, detail.lastImportAt)
            Fact(StringsR.string.project_facts_updated, project.updatedAt)
        }
    }
}

/** `eu-central` has a name; a region this version does not know shows as the server wrote it. */
@Composable
private fun regionText(region: String): String =
    if (region == "eu-central") stringResource(StringsR.string.project_facts_region_eu_central) else region

@Composable
private fun FactTile(label: String, value: String, @DrawableRes icon: Int, modifier: Modifier = Modifier) {
    val tokens = LocalColorTokens.current
    BrandCard(modifier.semantics(mergeDescendants = true) {}) {
        Icon(painterResource(icon), contentDescription = null, tint = tokens.brandText)
        Column {
            Text(label, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
            Text(value, style = MaterialTheme.typography.titleLarge)
        }
    }
}

@Composable
private fun Fact(label: Int, instant: Instant?) {
    if (instant == null) return
    val tokens = LocalColorTokens.current
    FlowRow(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(stringResource(label), style = MaterialTheme.typography.bodyMedium, color = tokens.textSecondary)
        Text(dayText(instant, currentLocale()), style = MaterialTheme.typography.bodyMedium)
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun CopyRow(label: String, value: String, index: Int, tag: String) {
    val tokens = LocalColorTokens.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2_000)
            copied = false
        }
    }
    SegmentedListItem(
        onClick = {
            scope.launch { clipboard.setClipEntry(ClipData.newPlainText(label, value).toClipEntry()) }
            copied = true
        },
        shapes = ListItemDefaults.segmentedShapes(index, 2),
        colors = cardListColors(),
        verticalAlignment = Alignment.CenterVertically,
        overlineContent = { Text(label, color = tokens.textSecondary) },
        trailingContent = {
            Icon(
                painter = painterResource(if (copied) DesignR.drawable.ic_done else DesignR.drawable.ic_copy),
                contentDescription = stringResource(if (copied) StringsR.string.common_copied else StringsR.string.common_copy),
                tint = tokens.brandText,
                modifier = Modifier.size(22.dp),
            )
        },
        modifier = Modifier.testTag(tag),
    ) { Text(value, fontFamily = MonoFont, fontSize = 13.sp) }
}
