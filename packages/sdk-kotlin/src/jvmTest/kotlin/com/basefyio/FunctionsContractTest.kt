package com.basefyio

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNamingStrategy
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

@Serializable
data class Greeting(val name: String, val n: Int? = null)

@Serializable
data class Snake(val userName: String)

/**
 * The Functions client contract v1: the same cases the JavaScript, Dart and Swift clients run
 * (packages/sdk-swift/Tests/BasefyioTests/FunctionsTests.swift, packages/sdk-dart/test/functions_test.dart), against
 * a fake server on Ktor's MockEngine. WireTest repeats the parts that depend on the engine over a real socket.
 */
class FunctionsContractTest {
    private val fake = Fake()

    private suspend fun failure(c: BasefyioClient): FunctionsException =
        try {
            c.functions.invoke("f")
            fail("expected a FunctionsException")
        } catch (e: FunctionsException) {
            e
        }

    // URL, name, method ----------------------------------------------------------------------------------------

    @Test fun urlHasNoProjectIdAndKeepsSubPathAndEncodesQuery() = test {
        fake.ok()
        fake.client().functions.invoke("hello/a b/c", query = mapOf("q" to "x&y=z+1", "a" to "é"))
        assertEquals("https://example.test/api/functions/v1/hello/a%20b/c?a=%C3%A9&q=x%26y%3Dz%2B1", fake.last.url.toString())
    }

    @Test fun noQueryMeansNoQuestionMark() = test {
        fake.ok()
        fake.client().functions.invoke("hello")
        assertEquals("https://example.test/api/functions/v1/hello", fake.last.url.toString())
    }

    @Test fun structurallyUnsafeNamesAreRejectedBeforeAnyRequest() = test {
        fake.ok()
        val c = fake.client()
        for (bad in listOf("", "/hello", "hello/", "a//b", ".", "..", "a/../b", "a/./b", "hello?x=1", "hello#frag")) {
            val e = assertFailsWith<IllegalArgumentException>(bad) { c.functions.invoke(bad) }
            assertTrue(e.message!!.contains("invalid function name"), bad)
        }
        assertTrue(fake.requests.isEmpty())
    }

    @Test fun methodsAndHeadersThatCouldSplitTheRequestAreRejectedBeforeAnyRequest() = test {
        fake.ok()
        val c = fake.client()
        for (bad in listOf("POST\r\nX-Evil: 1", "GET /x", "", "PO ST", "DELETE\n", "GE\u0000T")) {
            val e = assertFailsWith<IllegalArgumentException>(bad) { c.functions.invoke("f", method = bad) }
            assertTrue(e.message!!.contains("invalid method"), bad)
        }
        for ((name, value) in listOf("X-A" to "1\r\nX-Evil: 2", "X-B" to "line\nbreak", "X-C" to "nul\u0000", "Bad Name" to "v", "X-D\r\n" to "v", "" to "v")) {
            val e = assertFailsWith<IllegalArgumentException>(name) { c.functions.invoke("f", headers = mapOf(name to value)) }
            assertTrue(e.message!!.contains("invalid"), name)
        }
        assertTrue(fake.requests.isEmpty())
        // Ordinary headers and lower-case methods still go out.
        c.functions.invoke("f", method = "patch", headers = mapOf("X-Trace" to "a b; c=d"))
        assertEquals("PATCH", fake.last.method)
        assertEquals("a b; c=d", fake.last.header("X-Trace"))
    }

    @Test fun serverSlugRuleIsNotCheckedByTheClient() = test {
        fake.ok()
        fake.client().functions.invoke("UPPER_Case")
        assertEquals("/api/functions/v1/UPPER_Case", fake.last.url.encodedPath)
    }

    @Test fun defaultMethodIsPostAndOthersAreSent() = test {
        fake.ok()
        val c = fake.client()
        c.functions.invoke("f")
        assertEquals("POST", fake.last.method)
        for (m in listOf("GET", "PUT", "PATCH", "DELETE")) {
            c.functions.invoke("f", method = m)
            assertEquals(m, fake.last.method)
        }
    }

    // Headers --------------------------------------------------------------------------------------------------

