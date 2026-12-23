package com.basefyio.app.feature.home

import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale

/** Two decimals, rounded down so that 99.999 is never shown as 100%. */
internal fun formatAvailability(percent: Double, locale: Locale): String {
    val format = NumberFormat.getPercentInstance(locale).apply {
        minimumFractionDigits = 2
        maximumFractionDigits = 2
        roundingMode = RoundingMode.DOWN
    }
    return format.format(percent.toBigDecimal().movePointLeft(2))
}
