package com.basefyio.app.feature.home

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.basefyio.app.core.design.BrandCard
import com.basefyio.app.core.design.IconText
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.MonoFont
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.SectionTitle
import com.basefyio.app.core.network.PlanUsage
import com.basefyio.app.core.network.UsageItem
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.ProjectRow
import com.basefyio.app.core.workspace.StateTile
import com.basefyio.app.core.workspace.UsageLevel
import com.basefyio.app.core.workspace.amount
import com.basefyio.app.core.workspace.cardListColors
import com.basefyio.app.core.workspace.color
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.level
import com.basefyio.app.core.workspace.meters
import com.basefyio.app.core.workspace.percent
import com.basefyio.app.core.workspace.percentText
import com.basefyio.app.core.workspace.share
import com.basefyio.app.core.workspace.title

/** The projects of a team. Tapping one opens it. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun ProjectsList(rows: List<ProjectRow>, deactivated: Int, onOpen: (String) -> Unit) {
    val tokens = LocalColorTokens.current
    // At the largest sizes the state goes below the name.
    val large = LocalDensity.current.fontScale > 1.4f
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(StringsR.string.home_projects_title), Modifier.padding(horizontal = 4.dp))
        Column(verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            rows.forEachIndexed { index, row ->
                val project = row.project
                val state: @Composable () -> Unit = {
                    Text(
                        text = project.state.title(),
                        style = MaterialTheme.typography.labelLarge,
                        color = project.state.color(tokens),
                    )
                }
                SegmentedListItem(
                    onClick = { onOpen(project.id) },
                    shapes = ListItemDefaults.segmentedShapes(index, rows.size),
                    colors = cardListColors(),
                    verticalAlignment = Alignment.CenterVertically,
                    leadingContent = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (row.isBranch) {
                                Icon(
                                    painterResource(DesignR.drawable.ic_branch), null,
                                    Modifier.size(20.dp), tint = tokens.outline,
                                )
                            }
                            StateTile(project.state)
                        }
                    },
                    supportingContent = if (row.isBranch && !large) null else {
                        {
                            Column {
                                if (!row.isBranch) {
                                    Text(project.slug, fontFamily = MonoFont, style = MaterialTheme.typography.bodySmall)
                                }
                                if (large) state()
                            }
                        }
                    },
                    trailingContent = if (large) null else state,
                    modifier = Modifier.testTag("home.project.${project.slug}"),
                ) {
                    if (row.isBranch) {
                        Text(project.branchName ?: project.name, fontFamily = MonoFont, fontSize = 15.sp)
                    } else {
                        Text(project.name, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
        if (deactivated > 0) {
            Text(
                text = pluralStringResource(StringsR.plurals.home_projects_deactivated, deactivated, deactivated),
                style = MaterialTheme.typography.bodySmall,
                color = tokens.textSecondary,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }
}

/** How much of the plan is used. It never offers another plan. */
@Composable
internal fun UsageCard(usage: PlanUsage) {
    val tokens = LocalColorTokens.current
    var showsAll by rememberSaveable { mutableStateOf(false) }
    val meters = usage.meters
    BrandCard(Modifier.animateContentSize()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SectionTitle(stringResource(StringsR.string.home_usage_title), Modifier.weight(1f))
            usage.planName?.let {
                Text(
                    text = stringResource(StringsR.string.home_usage_plan, it),
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier
                        .background(tokens.brandContainer, CircleShape)
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                        .testTag("home.usage.plan"),
                )
            }
        }
        (if (showsAll) meters else meters.take(3)).forEach { MeterRow(it) }
        if (meters.size > 3) {
            TextButton(
                onClick = { showsAll = !showsAll },
                // The text lines up with the meters.
                modifier = Modifier
                    .offset(x = (-12).dp)
                    .testTag("home.usage.toggle"),
            ) {
                Text(
                    stringResource(if (showsAll) StringsR.string.home_usage_show_less else StringsR.string.home_usage_show_all),
                    color = tokens.brandText,
                )
            }
        }
    }
}

@Composable
private fun MeterRow(meter: UsageItem) {
    val tokens = LocalColorTokens.current
    val locale = currentLocale()
    val name = stringResource(meter.metric.title)
    val used = meter.amount(meter.used, locale)
    val limit = meter.limit?.let { meter.amount(it, locale) }
    val level = meter.level.title?.let { stringResource(it) }
    val percent = meter.percent
    val description = if (limit == null || percent == null) {
        stringResource(StringsR.string.home_usage_description_no_limit, name, used)
    } else {
        stringResource(StringsR.string.home_usage_description, name, used, limit, percentText(percent, locale))
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home.usage.${meter.metric.serverName}")
            .clearAndSetSemantics { contentDescription = if (level == null) description else "$description $level." },
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(name, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(end = 12.dp))
            Text(
                text = if (limit == null) {
                    stringResource(StringsR.string.home_usage_no_limit, used)
                } else {
                    stringResource(StringsR.string.home_usage_of_limit, used, limit)
                },
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = tokens.textSecondary,
            )
        }
        meter.share?.let { share ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(10.dp)
                    .background(tokens.surfaceHighest, CircleShape),
            ) {
                // "Close to the limit" is said by the icon and the words; amber beside the gold would blur it.
                Box(
                    Modifier
                        .fillMaxWidth(share.coerceIn(0.0, 1.0).toFloat())
                        .fillMaxHeight()
                        .background(if (meter.level == UsageLevel.REACHED) tokens.danger else tokens.brand, CircleShape),
                )
            }
        }
        if (level != null) {
            val reached = meter.level == UsageLevel.REACHED
            IconText(
                text = level,
                icon = if (reached) DesignR.drawable.ic_failed else DesignR.drawable.ic_warning,
                tint = if (reached) tokens.danger else tokens.warning,
                style = MaterialTheme.typography.labelMedium,
            )
        }
    }
}