    @Test fun apikeyIsAlwaysSentAndCannotBeOverridden() = test {
        fake.ok()
        fake.client(headers = mapOf("APIKEY" to "client-wide")).functions.invoke("f", headers = mapOf("apikey" to "evil", "ApiKey" to "evil2"))
        assertEquals(listOf(ANON_KEY), fake.last.headers.getAll("apikey"))
    }

    @Test fun noAuthorizationWithoutASession() = test {
        fake.ok()
        fake.client().functions.invoke("f")
        assertNull(fake.last.header("Authorization"))
    }

    @Test fun sessionBearerIsSentAndExplicitAuthorizationWins() = test {
        fake.ok()
        val c = fake.client()
        c.auth.setAccessToken("user-token")
        c.functions.invoke("f")
        assertEquals("Bearer user-token", fake.last.header("Authorization"))
        c.functions.invoke("f", headers = mapOf("authorization" to "Bearer other"))
        assertEquals(listOf("Bearer other"), fake.last.headers.getAll("Authorization"))
    }

    @Test fun perCallHeadersBeatClientWideHeaders() = test {
        fake.ok()
        fake.client(headers = mapOf("X-Trace" to "client", "X-Keep" to "yes")).functions.invoke("f", headers = mapOf("x-trace" to "call"))
        assertEquals(listOf("call"), fake.last.headers.getAll("X-Trace"))
        assertEquals("yes", fake.last.header("X-Keep"))
    }

    // Body -----------------------------------------------------------------------------------------------------

    @Test fun noBodyMeansNoBodyAndNoContentType() = test {
        fake.ok()
        fake.client().functions.invoke("f")
        assertEquals(0, fake.last.body.size)
        assertNull(fake.last.contentType)
    }

    @Test fun serializableBodyIsJson() = test {
        fake.ok()
        val c = fake.client()
        c.functions.invoke("f", body = FunctionBody.json(Greeting("Ada", 3)))
        assertEquals("application/json", fake.last.contentType)
        assertEquals(Greeting("Ada", 3), Json.decodeFromString<Greeting>(fake.last.body.decodeToString()))
        // Plain maps and lists are JSON too.
        c.functions.invoke("f", body = FunctionBody.json(mapOf("a" to 1, "b" to listOf(true, null))))
        assertEquals("""{"a":1,"b":[true,null]}""", fake.last.body.decodeToString())
    }

    @Test fun textBody() = test {
        fake.ok()
        fake.client().functions.invoke("f", body = FunctionBody.text("héllo"))
        assertEquals("text/plain; charset=utf-8", fake.last.contentType)
        assertEquals("héllo", fake.last.body.decodeToString())
    }

    @Test fun bytesBodyDefaultsToOctetStreamAndAcceptsAContentType() = test {
        fake.ok()
        val c = fake.client()
        val bytes = byteArrayOf(0, 1, 2, 255.toByte())
        c.functions.invoke("f", body = FunctionBody.bytes(bytes))
        assertEquals("application/octet-stream", fake.last.contentType)
        assertContentEquals(bytes, fake.last.body)
        c.functions.invoke("f", body = FunctionBody.bytes(bytes, contentType = "image/png"))
        assertEquals("image/png", fake.last.contentType)
    }

    @Test fun callerContentTypeWinsOverTheInferredOne() = test {
        fake.ok()
        val c = fake.client()
        c.functions.invoke("f", body = FunctionBody.json(Greeting("a")), headers = mapOf("content-type" to "application/vnd.x+json"))
        assertEquals("application/vnd.x+json", fake.last.contentType)
        c.functions.invoke("f", body = FunctionBody.text("x"), headers = mapOf("Content-Type" to "text/csv"))
        assertEquals("text/csv", fake.last.contentType)
    }

    // Success --------------------------------------------------------------------------------------------------

