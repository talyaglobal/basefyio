package com.basefyio.app.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class PlatformStatusDecodingTest {
    private fun decode(json: String) = BasefyioApi.json.decodeFromString<PlatformStatus>(json)

    private fun fixture() = requireNotNull(javaClass.getResource("/platform-status.json")).readText()

    @Test
    fun decodesARecordedProductionPayload() {
        val status = decode(fixture())

        assertEquals(ServiceState.OPERATIONAL, status.overallState)
        assertEquals(listOf("API", "Dashboard"), status.components.map { it.label })
        assertNotNull(status.components.first().last30d?.availabilityPct)
    }

    @Test
    fun unknownStatesAndKeysDoNotFail() {
        val status = decode(
            """{"overall":"on_fire","later":{"a":1},"components":[{"label":"API","state":"paused","x":[]}]}""",
        )

        assertEquals(ServiceState.UNKNOWN, status.overallState)
        assertEquals(ServiceState.UNKNOWN, status.components.single().serviceState)
    }

    @Test
    fun missingAndNullFieldsDoNotFail() {
        val empty = decode("{}")
        val sparse = decode("""{"overall":null,"components":[{"label":null,"last30d":null},{"last30d":{}}]}""")

        assertEquals(ServiceState.UNKNOWN, empty.overallState)
        assertEquals(emptyList<StatusComponent>(), empty.components)
        assertEquals("", sparse.components[0].label)
        assertNull(sparse.components[1].last30d?.availabilityPct)
    }
}
