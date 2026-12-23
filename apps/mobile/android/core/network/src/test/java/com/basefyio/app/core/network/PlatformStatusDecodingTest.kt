package com.basefyio.app.core.network

import java.time.Instant
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** SPEC.md, section 1. The fixtures are in apps/mobile/fixtures, shared with the iOS app. */
class PlatformStatusDecodingTest {
    private fun decode(json: String) = BasefyioApi.json.decodeFromString<PlatformStatus>(json)

    private fun fixture(name: String) = requireNotNull(javaClass.getResource("/$name.json")).readText()

    @Test
    fun decodesTheRecordedPayload() {
        val status = decode(fixture("platform-status"))

        assertEquals(ServiceState.OPERATIONAL, status.overall)
        assertNotNull(status.generatedAt)
        assertEquals(
            listOf("api", "dashboard", "auth", "database", "storage", "realtime"),
            status.components.map { it.id },
        )
        assertEquals(StatusComponent("api", "API", ServiceState.OPERATIONAL, 99.841), status.components.first().copy(days = emptyList()))
        status.components.forEach { assertEquals(it.id, 2, it.days.size) }
    }

    @Test
    fun decodingFollowsTheSharedCases() {
        val cases = BasefyioApi.json.parseToJsonElement(fixture("status-decoding")).jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val name = case.getValue("name").jsonPrimitive.content
            val payload = case.getValue("payload").toString()
            val expected = case.getValue("expected")
            if (expected is JsonNull) {
                assertThrows(name, SerializationException::class.java) { decode(payload) }
            } else {
                assertEquals(name, status(expected.jsonObject), decode(payload))
            }
        }
    }

    @Test
    fun rejectsWhatIsNotJson() {
        assertThrows(SerializationException::class.java) { decode("<html></html>") }
    }

    private fun status(expected: JsonObject) = PlatformStatus(
        overall = state(expected),
        generatedAt = expected.getValue("generatedAt").jsonPrimitive.longOrNull?.let(Instant::ofEpochSecond),
        components = expected.getValue("components").jsonArray.map { it.jsonObject }.map {
            StatusComponent(
                id = it.getValue("id").jsonPrimitive.content,
                label = it.getValue("label").jsonPrimitive.content,
                state = state(it, "state"),
                availability30d = it.getValue("availability").jsonPrimitive.doubleOrNull,
            )
        },
    )

    private fun state(item: JsonObject, key: String = "overall") =
        ServiceState.entries.single { it.serverName == item.getValue(key).jsonPrimitive.content }
}