    @Test fun responseExposesStatusHeadersBytesTextAndDecode() = test {
        val body = """{"name":"Ada","n":7}"""
        fake.reply(201, mapOf("Content-Type" to "application/json", "X-Thing" to "v"), body)
        val res = fake.client().functions.invoke("f")
        assertEquals(201, res.status)
        assertEquals("v", res.header("x-thing"))
        assertEquals("v", res.header("X-THING"))
        assertNull(res.header("missing"))
        assertContentEquals(body.encodeToByteArray(), res.data)
        assertEquals(body, res.text)
        assertEquals(Greeting("Ada", 7), res.decode<Greeting>())
        assertEquals(7, res.json().jsonObject["n"]!!.jsonPrimitive.int)
    }

    @OptIn(ExperimentalSerializationApi::class)
    @Test fun invokeAsDecodesWithAnInjectedFormat() = test {
        fake.ok("""{"user_name":"ada"}""")
        val snake = Json { namingStrategy = JsonNamingStrategy.SnakeCase }
        val out = fake.client().functions.invokeAs<Snake>("f", body = FunctionBody.json(Greeting("x")), format = snake)
        assertEquals("ada", out.userName)
        fake.ok("""{"name":"Zed","n":1}""")
        val plain: Greeting = fake.client().functions.invokeAs("f")
        assertEquals(Greeting("Zed", 1), plain)
    }

    @Test fun binaryBodyIsKeptIntact() = test {
        val bytes = byteArrayOf(0xff.toByte(), 0x00, 0xfe.toByte())
        fake.reply(200, mapOf("Content-Type" to "application/octet-stream"), bytes)
        val res = fake.client().functions.invoke("f")
        assertContentEquals(bytes, res.data)
        assertNull(res.text)
    }

    @Test fun valueViewFollowsTheContentType() {
        val json = FunctionResponse(200, mapOf("content-type" to "Application/JSON; charset=utf-8"), """{"a":1}""".encodeToByteArray())
        assertEquals(1, assertIs<FunctionValue.Json>(json.value).element.jsonObject["a"]!!.jsonPrimitive.int)
        val text = FunctionResponse(200, mapOf("Content-Type" to "TEXT/plain"), "hi".encodeToByteArray())
        assertEquals("hi", assertIs<FunctionValue.Text>(text.value).text)
        val sse = FunctionResponse(200, mapOf("Content-Type" to "text/event-stream"), "data: x".encodeToByteArray())
        assertIs<FunctionValue.Text>(sse.value)
        val png = byteArrayOf(0x89.toByte(), 0x50, 0xff.toByte())
        val image = FunctionResponse(200, mapOf("Content-Type" to "image/png"), png)
        assertContentEquals(png, assertIs<FunctionValue.Bytes>(image.value).bytes)
        assertIs<FunctionValue.Bytes>(FunctionResponse(200, data = "x".encodeToByteArray()).value, "no content type means bytes")
        // A body that does not fit its declared type stays available as bytes.
        val bad = FunctionResponse(200, mapOf("Content-Type" to "application/json"), "not json".encodeToByteArray())
        assertIs<FunctionValue.Bytes>(bad.value, "invalid json falls back to bytes")
        val badText = FunctionResponse(200, mapOf("Content-Type" to "text/plain"), byteArrayOf(0xff.toByte(), 0xfe.toByte()))
        assertIs<FunctionValue.Bytes>(badText.value, "invalid utf-8 falls back to bytes")
    }

    @Test fun valueViewOnAnInvokedResponse() = test {
        fake.ok("[1,2]")
        val res = fake.client().functions.invoke("f")
        val arr = assertIs<JsonArray>(assertIs<FunctionValue.Json>(res.value).element)
        assertEquals(listOf(1, 2), arr.map { it.jsonPrimitive.int })
    }

    // Errors ---------------------------------------------------------------------------------------------------

    @Test fun relayErrorByBfHeaderCarriesCodeAndMessage() = test {
        fake.reply(404, mapOf("x-bf-relay-error" to "true", "Content-Type" to "application/json"), """{"code":"function_not_found","message":"No such function"}""")
        val e = assertIs<FunctionsRelayException>(failure(fake.client()))
        assertEquals(FunctionsErrorKind.RELAY, e.kind)
        assertEquals(RelayErrorCode.FUNCTION_NOT_FOUND, e.code)
        assertEquals("No such function", e.message)
        assertEquals(404, e.status)
        assertEquals(404, e.response?.status)
        // It is a BasefyioException, so one catch handles every failure of the package.
        val base: BasefyioException = e
        assertEquals("function_not_found", base.code)
    }

