package com.basefyio.app.feature.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.STRIP_FLOOR
import com.basefyio.app.core.workspace.StripDay
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.percentText
import com.patrykandpatrick.vico.compose.cartesian.CartesianChartHost
import com.patrykandpatrick.vico.compose.cartesian.axis.VerticalAxis
import com.patrykandpatrick.vico.compose.cartesian.data.CartesianChartModel
import com.patrykandpatrick.vico.compose.cartesian.data.CartesianLayerRangeProvider
import com.patrykandpatrick.vico.compose.cartesian.data.CartesianValueFormatter
import com.patrykandpatrick.vico.compose.cartesian.data.ColumnCartesianLayerModel
import com.patrykandpatrick.vico.compose.cartesian.layer.ColumnCartesianLayer
import com.patrykandpatrick.vico.compose.cartesian.layer.rememberColumnCartesianLayer
import com.patrykandpatrick.vico.compose.cartesian.rememberCartesianChart
import com.patrykandpatrick.vico.compose.cartesian.rememberVicoScrollState
import com.patrykandpatrick.vico.compose.common.Fill
import com.patrykandpatrick.vico.compose.common.Insets
import com.patrykandpatrick.vico.compose.common.component.LineComponent
import com.patrykandpatrick.vico.compose.common.component.rememberLineComponent
import com.patrykandpatrick.vico.compose.common.component.rememberTextComponent
import com.patrykandpatrick.vico.compose.common.data.ExtraStore

private const val RANGE = 100.0 - STRIP_FLOOR

/** The last thirty days, one bar per day. Today is the gold one. */
@Composable
internal fun AvailabilityChart(strip: List<StripDay>) {
    val tokens = LocalColorTokens.current
    val locale = currentLocale()
    val lowest = strip.mapNotNull { it.percent }.minOrNull()
    val description = if (lowest == null) {
        stringResource(StringsR.string.home_status_days_description_no_data)
    } else {
        stringResource(StringsR.string.home_status_days_description, availabilityText(lowest, locale))
    }
    val columns = remember(tokens, strip) { DayColumns(strip, tokens.brand, tokens.gold, tokens.outline) }
    val model = remember(strip) {
        CartesianChartModel(
            ColumnCartesianLayerModel.build {
                // The lowest day keeps a visible stump; a day without data has only a dot on the line.
                series(strip.map { day -> day.percent?.let { (it - STRIP_FLOOR).coerceAtLeast(0.12) } ?: 0.03 })
            },
        )
    }
    val labelStyle = MaterialTheme.typography.labelSmall.copy(color = tokens.textSecondary)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home.status.days")
            .clearAndSetSemantics { contentDescription = description },
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        CartesianChartHost(
            chart = rememberCartesianChart(
                rememberColumnCartesianLayer(
                    columnProvider = columns,
                    groupSpacing = 3.dp,
                    rangeProvider = remember { CartesianLayerRangeProvider.fixed(minY = 0.0, maxY = RANGE) },
                ),
                endAxis = VerticalAxis.rememberEnd(
                    line = null,
                    tick = null,
                    label = rememberTextComponent(style = labelStyle, margins = Insets(start = 8.dp)),
                    guideline = rememberLineComponent(Fill(tokens.border), 1.dp),
                    valueFormatter = remember(locale) {
                        CartesianValueFormatter { _, value, _ -> percentText((value + STRIP_FLOOR).toInt(), locale) }
                    },
                    itemPlacer = remember { VerticalAxis.ItemPlacer.step({ 1.0 }) },
                ),
            ),
            model = model,
            scrollState = rememberVicoScrollState(scrollEnabled = false),
            chartAreaHeight = 84.dp,
        )
        Row(Modifier.padding(end = 40.dp)) {
            Text(stringResource(StringsR.string.home_status_days_ago), style = labelStyle, modifier = Modifier.weight(1f))
            Text(stringResource(StringsR.string.home_status_today), style = labelStyle)
        }
    }
}

private class DayColumns(private val strip: List<StripDay>, brand: Color, gold: Color, empty: Color) :
    ColumnCartesianLayer.ColumnProvider {
    private fun bar(color: Color) = LineComponent(Fill(color), 8.dp, RoundedCornerShape(2.dp))

    private val day = bar(brand)
    private val today = bar(gold)
    private val noData = bar(empty)

    override fun getColumn(entry: ColumnCartesianLayerModel.Entry, extraStore: ExtraStore): LineComponent {
        val index = entry.x.toInt()
        return if (strip.getOrNull(index)?.percent == null) noData else if (index == strip.lastIndex) today else day
    }

    override fun getWidestSeriesColumn(seriesKey: Any, seriesIndex: Int, extraStore: ExtraStore): LineComponent = day
}
