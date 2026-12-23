package com.basefyio.app.core.network

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test

class ClientHeaderTest {
    @Test
    fun headerValueFollowsTheContract() {
        assertEquals("android/0.1.0 (1)", clientHeaderValue("0.1.0", 1))
    }

    @Test
    fun everyRequestCarriesTheClientHeader() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse(body = """{"overall":"operational"}"""))
            server.start()
            val api = BasefyioApi.create("android/0.1.0 (1)", server.url("/api/"))

            runBlocking { api.platformStatus() }

            val request = server.takeRequest()
            assertEquals("android/0.1.0 (1)", request.headers[CLIENT_HEADER])
            assertEquals("/api/platform-status/public", request.url.encodedPath)
        }
    }
}
