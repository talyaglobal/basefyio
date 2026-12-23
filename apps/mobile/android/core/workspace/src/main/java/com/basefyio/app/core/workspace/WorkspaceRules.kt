package com.basefyio.app.core.workspace

import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.NoticeCategory
import com.basefyio.app.core.network.NoticeSeverity
import com.basefyio.app.core.network.PlanUsage
import com.basefyio.app.core.network.Project
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.core.network.UsageItem
import java.math.BigInteger
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeParseException

// The decisions behind Home, the project screen and the inbox. The rules are in apps/mobile/SPEC.md, sections 12 to 16.

/** [isBranch]: a preview branch below the project it belongs to. */
data class ProjectRow(val project: Project, val isBranch: Boolean)

/** Place in the project list: what needs attention comes first. */
private val ProjectState.order: Int
    get() = when (this) {
        ProjectState.Failed -> 0
        ProjectState.SettingUp -> 1
        ProjectState.Active -> 2
        ProjectState.Asleep -> 3
        ProjectState.Deactivated -> 4
        is ProjectState.Unknown -> 5
    }

/** The list as Home shows it: by state, then name; branches directly below their project, by branch name. */
fun projectRows(projects: List<Project>): List<ProjectRow> {
    val ids = projects.map { it.id }.toSet()
    val (branches, main) = projects.partition { it.parentId in ids }
    val order = compareBy<Project> { it.state.order }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.name }.thenBy { it.id }
    return main.sortedWith(order).flatMap { project ->
        val own = branches.filter { it.parentId == project.id }.sortedBy { it.branchName ?: it.name }
        listOf(ProjectRow(project, isBranch = false)) + own.map { ProjectRow(it, isBranch = true) }
    }
}

/** [NEAR] from 80%, [REACHED] from 100%. */
enum class UsageLevel { NORMAL, NEAR, REACHED }

/** Used part of the limit, 1 for all of it. A limit of zero is reached from the start. */
val UsageItem.share: Double?
    get() = limit?.let { if (it > 0) used.toDouble() / it else 1.0 }

/** Whole percent, rounded down, so 79.9% does not read as 80%. */
val UsageItem.percent: Int?
    get() = limit?.let {
        if (it > 0) (BigInteger.valueOf(used) * BigInteger.valueOf(100) / BigInteger.valueOf(it)).toInt() else 100
    }

val UsageItem.level: UsageLevel
    get() {
        val percent = percent ?: 0
        return if (percent >= 100) UsageLevel.REACHED else if (percent >= 80) UsageLevel.NEAR else UsageLevel.NORMAL
    }

/** The fullest first, those without a limit last. */
val PlanUsage.meters: List<UsageItem>
    get() = items.sortedByDescending { it.share ?: -1.0 }

/** [projectId] is null for what belongs to the team or the account. */
data class NoticeGroup(val projectId: String?, val projectName: String?, val notices: List<Notice>) {
    val unread: Int get() = notices.count { it.isUnread }

    /** The worst notice that arrived unread decides; a group without one comes last. */
    internal val urgency: Int get() = notices.filter { it.arrivedUnread }.minOfOrNull { it.severity.ordinal } ?: Int.MAX_VALUE
}

data class NoticeFilter(val category: NoticeCategory, val unread: Int)

/** The inbox as the screen shows it. [filters] has every category with a notice, whatever the selected one is. */
data class Inbox(val groups: List<NoticeGroup>, val filters: List<NoticeFilter>)

private val newestFirst = compareByDescending<Notice> { it.createdAt ?: Instant.MIN }.thenBy { it.id }

fun inboxOf(notices: List<Notice>, category: NoticeCategory? = null) = Inbox(
    groups = notices.filter { category == null || it.category == category }
        .sortedWith(newestFirst)
        .groupBy { it.projectId }
        .map { (id, own) -> NoticeGroup(id, own.firstNotNullOfOrNull { it.projectName }, own) }
        .sortedWith(
            compareBy<NoticeGroup> { it.urgency }
                .thenByDescending { it.notices[0].createdAt ?: Instant.MIN }
                .thenBy { it.projectId.orEmpty() },
        ),
    filters = NoticeCategory.entries.mapNotNull { entry ->
        val own = notices.filter { it.category == entry }
        if (own.isEmpty()) null else NoticeFilter(entry, own.count { it.isUnread })
    },
)

/** The number on the tab: unread notices that need attention. */
fun inboxBadge(notices: List<Notice>): Int = notices.count { it.isUnread && it.severity != NoticeSeverity.INFO }

/** [id] is `2026-12-23`, in UTC. [percent] is that of the part with the lowest availability on that day. */
data class StripDay(val id: String, val percent: Double?)

/** Lowest value on the scale of the chart. A lower day is drawn as the shortest bar. */
const val STRIP_FLOOR = 98.0

/** Thirty days up to the newest one in the answer, or none. */
fun availabilityStrip(components: List<StatusComponent>): List<StripDay> {
    val days = components.flatMap { it.days }
    val last = try {
        LocalDate.parse(days.maxOfOrNull { it.day } ?: return emptyList())
    } catch (_: DateTimeParseException) {
        return emptyList()
    }
    val lowest = days.filter { it.percent != null }.groupBy { it.day }.mapValues { (_, all) -> all.minOf { it.percent!! } }
    return (29L downTo 0L).map { back -> last.minusDays(back).toString().let { StripDay(it, lowest[it]) } }
}
