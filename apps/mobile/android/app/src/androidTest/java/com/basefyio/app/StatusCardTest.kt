package com.basefyio.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.basefyio.app.core.design.BasefyioTheme
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.feature.home.HomeViewModel
import java.io.IOException
import java.time.Instant
import java.util.Locale
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The status card with scripted answers; the same cases as the UI tests of the iOS app. */
@RunWith(AndroidJUnit4::class)
class StatusCardTest {
    @get:Rule val compose = createComposeRule()

    private val status = PlatformStatus(
        overall = ServiceState.DEGRADED,
        generatedAt = Instant.parse("2026-12-23T12:05:30Z"),
        components = listOf(
            StatusComponent("api", "API", ServiceState.OPERATIONAL, 99.978),
            StatusComponent("auth", "Auth", ServiceState.DEGRADED, 99.999),
            StatusComponent("storage", "Storage", ServiceState.DOWN, null),
            StatusComponent("realtime", "Realtime", ServiceState.UNKNOWN, null),
        ),
    )

    @Before fun english() = assumeTrue(Locale.getDefault().language == "en")

    /** Answers in the given order; the last one repeats. */
    private fun show(vararg answers: Boolean) {
        val left = ArrayDeque(answers.toList())
        val viewModel = HomeViewModel {
            if (if (left.size > 1) left.removeFirst() else left.first()) status else throw IOException("offline")
        }
        compose.setContent { BasefyioTheme { MainTabs(viewModel) {} } }
    }

    @Test
    fun everyStateHasItsText() {
        show(true)
        compose.onNodeWithTag("home.status.overall").assertTextEquals("Some systems degraded")
        compose.onNodeWithText("Updated ", substring = true).assertIsDisplayed()
        mapOf(
            "api" to "API: Operational. 30-day availability: 99.97%.",
            "auth" to "Auth: Degraded. 30-day availability: 99.99%.",
            "storage" to "Storage: Down. 30-day availability: no data.",
            "realtime" to "Realtime: Unknown. 30-day availability: no data.",
        ).forEach { (id, text) ->
            compose.onNodeWithTag("home.status.component.$id").assertContentDescriptionEquals(text)
        }
    }

    @Test
    fun failedFirstLoadOffersRetry() {
        show(false, true)
        compose.onNodeWithText("Could not load status").assertIsDisplayed()
        compose.onNodeWithTag("home.status.overall").assertDoesNotExist()

        compose.onNodeWithTag("home.status.retry").performClick()

        compose.onNodeWithTag("home.status.overall").assertIsDisplayed()
        compose.onNodeWithText("Could not load status").assertDoesNotExist()
    }

    @Test
    fun failedRefreshKeepsTheStatus() {
        show(true, false, true)
        compose.onNodeWithTag("home.status.card").performTouchInput { swipeDown() }

        compose.onNodeWithTag("home.status.refreshFailed").assertTextEquals("Could not refresh")
        compose.onNodeWithTag("home.status.overall").assertTextEquals("Some systems degraded")

        compose.onNodeWithTag("home.status.retry").performClick()

        compose.onNodeWithTag("home.status.refreshFailed").assertDoesNotExist()
        compose.onNodeWithTag("home.status.overall").assertIsDisplayed()
    }
}
