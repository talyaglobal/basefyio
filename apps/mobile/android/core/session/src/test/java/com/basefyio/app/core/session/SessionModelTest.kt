package com.basefyio.app.core.session

import com.basefyio.app.core.network.ApiException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** What the shared scenarios cannot express: requests at the same time, bodies and what outlives a launch. */
class SessionModelTest {
    @get:Rule val mainThread = MainThread()

    private fun signedInStore() = MemoryStore("refresh-1", "device-1")

    private val happy = { request: SeenRequest, _: Int ->
        when (request.line) {
            "POST /auth/mobile/start" -> StubAnswer.ok("login-started")
            "POST /auth/mobile/exchange" -> StubAnswer.ok("session")
            "POST /auth/refresh" -> StubAnswer.ok("refreshed")
            else -> StubAnswer.ok("bootstrap")
        }
    }

    private fun Harness.count(line: String) = requests.count { it.line == line }

    @Test
    fun requestsAtTheSameTimeShareOneRefresh() {
        val harness = Harness(signedInStore(), "access-1") { request, _ ->
            when {
                request.line == "POST /auth/refresh" -> {
                    // Long enough for every other request to be refused meanwhile.
                    Thread.sleep(200)
                    StubAnswer.ok("refreshed")
                }
                request.bearer == "access-2" -> StubAnswer.ok("bootstrap")
                else -> StubAnswer.error(401, "unauthorized")
            }
        }
        harness.run {
            harness.session.restore()
            val loads = List(8) { harness.scope.async { harness.session.sendAuthorized { bootstrap(it) } } }
            loads.forEach { assertEquals("ada@example.com", it.await().email) }
        }
        assertEquals(1, harness.count("POST /auth/refresh"))
        assertEquals(16, harness.count("GET /mobile/v1/bootstrap"))
    }

    @Test
    fun aFailedRefreshIsSharedToo() {
        val harness = Harness(signedInStore(), "access-1") { request, _ ->
            if (request.line == "POST /auth/refresh") {
                Thread.sleep(200)
                StubAnswer.error(503, "unavailable")
            } else {
                StubAnswer.error(401, "unauthorized")
            }
        }
        harness.run {
            harness.session.restore()
            val loads = List(8) {
                harness.scope.async { runCatching { harness.session.sendAuthorized { bootstrap(it) } } }
            }
            loads.forEach { assertEquals(503, (it.await().exceptionOrNull() as ApiException).status) }
        }
        assertEquals(1, harness.count("POST /auth/refresh"))
        assertEquals(Session.Phase.SIGNED_IN, harness.session.phase.value)
    }

    @Test
    fun aCallerThatGoesAwayDoesNotLoseTheNewRefreshToken() {
        val store = signedInStore()
        lateinit var cancel: () -> Unit
        val harness = Harness(store) { request, index ->
            if (request.line == "POST /auth/refresh") cancel()
            happy(request, index)
        }
        harness.run {
            harness.session.restore()
            val load = harness.scope.launch { harness.session.sendAuthorized { bootstrap(it) } }
            cancel = load::cancel
        }
        assertEquals("refresh-2", store[SessionItem.REFRESH_TOKEN])
        assertEquals(0, harness.count("GET /mobile/v1/bootstrap"))
    }

    @Test
    fun signInSendsTheNonceAndTheDevice() {
        val harness = Harness(MemoryStore(deviceId = "device-0"), answer = happy)
        val model = harness.model
        harness.run { model.start() }
        harness.run { model.signIn { model.onCallback("https://app.basefyio.com/mobile-callback?code=code-1") } }

        val start = harness.requests[0].body
        val exchange = harness.requests[1].body
        val device = exchange.getValue("device").jsonObject
        assertTrue(start.text("nonce")!!.matches(Regex("[0-9a-f]{64}")))
        assertEquals("android", start.text("platform"))
        assertEquals("Test phone", start.text("deviceName"))
        assertEquals("0.1.0", start.text("appVersion"))
        assertEquals(start.text("nonce"), exchange.text("nonce"))
        assertEquals("code-1", exchange.text("code"))
        assertEquals("device-0", device.text("id"))
        assertEquals("Pixel 10", device.text("model"))
        assertEquals("16", device.text("osVersion"))
        assertNotNull(device.text("timezone"))
        assertEquals("device-1", harness.store[SessionItem.DEVICE_ID])
        assertNull(harness.store[SessionItem.PENDING_NONCE])
        assertEquals(Session.Phase.SIGNED_IN, model.phase.value)
    }

    @Test
    fun everyNonceIsNewAndHas64HexCharacters() {
        val nonces = List(200) { makeNonce() }
        assertEquals(nonces.size, nonces.toSet().size)
        assertTrue(nonces.all { it.matches(Regex("[0-9a-f]{64}")) })
    }

    @Test
    fun onlyOneSignInRunsAtATime() {
        val harness = Harness(answer = happy)
        harness.run { harness.model.start() }
        harness.run {
            harness.model.signIn {}
            harness.model.signIn {}
        }
        assertEquals(1, harness.requests.size)
        assertEquals(SignInState.WaitingForBrowser, harness.model.uiState.value.signIn)
    }

