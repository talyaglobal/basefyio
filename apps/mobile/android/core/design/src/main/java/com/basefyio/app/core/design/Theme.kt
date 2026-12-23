package com.basefyio.app.core.design

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf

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

/** Fixed brand scheme (no dynamic wallpaper colours), following the system light/dark setting. */
@Composable
fun BasefyioTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalColorTokens provides if (darkTheme) DarkColorTokens else LightColorTokens) {
        MaterialTheme(colorScheme = if (darkTheme) DarkColors else LightColors, content = content)
    }
}
