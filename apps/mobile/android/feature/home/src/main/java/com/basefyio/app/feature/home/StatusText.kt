package com.basefyio.app.feature.home

import androidx.annotation.StringRes
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.strings.R as StringsR
import java.math.RoundingMode
import java.text.DateFormat
import java.text.NumberFormat
import java.time.Instant
import java.util.Date
import java.util.Locale
import java.util.TimeZone

// How the status card words things. The rules are in apps/mobile/SPEC.md.

internal const val MISSING = "—"

/** Two decimals, rounded down, so 99.999 never reads as 100%. */
internal fun availabilityText(percent: Double?, locale: Locale): String {
    if (percent == null) return MISSING
    val format = NumberFormat.getPercentInstance(locale).apply {
        minimumFractionDigits = 2
        maximumFractionDigits = 2
        roundingMode = RoundingMode.DOWN
    }
    return format.format(percent.toBigDecimal().movePointLeft(2))
}

/** The time of day. On a device [DateFormat] also follows the 12/24-hour setting. */
internal fun timeText(instant: Instant, locale: Locale, timeZone: TimeZone = TimeZone.getDefault()): String =
    DateFormat.getTimeInstance(DateFormat.SHORT, locale)
        .apply { this.timeZone = timeZone }
        .format(Date.from(instant))

/** The line that sums up the platform. */
@get:StringRes
internal val ServiceState.overallTitle: Int
    get() = when (this) {
        ServiceState.OPERATIONAL -> StringsR.string.home_status_overall_operational
        ServiceState.DEGRADED -> StringsR.string.home_status_overall_degraded
        ServiceState.DOWN -> StringsR.string.home_status_overall_down
        ServiceState.UNKNOWN -> StringsR.string.home_status_overall_unknown
    }

/** The state of one component. */
@get:StringRes
internal val ServiceState.title: Int
    get() = when (this) {
        ServiceState.OPERATIONAL -> StringsR.string.home_status_state_operational
        ServiceState.DEGRADED -> StringsR.string.home_status_state_degraded
        ServiceState.DOWN -> StringsR.string.home_status_state_down
        ServiceState.UNKNOWN -> StringsR.string.home_status_state_unknown
    }
