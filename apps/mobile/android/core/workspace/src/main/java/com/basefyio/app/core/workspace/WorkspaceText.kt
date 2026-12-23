package com.basefyio.app.core.workspace

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import com.basefyio.app.core.network.DatabaseType
import com.basefyio.app.core.network.NoticeCategory
import com.basefyio.app.core.network.NoticeSeverity
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.network.UsageItem
import com.basefyio.app.core.network.UsageMetric
import com.basefyio.app.core.strings.R as StringsR
import java.math.RoundingMode
import java.text.DateFormat
import java.text.NumberFormat
import java.time.Duration
import java.time.Instant
import java.util.Date
import java.util.Locale
import java.util.TimeZone

// How numbers, ages and names of the team are worded. The rules are in apps/mobile/SPEC.md, section 11.

@Composable
fun currentLocale(): Locale = LocalConfiguration.current.locales[0]

fun numberText(value: Long, locale: Locale): String = NumberFormat.getIntegerInstance(locale).format(value)

fun percentText(value: Int, locale: Locale): String =
    NumberFormat.getPercentInstance(locale).format(value.toBigDecimal().movePointLeft(2))

/** The largest unit that gives 1 or more, base 1024. One decimal, rounded down, and none when it is zero. */
fun bytesText(value: Long, locale: Locale): String {
    val units = listOf("B", "KB", "MB", "GB", "TB")
    var size = value.toBigDecimal()
    var unit = 0
    while (size >= KILO && unit < units.lastIndex) {
        size = size.divide(KILO)
        unit++
    }
    val format = NumberFormat.getNumberInstance(locale).apply {
        maximumFractionDigits = 1
        roundingMode = RoundingMode.DOWN
    }
    return "${format.format(size)} ${units[unit]}"
}

private val KILO = 1024.toBigDecimal()

/** The age of something: a text with its number, or null when the date says more. */
data class Age(@param:StringRes val text: Int, val count: Long?)

fun ageOf(instant: Instant, now: Instant): Age? {
    val seconds = Duration.between(instant, now).seconds
    return when {
        seconds < 60 -> Age(StringsR.string.common_time_just_now, null)
        seconds < 3_600 -> Age(StringsR.string.common_time_minutes, seconds / 60)
        seconds < 86_400 -> Age(StringsR.string.common_time_hours, seconds / 3_600)
        seconds < 604_800 -> Age(StringsR.string.common_time_days, seconds / 86_400)
        else -> null
    }
}

fun dayText(instant: Instant, locale: Locale, timeZone: TimeZone = TimeZone.getDefault()): String =
    DateFormat.getDateInstance(DateFormat.MEDIUM, locale).apply { this.timeZone = timeZone }.format(Date.from(instant))

/** The age of something, or its date after a week. */
@Composable
fun relativeText(instant: Instant, now: Instant): String {
    val locale = currentLocale()
    val age = ageOf(instant, now) ?: return dayText(instant, locale)
    return if (age.count == null) stringResource(age.text) else stringResource(age.text, numberText(age.count, locale))
}

/** The text of a state; null for one this version does not know, which shows as the server wrote it. */
@get:StringRes
val ProjectState.titleResource: Int?
    get() = when (this) {
        ProjectState.Active -> StringsR.string.project_state_active
        ProjectState.Asleep -> StringsR.string.project_state_asleep
        ProjectState.SettingUp -> StringsR.string.project_state_setting_up
        ProjectState.Failed -> StringsR.string.project_state_failed
        ProjectState.Deactivated -> StringsR.string.project_state_deactivated
        is ProjectState.Unknown -> null
    }

@Composable
fun ProjectState.title(): String =
    titleResource?.let { stringResource(it) } ?: (this as ProjectState.Unknown).server.ifEmpty { "—" }

/** What the state means for the project. */
@get:StringRes
val ProjectState.about: Int?
    get() = when (this) {
        ProjectState.Active -> StringsR.string.project_about_active
        ProjectState.Asleep -> StringsR.string.project_about_asleep
        ProjectState.SettingUp -> StringsR.string.project_about_setting_up
        ProjectState.Failed -> StringsR.string.project_about_failed
        ProjectState.Deactivated -> StringsR.string.project_about_deactivated
        is ProjectState.Unknown -> null
    }

@get:StringRes
val DatabaseType.title: Int
    get() = when (this) {
        DatabaseType.RELATIONAL -> StringsR.string.project_facts_relational
        DatabaseType.NOSQL -> StringsR.string.project_facts_nosql
    }

@get:StringRes
val UsageMetric.title: Int
    get() = when (this) {
        UsageMetric.PROJECTS -> StringsR.string.home_usage_metric_projects
        UsageMetric.MEMBERS -> StringsR.string.home_usage_metric_members
        UsageMetric.STORAGE -> StringsR.string.home_usage_metric_storage
        UsageMetric.DATABASE -> StringsR.string.home_usage_metric_database
        UsageMetric.API_REQUESTS -> StringsR.string.home_usage_metric_api_requests
        UsageMetric.BANDWIDTH -> StringsR.string.home_usage_metric_bandwidth
        UsageMetric.ACTIVE_USERS -> StringsR.string.home_usage_metric_active_users
    }

/** Null while there is nothing to say. */
@get:StringRes
val UsageLevel.title: Int?
    get() = when (this) {
        UsageLevel.NORMAL -> null
        UsageLevel.NEAR -> StringsR.string.home_usage_near
        UsageLevel.REACHED -> StringsR.string.home_usage_reached
    }

fun UsageItem.amount(value: Long, locale: Locale): String = if (isBytes) bytesText(value, locale) else numberText(value, locale)

@get:StringRes
val NoticeSeverity.title: Int
    get() = when (this) {
        NoticeSeverity.CRITICAL -> StringsR.string.inbox_severity_critical
        NoticeSeverity.WARNING -> StringsR.string.inbox_severity_warning
        NoticeSeverity.INFO -> StringsR.string.inbox_severity_info
    }

@get:StringRes
val NoticeCategory.title: Int
    get() = when (this) {
        NoticeCategory.SECURITY -> StringsR.string.inbox_category_security
        NoticeCategory.BILLING -> StringsR.string.inbox_category_billing
        NoticeCategory.USAGE -> StringsR.string.inbox_category_usage
        NoticeCategory.BACKUPS -> StringsR.string.inbox_category_backups
        NoticeCategory.ACTIVITY -> StringsR.string.inbox_category_activity
        NoticeCategory.TEAM -> StringsR.string.inbox_category_team
        NoticeCategory.FEEDBACK -> StringsR.string.inbox_category_feedback
        NoticeCategory.PRODUCT -> StringsR.string.inbox_category_product
    }

/** Up to two capital letters for the picture of a person. */
fun initials(name: String?, email: String): String {
    val words = (name ?: email).split(' ', '@', '.').filter { it.isNotEmpty() }
    val letters = if (name != null && words.size > 1) listOf(words.first(), words.last()) else words.take(1)
    return letters.joinToString("") { it.take(1).uppercase() }
}
