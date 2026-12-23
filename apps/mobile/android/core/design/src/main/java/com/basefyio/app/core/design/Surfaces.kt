package com.basefyio.app.core.design

import android.app.Activity
import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat

/** The width of a cell in the grid of the stage. */
val StageCell = 28.dp

/** The one saturated surface of a screen: cobalt with the lines of a table. */
fun Modifier.stage(tokens: ColorTokens): Modifier = background(tokens.stage).drawBehind {
    val cell = StageCell.toPx()
    val line = 1.dp.toPx()
    var x = cell
    while (x < size.width) {
        drawLine(tokens.stageLine, Offset(x, 0f), Offset(x, size.height), line)
        x += cell
    }
    // Counted from the bottom, so the lower edge of the stage never cuts a cell.
    var y = size.height - cell
    while (y > 0) {
        drawLine(tokens.stageLine, Offset(0f, y), Offset(size.width, y), line)
        y -= cell
    }
}

/**
 * A screen on the ground of the cards, below a bar in the colour of its header. The icons of the status bar follow
 * the bar.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BrandScaffold(
    title: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    barColor: Color = LocalColorTokens.current.ground,
    onBar: Color = MaterialTheme.colorScheme.onSurface,
    navigationIcon: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    StatusBarIcons(light = barColor.luminance() < 0.4f)
    Scaffold(
        modifier = modifier,
        containerColor = LocalColorTokens.current.ground,
        topBar = {
            TopAppBar(
                title = title,
                navigationIcon = navigationIcon,
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = barColor,
                    scrolledContainerColor = barColor,
                    titleContentColor = onBar,
                    navigationIconContentColor = onBar,
                ),
            )
        },
        content = content,
    )
}

@Composable
fun StatusBarIcons(light: Boolean) {
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !light
    }
}

/** The top of a screen in the colour of its bar. */
@Composable
fun Header(surface: Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(surface)
            .wrapContentWidth(Alignment.CenterHorizontally)
            .widthIn(max = 640.dp)
            .fillMaxWidth()
            .padding(horizontal = 20.dp),
        content = content,
    )
}

/** The cards below a header. */
@Composable
fun CardColumn(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .wrapContentWidth(Alignment.CenterHorizontally)
            .widthIn(max = 640.dp)
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(28.dp),
        content = content,
    )
}

/** A bordered surface that groups related content on the ground. */
@Composable
fun BrandCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val tokens = LocalColorTokens.current
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        color = tokens.card,
        contentColor = tokens.textPrimary,
        border = BorderStroke(1.dp, tokens.border),
    ) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(16.dp), content = content)
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text = text,
        style = MaterialTheme.typography.titleLarge,
        color = LocalColorTokens.current.textPrimary,
        modifier = modifier.semantics { heading() },
    )
}

/** An icon and a text that state something together. */
@Composable
fun IconText(
    text: String,
    @DrawableRes icon: Int,
    tint: Color,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    color: Color = LocalColorTokens.current.textPrimary,
) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        Text(text, style = style, color = color)
    }
}

/** Says that the data below is the last that arrived, and how old it is. */
@Composable
fun StaleNotice(title: String, age: String, retry: String, loading: Boolean, onRetry: () -> Unit) {
    val tokens = LocalColorTokens.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(tokens.warningContainer, RoundedCornerShape(RadiusTokens.lg))
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            Modifier
                .weight(1f)
                .testTag("stale.notice")
                .clearAndSetSemantics { contentDescription = "$title, $age" },
        ) {
            IconText(
                title, R.drawable.ic_warning, tokens.warning,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
            )
            Text(age, style = MaterialTheme.typography.bodySmall, color = tokens.textSecondary)
        }
        OutlinedButton(onClick = onRetry, enabled = !loading, modifier = Modifier.testTag("stale.retry")) { Text(retry) }
    }
}

/** A screen that has nothing to show because the first load failed. */
@Composable
fun LoadFailure(message: String, retry: String, tag: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = 56.dp, horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        IconText(
            message, R.drawable.ic_failed, LocalColorTokens.current.danger,
            modifier = Modifier.testTag(tag), style = MaterialTheme.typography.titleMedium,
        )
        OutlinedButton(onClick = onRetry, modifier = Modifier.testTag("$tag.retry")) { Text(retry) }
    }
}

/** An icon on a tinted tile, at the start of a row. */
@Composable
fun IconTile(@DrawableRes icon: Int, tint: Color, container: Color, modifier: Modifier = Modifier) {
    Icon(
        painter = painterResource(icon),
        contentDescription = null,
        tint = tint,
        modifier = modifier
            .background(container, RoundedCornerShape(RadiusTokens.sm))
            .padding(9.dp)
            .size(20.dp),
    )
}
