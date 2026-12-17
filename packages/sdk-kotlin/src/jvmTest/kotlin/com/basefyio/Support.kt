package com.basefyio

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.headersOf
import io.ktor.utils.io.ByteChannel
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.writeFully
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import java.util.Collections
import kotlin.time.Duration.Companion.seconds

/** Built at run time so that no key-shaped literal sits in the repository. */
val ANON_KEY: String = listOf("anon", "key").joinToString("-")

/** One request as the fake server saw it. */
class Recorded(
    val method: String,
    val url: Url,
    val headers: Headers,
    /** The Content-Type that goes on the wire: the body's own, or a header. */
    val contentType: String?,
    val body: ByteArray,
) {
    fun header(name: String): String? = if (name.equals(HttpHeaders.ContentType, true)) contentType else headers[name]
    fun json(): JsonObject = Json.parseToJsonElement(body.decodeToString()).jsonObject
    val query: Map<String, String> get() = url.parameters.entries().associate { it.key to it.value.first() }
}

/**
 * A fake server on Ktor's MockEngine: records requests and answers in one piece, in chunks released by the test,
 * with a transport failure, or never.
 */
class Fake {
    val requests: MutableList<Recorded> = Collections.synchronizedList(mutableListOf())

    @Volatile var handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData = { reply(200, emptyMap(), "") }

    /** The body of the last chunked answer, still open. */
    @Volatile var live: ByteChannel? = null

    /** True once a hanging request was cancelled by the client. */
    @Volatile var stopped: Boolean = false

    val engine: MockEngine = MockEngine { req ->
        requests += Recorded(
            method = req.method.value,
            url = req.url,
            headers = req.headers,
            contentType = req.body.contentType?.toString() ?: req.headers[HttpHeaders.ContentType],
            body = req.body.toByteArray(),
        )
        handler(req)
    }

    fun client(headers: Map<String, String> = emptyMap(), projectId: String? = "p1", autoRefresh: Boolean = true): BasefyioClient =
        BasefyioClient(
            url = "https://example.test",
            key = ANON_KEY,
            projectId = projectId,
            headers = headers,
            httpClient = HttpClient(engine),
            autoRefresh = autoRefresh,
        )

    val last: Recorded get() = requests.last()

    // Answer modes ----------------------------------------------------------------------------------------------

    fun ok(text: String = "{}", type: String = "application/json") {
        handler = { reply(200, mapOf("Content-Type" to type), text) }
    }

    fun reply(status: Int, headers: Map<String, String>, body: ByteArray) {
        handler = { reply(status, headers, body) }
    }

    fun reply(status: Int, headers: Map<String, String>, body: String) = reply(status, headers, body.encodeToByteArray())

    fun json(body: String, status: Int = 200) = reply(status, mapOf("Content-Type" to "application/json"), body)

    /** Headers and the first chunk now; the rest through [deliver], [releaseRest] or [failRest]. */
    fun chunks(status: Int, headers: Map<String, String>, first: String) {
        handler = {
            val ch = ByteChannel(autoFlush = true)
            live = ch
            ch.writeFully(first.encodeToByteArray())
            respond(ch, HttpStatusCode.fromValue(status), headersOf(headers))
        }
    }

    fun fail(error: Throwable) {
        handler = { throw error }
    }

    fun hang() {
        handler = {
            try {
                awaitCancellation()
            } finally {
                stopped = true
            }
        }
    }

    suspend fun deliver(text: String) {
        val ch = live!!
        ch.writeFully(text.encodeToByteArray())
        ch.flush()
    }

    suspend fun releaseRest(text: String) {
        deliver(text)
        live!!.flushAndClose()
    }

    fun failRest(error: Throwable) {
        live!!.cancel(error)
    }

    /** Whether the open chunked body was cancelled by the client. */
    val liveStopped: Boolean get() = live?.isClosedForWrite == true

    suspend fun waitUntil(what: () -> Boolean): Boolean {
        repeat(200) {
            if (what()) return true
            delay(10)
        }
        return what()
    }
}

fun MockRequestHandleScope.reply(status: Int, headers: Map<String, String>, body: ByteArray): HttpResponseData =
    respond(ByteReadChannel(body), HttpStatusCode.fromValue(status), headersOf(headers))

fun MockRequestHandleScope.reply(status: Int, headers: Map<String, String>, body: String): HttpResponseData =
    reply(status, headers, body.encodeToByteArray())

private fun headersOf(map: Map<String, String>): Headers = headersOf(*map.map { it.key to listOf(it.value) }.toTypedArray())

/** Run a test body with a watchdog, so a stream that stops delivering fails in seconds instead of hanging. */
fun test(body: suspend () -> Unit): Unit = runBlocking { withTimeout(20.seconds) { body() } }
