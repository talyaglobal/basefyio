package com.basefyio.app

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.StatusBarIcons
import com.basefyio.app.core.design.stage
import com.basefyio.app.core.session.SignInState
import com.basefyio.app.core.strings.R as StringsR
import kotlin.math.min

/** The only screen without a session. */
@Composable
fun SignInScreen(state: SignInState, onSignIn: () -> Unit, modifier: Modifier = Modifier) {
    val tokens = LocalColorTokens.current
    StatusBarIcons(light = true)
    BoxWithConstraints(
        modifier
            .fillMaxSize()
            .background(tokens.background),
    ) {
        // The brand gives way to the text: large type and a phone on its side need the room.
        val height = maxHeight
        val share = if (LocalDensity.current.fontScale > 1.4f || height < 480.dp) 0.3f else 0.5f
        Column(Modifier.verticalScroll(rememberScrollState())) {
            BrandStage(
                Modifier
                    .fillMaxWidth()
                    .height((height * share).coerceAtLeast(220.dp)),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .wrapContentWidth(Alignment.CenterHorizontally)
                    .widthIn(max = 496.dp)
                    .fillMaxWidth()
                    .padding(28.dp)
                    .navigationBarsPadding(),
                verticalArrangement = Arrangement.spacedBy(28.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(StringsR.string.sign_in_title),
                        style = MaterialTheme.typography.headlineLarge,
                        color = tokens.textPrimary,
                        modifier = Modifier
                            .testTag("signIn.title")
                            .semantics { heading() },
                    )
                    Text(
                        text = stringResource(StringsR.string.sign_in_message),
                        style = MaterialTheme.typography.bodyLarge,
                        color = tokens.textSecondary,
                    )
                }
                Actions(state, onSignIn)
            }
        }
    }
}

/**
 * The upper part of the sign-in: the mark as large as the stage allows, its underscore as the selected cell of the
 * table, and the name below it.
 */
@Composable
private fun BrandStage(modifier: Modifier = Modifier) {
    val tokens = LocalColorTokens.current
    val mark = painterResource(DesignR.drawable.ic_mark)
    val wordmark = painterResource(DesignR.drawable.ic_wordmark)
    Canvas(
        modifier
            .clipToBounds()
            .stage(tokens)
            .semantics { contentDescription = "basefyio" },
    ) {
        val name = Size(164.dp.toPx(), 40.dp.toPx())
        val nameTop = size.height - 28.dp.toPx() - name.height
        // Cropped at the top, so it reads as part of the ground and not as a second logo.
        val side = min(size.width * 0.98f, size.height * 1.02f)
        val left = size.width - side - 14.dp.toPx()
        val top = nameTop - 34.dp.toPx() - side
        translate(left, top) { with(mark) { draw(Size(side, side), colorFilter = ColorFilter.tint(tokens.stageChip)) } }
        val unit = side / 24.6f
        val gap = 1.5.dp.toPx()
        drawRoundRect(
            color = tokens.gold,
            topLeft = Offset(left + 15.65f * unit - gap, top + 21.7f * unit - gap),
            size = Size(8.2f * unit + 2 * gap, 2.4f * unit + 2 * gap),
            cornerRadius = CornerRadius(4.dp.toPx()),
            style = Stroke(3.dp.toPx()),
        )
        translate(28.dp.toPx(), nameTop) { with(wordmark) { draw(name, colorFilter = ColorFilter.tint(tokens.onStage)) } }
    }
}

@Composable
private fun Actions(state: SignInState, onSignIn: () -> Unit) {
    when (state) {
        SignInState.Idle -> StartButtons(onSignIn)
        SignInState.WaitingForBrowser -> Progress(stringResource(StringsR.string.sign_in_waiting))
        SignInState.Exchanging -> Progress(stringResource(StringsR.string.sign_in_exchanging))
        SignInState.Denied -> {
            Text(
                text = stringResource(StringsR.string.sign_in_denied),
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier.testTag("signIn.denied"),
            )
            StartButtons(onSignIn)
        }
        is SignInState.Failed -> {
            FailureText(stringResource(state.reason.message), Modifier.testTag("signIn.failed"))
            LargeButton(stringResource(StringsR.string.common_retry), "signIn.retry", onSignIn)
        }
    }
}

@Composable
private fun StartButtons(onSignIn: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        LargeButton(stringResource(StringsR.string.sign_in_sign_in), "signIn.signIn", onSignIn)
        OutlinedButton(
            onClick = onSignIn,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = LocalColorTokens.current.brandText),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .testTag("signIn.createAccount"),
        ) { Text(stringResource(StringsR.string.sign_in_create_account), style = MaterialTheme.typography.titleMedium) }
    }
}

/** The main action of the screen, in the brand colour. */
@Composable
private fun LargeButton(text: String, tag: String, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .testTag(tag),
    ) { Text(text, style = MaterialTheme.typography.titleMedium) }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Progress(text: String) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("signIn.progress")
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        LoadingIndicator()
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Icon plus text, so the failure never depends on colour alone. */
@Composable
internal fun FailureText(text: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painter = painterResource(DesignR.drawable.ic_error),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(24.dp),
        )
        Text(text = text, style = MaterialTheme.typography.bodyLarge)
    }
}
