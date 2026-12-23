package com.basefyio.app.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.basefyio.app.core.network.PlatformStatus
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What Home knows about the platform status. The rules are in `apps/mobile/SPEC.md`, section 5. */
data class HomeUiState(
    /** Last status that arrived; kept while loading and when a later load fails. */
    val status: PlatformStatus? = null,
    val loading: Boolean = false,
    val lastLoadFailed: Boolean = false,
) {
    val content: StatusContent
        get() = when {
            status != null -> StatusContent.Loaded(status, couldNotRefresh = lastLoadFailed)
            lastLoadFailed && !loading -> StatusContent.Failed
            else -> StatusContent.Loading
        }
}

sealed interface StatusContent {
    data object Loading : StatusContent

    data object Failed : StatusContent

    /** [couldNotRefresh] is true when a load after this status failed. */
    data class Loaded(val status: PlatformStatus, val couldNotRefresh: Boolean) : StatusContent
}

class HomeViewModel(private val fetchStatus: suspend () -> PlatformStatus) : ViewModel() {
    private val state = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = state.asStateFlow()

    /** When the screen appears. Does nothing once a status is on screen. */
    fun loadIfNeeded() {
        if (state.value.status == null) refresh()
    }

    /** Loads again, unless a load is already running. */
    fun refresh() {
        if (state.value.loading) return
        state.update { it.copy(loading = true) }
        viewModelScope.launch {
            try {
                state.value = HomeUiState(status = fetchStatus())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                state.update { it.copy(loading = false, lastLoadFailed = true) }
            }
        }
    }

    companion object {
        fun factory(fetchStatus: suspend () -> PlatformStatus) = viewModelFactory {
            initializer { HomeViewModel(fetchStatus) }
        }
    }
}