    @Test fun relayErrorByXRelayErrorHeaderInAnyCase() = test {
        for (name in listOf("x-relay-error", "X-Relay-Error", "X-RELAY-ERROR", "X-Bf-Relay-Error")) {
            fake.reply(504, mapOf(name to "true"), """{"code":"function_timeout","message":"too slow"}""")
            val e = failure(fake.client())
            assertEquals(FunctionsErrorKind.RELAY, e.kind, name)
            assertEquals(RelayErrorCode.FUNCTION_TIMEOUT, e.code, name)
        }
    }

    @Test fun relayCodesSuchAsTeamCapacityAndRateLimitedAreTyped() = test {
        for ((status, code) in listOf(429 to RelayErrorCode.TEAM_CAPACITY, 429 to RelayErrorCode.RATE_LIMITED, 429 to RelayErrorCode.QUOTA_EXCEEDED, 502 to RelayErrorCode.FUNCTION_CRASHED)) {
            fake.reply(status, mapOf("x-bf-relay-error" to "true", "Retry-After" to "3"), """{"code":"$code","message":"m"}""")
            val e = assertIs<FunctionsRelayException>(failure(fake.client()))
            assertEquals(code, e.code)
            assertEquals("3", e.response?.header("retry-after"))
        }
    }

    @Test fun relayErrorWithANonJsonBodyIsStillRelay() = test {
        fake.reply(502, mapOf("x-bf-relay-error" to "true", "Content-Type" to "text/html"), "<h1>Bad gateway</h1>")
        val e = failure(fake.client())
        assertEquals(FunctionsErrorKind.RELAY, e.kind)
        assertNull(e.code)
        assertEquals(502, e.status)
        assertEquals("<h1>Bad gateway</h1>", e.response?.text)
        assertTrue(e.message.isNotEmpty())
    }

    @Test fun relayHeaderNotTrueIsNotRelay() = test {
        fake.reply(500, mapOf("x-bf-relay-error" to "false"), "boom")
        assertIs<FunctionsHttpException>(failure(fake.client()))
    }

    @Test fun functionsOwn404And500AreHttpWithTheBodyIntact() = test {
        for (status in listOf(404, 500)) {
            val body = """{"error":"mine","extra":[1,2]}"""
            fake.reply(status, mapOf("Content-Type" to "application/json", "X-Mine" to "1"), body)
            val e = assertIs<FunctionsHttpException>(failure(fake.client()))
            assertEquals(FunctionsErrorKind.HTTP, e.kind)
            assertEquals(status, e.status)
            assertEquals(status, e.response?.status)
            assertEquals(body, e.response?.text)
            assertEquals("1", e.response?.header("x-mine"))
            assertEquals("mine", e.message)
        }
    }

    @Test fun transportFailureIsTransportAndNotRetried() = test {
        fake.fail(IOException("connection refused"))
        val e = assertIs<FunctionsTransportException>(failure(fake.client()))
        assertEquals(FunctionsErrorKind.TRANSPORT, e.kind)
        assertNull(e.status)
        assertNull(e.response)
        assertFalse(e.isCancellation)
        assertEquals(1, fake.requests.size, "no retries")
    }

    @Test fun defaultTimeoutIs150SecondsAndAPerCallTimeoutIsUsed() = test {
        assertEquals(150.seconds, FunctionsClient.DEFAULT_TIMEOUT)
        fake.hang()
        val started = System.nanoTime()
        val e = try {
            fake.client().functions.invoke("f", timeout = 200.milliseconds)
            fail("expected a timeout")
        } catch (e: FunctionsTransportException) {
            e
        }
        assertFalse(e.isCancellation)
        assertTrue((System.nanoTime() - started) / 1_000_000 < 5_000)
        assertTrue(fake.waitUntil { fake.stopped }, "a timed out call must cancel the request")
    }

