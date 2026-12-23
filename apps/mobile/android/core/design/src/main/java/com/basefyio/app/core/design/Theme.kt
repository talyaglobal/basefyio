package com.basefyio.app.core.design

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** Maps the generated tokens onto the Material roles. Roles left out keep the Material default. */
private fun ColorScheme.with(tokens: ColorTokens): ColorScheme = copy(
    primary = tokens.brand,
    onPrimary = tokens.onBrand,
    primaryContainer = tokens.brandContainer,
    onPrimaryContainer = tokens.textPrimary,
    secondary = tokens.textSecondary,
    onSecondary = tokens.background,
    secondaryContainer = tokens.brandContainer,
    onSecondaryContainer = tokens.textPrimary,
    tertiary = tokens.gold,
    onTertiary = tokens.onGold,
    background = tokens.background,
    onBackground = tokens.textPrimary,
    surface = tokens.background,
    onSurface = tokens.textPrimary,
    surfaceVariant = tokens.surfaceMuted,
    onSurfaceVariant = tokens.textSecondary,
    surfaceContainerLowest = tokens.background,
    surfaceContainerLow = tokens.surface,
    surfaceContainer = tokens.surfaceMuted,
    surfaceContainerHigh = tokens.surfaceHigh,
    surfaceContainerHighest = tokens.surfaceHighest,
    outline = tokens.outline,
    outlineVariant = tokens.border,
    error = tokens.danger,
    errorContainer = tokens.dangerContainer,
    onErrorContainer = tokens.danger,
)

private val LightColors = lightColorScheme().with(LightColorTokens)
private val DarkColors = darkColorScheme().with(DarkColorTokens)

/** For colours Material has no role for, such as the status tones. */
val LocalColorTokens = staticCompositionLocalOf { LightColorTokens }

/** Manrope, for titles and large numerals. The body stays in the font of the system. */
val DisplayFont = FontFamily(Font(FontTokens.display, FontWeight.SemiBold))

/** Source Code Pro, for ids, slugs and code. */
val MonoFont = FontFamily(Font(FontTokens.mono, FontWeight.Medium))

private fun TextStyle.display() = copy(fontFamily = DisplayFont, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp)

private val BasefyioTypography = Typography().run {
    copy(
        displayLarge = displayLarge.display(),
        displayMedium = displayMedium.display(),
        displaySmall = displaySmall.display(),
        headlineLarge = headlineLarge.display(),
        headlineMedium = headlineMedium.display(),
        headlineSmall = headlineSmall.display(),
        titleLarge = titleLarge.display(),
    )
}

/** Fixed brand scheme (no dynamic wallpaper colours), following the system light/dark setting. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun BasefyioTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalColorTokens provides if (darkTheme) DarkColorTokens else LightColorTokens) {
        MaterialExpressiveTheme(
            colorScheme = if (darkTheme) DarkColors else LightColors,
            typography = BasefyioTypography,
        ) {
            // Material's default is black in dark too; a screen that is not inside a Surface would show black on navy.
            CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground, content = content)
        }
    }
}
