package com.basefyio.app.core.workspace

import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.NoticeSeverity
import com.basefyio.app.core.network.Project
import com.basefyio.app.core.network.ProjectCounts
import com.basefyio.app.core.network.ProjectDetail
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.network.TeamSummary
import com.basefyio.app.core.network.UnreadCounts
import com.basefyio.app.core.network.WorkspaceApi
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** SPEC.md, section 12: what happens with the data of a team. */
@OptIn(ExperimentalCoroutinesApi::class)
class WorkspaceModelTest {
    private val project = Project("p", "One", "one", ProjectState.Active)
    private var now = Instant.ofEpochSecond(1_800_000_000)

    private inner class Api(var fails: Boolean = false) : WorkspaceApi {
        val requests = mutableListOf<String>()

        private fun <T> answer(request: String, value: T): T {
            requests += request
            if (fails) throw IOException("offline")
            return value
        }

        override suspend fun home(teamId: String) =
            answer("home", TeamSummary(ProjectCounts(active = 1), UnreadCounts(critical = 1)))

        override suspend fun projects(teamId: String) = answer("projects", listOf(project))

        override suspend fun project(id: String) = answer("project", ProjectDetail(project, canManage = true))
    }

    private inner class Planned : PlannedRoutes {
        val calls = mutableListOf<String>()
        val gate = CompletableDeferred<Unit>()

        override suspend fun notices() = listOf(
            Notice("2", "b"), Notice("1", "a", NoticeSeverity.CRITICAL, projectId = "p"),
        )

        override suspend fun markRead(id: String) {
            calls += "read $id"
        }

        override suspend fun setAwake(projectId: String, awake: Boolean) {
            calls += "$projectId $awake"
            gate.await()
            if (awake) throw IOException("offline")
        }
    }

    private fun model(api: Api, planned: PlannedRoutes? = null) =
        WorkspaceModel(api, planned, CoroutineScope(SupervisorJob() + UnconfinedTestDispatcher()), { now })

    @Test
    fun aTeamNeedsBothAnswers() {
        val api = Api(fails = true)
        val model = model(api)
        val team = model.team("t")
        assertEquals(Content.Loading, team.state.value.content)
        team.loadIfNeeded()
        assertEquals(Content.Failed, team.state.value.content)

        api.fails = false
        api.requests.clear()
        team.refresh()
        assertEquals(listOf("p"), team.state.value.value?.rows?.map { it.project.id })
        assertEquals(1, team.state.value.value?.summary?.unread?.critical)
        assertEquals(setOf("home", "projects"), api.requests.toSet())
        assertSame(team, model.team("t"))
    }

    @Test
    fun dataStaysWhenItCannotBeRefreshedAndIsKeptForAMinute() {
        val api = Api()
        val team = model(api).team("t")
        team.loadIfNeeded()
        val loadedAt = now
        api.fails = true
        now = now.plusSeconds(59)
        team.loadIfNeeded()
        assertEquals(2, api.requests.size)
        now = now.plusSeconds(1)
        team.loadIfNeeded()
        val content = team.state.value.content as Content.Loaded
        assertTrue(content.couldNotRefresh)
        assertEquals(loadedAt, content.at)
    }

    @Test
    fun nothingIsLeftForTheNextUser() {
        val model = model(Api(), Planned())
        val team = model.team("t")
        team.loadIfNeeded()
        model.inbox?.loadIfNeeded()
        assertFalse(model.known.value.isEmpty())
        model.clear()
        assertTrue(model.known.value.isEmpty())
        assertEquals(Content.Loading, team.state.value.content)
        assertNull(model.inbox?.state?.value?.value)
        assertNotSame(team, model.team("t"))
    }

    @Test
    fun withoutThePlannedRoutesThereIsNoInboxAndNoAction() {
        val model = model(Api())
        assertNull(model.inbox)
        assertFalse(model.canChangeProjects)
        model.setAwake("p", true)
        assertTrue(model.actions.value.isEmpty())
    }

    @Test
    fun readingAndActingGoThroughThePlannedRoutes() {
        val planned = Planned()
        val model = model(Api(), planned)
        val inbox = requireNotNull(model.inbox)
        inbox.loadIfNeeded()
        fun badge() = inboxBadge(inbox.state.value.value.orEmpty())
        assertEquals(1, badge())
        model.markRead("1")
        assertEquals(0, badge())
        // Its group stays where it is until the inbox is loaded again.
        assertEquals(listOf("p", null), inboxOf(inbox.state.value.value.orEmpty()).groups.map { it.projectId })

        model.setAwake("p", false)
        assertEquals(ActionState.RUNNING, model.actions.value["p"])
        // One at a time.
        model.setAwake("p", false)
        planned.gate.complete(Unit)
        assertEquals(ActionState.IDLE, model.actions.value["p"])
        model.setAwake("p", true)
        assertEquals(ActionState.FAILED, model.actions.value["p"])
        assertEquals(listOf("read 1", "p false", "p true"), planned.calls)
    }
}
