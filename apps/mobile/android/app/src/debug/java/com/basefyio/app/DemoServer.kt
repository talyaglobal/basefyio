package com.basefyio.app

import android.content.Context
import android.content.Intent
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.session.SessionItem
import com.basefyio.app.core.session.SessionStore
import com.basefyio.app.core.workspace.PlannedRoutes
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/** The demo mode of `adb shell am start -S -n com.basefyio.app/.MainActivity -e demo data`. */
fun replacements(context: Context, intent: Intent): Replacements? {
    val name = intent.getStringExtra("demo") ?: return null
    val scenario = DemoServer.Scenario.entries.firstOrNull { it.name.lowercase() == name } ?: return null
    return DemoServer(context, scenario).replacements
}

/**
 * The signed-in app with made-up data, from `apps/mobile/fixtures/demo/demo.json`. It answers in the shapes of the
 * API, so everything above the network is the real app. Not in release builds.
 */
class DemoServer(context: Context, private val scenario: Scenario) : Interceptor, SessionStore, PlannedRoutes {
    enum class Scenario {
        /** A team with projects in every state, and another without projects. */
        DATA,

        /** Only the team without projects, and no notifications. */
        EMPTY,

        /** Home, projects and notifications cannot be loaded. */
        FAILED,

        /** They load once and fail from then on, three minutes later. */
        STALE,
    }

    val replacements get() = Replacements(this, this, this) { synchronized(this) { now } }

    private val items = mutableMapOf(SessionItem.REFRESH_TOKEN to "demo", SessionItem.DEVICE_ID to "demo")
    private var data: Map<String, JsonElement> =
        Json.parseToJsonElement(context.assets.open("demo.json").bufferedReader().use { it.readText() }).jsonObject
    private var now = Instant.parse(data.getValue("now").jsonPrimitive.content)
    private var hasAnswered = false

    init {
        if (scenario == Scenario.EMPTY) {
            val bootstrap = data.getValue("bootstrap").jsonObject
            val teams = JsonArray(bootstrap.getValue("teams").jsonArray.takeLast(1))
            data = data + ("bootstrap" to JsonObject(bootstrap + ("teams" to teams))) + ("notices" to JsonArray(emptyList()))
        }
    }

    // The storage

    override suspend fun read(item: SessionItem): String? = synchronized(this) { items[item] }

    override suspend fun write(item: SessionItem, value: String?) = synchronized(this) {
        if (value == null) items.remove(item) else items[item] = value
        Unit
    }

    // The server

    override fun intercept(chain: Interceptor.Chain): Response = Response.Builder()
        .request(chain.request())
        .protocol(Protocol.HTTP_1_1)
        .code(200)
        .message("OK")
        .body(answer(chain.request()).toString().toResponseBody("application/json".toMediaType()))
        .build()

    @Synchronized
    private fun answer(request: Request): JsonElement {
        val path = request.url.pathSegments
        val team = request.url.queryParameter("teamId").orEmpty()
        return when {
            path.last() == "public" -> data.getValue("status")
            path.last() == "refresh" -> JsonObject(mapOf("accessToken" to JsonPrimitive("demo")))
            path.last() == "bootstrap" -> data.getValue("bootstrap")
            path.last() == "home" -> {
                answerOrFail()
                home(team)
            }
            path.last() == "projects" -> {
                if (scenario == Scenario.FAILED) throw IOException("offline")
                JsonObject(mapOf("projects" to data.getValue("projects").jsonObject.getValue(team)))
            }
            "projects" in path -> data.getValue("project").jsonObject.getValue(path.last())
            else -> JsonObject(mapOf("sessionEnded" to JsonPrimitive(true)))
        }
    }

    private fun answerOrFail() {
        if (scenario == Scenario.FAILED || (scenario == Scenario.STALE && hasAnswered)) {
            if (hasAnswered) now = now.plusSeconds(180)
            throw IOException("offline")
        }
        hasAnswered = true
    }

    /** The numbers of unread notifications follow what was read in the inbox. */
    private fun home(team: String): JsonObject {
        val home = data.getValue("home").jsonObject.getValue(team).jsonObject
        if (team != "team-1") return home
        val unread = data.getValue("notices").jsonArray.map { it.jsonObject }.filter { it["readAt"] is JsonNull }
        val counts = listOf("critical", "warning", "info").associateWith { severity ->
            JsonPrimitive(unread.count { it.getValue("severity").jsonPrimitive.content == severity })
        }
        return JsonObject(home + ("unreadNotifications" to JsonObject(counts + ("total" to JsonPrimitive(unread.size)))))
    }

    // What the mobile API cannot do yet

    override suspend fun notices(): List<Notice> {
        if (scenario == Scenario.FAILED) throw IOException("offline")
        val notices = synchronized(this) { data.getValue("notices") }
        return Json.decodeFromJsonElement(ListSerializer(Notice.serializer()), notices)
    }

    override suspend fun markRead(id: String) = synchronized(this) {
        data = data + ("notices" to data.getValue("notices").changing(id, "readAt", data.getValue("now")))
    }

    override suspend fun setAwake(projectId: String, awake: Boolean) {
        delay(1_500)
        val status = JsonPrimitive(if (awake) "ACTIVE" else "PAUSED")
        synchronized(this) {
            val details = data.getValue("project").jsonObject
            val detail = JsonObject(details.getValue(projectId).jsonObject + ("status" to status))
            val lists = data.getValue("projects").jsonObject.mapValues { (_, list) -> list.changing(projectId, "status", status) }
            val homes = data.getValue("home").jsonObject
            val home = homes.getValue("team-1").jsonObject
            val counts = home.getValue("projects").jsonObject
            val change = if (awake) 1 else -1
            val changed = counts +
                ("active" to JsonPrimitive(counts.getValue("active").jsonPrimitive.int + change)) +
                ("sleeping" to JsonPrimitive(counts.getValue("sleeping").jsonPrimitive.int - change))
            data = data +
                ("project" to JsonObject(details + (projectId to detail))) +
                ("projects" to JsonObject(lists)) +
                ("home" to JsonObject(homes + ("team-1" to JsonObject(home + ("projects" to JsonObject(changed))))))
        }
    }

    private fun JsonElement.changing(id: String, key: String, value: JsonElement) = JsonArray(
        jsonArray.map { item ->
            if (item.jsonObject["id"]?.jsonPrimitive?.content == id) JsonObject(item.jsonObject + (key to value)) else item
        },
    )
}
