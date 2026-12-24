package com.basefyio

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

@Serializable
data class Todo(val id: Int, val title: String? = null)

class QueryTest {
    private val fake = Fake()

    @Test fun selectBuildsTheQueryStringAndReadsRowsAndCount() = test {
        fake.json("""{"data":[{"id":1},{"id":2}],"count":42}""")
        val res = fake.client().from("todos").select("id,title").eq("done", false).gte("id", 1).order("id", descending = true).limit(2).offset(4).execute()
        val r = fake.last
        assertEquals("GET", r.method)
        assertEquals("/api/rest/v1/todos", r.url.encodedPath)
        assertEquals(mapOf("select" to "id,title", "done" to "eq.false", "id" to "gte.1", "order" to "id.desc", "limit" to "2", "offset" to "4"), r.query)
        assertEquals(ANON_KEY, r.header("apikey"))
        assertNull(r.header("Authorization"))
        assertEquals(2, res.rows.size)
        assertEquals(42, res.count)
        assertEquals(listOf(Todo(1), Todo(2)), res.decode<Todo>())
    }

    @Test fun filtersRenderTheWayTheDataApiReadsThem() {
        val q = fake.client().from("t").inList("status", listOf("open", "in progress", "a,b")).isValue("deleted_at", null).not("role", "eq", "admin").or("a.eq.1,b.eq.2")
        val params = q.params.toMap()
        assertEquals("in.(open,\"in progress\",\"a,b\")", params["status"])
        assertEquals("is.null", params["deleted_at"])
        assertEquals("not.eq.admin", params["role"])
        assertEquals("(a.eq.1,b.eq.2)", params["or"])
    }

    @Test fun valuesWithReservedCharactersSurviveInTheUrl() = test {
        fake.json("[]")
        fake.client().from("t").eq("name", "a&b=c+d").execute()
        assertEquals("eq.a&b=c+d", fake.last.query["name"])
    }

    @Test fun mistakesInAQueryAreThrownByExecuteBeforeAnyRequest() = test {
        fake.json("[]")
        val c = fake.client()
        for (q in listOf(c.from("t").filter("a", "bogus", 1), c.from("t").limit(-1), c.from(""), c.from("t").inList("a", listOf("both'\"")))) {
            assertFailsWith<BasefyioException> { q.execute() }
        }
        assertTrue(fake.requests.isEmpty())
    }

    @Test fun insertUpdateDeleteUseTheRightVerbsFiltersAndPreferHeader() = test {
        fake.json("""[{"id":7}]""")
        val c = fake.client()
        c.from("todos").insert(mapOf("title" to "x")).execute()
        c.from("todos").update(mapOf("done" to true)).eq("id", 7).execute()
        c.from("todos").delete(returning = false).eq("id", 7).execute()
        val calls = fake.requests.map { "${it.method} ${it.url.encodedPath}?${it.url.encodedQuery}" }
        assertEquals(listOf("POST /api/rest/v1/todos?", "PATCH /api/rest/v1/todos?id=eq.7", "DELETE /api/rest/v1/todos?id=eq.7"), calls)
        assertEquals("x", fake.requests[0].json()["title"]!!.jsonPrimitive.content)
        assertEquals("application/json", fake.requests[0].contentType)
        assertEquals("return=representation", fake.requests[0].header("Prefer"))
        assertNull(fake.requests[2].header("Prefer"))
    }

    @Test fun selectAfterAWriteNamesTheColumnsItReturns() = test {
        fake.json("[]")
        val c = fake.client()
        c.from("t").insert(mapOf("a" to 1), returning = false).select("id").execute()
        c.from("t").update(mapOf("a" to 1)).eq("id", 7).select("id").execute()
        c.from("t").delete().eq("id", 7).select().execute()
        assertEquals(listOf("POST select=id", "PATCH select=id&id=eq.7", "DELETE id=eq.7"), fake.requests.map { "${it.method} ${it.url.encodedQuery}" })
        assertEquals(setOf<String?>("return=representation"), fake.requests.map { it.header("Prefer") }.toSet())
    }

