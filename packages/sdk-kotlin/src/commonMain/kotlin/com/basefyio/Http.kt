package com.basefyio

import io.ktor.client.HttpClient
import io.ktor.client.plugins.expectSuccess
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsBytes
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Strip trailing slashes and add the `/api` prefix when it is missing: `https://api.basefyio.com` and
 * `https://api.basefyio.com/api/` both become `https://api.basefyio.com/api`.
 */
internal fun normalizeBaseUrl(url: String): String {
    val base = url.trim().trimEnd('/')
    if (base.isEmpty()) throw IllegalArgumentException("url must not be empty")
    return if (base.endsWith("/api")) base else "$base/api"
}

private val UNRESERVED = ('A'..'Z') + ('a'..'z') + ('0'..'9') + listOf('-', '.', '_', '~')

/** Percent-encode one path segment or query component so that `+`, `&`, `=`, `,`, spaces and non-ASCII survive. */
internal fun encode(s: String): String {
    val out = StringBuilder()
    for (byte in s.encodeToByteArray()) {
        val c = byte.toInt().toChar()
        if (byte >= 0 && c in UNRESERVED) {
            out.append(c)
        } else {
            val v = byte.toInt() and 0xff
            out.append('%').append(HEX[v shr 4]).append(HEX[v and 0x0f])
        }
    }
    return out.toString()
}

private const val HEX = "0123456789ABCDEF"

internal fun queryString(query: List<Pair<String, String>>): String =
    if (query.isEmpty()) "" else "?" + query.joinToString("&") { (k, v) -> encode(k) + "=" + encode(v) }

/** A whole answer: status, headers (names lower-cased, repeated values joined with ", ") and body. */
internal class RawResponse(val status: Int, val headers: Map<String, String>, val body: ByteArray) {
    val isSuccess: Boolean get() = status in 200..299
}

internal fun HttpResponse.headerMap(): Map<String, String> =
    headers.entries().associate { (name, values) -> name.lowercase() to values.joinToString(", ") }

/** The layer every module shares: one place decides the base URL, the headers and how a failure is reported. */
internal class HttpLayer(
    val baseUrl: String,
    val apiKey: String,
    val defaultHeaders: Map<String, String>,
    val client: HttpClient,
) {
    var tokenProvider: suspend () -> String? = { null }

    class Body(val bytes: ByteArray, val contentType: String)

    suspend fun send(
        method: String,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: Body? = null,
        extraHeaders: Map<String, String> = emptyMap(),
        auth: Boolean = true,
    ): RawResponse {
        val token = if (auth) tokenProvider() else null
        val raw = try {
            val response = client.request {
                url(baseUrl + path + queryString(query))
                this.method = HttpMethod(method)
                expectSuccess = false
                for ((k, v) in defaultHeaders) put(k, v)
                for ((k, v) in extraHeaders) put(k, v)
                if (!token.isNullOrEmpty()) put("Authorization", "Bearer $token")
                put("apikey", apiKey)
                if (body != null) setBody(ByteArrayContent(body.bytes, ContentType.parse(body.contentType)))
            }
            RawResponse(response.status.value, response.headerMap(), response.bodyAsBytes())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw BasefyioException(e.message ?: "network error", cause = e)
        }
        if (raw.isSuccess) return raw
        throw errorFrom(raw.body, raw.status)
    }

    /** Send a request and decode the JSON body (null when there is none or it is not JSON). */
    suspend fun json(
        method: String,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: JsonElement? = null,
        extraHeaders: Map<String, String> = emptyMap(),
        auth: Boolean = true,
    ): JsonElement? {
        val raw = send(method, path, query, body?.let(::jsonBody), extraHeaders, auth)
        if (raw.status == 204 || raw.body.isEmpty()) return null
        if (!(raw.headers["content-type"] ?: "").contains("application/json")) return null
        return parseJsonOrNull(raw.body) ?: throw BasefyioException("cannot decode the response", status = raw.status)
    }

    companion object {
        /** Set one header, replacing any value under the same name in any letter case. */
        fun HttpRequestBuilder.put(name: String, value: String) {
            headers.remove(name)
            headers.append(name, value)
        }

        fun jsonBody(element: JsonElement): Body = Body(element.toString().encodeToByteArray(), "application/json")

        /** Read the API's error body the same way in every client. */
        fun errorFrom(body: ByteArray, status: Int): BasefyioException {
            var message = "Request failed with status $status"
            var code: String? = null
            var details: String? = null
            val parsed = parseJsonOrNull(body) as? JsonObject
            if (parsed != null) {
                when (val raw = parsed["message"] ?: parsed["error"]) {
                    is JsonArray -> raw.joinToString("; ") { it.primitiveText() ?: it.toString() }
                        .takeIf { it.isNotEmpty() }?.let { message = it }
                    else -> raw.primitiveText()?.takeIf { it.isNotEmpty() }?.let { message = it }
                }
                code = parsed["code"].primitiveText()?.takeIf { it.isNotEmpty() }
                details = parsed["details"]?.let { it.primitiveText() ?: it.toString() }?.takeIf { it.isNotEmpty() }
            }
            return BasefyioException(message, status = status, code = code, details = details)
        }
    }
}
