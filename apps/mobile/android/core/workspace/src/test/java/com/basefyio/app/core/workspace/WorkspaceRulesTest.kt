package com.basefyio.app.core.workspace

import com.basefyio.app.core.network.Account
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.NoticeCategory
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.ProjectDetail
import com.basefyio.app.core.network.ProjectList
import com.basefyio.app.core.network.ProjectState
import com.basefyio.app.core.network.ServiceState
import com.basefyio.app.core.network.StatusComponent
import com.basefyio.app.core.network.StatusDay
import com.basefyio.app.core.network.TeamSummary
import com.basefyio.app.core.strings.R as StringsR
import java.time.Instant
import java.util.Locale
import java.util.TimeZone
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** SPEC.md, sections 11 to 16: the cases that the iOS tests read too. */
class WorkspaceRulesTest {
    private val english = Locale.forLanguageTag("en-US")

    private fun <T> decode(serializer: KSerializer<T>, json: JsonElement): T = Json.decodeFromJsonElement(serializer, json)

    private fun projects(items: JsonElement) =
        decode(ProjectList.serializer(), JsonObject(mapOf("projects" to items))).projects

    private fun summary(items: JsonElement) = decode(
        TeamSummary.serializer(),
        JsonObject(mapOf("projects" to JsonObject(emptyMap()), "usage" to JsonObject(mapOf("items" to items)))),
    )

    /** What cannot be read is left out, as the list of the server will be. */
    private fun notices(items: JsonElement): List<Notice> = items.jsonArray.mapNotNull {
        try {
            decode(Notice.serializer(), it)
        } catch (_: SerializationException) {
            null
        }
    }