    @Test fun aLimitOnAnUpdateOrDeleteIsRefused() = test {
        fake.json("[]")
        val c = fake.client()
        for (q in listOf(c.from("t").delete().eq("a", 1).limit(1), c.from("t").update(mapOf("a" to 1)).eq("a", 1).range(0, 1))) {
            assertFailsWith<BasefyioException> { q.execute() }
        }
        assertTrue(fake.requests.isEmpty())
        c.from("t").update(mapOf("a" to 1)).eq("id", 1).single().execute()
        assertEquals(1, fake.requests.size)
    }

    @Test fun rangeAndSingle() {
        val c = fake.client()
        assertEquals("10", c.from("t").range(10, 19).params.toMap()["limit"])
        assertEquals("10", c.from("t").range(10, 19).params.toMap()["offset"])
        assertEquals("1", c.from("t").single().params.toMap()["limit"])
    }
}

class StorageTest {
    private val fake = Fake()
    private val json = mapOf("Content-Type" to "application/json")

    @Test fun uploadSendsAMultipartFileWithThePathInTheQuery() = test {
        fake.json("""{"path":"me/photo.png"}""")
        val res = fake.client().storage().from("avatars").upload("me/photo.png", "PNGDATA".encodeToByteArray(), contentType = "image/png")
        val r = fake.last
        assertEquals("POST", r.method)
        assertEquals("/api/projects/p1/storage/buckets/avatars/objects", r.url.encodedPath)
        assertEquals("me/photo.png", r.query["path"])
        assertTrue(r.contentType!!.startsWith("multipart/form-data; boundary="))
        val text = r.body.decodeToString()
        assertTrue(text.contains("filename=\"photo.png\""))
        assertTrue(text.contains("PNGDATA"))
        assertEquals("me/photo.png", res["path"]!!.jsonPrimitive.content)
    }

    @Test fun everyUploadHasItsOwnBoundaryAndACleanFileName() = test {
        fake.json("""{"path":"x"}""")
        val b = fake.client().storage().from("b")
        repeat(2) { b.upload("a\r\nX: \"1\".txt", byteArrayOf(1)) }
        assertTrue(fake.requests[0].contentType != fake.requests[1].contentType)
        assertTrue(fake.last.body.decodeToString().contains("filename=\"aX: 1.txt\"\r\n"))
    }

    @Test fun listDownloadRemoveAndSignedUrlCallTheDocumentedRoutes() = test {
        fake.handler = { req ->
            val p = req.url.encodedPath
            when {
                p.endsWith("/objects/download") -> reply(200, emptyMap(), "raw bytes")
                p.endsWith("/objects/url") -> reply(200, json, """{"url":"https://signed"}""")
                p.endsWith("/public-url") -> reply(200, json, """{"public":false}""")
                req.method.value == "DELETE" -> reply(204, emptyMap(), "")
                else -> reply(200, json, """[{"name":"a.txt"}]""")
            }
        }
        val b = fake.client().storage().from("docs")
        val listed = b.list(prefix = "reports/")
        val bytes = b.download("a.txt")
        val signed = b.createSignedUrl("a.txt", expiresIn = 600)
        b.remove(listOf("a.txt", "b.txt"))
        val publicUrl = b.publicUrl("a.txt")
        assertEquals(1, listed.size)
        assertEquals("raw bytes", bytes.decodeToString())
        assertEquals("https://signed", signed)
        assertNull(publicUrl)
        val calls = fake.requests.map { "${it.method} ${it.url.encodedPath.substringAfter("/buckets/")}" }
        assertEquals(listOf("GET docs/objects", "GET docs/objects/download", "GET docs/objects/url", "DELETE docs/objects", "GET docs/public-url"), calls)
        assertEquals("reports/", fake.requests[0].query["prefix"])
        assertEquals("600", fake.requests[2].query["expiry"])
        assertEquals("""{"paths":["a.txt","b.txt"]}""", fake.requests[3].body.decodeToString())
    }

    @Test fun bucketManagement() = test {
        fake.json("""{"name":"x","public":true}""")
        val s = fake.client().storage()
        s.createBucket("x", isPublic = true)
        s.updateBucket("x", isPublic = false)
        s.deleteBucket("x")
        val calls = fake.requests.map { "${it.method} ${it.url.encodedPath}" }
        assertEquals(listOf("POST /api/projects/p1/storage/buckets", "PATCH /api/projects/p1/storage/buckets/x", "DELETE /api/projects/p1/storage/buckets/x"), calls)
    }
}