    @Test fun cancellationCancelsTheRequest() = test {
        fake.hang()
        val c = fake.client()
        coroutineScope {
            val call = async { c.functions.invoke("f") }
            assertTrue(fake.waitUntil { fake.requests.isNotEmpty() })
            call.cancel()
            assertFailsWith<CancellationException> { call.await() }
        }
        assertTrue(fake.waitUntil { fake.stopped }, "the request must be cancelled")
    }

    // Streaming ------------------------------------------------------------------------------------------------

    @Test fun streamYieldsTheFirstChunkBeforeTheBodyIsComplete() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val stream = fake.client().functions.stream("f", body = FunctionBody.text("go"), timeout = 5.seconds)
        assertEquals("POST", fake.last.method)
        assertEquals(ANON_KEY, fake.last.header("apikey"))
        assertEquals(200, stream.status)
        assertEquals("text/event-stream", stream.header("Content-Type"))
        val seen = mutableListOf<String>()
        stream.chunks.collect { chunk ->
            seen += chunk.decodeToString()
            // The body is still open after the first chunk: finish it now.
            if (seen.size == 1) fake.releaseRest("data: two\n\n")
        }
        assertEquals(listOf("data: one\n\n", "data: two\n\n"), seen)
    }

    @Test fun streamNon2xxIsReadToTheEndAndRaisedAsRelayOrHttp() = test {
        fake.reply(429, mapOf("x-bf-relay-error" to "true"), """{"code":"rate_limited","message":"slow down"}""")
        val relay = assertFailsWith<FunctionsRelayException> { fake.client().functions.stream("f", timeout = 5.seconds) }
        assertEquals("rate_limited", relay.code)
        fake.reply(500, mapOf("Content-Type" to "text/plain"), "own failure")
        val http = assertFailsWith<FunctionsHttpException> { fake.client().functions.stream("f", timeout = 5.seconds) }
        assertEquals("own failure", http.response?.text)
    }

    @Test fun streamTransportFailureIsTransport() = test {
        fake.fail(IOException("cannot connect to host"))
        val e = assertFailsWith<FunctionsTransportException> { fake.client().functions.stream("f", timeout = 5.seconds) }
        assertFalse(e.isCancellation)
    }

    @Test fun streamTimeoutCoversTheWaitForHeadersOnly() = test {
        // Never answers: the timeout must fire while waiting for headers.
        fake.hang()
        val started = System.nanoTime()
        val e = assertFailsWith<FunctionsTransportException> { fake.client().functions.stream("f", timeout = 200.milliseconds) }
        assertFalse(e.isCancellation)
        assertTrue((System.nanoTime() - started) / 1_000_000 < 5_000)
        assertTrue(fake.waitUntil { fake.stopped }, "a timed out wait must cancel the request")

        // Answers at once, then stays silent for longer than the timeout: the body must not be cut off.
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val stream = fake.client().functions.stream("f", timeout = 200.milliseconds)
        val seen = mutableListOf<String>()
        stream.chunks.collect { chunk ->
            seen += chunk.decodeToString()
            if (seen.size == 1) {
                delay(600)
                fake.releaseRest("data: two\n\n")
            }
        }
        assertEquals(listOf("data: one\n\n", "data: two\n\n"), seen)
    }

    // Stream cancellation --------------------------------------------------------------------------------------

    @Test fun stoppingTheCollectionEarlyStopsTheRequest() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val s = fake.client().functions.stream("f", timeout = 5.seconds)
        assertEquals("data: one\n\n", s.chunks.first().decodeToString())
        assertTrue(fake.waitUntil { fake.liveStopped }, "first() must stop the request")
    }

    @Test fun closingAStreamThatWasNeverCollectedStopsTheRequest() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        fake.client().functions.stream("f", timeout = 5.seconds).use { }
        assertTrue(fake.waitUntil { fake.liveStopped }, "close() must stop the request")
    }

    @Test fun cancellingTheCollectorStopsTheRequest() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val s = fake.client().functions.stream("f", timeout = 5.seconds)
        var n = 0
        coroutineScope {
            val job = launch { s.chunks.collect { n++ } }
            assertTrue(fake.waitUntil { n == 1 })
            job.cancel()
        }
        assertEquals(1, n)
        assertTrue(fake.waitUntil { fake.liveStopped }, "cancelling the collector must stop the request")
    }

    /** Contract: chunks arrive as they are sent, without a line feed and without waiting for a buffer to fill. */
    @Test fun chunksWithoutLineFeedsArriveOneByOneBeforeTheLastIsSent() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/plain"), first = "tok1 ")
        val stream = fake.client().functions.stream("f", timeout = 5.seconds)
        var lastSent = false
        val seen = mutableListOf<String>()
        stream.chunks.collect { chunk ->
            seen += chunk.decodeToString()
            when (seen.size) {
                1 -> {
                    assertFalse(lastSent, "the first chunk must arrive before the last is sent")
                    delay(100)
                    fake.deliver("tok2 ")
                }
                2 -> {
                    assertFalse(lastSent)
                    delay(100)
                    lastSent = true
                    fake.releaseRest("tok3")
                }
            }
        }
        assertEquals(listOf("tok1 ", "tok2 ", "tok3"), seen)
    }

    @Test fun streamCutByConnectionLossThrowsTransport() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val stream = fake.client().functions.stream("f", timeout = 5.seconds)
        val e = assertFailsWith<FunctionsTransportException>("a cut stream must not end normally") {
            stream.chunks.collect { fake.failRest(IOException("network connection lost")) }
        }
        assertFalse(e.isCancellation)
    }

    @Test fun streamCancelledWhileBeingReadThrowsACancellationTransportError() = test {
        fake.chunks(200, mapOf("Content-Type" to "text/event-stream"), first = "data: one\n\n")
        val stream = fake.client().functions.stream("f", timeout = 5.seconds)
        var n = 0
        val e = assertFailsWith<FunctionsTransportException> {
            stream.chunks.collect {
                n++
                stream.cancel()
                yield()
            }
        }
        assertEquals(1, n)
        assertTrue(e.isCancellation)
    }

    // Contract clarifications ----------------------------------------------------------------------------------

    @Test fun emptyOrBlankPerCallAuthorizationIsIgnored() = test {
        fake.ok()
        val c = fake.client()
        c.functions.invoke("f", headers = mapOf("Authorization" to "  "))
        assertNull(fake.last.header("Authorization"))
        c.auth.setAccessToken("user-token")
        for (value in listOf("", "   ", "\t")) {
            c.functions.invoke("f", headers = mapOf("authorization" to value))
            assertEquals(listOf("Bearer user-token"), fake.last.headers.getAll("Authorization"), "value: '$value'")
        }
    }

    @Test fun relayCodeMissingNullOrNumeric() = test {
        val relay = mapOf("x-bf-relay-error" to "true")
        fake.reply(502, relay, """{"message":"no code"}""")
        var e = failure(fake.client())
        assertEquals(FunctionsErrorKind.RELAY, e.kind)
        assertNull(e.code)
        assertEquals("no code", e.message)
        fake.reply(502, relay, """{"code":null,"message":"null code"}""")
        e = failure(fake.client())
        assertNull(e.code)
        fake.reply(502, relay, """{"code":1042,"message":"numeric"}""")
        e = failure(fake.client())
        assertEquals("1042", e.code)
    }

    @Test fun noBodyMeansNoContentTypeEvenWithAClientWideOne() = test {
        fake.ok()
        val c = fake.client(headers = mapOf("Content-Type" to "application/xml", "X-Keep" to "yes"))
        c.functions.invoke("f")
        assertNull(fake.last.contentType)
        assertEquals("yes", fake.last.header("X-Keep"))
        c.functions.invoke("f", headers = mapOf("content-type" to "text/csv"))
        assertEquals("text/csv", fake.last.contentType)
        c.functions.invoke("f", body = FunctionBody.text("x"))
        assertEquals("text/plain; charset=utf-8", fake.last.contentType)
    }

    @Test fun functionsNeedsNoProjectId() = test {
        fake.ok()
        val c = fake.client(projectId = null)
        assertNull(c.projectId)
        c.functions.invoke("f")
        assertFailsWith<BasefyioException> { c.storage() }
    }
}
