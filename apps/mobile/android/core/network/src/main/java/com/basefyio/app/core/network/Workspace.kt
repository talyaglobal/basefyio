package com.basefyio.app.core.network

import java.time.Instant
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

// What the app knows about a team: its projects, plan and notifications. Installed apps outlive server changes, so
// reading is lenient; the rules are in apps/mobile/SPEC.md, sections 12 to 16.

/** The signed-in requests about projects. */
interface WorkspaceApi {
    suspend fun home(teamId: String): TeamSummary

    suspend fun projects(teamId: String): List<Project>

    suspend fun project(id: String): ProjectDetail
}

/** State of a project. A value this version does not know is kept and shown as the server wrote it. */
sealed interface ProjectState {
    data object Active : ProjectState

    data object SettingUp : ProjectState

    data object Asleep : ProjectState

    data object Failed : ProjectState

    data object Deactivated : ProjectState

    data class Unknown(val server: String) : ProjectState

    companion object {
        fun from(server: String): ProjectState = when (server) {
            "ACTIVE" -> Active
            "PAUSED" -> Asleep
            "PROVISIONING" -> SettingUp
            "FAILED" -> Failed
            "DEACTIVATED" -> Deactivated
            else -> Unknown(server)
        }
    }
}

/** The answer of `GET /mobile/v1/home`. */
@Serializable(with = TeamSummarySerializer::class)
data class TeamSummary(
    val projects: ProjectCounts,
    val unread: UnreadCounts = UnreadCounts(),
    /** Null when the user may not see it. */
    val usage: PlanUsage? = null,
)

data class ProjectCounts(
    val active: Int = 0,
    val asleep: Int = 0,
    val settingUp: Int = 0,
    val failed: Int = 0,
    val deactivated: Int = 0,
) {
    /** Projects in the list. Deactivated ones are not in it. */
    val listed: Int get() = active + asleep + settingUp + failed
}

data class UnreadCounts(val critical: Int = 0, val warning: Int = 0)

/** How much of the plan is used. [items] are in the order of the answer. */
data class PlanUsage(val planName: String?, val items: List<UsageItem>)

enum class UsageMetric(val serverName: String) {
    PROJECTS("projects"),
    MEMBERS("members"),
    STORAGE("storage"),
    DATABASE("database"),
    API_REQUESTS("api_requests"),
    BANDWIDTH("bandwidth"),
    ACTIVE_USERS("mau"),
}

/** [limit] is null when the plan has none. */
data class UsageItem(val metric: UsageMetric, val isBytes: Boolean, val used: Long, val limit: Long?)

enum class DatabaseType { RELATIONAL, NOSQL }

/** A project in the list of a team. */
data class Project(
    val id: String,
    val name: String,
    val slug: String,
    val state: ProjectState,
    val databaseType: DatabaseType? = null,
    val parentId: String? = null,
    val branchName: String? = null,
    val createdAt: Instant? = null,
    val updatedAt: Instant? = null,
)

@Serializable(with = ProjectListSerializer::class)
class ProjectList(val projects: List<Project>)

/** The answer of `GET /mobile/v1/projects/{id}`. */
@Serializable(with = ProjectDetailSerializer::class)
data class ProjectDetail(
    val project: Project,
    val region: String? = null,
    val canManage: Boolean = false,
    val lastImportAt: Instant? = null,
    val setup: ProjectSetup? = null,
)

data class ProjectSetup(val error: String?, val steps: List<SetupStep>)

data class SetupStep(val key: String, val label: String?, val state: SetupStepState)

enum class SetupStepState { PENDING, RUNNING, DONE, FAILED }

/** A notification. The mobile API has no route for them yet; this is the planned shape. */
@Serializable(with = NoticeSerializer::class)
data class Notice(
    val id: String,
    val title: String,
    val severity: NoticeSeverity = NoticeSeverity.INFO,
    /** Null for a category this version does not know. It is in the list, but has no filter. */
    val category: NoticeCategory? = null,
    val projectId: String? = null,
    val projectName: String? = null,
    val message: String? = null,
    val createdAt: Instant? = null,
    val isUnread: Boolean = true,
    /** As the server sent it. The order follows this, so a group does not move away under the finger that reads it. */
    val arrivedUnread: Boolean = isUnread,
)

/** The worst first. */
enum class NoticeSeverity { CRITICAL, WARNING, INFO }

/** In the order of the filter. */
enum class NoticeCategory { SECURITY, BILLING, USAGE, BACKUPS, ACTIVITY, TEAM, FEEDBACK, PRODUCT }

