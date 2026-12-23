package com.basefyio.app

import android.os.Build
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.basefyio.app.core.design.BasefyioTheme
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.session.DeviceDetails
import com.basefyio.app.core.session.Session
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SignInCallback
import com.basefyio.app.core.workspace.WorkspaceModel
import com.basefyio.app.feature.home.HomeViewModel
import java.util.Locale
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The signed-in screens with the data of the demo mode. The same steps as the UI tests of the iOS app. */
@RunWith(AndroidJUnit4::class)
class ScreenTest {
    @get:Rule val compose = createComposeRule()

    private val scope = MainScope()

    @Before fun english() = assumeTrue(Locale.getDefault().language == "en")

    @After fun stop() = scope.cancel()

    private fun launch(scenario: DemoServer.Scenario, fontScale: Float? = null) {
        val demo = DemoServer(InstrumentationRegistry.getInstrumentation().targetContext, scenario).replacements
        val api = BasefyioApi.create("android/0.1.0 (1)", "https://demo.example/api/".toHttpUrl()) { addInterceptor(demo.server) }
        val session = SessionModel(
            Session(api, demo.store, scope), demo.store, SignInCallback("https://demo.example"),
            DeviceDetails("Test phone", Build.MODEL, "16"), "0.1.0", scope,
        )
        val workspace = WorkspaceModel(session.workspace, demo.planned, scope, demo.now)
        val home = HomeViewModel(session::platformStatus)
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale ?: density.fontScale)) {
                BasefyioTheme { BasefyioApp(session, workspace, home, {}) }
            }
        }
        compose.runOnUiThread { session.start() }
    }

    private fun await(tag: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithTagCount(tag) == 1 }
    }

    /** Waits for the text, which may come after an answer of the server. */
    private fun awaitText(tag: String, text: String) = compose.waitUntil(10_000) {
        compose.onAllNodesWithTagCount(tag) == 1 && compose.onNodeWithTag(tag).fetchSemanticsNode().config
            .getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true
    }

    private fun description(tag: String) =
        compose.onNodeWithTag(tag).fetchSemanticsNode().config[SemanticsProperties.ContentDescription].single()

    @Test
    fun home() {
        launch(DemoServer.Scenario.DATA)
        compose.awaitTag("home.projects.count").assertTextEquals("7 projects")
        compose.onNodeWithText("1 critical alert").assertIsDisplayed()
        compose.onNodeWithText("2 warnings").assertIsDisplayed()
        compose.awaitTag("tab.inbox").assertContentDescriptionEquals("Inbox, 3 unread")
        screenshot("android-home-data")

        await("home.status.overall")
        compose.onNodeWithTag("home.usage.toggle").performScrollTo()
        compose.onNodeWithTag("home.usage.storage")
            .assertContentDescriptionEquals("File storage: 26.4 GB of 30 GB, 88%. Close to the limit.")
        compose.onNodeWithTag("home.usage.members").assertDoesNotExist()
        screenshot("android-home-usage")
        compose.onNodeWithTag("home.usage.toggle").performClick()
        compose.onNodeWithTag("home.usage.members").assertContentDescriptionEquals("Team members: 5, no limit.")
        compose.onNodeWithTag("home.usage.toggle").performScrollTo().performClick()

        compose.onNodeWithTag("home.status.details").performScrollTo()
        compose.onNodeWithTag("home.status.days")
            .assertContentDescriptionEquals("Availability by day, last 30 days. Lowest day: 98.33%.")
        screenshot("android-home-platform")
        compose.onNodeWithTag("home.status.details").performClick()
        compose.awaitTag("home.status.component.api")
        screenshot("android-home-parts")
    }

    @Test
    fun anotherTeam() {
        launch(DemoServer.Scenario.DATA)
        compose.awaitTag("home.projects.count")
        compose.onNodeWithTag("home.team").performClick()
        compose.awaitTag("home.team.team-1").assertIsSelected()
        compose.onNodeWithTag("home.team.team-2").performClick()
        compose.awaitTag("home.empty").assertTextEquals("No projects yet")
        compose.onNodeWithTag("home.team").assertTextEquals("Harbor Lane")
    }

    @Test
    fun homeWithoutProjects() {
        launch(DemoServer.Scenario.EMPTY)
        compose.awaitTag("home.empty")
        compose.onNodeWithTag("home.projects.count").assertDoesNotExist()
        await("home.status.overall")
        screenshot("android-home-empty")
        compose.onNodeWithTag("tab.inbox").performClick()
        compose.awaitTag("inbox.empty")
        screenshot("android-inbox-empty")
    }

    @Test
    fun homeThatCannotBeLoaded() {
        launch(DemoServer.Scenario.FAILED)
        compose.awaitTag("home.loadFailed")
        compose.onNodeWithTag("home.retry").assertIsDisplayed()
        await("home.status.overall")
        screenshot("android-home-failed")
        compose.onNodeWithTag("tab.inbox").performClick()
        compose.awaitTag("inbox.loadFailed")
    }

    @Test
    fun dataThatIsOldSaysSo() {
        launch(DemoServer.Scenario.STALE)
        compose.awaitTag("home.projects.count").performTouchInput { swipeDown(startY = top, endY = top + 1_200f) }
        compose.awaitTag("stale.notice").assertContentDescriptionEquals("Could not refresh, Updated 3 min ago")
        compose.onNodeWithTag("home.projects.count").assertIsDisplayed()
        screenshot("android-home-stale")
    }

    private fun openProject(slug: String) {
        await("home.project.$slug")
        compose.onNodeWithTag("home.project.$slug").performScrollTo().performClick()
        await("project.copySlug")
    }

    @Test
    fun projects() {
        launch(DemoServer.Scenario.DATA)
        listOf(
            Triple("invoice-archive", "Setup failed", "failed"), Triple("loyalty-app", "Setting up", "setup"),
            Triple("storefront", "Active", "active"), Triple("analytics-lab", "Asleep", "asleep"),
        ).forEach { (slug, state, name) ->
            openProject(slug)
            compose.onNodeWithTag("project.state").assertTextEquals(state)
            assertTrue(compose.onAllNodesWithTagCount("project.sleep") == if (name == "active") 1 else 0)
            assertTrue(compose.onAllNodesWithTagCount("project.wake") == if (name == "asleep") 1 else 0)
            screenshot("android-project-$name")
            compose.onNodeWithTag("project.back").performClick()
            await("home.projects.count")
        }
    }

    @Test
    fun wakingAndPuttingToSleep() {
        launch(DemoServer.Scenario.DATA)
        openProject("analytics-lab")
        compose.onNodeWithTag("project.wake").performClick()
        awaitText("project.state", "Active")
        await("project.sleep")
        compose.onNodeWithTag("project.sleep").performClick()
        compose.onNodeWithText("Put Analytics lab to sleep?").assertIsDisplayed()
        compose.onNodeWithTag("project.sleepConfirm").performClick()
        awaitText("project.state", "Asleep")
        await("project.wake")
    }

    @Test
    fun inbox() {
        launch(DemoServer.Scenario.DATA)
        compose.awaitTag("home.unread").performClick()
        compose.awaitTag("inbox.notice.notice-1")
        assertTrue(description("inbox.notice.notice-1").startsWith("Unread. Critical. Setup failed. "))
        screenshot("android-inbox-mixed")

        compose.onNodeWithTag("inbox.notice.notice-1").performTouchInput {
            down(centerRight.copy(x = right - 40f))
            repeat(8) { moveBy(androidx.compose.ui.geometry.Offset(-width / 20f, 0f), delayMillis = 40) }
        }
        screenshot("android-inbox-swipe")
        compose.onNodeWithTag("inbox.notice.notice-1").performTouchInput { cancel() }
        compose.onNodeWithTag("inbox.notice.notice-1").performTouchInput { swipeLeft() }
        compose.waitUntil(10_000) { description("inbox.notice.notice-1").startsWith("Critical. Setup failed. ") }
        compose.onNodeWithTag("inbox.notice.notice-1").assertIsDisplayed()

        // The way for a screen reader, which cannot swipe.
        val actions = compose.onNodeWithTag("inbox.notice.notice-2").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnUiThread { actions.single { it.label == "Mark as read" }.action() }

        compose.onNodeWithTag("inbox.filter.backups").performClick().assertIsSelected()
        compose.awaitTag("inbox.notice.notice-4")
        compose.waitUntil(5_000) { compose.onAllNodesWithTagCount("inbox.notice.notice-1") == 0 }

        compose.onNodeWithTag("tab.home").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTagCount("home.unread") == 1 }
        compose.onNodeWithText("critical", substring = true).assertDoesNotExist()
    }

    @Test
    fun account() {
        launch(DemoServer.Scenario.DATA)
        compose.awaitTag("tab.account").performClick()
        compose.awaitTag("account.name").assertTextEquals("John Mercer")
        screenshot("android-account-default")
    }

    @Test
    fun textWithoutASurfaceIsReadableInDark() {
        var text = Color.Unspecified
        var ink = Color.Unspecified
        compose.setContent {
            BasefyioTheme(darkTheme = true) {
                text = LocalContentColor.current
                ink = LocalColorTokens.current.textPrimary
            }
        }
        compose.runOnIdle { assertEquals(ink, text) }
    }

    /** The largest text size: everything has to stay reachable and unclipped. The screenshots are the evidence. */
    @Test
    fun largestText() {
        launch(DemoServer.Scenario.DATA, fontScale = 2f)
        compose.awaitTag("home.projects.count")
        screenshot("android-home-largest")
        compose.onNodeWithTag("home.project.invoice-archive").performScrollTo()
        screenshot("android-home-largest2")
        openProject("analytics-lab")
        screenshot("android-project-largest")
        compose.onNodeWithTag("tab.inbox").performClick()
        compose.awaitTag("inbox.filter.all")
        screenshot("android-inbox-largest")
        compose.onNodeWithTag("tab.account").performClick()
        compose.awaitTag("account.name")
        screenshot("android-account-largest")
    }
}
