package com.basefyio.app.feature.home

import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ServiceState
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** SPEC.md, section 5. */
@OptIn(ExperimentalCoroutinesApi::class)
class HomeViewModelTest {
    private val status = PlatformStatus(overall = ServiceState.OPERATIONAL)

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    @Test
    fun showsWhatTheSharedScenariosSay() {
        val scenarios = fixtureCases("refresh-rule")
        assertTrue(scenarios.isNotEmpty())
        scenarios.forEach { scenario ->
            val loads = scenario.getValue("loads").jsonArray.map { it.jsonPrimitive.content }
            val answers = ArrayDeque(loads)
            val viewModel =
                HomeViewModel { if (answers.removeFirst() == "ok") status else throw IOException("offline") }
            assertEquals(StatusContent.Loading, viewModel.uiState.value.content)
            repeat(loads.size) { viewModel.refresh() }

            val expected = when (scenario.getValue("shows").jsonPrimitive.content) {
                "error" -> StatusContent.Failed
                else -> StatusContent.Loaded(status, scenario.getValue("couldNotRefresh").jsonPrimitive.boolean)
            }
            assertEquals(scenario.getValue("name").toString(), expected, viewModel.uiState.value.content)
            assertFalse(viewModel.uiState.value.loading)
        }
    }

    @Test
    fun onlyOneLoadRunsAtATimeAndTheNoticeStaysUntilItSucceeds() {
        var requests = 0
        val answers = ArrayDeque(
            listOf(CompletableDeferred(status), CompletableDeferred<PlatformStatus>(), CompletableDeferred()),
        )
        val viewModel = HomeViewModel {
            requests++
            answers.first().await().also { answers.removeFirst() }
        }
        viewModel.refresh()
        viewModel.refresh()
        viewModel.refresh()
        assertEquals(2, requests)

        val failing = answers.removeFirst()
        failing.completeExceptionally(IOException("offline"))
        assertEquals(StatusContent.Loaded(status, couldNotRefresh = true), viewModel.uiState.value.content)

        viewModel.refresh()
        assertTrue(viewModel.uiState.value.loading)
        assertEquals(StatusContent.Loaded(status, couldNotRefresh = true), viewModel.uiState.value.content)
        answers.first().complete(status)
        assertEquals(StatusContent.Loaded(status, couldNotRefresh = false), viewModel.uiState.value.content)
    }

    @Test
    fun appearingLoadsOnlyWithoutData() {
        val answers = ArrayDeque(listOf(false, true))
        val viewModel = HomeViewModel { if (answers.removeFirst()) status else throw IOException("offline") }
        viewModel.loadIfNeeded()
        assertEquals(StatusContent.Failed, viewModel.uiState.value.content)
        viewModel.loadIfNeeded()
        viewModel.loadIfNeeded()
        assertEquals(StatusContent.Loaded(status, couldNotRefresh = false), viewModel.uiState.value.content)
    }
}
