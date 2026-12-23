package com.basefyio.app.core.design

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

// Values mirror packages/ui/tokens.json; the design stage generates this file from it.
private val LightColors = lightColorScheme(
    primary = Color(0xFF0047AB),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFE4EEFC),
    onPrimaryContainer = Color(0xFF0B1B3A),
    secondary = Color(0xFF3F5784),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE4EEFC),
    onSecondaryContainer = Color(0xFF0B1B3A),
    tertiary = Color(0xFFF2B707),
    onTertiary = Color(0xFF0B1B3A),
    background = Color(0xFFFFFFFF),
    onBackground = Color(0xFF0B1B3A),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF0B1B3A),
    surfaceVariant = Color(0xFFF1F6FE),
    onSurfaceVariant = Color(0xFF3F5784),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF7FAFF),
    surfaceContainer = Color(0xFFF1F6FE),
    surfaceContainerHigh = Color(0xFFE7F0FC),
    surfaceContainerHighest = Color(0xFFDAE7FA),
    outline = Color(0xFF556C94),
    outlineVariant = Color(0xFFD2DFF3),
    error = Color(0xFF94020D),
    errorContainer = Color(0xFFFFEBE7),
    onErrorContainer = Color(0xFF94020D),
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFF4C86F0),
    onPrimary = Color(0xFF0B1B3A),
    primaryContainer = Color(0xFF1B3266),
    onPrimaryContainer = Color(0xFFEAF0FA),
    secondary = Color(0xFFA9B7D0),
    onSecondary = Color(0xFF0B1220),
    secondaryContainer = Color(0xFF1B3266),
    onSecondaryContainer = Color(0xFFEAF0FA),
    tertiary = Color(0xFFF2B707),
    onTertiary = Color(0xFF0B1B3A),
    background = Color(0xFF0B1220),
    onBackground = Color(0xFFEAF0FA),
    surface = Color(0xFF0B1220),
    onSurface = Color(0xFFEAF0FA),
    surfaceVariant = Color(0xFF16223A),
    onSurfaceVariant = Color(0xFFA9B7D0),
    surfaceContainerLowest = Color(0xFF0B1220),
    surfaceContainerLow = Color(0xFF101A2E),
    surfaceContainer = Color(0xFF16223A),
    surfaceContainerHigh = Color(0xFF1D2B48),
    surfaceContainerHighest = Color(0xFF23345A),
    outline = Color(0xFF8796B3),
    outlineVariant = Color(0xFF34466A),
    error = Color(0xFFFE8C80),
    errorContainer = Color(0xFF33181E),
    onErrorContainer = Color(0xFFFE8C80),
)

/** Status colours Material has no role for. Always paired with an icon and a label. */
data class StatusColors(val success: Color, val warning: Color, val danger: Color, val unknown: Color)

private val LightStatus = StatusColors(Color(0xFF0B5D2A), Color(0xFF8A5600), Color(0xFF94020D), Color(0xFF3F5784))
private val DarkStatus = StatusColors(Color(0xFF7CD591), Color(0xFFE9B452), Color(0xFFFE8C80), Color(0xFFA9B7D0))

val LocalStatusColors = staticCompositionLocalOf { LightStatus }

/** Fixed brand scheme (no dynamic wallpaper colours), following the system light/dark setting. */
@Composable
fun BasefyioTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalStatusColors provides if (darkTheme) DarkStatus else LightStatus) {
        MaterialTheme(colorScheme = if (darkTheme) DarkColors else LightColors, content = content)
    }
}
