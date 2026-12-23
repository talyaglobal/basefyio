package com.basefyio.app.core.network

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Interceptor
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/**
 * A route that answered 429 with Retry-After gets no request before that time; until then the same failure is the
 * answer. The rule is in `apps/mobile/SPEC.md`, section 7. [now] is in nanoseconds.
 */
class RetryAfterInterceptor(private val now: () -> Long = System::nanoTime) : Interceptor {
    private class Pause(val since: Long, val length: Long, val body: String)

    private val paused = ConcurrentHashMap<String, Pause>()

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val route = request.url.encodedPath
        paused[route]?.let { pause ->
            if (now() - pause.since < pause.length) {
                return Response.Builder()
                    .request(request)
                    .protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(TOO_MANY_REQUESTS)
                    .message("Paused by the app")
                    .body(pause.body.toResponseBody())
                    .build()
            }
            paused.remove(route)
        }
        val response = chain.proceed(request)
        val seconds = response.header("Retry-After")?.toLongOrNull() ?: 0
        if (response.code == TOO_MANY_REQUESTS && seconds > 0) {
            val length = TimeUnit.SECONDS.toNanos(minOf(seconds, LONGEST_SECONDS))
            paused[route] = Pause(now(), length, response.peekBody(MAX_BODY).string())
        }
        return response
    }

    private companion object {
        const val TOO_MANY_REQUESTS = 429
        const val MAX_BODY = 16_384L

        /** The limits are per minute; a longer wait would be a mistake that locks the user out. */
        const val LONGEST_SECONDS = 300L
    }
}
