package com.basefyio.app.core.session

import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.network.CLIENT_HEADER
import com.basefyio.app.core.network.RetryAfterInterceptor
import java.io.IOException
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.rules.ExternalResource

internal fun fixture(name: String): String =
    requireNotNull(SessionRulesTest::class.java.getResource("/$name.json")) { name }.readText()

/** The cases of a fixture in apps/mobile/fixtures, which the iOS tests read too. */
internal fun cases(name: String): List<JsonObject> =
    (Json.parseToJsonElement(fixture(name)) as JsonArray).map { it.jsonObject }.also { check(it.isNotEmpty()) }

internal fun JsonObject.text(key: String): String? = this[key]?.takeIf { it !is JsonNull }?.jsonPrimitive?.contentOrNull

/** A single thread as the main thread, as on a device. */
@OptIn(ExperimentalCoroutinesApi::class)
class MainThread : ExternalResource() {
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()

    override fun before() = Dispatchers.setMain(thread)

    override fun after() {
        Dispatchers.resetMain()
        thread.close()
    }
}

/** A store in memory that can refuse. */
internal class MemoryStore(refreshToken: String? = null, deviceId: String? = null) : SessionStore {
    private val items = ConcurrentHashMap<SessionItem, String>()

    @Volatile var locked = false

    init {
        refreshToken?.let { items[SessionItem.REFRESH_TOKEN] = it }
        deviceId?.let { items[SessionItem.DEVICE_ID] = it }
    }

    operator fun get(item: SessionItem): String? = items[item]

    override suspend fun read(item: SessionItem): String? {
        if (locked) throw IOException("locked")
        return items[item]
    }

    override suspend fun write(item: SessionItem, value: String?) {
        if (locked) throw IOException("locked")
        if (value == null) items.remove(item) else items[item] = value
    }
}

internal class SeenRequest(val line: String, val bearer: String?, val body: JsonObject)

internal class StubAnswer(val status: Int, val body: String, val retryAfter: Int? = null) {
    companion object {
        fun ok(name: String) = StubAnswer(200, fixture("api/$name"))

        fun error(status: Int, code: String, retryAfter: Int? = null) = StubAnswer(
            status,
            """{"statusCode":$status,"code":"$code","message":"…","timestamp":"2026-12-23T12:00:00.000Z"}""",
            retryAfter,
        )
    }
}

/** A model whose requests are answered by [answer]; null is a network that is down. */
internal class Harness(
    val store: MemoryStore = MemoryStore(),
    accessToken: String? = null,
    now: () -> Long = System::nanoTime,
    private val answer: (request: SeenRequest, index: Int) -> StubAnswer?,
) {
    val requests: MutableList<SeenRequest> = Collections.synchronizedList(mutableListOf())
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val stub = Interceptor { chain ->
        val request = chain.request()
        check(request.header(CLIENT_HEADER) == "android/0.1.0 (1)") { "No client header" }
        val body = request.body?.let { Buffer().apply(it::writeTo).readUtf8() }.orEmpty().ifEmpty { "{}" }
        val seen = SeenRequest(
            line = "${request.method} ${request.url.encodedPath.removePrefix("/api")}",
            bearer = request.header("Authorization")?.removePrefix("Bearer "),
            body = Json.parseToJsonElement(body).jsonObject,
        )
        val index = synchronized(requests) { requests.add(seen); requests.size - 1 }
        val answer = answer(seen, index) ?: throw IOException("offline")
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("").code(answer.status)
            .body(answer.body.toResponseBody())
            .apply { answer.retryAfter?.let { header("Retry-After", it.toString()) } }
            .build()
    }

    private val api = BasefyioApi.create(
        "android/0.1.0 (1)", "https://api.basefyio.com/api/".toHttpUrl(), RetryAfterInterceptor(now),
    ) { addInterceptor(stub) }

    val session = Session(api, store, scope, accessToken)
    val model = SessionModel(
        session, store, SignInCallback("https://app.basefyio.com"),
        DeviceDetails("Test phone", "Pixel 10", "16"), "0.1.0", scope,
    )

    /** Runs [action] on the main thread and waits until nothing is left to do. */
    fun run(action: suspend () -> Unit) = runBlocking {
        withContext(Dispatchers.Main) { action() }
        while (true) (scope.coroutineContext.job.children.firstOrNull() ?: break).join()
    }
}
