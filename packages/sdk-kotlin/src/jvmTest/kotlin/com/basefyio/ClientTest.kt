package com.basefyio

import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail

class ClientTest {
    private val fake = Fake()

    @Test fun baseUrlGetsTheApiPrefix() {
        assertEquals("https://a.test/api", normalizeBaseUrl("https://a.test"))
        assertEquals("https://a.test/api", normalizeBaseUrl("https://a.test/api/"))
        assertFailsWith<IllegalArgumentException> { normalizeBaseUrl("  ") }
        assertEquals("https://example.test/api", fake.client().apiUrl)
    }

    @Test fun refusesToStartWithoutAKey() {
        assertFailsWith<IllegalArgumentException> { BasefyioClient(url = "https://a.test", key = "") }
    }

    @Test fun storageAndSqlNeedAProjectId() = test {
        val c = fake.client(projectId = null)
        assertFailsWith<BasefyioException> { c.storage() }
        assertFailsWith<BasefyioException> { c.sql("select 1") }
        assertTrue(fake.requests.isEmpty())
    }

    @Test fun rpcAndSql() = test {
        fake.handler = { req ->
            if (req.url.encodedPath.endsWith("/sql/execute")) reply(200, mapOf("Content-Type" to "application/json"), """{"rows":[{"n":1}]}""")
            else reply(200, mapOf("Content-Type" to "application/json"), """[{"ok":true}]""")
        }
        val c = fake.client()
        val rows = c.rpc("my fn", mapOf("a" to 1))
        assertEquals(true, rows.first()["ok"]!!.jsonPrimitive.boolean)
        assertEquals("https://example.test/api/rest/v1/rpc/my%20fn", fake.requests[0].url.toString())
        assertEquals(1, fake.requests[0].json()["a"]!!.jsonPrimitive.int)
        val sql = c.sql("select $1::int as n", listOf(1))
        assertEquals(1, sql.first()["n"]!!.jsonPrimitive.int)
        assertEquals("p1", fake.last.json()["projectId"]!!.jsonPrimitive.content)
        assertEquals("[1]", fake.last.json()["params"].toString())
    }

    @Test fun errorsCarryTheStatusCodeAndJoinedMessages() = test {
        fake.json("""{"message":["a is required","b is invalid"],"code":"PGRST100","details":"near x"}""", status = 400)
        val e = try {
            fake.client().from("t").execute()
            fail("expected an error")
        } catch (e: BasefyioException) {
            e
        }
        assertEquals(400, e.status)
        assertEquals("PGRST100", e.code)
        assertEquals("a is required; b is invalid", e.message)
        assertEquals("near x", e.details)
    }

    @Test fun anErrorWithoutABodyFallsBackToTheStatus() = test {
        fake.reply(503, emptyMap(), "")
        val e = assertFailsWith<BasefyioException> { fake.client().from("t").execute() }
        assertEquals(503, e.status)
        assertTrue(e.message.contains("503"))
    }

    @Test fun aNetworkFailureHasNoStatus() = test {
        fake.fail(java.io.IOException("unreachable"))
        val e = assertFailsWith<BasefyioException> { fake.client().from("t").execute() }
        assertNull(e.status)
    }

    @Test fun formatValue() {
        assertEquals("null", formatValue(null))
        assertEquals("true", formatValue(true))
        assertEquals("7", formatValue(7))
        assertEquals("x", formatValue("x"))
    }

    @Test fun jsonOfTurnsPlainValuesIntoJson() {
        assertEquals("""{"a":1,"b":[true,null,"x"],"c":{"d":2.5}}""", jsonOf(mapOf("a" to 1, "b" to listOf(true, null, "x"), "c" to mapOf("d" to 2.5))).toString())
        assertFailsWith<IllegalArgumentException> { jsonOf(Any()) }
    }

    @Test fun clientWideHeadersAndTheKeyGoOnEveryRequest() = test {
        fake.json("[]")
        fake.client(headers = mapOf("X-App" to "demo", "apikey" to "other")).from("t").execute()
        assertEquals("demo", fake.last.header("X-App"))
        assertEquals(listOf(ANON_KEY), fake.last.headers.getAll("apikey"))
    }

    @Test fun downloadKeepsBytes() = test {
        val bytes = byteArrayOf(1, 2, 3, 0xff.toByte())
        fake.reply(200, mapOf("Content-Type" to "application/octet-stream"), bytes)
        assertContentEquals(bytes, fake.client().storage().from("b").download("x.bin"))
    }
}
