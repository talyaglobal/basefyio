package com.basefyio.app.feature.home

import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.strings.R as StringsR
import java.time.Instant
import java.util.Locale
import java.util.TimeZone
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** SPEC.md, sections 2 to 4. The texts themselves are checked on a device, in StatusCardTest. */
class StatusTextTest {
    @Test
    fun overallLineFollowsTheServerState() {
        val cases = fixtureCases("overall")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val state = ServiceState.from(case.getValue("server").jsonPrimitive.contentOrNull)
            assertEquals(case.getValue("state").jsonPrimitive.content, state.serverName)
            val name = case.getValue("key").jsonPrimitive.content.replace('.', '_')
            assertEquals(StringsR.string::class.java.getField(name).getInt(null), state.overallTitle)
        }
        assertEquals("one text per state", 4, ServiceState.entries.map { it.overallTitle }.distinct().size)
    }

    @Test
    fun availabilityIsRoundedDown() {
        val cases = fixtureCases("availability")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val percent = case.getValue("percent").jsonPrimitive.doubleOrNull
            listOf("en-US", "tr-TR").forEach { tag ->
                assertEquals(
                    case.getValue(tag).jsonPrimitive.content,
                    availabilityText(percent, Locale.forLanguageTag(tag)),
                )
            }
        }
    }

    @Test
    fun timeFollowsLocaleAndTimeZone() {
        val cases = fixtureCases("updated-time")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            fun field(name: String) = case.getValue(name).jsonPrimitive.content
            val text = timeText(
                Instant.parse(field("generatedAt")),
                Locale.forLanguageTag(field("locale")),
                TimeZone.getTimeZone(field("timeZone")),
            )
            // The space before AM and PM is a narrow no-break space.
            assertEquals(field("expected"), text.replace('\u202F', ' '))
        }
    }
}
