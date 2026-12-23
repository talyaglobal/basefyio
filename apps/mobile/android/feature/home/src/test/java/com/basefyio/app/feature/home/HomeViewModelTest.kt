package com.basefyio.app.feature.home

import com.basefyio.app.core.network.PlatformStatus
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HomeViewModelTest {
    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    @Test
    fun failureThenRetryLoads() {
        var online = false
        val status = PlatformStatus(overall = "operational")
        val viewModel = HomeViewModel { if (online) status else throw IOException("offline") }
        assertEquals(HomeUiState(failed = true), viewModel.uiState.value)

        online = true
        viewModel.refresh()

        assertEquals(HomeUiState(status = status), viewModel.uiState.value)
    }

    @Test
    fun failedRefreshKeepsTheLastAnswer() {
        var online = true
        val status = PlatformStatus(overall = "degraded")
        val viewModel = HomeViewModel { if (online) status else throw IOException("offline") }

        online = false
        viewModel.refresh()

        assertEquals(HomeUiState(status = status, failed = true), viewModel.uiState.value)
    }

    @Test
    fun availabilityIsNeverRoundedUp() {
        assertEquals("99.99%", formatAvailability(99.999, Locale.US))
        assertEquals("99.84%", formatAvailability(99.841, Locale.US))
        assertEquals("100.00%", formatAvailability(100.0, Locale.US))
    }
}