    @Test
    fun projectStatesHaveTheirText() {
        val cases = fixtureCases("project-states")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val state = ProjectState.from(case.text("server"))
            val name = (state as? ProjectState.Unknown)?.let { "unknown" } ?: state.toString().replaceFirstChar(Char::lowercase)
            assertEquals(case.text("state"), name)
            val text = state.titleResource?.let { english(it) } ?: (state as ProjectState.Unknown).server
            assertEquals(case.text("text"), text)
            assertEquals(name == "unknown", state.about == null)
        }
    }

    @Test
    fun projectsAreOrderedByStateAndBranchesFollowTheirProject() {
        val cases = fixture("project-order").jsonObject
        val expected = cases.getValue("rows").jsonArray.map { it.jsonObject }.map {
            it.text("id") to it.getValue("branch").jsonPrimitive.boolean
        }
        assertTrue(expected.isNotEmpty())
        assertEquals(expected, projectRows(projects(cases.getValue("projects"))).map { it.project.id to it.isBranch })
    }

    @Test
    fun theFullestMeterComesFirst() {
        val cases = fixture("usage-meters").jsonObject
        val expected = cases.getValue("meters").jsonArray.map { it.jsonObject }.map {
            listOf(it.text("metric"), it.getValue("percent").jsonPrimitive.intOrNull, it.text("level"), it.text("text"))
        }
        assertTrue(expected.isNotEmpty())
        val meters = summary(cases.getValue("items")).usage!!.meters
        assertEquals(
            expected,
            meters.map { meter ->
                val used = meter.amount(meter.used, english)
                val text = meter.limit?.let { english(StringsR.string.home_usage_of_limit, used, meter.amount(it, english)) }
                    ?: english(StringsR.string.home_usage_no_limit, used)
                listOf(meter.metric.serverName, meter.percent, meter.level.name.lowercase(), text)
            },
        )
        meters.forEach { assertEquals(it.level == UsageLevel.NORMAL, it.level.title == null) }
    }

    @Test
    fun bytesAreRoundedDown() {
        val cases = fixtureCases("byte-sizes")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            listOf("en-US", "tr-TR").forEach { tag ->
                val bytes = case.getValue("bytes").jsonPrimitive.long
                assertEquals(case.text(tag), bytesText(bytes, Locale.forLanguageTag(tag)))
            }
        }
    }

    @Test
    fun agesAreShort() {
        val cases = fixtureCases("relative-time")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val at = Instant.parse(case.text("at"))
            val age = ageOf(at, Instant.parse(case.text("now")))
            val text = when {
                age == null -> dayText(at, english, TimeZone.getTimeZone("UTC"))
                age.count == null -> english(age.text)
                else -> english(age.text, numberText(age.count, english))
            }
            assertEquals(case.text("text"), text)
        }
    }

    @Test
    fun aDayIsAsGoodAsItsWeakestPart() {
        val cases = fixtureCases("availability-strip")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val name = case.text("name")
            val strip = availabilityStrip(
                case.getValue("components").jsonArray.mapIndexed { index, days ->
                    StatusComponent(
                        "$index", "$index", ServiceState.OPERATIONAL, null,
                        days.jsonArray.map {
                            StatusDay(it.jsonArray[0].jsonPrimitive.content, it.jsonArray[1].jsonPrimitive.doubleOrNull)
                        },
                    )
                },
            )
            assertEquals(name, case.getValue("first").jsonPrimitive.contentOrNull, strip.firstOrNull()?.id)
            assertEquals(name, case.getValue("last").jsonPrimitive.contentOrNull, strip.lastOrNull()?.id)
            assertTrue(name, strip.isEmpty() || strip.size == 30)
            val values = case.getValue("values").jsonObject.mapValues { it.value.jsonPrimitive.doubleOrNull }
            assertEquals(name, values, strip.filter { it.percent != null }.associate { it.id to it.percent })
            assertEquals(name, case.getValue("lowest").jsonPrimitive.doubleOrNull, strip.mapNotNull { it.percent }.minOrNull())
        }
    }

    private fun groups(inbox: Inbox) = inbox.groups.map { Triple(it.projectId, it.unread, it.notices.map(Notice::id)) }

    private fun groups(json: JsonElement) = json.jsonArray.map { it.jsonObject }.map { group ->
        Triple(
            group.getValue("project").jsonPrimitive.contentOrNull,
            group.getValue("unread").jsonPrimitive.int,
            group.getValue("notices").jsonArray.map { it.jsonPrimitive.content },
        )
    }

    @Test
    fun theInboxIsGroupedByProjectAndUrgency() {
        val cases = fixture("inbox-groups").jsonObject
        val notices = notices(cases.getValue("notices"))
        assertEquals(groups(cases.getValue("groups")), groups(inboxOf(notices)))
        assertEquals(
            cases.getValue("filters").jsonArray.map { it.jsonObject }.map {
                it.text("category") to it.getValue("unread").jsonPrimitive.int
            },
            inboxOf(notices).filters.map { it.category.name.lowercase() to it.unread },
        )
        val filtered = cases.getValue("filtered").jsonObject
        val category = NoticeCategory.valueOf(filtered.text("category").uppercase())
        assertEquals(groups(filtered.getValue("groups")), groups(inboxOf(notices, category)))
        assertEquals(inboxOf(notices).filters, inboxOf(notices, category).filters)
        assertEquals(cases.getValue("badge").jsonPrimitive.int, inboxBadge(notices))
    }

    @Test
    fun homeIsReadLeniently() {
        val cases = fixtureCases("home-decoding")
        assertTrue(cases.isNotEmpty())
        cases.forEach { case ->
            val name = case.text("name")
            val counts = case.getValue("counts")
            if (counts is JsonNull) {
                assertThrows(name, SerializationException::class.java) {
                    decode(TeamSummary.serializer(), case.getValue("body"))
                }
                return@forEach
            }
            val home = decode(TeamSummary.serializer(), case.getValue("body"))
            assertEquals(
                name,
                listOf("active", "asleep", "settingUp", "failed", "deactivated").map {
                    counts.jsonObject.getValue(it).jsonPrimitive.int
                },
                home.projects.run { listOf(active, asleep, settingUp, failed, deactivated) },
            )
            assertEquals(name, case.getValue("listed").jsonPrimitive.int, home.projects.listed)
            assertEquals(name, case.getValue("critical").jsonPrimitive.int, home.unread.critical)
            assertEquals(name, case.getValue("warning").jsonPrimitive.int, home.unread.warning)
            assertEquals(name, case.getValue("plan").jsonPrimitive.contentOrNull, home.usage?.planName)
            assertEquals(name, case.getValue("meters").jsonPrimitive.intOrNull, home.usage?.meters?.size)
        }
    }

    /** The demo is what the owner and the screenshots see: every part of it has to be readable. */
    @Test
    fun theDemoIsComplete() {
        val demo = fixture("demo/demo").jsonObject
        fun of(key: String, id: String) = demo.getValue(key).jsonObject.getValue(id)
        decode(Account.serializer(), demo.getValue("bootstrap")).teams.forEach { team ->
            val home = decode(TeamSummary.serializer(), of("home", team.id))
            val projects = projects(of("projects", team.id))
            assertEquals((of("projects", team.id) as JsonArray).size, projects.size)
            assertEquals(projects.size, home.projects.listed)
            assertEquals(projects.count { it.state == ProjectState.Failed }, home.projects.failed)
            projects.forEach { project ->
                val detail = decode(ProjectDetail.serializer(), of("project", project.id))
                assertEquals(project, detail.project)
                val isBeingSetUp = project.state == ProjectState.Failed || project.state == ProjectState.SettingUp
                assertEquals(isBeingSetUp, detail.setup != null)
            }
        }
        assertEquals(30, availabilityStrip(decode(PlatformStatus.serializer(), demo.getValue("status")).components).size)
        assertEquals(3, inboxBadge(notices(demo.getValue("notices"))))
    }

    @Test
    fun aNoticeWithoutATitleCannotBeRead() {
        assertEquals(emptyList<Notice>(), notices(JsonArray(listOf(JsonObject(mapOf("id" to JsonPrimitive("1")))))))
    }

    @Test
    fun initialsComeFromTheName() {
        assertEquals("JM", initials("John Mercer", "x@example.com"))
        assertEquals("A", initials("Ada", "x@example.com"))
        assertEquals("A", initials(null, "ada.example@example.com"))
    }
}