/** Reads one kind of answer from its JSON. The app never sends one. */
internal abstract class AnswerSerializer<T>(private val read: (JsonObject) -> T?) : KSerializer<T> {
    override val descriptor: SerialDescriptor = JsonElement.serializer().descriptor

    override fun deserialize(decoder: Decoder): T =
        ((decoder as JsonDecoder).decodeJsonElement() as? JsonObject)?.let(read)
            ?: throw SerializationException("Not the expected answer")

    override fun serialize(encoder: Encoder, value: T) = throw SerializationException("The app never sends this")
}

internal object TeamSummarySerializer : AnswerSerializer<TeamSummary>({ body ->
    (body["projects"] as? JsonObject)?.let { counts ->
        val unread = body["unreadNotifications"] as? JsonObject
        TeamSummary(
            projects = ProjectCounts(
                active = counts.int("active"),
                asleep = counts.int("sleeping"),
                settingUp = counts.int("settingUp"),
                failed = counts.int("failed"),
                deactivated = counts.int("deactivated"),
            ),
            unread = UnreadCounts(unread.int("critical"), unread.int("warning")),
            usage = (body["usage"] as? JsonObject)?.let { usage ->
                PlanUsage(usage.text("planName"), usage.objects("items").mapNotNull(::usageItem))
            },
        )
    }
})

internal object ProjectListSerializer : AnswerSerializer<ProjectList>({ body ->
    (body["projects"] as? JsonArray)?.let { ProjectList(body.objects("projects").mapNotNull(::project)) }
})

internal object ProjectDetailSerializer : AnswerSerializer<ProjectDetail>({ body ->
    project(body)?.let {
        ProjectDetail(
            project = it,
            region = body.text("region"),
            canManage = (body["canManage"] as? JsonPrimitive)?.takeUnless { value -> value.isString }?.booleanOrNull == true,
            lastImportAt = body.date("lastImportAt"),
            setup = (body["setup"] as? JsonObject)?.let { setup ->
                ProjectSetup(setup.text("error"), setup.objects("steps").mapNotNull(::step))
            },
        )
    }
})

internal object NoticeSerializer : AnswerSerializer<Notice>({ item ->
    val id = item.string("id")
    val title = item.string("title")
    if (id == null || title == null) {
        null
    } else {
        Notice(
            id = id,
            title = title,
            severity = NoticeSeverity.entries.named(item.string("severity")) ?: NoticeSeverity.INFO,
            category = NoticeCategory.entries.named(item.string("category")),
            projectId = item.text("projectId"),
            projectName = item.text("projectName"),
            message = item.text("message"),
            createdAt = item.date("createdAt"),
            isUnread = item.text("readAt") == null,
        )
    }
})

private fun usageItem(item: JsonObject): UsageItem? {
    val unit = item.string("unit")
    // An item that cannot be read is left out; one without a limit has null there.
    val limit = item["limit"] as? JsonPrimitive
    return UsageItem(
        metric = UsageMetric.entries.firstOrNull { it.serverName == item.string("metric") } ?: return null,
        isBytes = when (unit) {
            "bytes" -> true
            "count" -> false
            else -> return null
        },
        used = item.long("used") ?: return null,
        limit = limit?.takeUnless { it.isString }?.longOrNull,
    )
}

private fun project(item: JsonObject): Project? {
    val id = item.string("id") ?: return null
    val slug = item.text("slug") ?: id
    return Project(
        id = id,
        name = item.text("name") ?: slug,
        slug = slug,
        state = ProjectState.from(item.text("status").orEmpty()),
        databaseType = DatabaseType.entries.firstOrNull { it.name == item.string("databaseType") },
        parentId = item.text("parentProjectId"),
        branchName = item.text("branchName"),
        createdAt = item.date("createdAt"),
        updatedAt = item.date("updatedAt"),
    )
}

private fun step(item: JsonObject): SetupStep? = SetupStep(
    key = item.string("key") ?: return null,
    label = item.text("label"),
    state = SetupStepState.entries.named(item.string("state")) ?: SetupStepState.PENDING,
)

/** The server writes these names in lower case. */
private fun <E : Enum<E>> List<E>.named(server: String?): E? = firstOrNull { it.name.lowercase() == server }

private fun JsonObject.text(key: String): String? = string(key)?.takeUnless(String::isBlank)

private fun JsonObject.date(key: String): Instant? = string(key)?.let(::instant)

private fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull

private fun JsonObject?.int(key: String): Int =
    (this?.get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.intOrNull ?: 0

private fun JsonObject.objects(key: String): List<JsonObject> = (this[key] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
