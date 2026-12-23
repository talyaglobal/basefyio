package com.basefyio.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.basefyio.app.core.design.BasefyioTheme
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.session.DeviceDetails
import com.basefyio.app.core.session.KeystoreStore
import com.basefyio.app.core.session.Session
import com.basefyio.app.core.session.SessionItem
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SessionStore
import com.basefyio.app.core.session.SignInBrowser
import com.basefyio.app.core.session.SignInCallback
import com.basefyio.app.core.workspace.WorkspaceModel
import com.basefyio.app.feature.home.HomeViewModel
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Signing in and out against a server on the device, with the real encrypted storage. Only the browser is replaced.
 * The same flows as the UI tests of the iOS app.
 */
@RunWith(AndroidJUnit4::class)
class SessionFlowTest {
    @get:Rule val compose = createComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val server = MockWebServer()
    private val scope = MainScope()
    private val storeName = "test-${UUID.randomUUID()}"
    private val store = KeystoreStore.create(context, storeName)

    /** Routes that answer something else than success, by the last part of the path; each answer is used once. */
    private val failures = mutableMapOf<String, MockResponse>()

    @Before
    fun startServer() {
        assumeTrue(Locale.getDefault().language == "en")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val route = request.url.pathSegments.last()
                synchronized(failures) { failures.remove(route) }?.let { return it }
                return MockResponse(body = answers.getValue(route))
            }
        }
        server.start()
    }

    @After
    fun stopServer() {
        scope.cancel()
        server.close()
        file(storeName).delete()
    }

    private fun file(name: String) = File(context.filesDir, "datastore/$name.preferences_pb")

    private val answers = mapOf(
        "public" to """{"overall":"operational","generatedAt":"2026-12-23T12:05:30.000Z","components":[]}""",
        "start" to """{"state":"1","authorizeUrl":"https://app.basefyio.com/mobile-authorize?state=1"}""",
        "exchange" to """{"deviceId":"device-1","accessToken":"a","refreshToken":"r","expiresIn":300,"tokenType":"Bearer"}""",
        "refresh" to """{"accessToken":"b","refreshToken":"s","expiresIn":300}""",
        "bootstrap" to """
            {"minimumVersions":{"ios":"0.0.0","android":"0.0.0"},"features":{},
             "user":{"id":"user-1","email":"ada@example.com","name":"Ada Example"},
             "teams":[{"id":"team-1","name":"Acme","role":"OWNER"},{"id":"team-2","name":"Side project","role":"MEMBER"}]}
        """,
        "home" to """{"projects":{"active":1}}""",
        "projects" to """{"projects":[{"id":"p-1","name":"One","slug":"one","status":"ACTIVE"}]}""",
        "p-1" to """{"id":"p-1","name":"One","slug":"one","status":"ACTIVE","canManage":true}""",
        "device-1" to """{"sessionEnded":true}""",
    )

    private fun failure(status: Int, code: String) =
        MockResponse(code = status, body = """{"statusCode":$status,"code":"$code","message":"…"}""")

    private fun model(store: SessionStore = this.store): SessionModel {
        val api = BasefyioApi.create("android/0.1.0 (1)", server.url("/api/"))
        return SessionModel(
            Session(api, store, scope), store, SignInCallback("https://app.basefyio.com"),
            DeviceDetails("Test phone", "Pixel 10", "16"), "0.1.0", scope,
        )
    }

    /** Shows the app; [callback] is where the browser ends. */
    private fun show(callback: String = "code=code-1", signedIn: Boolean = false): SessionModel {
        if (signedIn) runBlocking {
            store.write(SessionItem.REFRESH_TOKEN, "r")
            store.write(SessionItem.DEVICE_ID, "device-1")
        }
        val model = model()
        val browser = SignInBrowser { model.onCallback("https://app.basefyio.com/mobile-callback?$callback") }
        val home = HomeViewModel(model::platformStatus)
        val workspace = WorkspaceModel(model.workspace, planned = null, scope)
        compose.setContent { BasefyioTheme { BasefyioApp(model, workspace, home, browser) } }
        compose.runOnUiThread { model.start() }
        return model
    }

    private fun openAccount() = compose.awaitTag("tab.account").performClick()

    private fun signOut() {
        compose.onNodeWithTag("account.signOut").performScrollTo().performClick()
        compose.onNodeWithText("Sign out of this device?").assertIsDisplayed()
        compose.onNodeWithTag("account.signOutConfirm").performClick()
    }

    @Test
    fun signInShowsTheAccountAndSignOutLeavesIt() {
        show()
        compose.awaitTag("signIn.signIn")
        screenshot("android-signin-default")
        compose.onNodeWithTag("signIn.signIn").performClick()

        openAccount()
        compose.awaitTag("account.name").assertTextEquals("Ada Example")
        compose.onNodeWithTag("account.email").assertTextEquals("ada@example.com")
        compose.onNodeWithTag("account.version").assertTextEquals("Version 0.1.0 (1)")
        compose.onNodeWithTag("account.team.team-1").assertIsSelected()
        compose.onNodeWithTag("account.team.team-2").performClick().assertIsSelected()
        compose.onNodeWithTag("account.team.team-1").assertIsNotSelected()
        
        compose.onNodeWithTag("account.signOut").performScrollTo().performClick()
        compose.onNodeWithTag("account.signOutCancel").performClick()
        compose.onNodeWithTag("account.name").assertIsDisplayed()

        signOut()
        compose.awaitTag("signIn.signIn")
        compose.onNodeWithTag("tab.account").assertDoesNotExist()
    }

    @Test
    fun denySaysSo() {
        show(callback = "error=access_denied")
        compose.awaitTag("signIn.createAccount").performClick()
        compose.awaitTag("signIn.denied")
            .assertTextEquals("Sign-in was cancelled. This device has no access to your account.")
        compose.onNodeWithTag("signIn.signIn").assertIsDisplayed()
    }

    @Test
    fun aFailedSignInOffersRetry() {
        failures["start"] = failure(503, "unavailable")
        show()
        compose.awaitTag("signIn.signIn").performClick()
        compose.awaitTag("signIn.failed")
            .assertTextEquals("basefyio is not available right now. Try again in a few minutes.")
        screenshot("android-signin-failed")
        compose.onNodeWithTag("signIn.retry").performClick()
        compose.awaitTag("tab.home")
    }

    @Test
    fun aFailedSignOutKeepsTheUserSignedIn() {
        failures["device-1"] = failure(503, "unavailable")
        show(signedIn = true)
        openAccount()
        compose.awaitTag("account.name")
        signOut()
        compose.awaitTag("account.signOutFailed").assertTextEquals("Could not sign out")
        compose.onNodeWithTag("account.name").assertIsDisplayed()
        compose.onNodeWithTag("account.signOutRetry").performClick()
        compose.awaitTag("signIn.signIn")
    }

    @Test
    fun anOldVersionIsBlocked() {
        failures["bootstrap"] = failure(426, "upgrade_required")
        show(signedIn = true)
        compose.awaitTag("update.title").assertTextEquals("Update required")
        compose.onNodeWithTag("tab.home").assertDoesNotExist()
        screenshot("android-update-required")
    }

    @Test
    fun theOtherTabsSayThatTheyAreNotBuiltYet() {
        show(signedIn = true)
        compose.awaitTag("tab.home").assertIsSelected()
        compose.awaitTag("home.projects.count").assertTextEquals("1 project")
        mapOf(
            "tab.inbox" to "Notifications are not available in this version yet.",
            "tab.usage" to "Plan and usage are not available in this version yet.",
        ).forEach { (tab, text) ->
            compose.onNodeWithTag(tab).performClick()
            compose.onNodeWithText(text).assertIsDisplayed()
        }
    }

    @Test
    fun aProjectHasNoActionWhileTheServerCannotDoIt() {
        show(signedIn = true)
        compose.awaitTag("home.project.one").performClick()
        compose.awaitTag("project.state").assertTextEquals("Active")
        compose.awaitTag("project.copySlug")
        compose.onNodeWithTag("project.sleep").assertDoesNotExist()
        compose.onNodeWithTag("project.back").performClick()
        compose.awaitTag("home.projects.count")
    }

    @Test
    fun projectsThatCannotBeLoadedOfferRetry() {
        failures["home"] = failure(503, "unavailable")
        show(signedIn = true)
        compose.awaitTag("home.loadFailed").assertTextEquals("Could not load your projects")
        compose.onNodeWithTag("home.retry").performClick()
        compose.awaitTag("home.projects.count")
    }

    @Test
    fun theStorageIsEncryptedAndForgetsWhatCannotBeRead() = runBlocking {
        store.write(SessionItem.REFRESH_TOKEN, "secret-refresh-token")
        store.write(SessionItem.DEVICE_ID, "device-1")
        assertEquals("secret-refresh-token", store.read(SessionItem.REFRESH_TOKEN))
        assertFalse(file(storeName).readText(Charsets.ISO_8859_1).contains("secret-refresh-token"))

        store.write(SessionItem.REFRESH_TOKEN, null)
        assertNull(store.read(SessionItem.REFRESH_TOKEN))
        assertEquals("device-1", store.read(SessionItem.DEVICE_ID))

        // The same values with a key that is gone, as after a restored file.
        val other = "test-${UUID.randomUUID()}"
        file(storeName).copyTo(file(other))
        assertNull(KeystoreStore.create(context, other).read(SessionItem.DEVICE_ID))
        file(other).delete()
        Unit
    }
}
