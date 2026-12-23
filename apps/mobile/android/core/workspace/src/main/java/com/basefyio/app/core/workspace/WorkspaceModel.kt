package com.basefyio.app.core.workspace

import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.Project
import com.basefyio.app.core.network.ProjectDetail
import com.basefyio.app.core.network.TeamSummary
import com.basefyio.app.core.network.WorkspaceApi
import java.time.Duration
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * What the mobile API cannot do yet. Debug builds in demo mode provide it; without it the inbox says that it is not
 * available and projects have no actions.
 */
interface PlannedRoutes {
    suspend fun notices(): List<Notice>

    suspend fun markRead(id: String)

    suspend fun setAwake(projectId: String, awake: Boolean)
}

/** [couldNotRefresh] is true when the value is the last one that arrived and a later load failed. */
sealed interface Content<out T> {
    data object Loading : Content<Nothing>

    data object Failed : Content<Nothing>

    data class Loaded<T>(val value: T, val at: Instant, val couldNotRefresh: Boolean) : Content<T>
}

data class LoadState<T>(
    val value: T? = null,
    val at: Instant = Instant.EPOCH,
    val loading: Boolean = false,
    val lastLoadFailed: Boolean = false,
) {
    val content: Content<T>
        get() = when {
            value != null -> Content.Loaded(value, at, couldNotRefresh = lastLoadFailed)
            lastLoadFailed && !loading -> Content.Failed
            else -> Content.Loading
        }
}

/**
 * Something that is loaded, with the rules of `apps/mobile/SPEC.md`, section 5: data stays on screen while it is
 * loaded again and when that fails, and one load runs at a time.
 */
class Loader<T : Any>(
    private val now: () -> Instant,
    private val scope: CoroutineScope,
    private val fetch: suspend () -> T,
) {
    private val mutable = MutableStateFlow(LoadState<T>())
    val state: StateFlow<LoadState<T>> = mutable.asStateFlow()
    private var load: Job? = null

    /** When the screen appears: loads when there is nothing, or when it is older than a minute. */
    fun loadIfNeeded() {
        val state = state.value
        if (state.value == null || Duration.between(state.at, now()).seconds >= 60) refresh()
    }

    /** Loads again, or returns the load that is already running. */
    fun refresh(): Job {
        load?.takeIf { it.isActive }?.let { return it }
        mutable.update { it.copy(loading = true) }
        return scope.launch {
            try {
                val value = fetch()
                mutable.value = LoadState(value, now())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                mutable.update { it.copy(loading = false, lastLoadFailed = true) }
            }
        }.also { load = it }
    }

    internal fun change(change: (T) -> T) = mutable.update { state -> state.copy(value = state.value?.let(change)) }

    internal fun reset() {
        load?.cancel()
        mutable.value = LoadState()
    }
}

/** What Home shows about a team. */
data class Workspace(val summary: TeamSummary, val rows: List<ProjectRow>)

enum class ActionState { IDLE, RUNNING, FAILED }

/**
 * The signed-in part of the app: one loader per team and per project, and the inbox. Call it on the main thread;
 * [scope] runs there too.
 */
class WorkspaceModel(
    private val api: WorkspaceApi,
    private val planned: PlannedRoutes?,
    private val scope: CoroutineScope,
    val now: () -> Instant = Instant::now,
) {
    private val teams = mutableMapOf<String, Loader<Workspace>>()
    private val projects = mutableMapOf<String, Loader<ProjectDetail>>()
    private val mutableKnown = MutableStateFlow<Map<String, List<Project>>>(emptyMap())
    private val mutableActions = MutableStateFlow<Map<String, ActionState>>(emptyMap())

    /** The projects of every team that has been loaded, by team. */
    val known: StateFlow<Map<String, List<Project>>> = mutableKnown.asStateFlow()
    val actions: StateFlow<Map<String, ActionState>> = mutableActions.asStateFlow()

    /** Null while the mobile API has no notifications. */
    val inbox: Loader<List<Notice>>? = planned?.let { Loader(now, scope, it::notices) }
    val canChangeProjects: Boolean get() = planned != null

    fun team(id: String): Loader<Workspace> = teams.getOrPut(id) {
        Loader(now, scope) {
            coroutineScope {
                val summary = async { api.home(id) }
                val list = async { api.projects(id) }
                val projects = list.await()
                Workspace(summary.await(), projectRows(projects)).also {
                    mutableKnown.update { known -> known + (id to projects) }
                }
            }
        }
    }

    fun project(id: String): Loader<ProjectDetail> = projects.getOrPut(id) { Loader(now, scope) { api.project(id) } }

    /** Wakes a project or puts it to sleep, then loads it and the teams again. */
    fun setAwake(projectId: String, awake: Boolean) {
        val planned = planned ?: return
        if (actions.value[projectId] == ActionState.RUNNING) return
        show(projectId, ActionState.RUNNING)
        scope.launch {
            try {
                planned.setAwake(projectId, awake)
                project(projectId).refresh().join()
                teams.values.map { it.refresh() }.forEach { it.join() }
                show(projectId, ActionState.IDLE)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                show(projectId, ActionState.FAILED)
            }
        }
    }

    private fun show(projectId: String, state: ActionState) = mutableActions.update { it + (projectId to state) }

    /** Shows at once and is not undone when it fails: the notice is unread again after the next refresh. */
    fun markRead(id: String) {
        val planned = planned ?: return
        inbox?.change { notices -> notices.map { if (it.id == id) it.copy(isUnread = false) else it } }
        scope.launch {
            try {
                planned.markRead(id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@launch
            }
            teams.values.forEach { it.refresh() }
        }
    }

    /** After signing out: the next user must not see anything of this one. */
    fun clear() {
        (teams.values + projects.values).forEach { it.reset() }
        teams.clear()
        projects.clear()
        mutableKnown.value = emptyMap()
        mutableActions.value = emptyMap()
        inbox?.reset()
    }
}
