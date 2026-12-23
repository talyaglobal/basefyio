package com.basefyio.app.core.session

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** SPEC.md, sections 6 to 10: the scenarios both apps run. */
class SessionRulesTest {
    @get:Rule val mainThread = MainThread()

    @Test
    fun followsTheSharedScenarios() {
        val scenarios = cases("session-rules")
        assertTrue(scenarios.size > 60)
        scenarios.forEach(::run)
    }

    private fun run(scenario: JsonObject) {
        val name = scenario.text("name")
        val signedIn = scenario["signedIn"]?.jsonPrimitive?.boolean == true
        val expected = scenario.getValue("requests").jsonArray.map { it.jsonObject }
        val store = MemoryStore("refresh-1".takeIf { signedIn }, "device-1".takeIf { signedIn })
        // Checked at the end: a failed check in the stub would look like a failed request.
        val storedAtRequest = mutableListOf<String?>()
        val harness = Harness(store, scenario.text("accessToken")) { _, index ->
            storedAtRequest += store[SessionItem.REFRESH_TOKEN]
            val answer = expected.getOrNull(index)?.getValue("answer")?.jsonObject
            answer?.get("status")?.jsonPrimitive?.int?.let { status ->
                val body = answer.text("body")
                val code = answer.text("code")
                when {
                    body != null -> StubAnswer(status, fixture("api/$body"))
                    code != null -> StubAnswer.error(status, code, answer.text("retryAfter")?.toInt())
                    else -> StubAnswer(status, "<html></html>")
                }
            }
        }
        val model = harness.model

        when (val run = scenario.text("run")) {
            "load" -> harness.run { model.start() }
            "loadTwice" -> {
                harness.run { model.start() }
                harness.run { model.loadAccount() }
            }
            "signOut" -> {
                harness.run { harness.session.restore() }
                harness.run { model.signOut() }
            }
            "signIn" -> {
                harness.run { model.start() }
                harness.run {
                    model.signIn { page ->
                        assertTrue(page.startsWith("https://app.basefyio.com/mobile-authorize?state="))
                        val end = scenario.text("browser")!!
                        if (end == "closed") model.onBrowserClosed() else model.onCallback(end)
                    }
                }
            }
            else -> error("Unknown run $run")
        }

        fun <T> each(read: (JsonObject) -> T) = expected.map(read)
        assertEquals(name, each { it.text("expect") }, harness.requests.map { it.line })
        assertEquals(name, each { it.text("bearer") }, harness.requests.map { it.bearer })
        assertEquals(name, each { it.text("sends") }, harness.requests.map { it.body.text("refreshToken") })
        assertEquals(name, each { it.text("stored") }, storedAtRequest)

        val then = scenario.getValue("then").jsonObject
        val shown = model.uiState.value
        assertEquals(name, then.text("shows"), model.phase.value.name.camelCase())
        assertEquals(name, then.text("stored"), store[SessionItem.REFRESH_TOKEN])
        if (signedIn || then.text("stored") != null) assertEquals(name, "device-1", store[SessionItem.DEVICE_ID])
        assertEquals(name, then.text("signOut") ?: "idle", shown.signOut.name.camelCase())
        then.text("account")?.let { assertEquals(name, it, shown.account.name()) }
        then.text("signIn")?.let { assertEquals(name, it, shown.signIn.name()) }
    }

    private fun AccountState.name() = when (this) {
        AccountState.Loading -> "loading"
        AccountState.Failed -> "failed"
        is AccountState.Loaded -> "loaded"
    }

    private fun SignInState.name() = when (this) {
        SignInState.Idle -> "idle"
        SignInState.WaitingForBrowser -> "waitingForBrowser"
        SignInState.Exchanging -> "exchanging"
        SignInState.Denied -> "denied"
        is SignInState.Failed -> "failed.${reason.name.camelCase()}"
    }

    @Test
    fun minimumVersionIsComparedNumberByNumber() = cases("minimum-version").forEach {
        assertEquals(
            it.toString(),
            it.getValue("updateRequired").jsonPrimitive.boolean,
            isTooOld(it.text("current")!!, it.text("minimum")),
        )
    }

    @Test
    fun selectedTeamFollowsTheSharedCases() = cases("selected-team").forEach { case ->
        val teams = case.getValue("teams").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(case.text("name"), case.text("selected"), selectedTeam(teams, case.text("stored")))
    }
}

/** NO_SIGN_IN_METHOD is noSignInMethod in the fixtures. */
internal fun String.camelCase(): String =
    lowercase().split('_').mapIndexed { i, word -> if (i == 0) word else word.replaceFirstChar(Char::uppercase) }
        .joinToString("")