    @Test
    fun aPageThatIsNoWebPageIsNotOpened() {
        val harness = Harness { _, _ -> StubAnswer(200, """{"authorizeUrl":"intent://x"}""") }
        harness.run { harness.model.start() }
        harness.run { harness.model.signIn { throw AssertionError("Opened") } }
        assertEquals(SignInState.Failed(SignInFailure.OTHER), harness.model.uiState.value.signIn)
    }

    /** Browsers without Auth Tab close first and send the link afterwards. */
    @Test
    fun theLinkMayComeAfterTheBrowserHasClosed() {
        val harness = Harness(answer = happy)
        harness.run { harness.model.start() }
        harness.run { harness.model.signIn { harness.model.onBrowserClosed() } }
        assertEquals(SignInState.Idle, harness.model.uiState.value.signIn)
        harness.run { harness.model.onCallback("https://app.basefyio.com/mobile-callback?code=code-1") }
        assertEquals(Session.Phase.SIGNED_IN, harness.model.phase.value)
    }

    /** Android may end the app while the browser is in front. */
    @Test
    fun theLinkMayStartANewProcess() {
        val store = MemoryStore()
        val first = Harness(store, answer = happy)
        first.run { first.model.start() }
        first.run { first.model.signIn {} }

        val second = Harness(store, answer = happy)
        // The link comes in before the activity is started.
        second.run { second.model.onCallback("https://app.basefyio.com/mobile-callback?code=code-1") }
        assertEquals(first.requests[0].body.text("nonce"), second.requests[0].body.text("nonce"))
        assertEquals(Session.Phase.SIGNED_IN, second.model.phase.value)
    }

    @Test
    fun aLinkThatNoSignInWaitsForIsIgnoredAndAUsedOneToo() {
        val harness = Harness { request, index ->
            if (request.line == "POST /auth/mobile/exchange") StubAnswer.error(404, "login_code_invalid") else happy(request, index)
        }
        harness.run { harness.model.start() }
        harness.run { harness.model.onCallback("https://app.basefyio.com/mobile-callback?code=stranger") }
        assertEquals(0, harness.requests.size)
        assertEquals(SignInState.Idle, harness.model.uiState.value.signIn)

        val link = "https://app.basefyio.com/mobile-callback?code=code-1"
        harness.run {
            harness.model.signIn {
                harness.model.onCallback(link)
                harness.model.onCallback(link)
            }
        }
        harness.run { harness.model.onCallback(link) }
        assertEquals(1, harness.count("POST /auth/mobile/exchange"))
    }

    @Test
    fun aLockedStorageIsNotASignOut() {
        val harness = Harness(signedInStore().apply { locked = true }, answer = happy)
        harness.run { harness.model.start() }
        assertEquals(Session.Phase.STARTING, harness.model.phase.value)
        harness.store.locked = false
        harness.run { harness.model.start() }
        assertEquals(Session.Phase.SIGNED_IN, harness.model.phase.value)
        assertTrue(harness.model.uiState.value.account is AccountState.Loaded)
    }

    @Test
    fun theSelectedTeamOutlivesALaunch() {
        val store = signedInStore()
        val first = Harness(store, answer = happy)
        assertNull(first.model.uiState.value.teamId)
        first.run { first.model.start() }
        assertEquals("team-1", first.model.uiState.value.teamId)
        first.run { first.model.selectTeam("team-2") }
        assertEquals("team-2", first.model.uiState.value.teamId)

        val second = Harness(store, answer = happy)
        second.run { second.model.start() }
        assertEquals("team-2", second.model.uiState.value.teamId)
    }

    @Test
    fun anOldVersionIsBlockedOnThePublicStatusToo() {
        val harness = Harness { _, _ -> StubAnswer.error(426, "upgrade_required") }
        harness.run { harness.model.start() }
        harness.run { runCatching { harness.model.platformStatus() } }
        assertEquals(Session.Phase.UPDATE_REQUIRED, harness.model.phase.value)
    }

    @Test
    fun aRouteIsLeftAloneOnlyAsLongAsRetryAfterSays() {
        var now = 0L
        val harness = Harness(signedInStore(), "access-1", now = { now }) { _, index ->
            if (index == 0) StubAnswer.error(429, "rate_limited", retryAfter = 30) else StubAnswer.ok("bootstrap")
        }
        harness.run { harness.model.start() }
        now = TimeUnit.SECONDS.toNanos(29)
        harness.run { harness.model.loadAccount() }
        assertEquals(AccountState.Failed, harness.model.uiState.value.account)
        assertEquals(1, harness.requests.size)
        now = TimeUnit.SECONDS.toNanos(30)
        harness.run { harness.model.loadAccount() }
        assertEquals(2, harness.requests.size)
        assertTrue(harness.model.uiState.value.account is AccountState.Loaded)
    }
}
