package com.basefyio.app.core.network

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** SPEC.md, section 9. The fixtures are in apps/mobile/fixtures, shared with the iOS app. */
class AccountTest {
    private fun decode(json: String) = BasefyioApi.json.decodeFromString<Account>(json)

    private fun fixture(name: String) = requireNotNull(javaClass.getResource("/$name.json")).readText()

    @Test
    fun readsTheSharedCases() {
        val cases = BasefyioApi.json.parseToJsonElement(fixture("bootstrap-decoding")).jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val name = case.getValue("name").jsonPrimitive.content
            val payload = case.getValue("payload").toString()
            val expected = case.getValue("expected")
            if (expected is JsonNull) {
                assertThrows(name, SerializationException::class.java) { decode(payload) }
                return@forEach
            }
            val account = decode(payload)
            fun list(key: String) = expected.jsonObject.getValue(key).jsonArray
            assertEquals(name, expected.jsonObject.getValue("email").jsonPrimitive.content, account.email)
            assertEquals(name, expected.jsonObject.getValue("name").jsonPrimitive.contentOrNull, account.name)
            assertEquals(
                name,
                list("teams").map { team -> team.jsonArray.map { it.jsonPrimitive.content } },
                account.teams.map { listOf(it.id, it.name, it.role.name) },
            )
            assertEquals(name, list("features").map { it.jsonPrimitive.content }, account.features.sorted())
        }
    }

    @Test
    fun readsTheAnswerOfTheContract() {
        val account = decode(fixture("api/bootstrap"))
        assertEquals("Ada Example", account.name)
        assertEquals(listOf(TeamRole.OWNER, TeamRole.MEMBER), account.teams.map { it.role })
        assertEquals(setOf("mobileIncidents"), account.features)
        assertEquals("0.0.0", account.minimumVersion)
    }
}
