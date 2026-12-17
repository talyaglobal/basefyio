package com.basefyio

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.concurrent.thread
import kotlin.time.Duration.Companion.seconds

/**
 * The parts of the contract that depend on the HTTP engine, over a real loopback socket with the client's default
 * engine (OkHttp on the JVM): what goes on the wire, and chunks delivered as the server flushes them.
 */
class WireTest {
    private class Seen(val method: String, val uri: String, val headers: Map<String, List<String>>, val body: ByteArray) {
        fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, true) }?.value?.firstOrNull()
    }

    private val seen = Collections.synchronizedList(mutableListOf<Seen>())
    private val server: HttpServer = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        executor = Executors.newCachedThreadPool()
        start()
    }
    private var handler: (HttpExchange) -> Unit = { ex -> respond(ex, 200, "application/json", "{}") }

    init {
        server.createContext("/") { ex ->
            seen += Seen(ex.requestMethod, ex.requestURI.rawPath + (ex.requestURI.rawQuery?.let { "?$it" } ?: ""), ex.requestHeaders.toMap(), ex.requestBody.readBytes())
            try {
                handler(ex)
            } finally {
                ex.close()
            }
        }
    }

    private val client = BasefyioClient(url = "http://127.0.0.1:${server.address.port}", key = ANON_KEY)

    @AfterTest fun stop() {
        client.close()
        server.stop(0)
    }

    private fun respond(ex: HttpExchange, status: Int, type: String?, body: String, extra: Map<String, String> = emptyMap()) {
        type?.let { ex.responseHeaders.add("Content-Type", it) }
        extra.forEach { (k, v) -> ex.responseHeaders.add(k, v) }
        val bytes = body.encodeToByteArray()
        ex.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
        if (bytes.isNotEmpty()) ex.responseBody.write(bytes)
    }

    @Test fun headersQueryAndBodiesOnTheWire() = test {
        client.auth.setAccessToken("user-token")
        client.functions.invoke("hello/a b", query = mapOf("q" to "x&y=z+1"), headers = mapOf("apikey" to "evil", "X-Trace" to "t"))
        var r = seen.last()
        assertEquals("POST", r.method)
        assertEquals("/api/functions/v1/hello/a%20b?q=x%26y%3Dz%2B1", r.uri)
        assertEquals(listOf(ANON_KEY), r.headers.entries.first { it.key.equals("apikey", true) }.value)
        assertEquals("Bearer user-token", r.header("Authorization"))
        assertEquals("t", r.header("X-Trace"))
        assertNull(r.header("Content-Type"), "no body, no Content-Type")
        assertEquals(0, r.body.size)

        client.functions.invoke("f", body = FunctionBody.json(mapOf("name" to "Ada")))
        r = seen.last()
        assertEquals("application/json", r.header("Content-Type"))
        assertEquals("""{"name":"Ada"}""", r.body.decodeToString())

        client.functions.invoke("f", method = "GET", headers = mapOf("Content-Type" to "text/csv"))
        r = seen.last()
        assertEquals("GET", r.method)
        assertEquals("text/csv", r.header("Content-Type"), "a per-call Content-Type is sent even without a body")

        client.functions.invoke("f", body = FunctionBody.text("héllo"), headers = mapOf("authorization" to "Bearer mine"))
        r = seen.last()
        assertEquals("text/plain; charset=utf-8", r.header("Content-Type"))
        assertEquals("héllo", r.body.decodeToString())
        assertEquals("Bearer mine", r.header("Authorization"))
    }

    @Test fun relayAndHttpErrorsOverTheWire() = test {
        handler = { ex -> respond(ex, 429, "application/json", """{"code":"team_capacity","message":"busy"}""", mapOf("x-bf-relay-error" to "true")) }
        val relay = assertFailsWith<FunctionsRelayException> { client.functions.invoke("f") }
        assertEquals(RelayErrorCode.TEAM_CAPACITY, relay.code)
        assertEquals(429, relay.status)

        handler = { ex -> respond(ex, 500, "application/json", """{"error":"mine"}""") }
        val http = assertFailsWith<FunctionsHttpException> { client.functions.invoke("f") }
        assertEquals("""{"error":"mine"}""", http.response?.text)
        assertEquals(2, seen.size, "one request per call, no retries")
    }

    @Test fun streamChunksArriveAsTheServerFlushesThem() = test {
        val firstSeen = CountDownLatch(1)
        val secondSeen = CountDownLatch(1)
        handler = { ex ->
            ex.responseHeaders.add("Content-Type", "text/event-stream")
            ex.sendResponseHeaders(200, 0)
            val out = ex.responseBody
            out.write("tok1 ".encodeToByteArray()); out.flush()
            check(firstSeen.await(5, TimeUnit.SECONDS)) { "the client did not see the first chunk before the second was sent" }
            out.write("tok2 ".encodeToByteArray()); out.flush()
            check(secondSeen.await(5, TimeUnit.SECONDS))
            out.write("tok3".encodeToByteArray()); out.flush()
        }
        val stream = client.functions.stream("chat", body = FunctionBody.text("go"), timeout = 5.seconds)
        assertEquals(200, stream.status)
        val got = mutableListOf<String>()
        stream.chunks.collect { chunk ->
            got += chunk.decodeToString()
            when (got.joinToString("")) {
                "tok1 " -> firstSeen.countDown()
                "tok1 tok2 " -> secondSeen.countDown()
            }
        }
        assertEquals("tok1 tok2 tok3", got.joinToString(""))
        assertTrue(got.size >= 3, "each flush arrives as its own chunk: $got")
    }

    @Test fun aStreamCutShortIsATransportError() = test {
        // A raw socket: the answer promises 100 bytes, sends 10 and the connection is closed.
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { raw ->
            thread(isDaemon = true) {
                raw.accept().use { socket ->
                    val input = socket.getInputStream().bufferedReader()
                    while (input.readLine()?.isNotEmpty() == true) { /* request line and headers */ }
                    socket.getOutputStream().apply {
                        write("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 100\r\n\r\nonly ten b".encodeToByteArray())
                        flush()
                    }
                    Thread.sleep(200)
                }
            }
            BasefyioClient(url = "http://127.0.0.1:${raw.localPort}", key = ANON_KEY).use { c ->
                val stream = c.functions.stream("f", timeout = 5.seconds)
                val e = assertFailsWith<FunctionsTransportException>("a cut stream must not end normally") { stream.chunks.collect { } }
                assertFalse(e.isCancellation)
            }
        }
    }
}
