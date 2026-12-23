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

data class HomeUiState(
    /** Last successful answer; kept while refreshing and when a refresh fails. */
    val status: PlatformStatus? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
)

class HomeViewModel(private val fetchStatus: suspend () -> PlatformStatus) : ViewModel() {
    private val state = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = state.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        if (state.value.loading) return
        state.update { it.copy(loading = true, failed = false) }
        viewModelScope.launch {
            try {
                val status = fetchStatus()
                state.value = HomeUiState(status = status)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                state.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    companion object {
        fun factory(fetchStatus: suspend () -> PlatformStatus) = viewModelFactory {
            initializer { HomeViewModel(fetchStatus) }
        }
    }
}
