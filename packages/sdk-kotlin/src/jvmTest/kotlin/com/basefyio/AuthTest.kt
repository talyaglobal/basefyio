package com.basefyio

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class AuthTest {
    private val fake = Fake()
    private val json = mapOf("Content-Type" to "application/json")

    @Test fun signInKeepsTheSessionAndLaterCallsCarryTheBearer() = test {
        fake.handler = { req ->
            when (req.url.encodedPath) {
                "/api/rest/v1/auth/signin" -> reply(200, json, """{"accessToken":"at1","refreshToken":"rt1","expiresIn":3600,"userId":"u1"}""")
                "/api/rest/v1/auth/me" -> reply(200, json, """{"id":"u1"}""")
                else -> reply(200, json, "[]")
            }
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw", captchaToken = "cap")
        assertEquals("cap", fake.requests[0].json()["captchaToken"]!!.jsonPrimitive.content)
        assertNull(fake.requests[0].header("Authorization"))
        val user = c.auth.getUser()
        assertEquals("u1", user["id"]!!.jsonPrimitive.content)
        assertEquals("Bearer at1", fake.last.header("Authorization"))
        assertEquals("u1", c.auth.session?.userId)
        assertEquals("u1", c.auth.sessionFlow.value?.userId)
        c.auth.signOut()
        assertNull(c.auth.session)
        assertFailsWith<BasefyioException>("getUser without a session must fail") { c.auth.getUser() }
    }

    @Test fun signUpSendsOnlyTheOptionalFieldsThatWereGiven() = test {
        fake.json("""{"accessToken":"a","refreshToken":"r","expiresIn":60}""")
        fake.client().auth.signUp("a@b.co", "pw", firstName = "Ada")
        val b = fake.last.json()
        assertEquals("Ada", b["firstName"]!!.jsonPrimitive.content)
        assertNull(b["lastName"])
        assertNull(b["captchaToken"])
    }

    @Test fun aTokenAboutToExpireIsRefreshedBeforeItIsUsed() = test {
        fake.handler = { req ->
            when (req.url.encodedPath) {
                "/api/rest/v1/auth/signin" -> reply(200, json, """{"accessToken":"at1","refreshToken":"rt1","expiresIn":10}""")
                "/api/rest/v1/auth/refresh" -> reply(200, json, """{"accessToken":"at2","refreshToken":"rt2","expiresIn":3600}""")
                else -> reply(200, json, "[]")
            }
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw")
        c.from("t").execute()
        assertEquals(listOf("signin", "refresh", "t"), fake.requests.map { it.url.encodedPath.substringAfterLast('/') })
        assertEquals("Bearer at2", fake.last.header("Authorization"))
    }

    @Test fun concurrentCallsShareOneRefresh() = test {
        fake.handler = { req ->
            when (req.url.encodedPath) {
                "/api/rest/v1/auth/signin" -> reply(200, json, """{"accessToken":"at1","refreshToken":"rt1","expiresIn":10}""")
                "/api/rest/v1/auth/refresh" -> reply(200, json, """{"accessToken":"at2","refreshToken":"rt2","expiresIn":3600}""")
                else -> reply(200, json, "[]")
            }
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw")
        coroutineScope { List(5) { async { c.from("t").execute() } }.awaitAll() }
        assertEquals(1, fake.requests.count { it.url.encodedPath.endsWith("/refresh") })
        assertEquals(5, fake.requests.count { it.header("Authorization") == "Bearer at2" })
    }

    @Test fun aRefusedRefreshEndsTheSession() = test {
        fake.handler = { req ->
            if (req.url.encodedPath.endsWith("/signin")) reply(200, json, """{"accessToken":"a","refreshToken":"r","expiresIn":3600}""")
            else reply(401, json, """{"message":"invalid"}""")
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw")
        assertFailsWith<BasefyioException> { c.auth.refresh() }
        assertNull(c.auth.session)
    }

    @Test fun aRateLimitOrAnOutageDoesNotEndTheSession() = test {
        for (status in listOf(403, 429, 503)) {
            fake.handler = { req ->
                if (req.url.encodedPath.endsWith("/signin")) reply(200, json, """{"accessToken":"a","refreshToken":"r","expiresIn":3600}""")
                else reply(status, json, """{"message":"later"}""")
            }
            val c = fake.client()
            c.auth.signIn("a@b.co", "pw")
            assertFailsWith<BasefyioException> { c.auth.refresh() }
            assertEquals("a", c.auth.session?.accessToken, "$status")
        }
    }

    @Test fun aRefreshThatAnswersAfterSignOutDoesNotSignBackIn() = test {
        var auth: AuthClient? = null
        fake.handler = { req ->
            if (req.url.encodedPath.endsWith("/signin")) {
                reply(200, json, """{"accessToken":"a","refreshToken":"r","expiresIn":3600}""")
            } else {
                auth?.signOut()
                reply(200, json, """{"accessToken":"late","refreshToken":"r2","expiresIn":3600}""")
            }
        }
        val c = fake.client()
        auth = c.auth
        c.auth.signIn("a@b.co", "pw")
        assertFailsWith<BasefyioException> { c.auth.refresh() }
        assertNull(c.auth.session)
    }

    @Test fun aRefreshThatFailsInTransitKeepsTheSession() = test {
        fake.handler = { req ->
            if (req.url.encodedPath.endsWith("/signin")) reply(200, json, """{"accessToken":"a","refreshToken":"r","expiresIn":3600}""")
            else throw java.io.IOException("offline")
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw")
        assertFailsWith<BasefyioException> { c.auth.refresh() }
        assertEquals("a", c.auth.session?.accessToken)
    }

    @Test fun aTokenSetOverASessionIsNotRefreshedBackToTheOldUser() = test {
        val json = mapOf("Content-Type" to "application/json")
        fake.handler = { req ->
            if (req.url.encodedPath.endsWith("/signin")) reply(200, json, """{"accessToken":"a","refreshToken":"r","expiresIn":0}""")
            else reply(200, json, "[]")
        }
        val c = fake.client()
        c.auth.signIn("a@b.co", "pw")
        c.auth.setAccessToken("ext")
        c.from("t").execute()
        assertEquals("Bearer ext", fake.last.header("Authorization"))
        assertEquals(2, fake.requests.size)
    }

    @Test fun aTokenSetFromOutsideIsNeverRefreshed() = test {
        fake.json("[]")
        val c = fake.client()
        c.auth.setAccessToken("ext")
        c.from("t").execute()
        assertEquals("Bearer ext", fake.last.header("Authorization"))
        assertEquals(1, fake.requests.size)
    }
}
