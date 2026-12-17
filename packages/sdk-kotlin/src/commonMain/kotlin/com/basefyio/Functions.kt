package com.basefyio

import io.ktor.client.plugins.expectSuccess
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.prepareRequest
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsChannel
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.content.OutgoingContent
import io.ktor.utils.io.readAvailable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.serialization.json.Json as KJson

// ---------------------------------------------------------------------------------------------------------------
// Bodies and answers
// ---------------------------------------------------------------------------------------------------------------

/** The body of a function call. */
public sealed class FunctionBody {
    /** The `Content-Type` sent with the body, unless the call passes its own. */
    public abstract val contentType: String
    internal abstract fun encoded(): ByteArray

    /** A JSON value, sent as `application/json`. */
    public class Json(public val element: JsonElement) : FunctionBody() {
        override val contentType: String get() = "application/json"
        override fun encoded(): ByteArray = element.toString().encodeToByteArray()
    }

    /** A string, sent as `text/plain; charset=utf-8`. */
    public class Text(public val text: String) : FunctionBody() {
        override val contentType: String get() = "text/plain; charset=utf-8"
        override fun encoded(): ByteArray = text.encodeToByteArray()
    }

    /**
     * Raw bytes, `application/octet-stream` unless you pass another content type. (Multipart is not built for you:
     * build it yourself and pass its `Content-Type` here or in the call's headers.)
     */
    public class Bytes(
        public val bytes: ByteArray,
        override val contentType: String = "application/octet-stream",
    ) : FunctionBody() {
        override fun encoded(): ByteArray = bytes
    }

    public companion object {
        /** A JSON element as it is. */
        public fun json(element: JsonElement): FunctionBody = Json(element)

        /**
         * Any value as JSON: a `@Serializable` class through [format], or plain maps, lists, strings, numbers and
         * booleans (see [jsonOf]).
         */
        public inline fun <reified T> json(value: T, format: KJson = BasefyioJson): FunctionBody = Json(
            when (value) {
                null, is Map<*, *>, is Iterable<*>, is String, is Number, is Boolean -> jsonOf(value)
                else -> format.encodeToJsonElement(value)
            },
        )

        /** A string, sent as `text/plain; charset=utf-8`. */
        public fun text(text: String): FunctionBody = Text(text)

        /** Raw bytes with their content type. */
        public fun bytes(bytes: ByteArray, contentType: String = "application/octet-stream"): FunctionBody =
            Bytes(bytes, contentType)
    }
}

/** The automatic view of a response body, chosen from its `Content-Type`. */
public sealed class FunctionValue {
    /** `application/json` (or a `+json` type): the parsed value. */
    public class Json(public val element: JsonElement) : FunctionValue()

    /** a `text/` type: the body as a string. */
    public class Text(public val text: String) : FunctionValue()

    /** Anything else, or a body that does not fit its declared type (invalid JSON, invalid UTF-8). */
    public class Bytes(public val bytes: ByteArray) : FunctionValue()
}

/** A function's answer, whatever its status. Header names are lower-cased; [header] looks one up in any case. */
public class FunctionResponse(
    public val status: Int,
    headers: Map<String, String> = emptyMap(),
    public val data: ByteArray = ByteArray(0),
) {
    public val headers: Map<String, String> = headers.mapKeys { it.key.lowercase() }

    /** A header by name, looked up case-insensitively. */
    public fun header(name: String): String? = headers[name.lowercase()]

    /** The body as UTF-8 text, or null when it is not valid UTF-8. */
    public val text: String?
        get() = try {
            data.decodeToString(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            null
        }

    /** The body as parsed JSON. Throws a `SerializationException` when it is not JSON. */
    public fun json(): JsonElement = KJson.parseToJsonElement(data.decodeToString())

    /** Decode the body as JSON into `T` (a `@Serializable` class). */
    public inline fun <reified T> decode(format: KJson = BasefyioJson): T = format.decodeFromJsonElement(json())

    /**
     * The automatic view of the body: parsed JSON for `application/json` (and `+json` types), a string for a `text/` type,
     * bytes otherwise. The content type is matched case-insensitively and its parameters are ignored. A body that
     * does not parse as its declared type comes back as [FunctionValue.Bytes].
     */
    public val value: FunctionValue
        get() {
            val type = (header("content-type") ?: "").substringBefore(';').trim().lowercase()
            if (type == "application/json" || type.endsWith("+json")) {
                parseJsonOrNull(data)?.let { return FunctionValue.Json(it) }
            }
            if (type.startsWith("text/")) text?.let { return FunctionValue.Text(it) }
            return FunctionValue.Bytes(data)
        }

    override fun toString(): String = "FunctionResponse(status=$status, ${data.size} bytes)"
}

// ---------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------

/** Which kind of failure a [FunctionsException] is. */
public enum class FunctionsErrorKind {
    /** The platform answered, not the function (`x-bf-relay-error` or `x-relay-error` is `true`). */
    RELAY,

    /** The function answered with a non-2xx status; its status, headers and body are on the exception. */
    HTTP,

    /** No answer arrived: a network failure, a timeout or a cancellation. */
    TRANSPORT,
}

/**
 * A failed function call. It is a [BasefyioException], so existing handlers keep working; the three subclasses tell a
 * platform answer from the function's own answer from a missing answer:
 *
 * - [FunctionsRelayException]: the platform answered. [code] is an opaque machine code such as `function_not_found`
 *   or `function_timeout` (see [RelayErrorCode]); it is null when the body was not JSON or had no code.
 * - [FunctionsHttpException]: the function's own non-2xx answer. [response] holds status, headers and body unchanged.
 * - [FunctionsTransportException]: no answer (network failure, timeout, or a stream cancelled underneath; see
 *   [isCancellation]).
 */
public sealed class FunctionsException(
    message: String,
    public val kind: FunctionsErrorKind,
    status: Int?,
    code: String?,
    /** The full answer for relay and http failures; null for transport. */
    public val response: FunctionResponse?,
    /** True when a transport failure was caused by the request being cancelled. */
    public val isCancellation: Boolean,
    cause: Throwable?,
) : BasefyioException(message, status = status, code = code, cause = cause) {
    override fun toString(): String =
        "FunctionsException(${kind.name.lowercase()}): $message" + (code?.let { " [$it]" } ?: "") +
            (status?.let { " (status $it)" } ?: "")
}

/** The platform ended the call, not the function. See [RelayErrorCode] for the codes. */
public class FunctionsRelayException(message: String, status: Int, code: String?, response: FunctionResponse) :
    FunctionsException(message, FunctionsErrorKind.RELAY, status, code, response, false, null)

/** The function answered with a non-2xx status. */
public class FunctionsHttpException(message: String, status: Int, code: String?, response: FunctionResponse) :
    FunctionsException(message, FunctionsErrorKind.HTTP, status, code, response, false, null)

/** No answer: a network failure, a timeout, or a stream cancelled underneath. */
public class FunctionsTransportException(message: String, isCancellation: Boolean = false, cause: Throwable? = null) :
    FunctionsException(message, FunctionsErrorKind.TRANSPORT, null, null, null, isCancellation, cause)

/**
 * The relay error codes the platform documents (`docs/reference/functions-api.md`, "Relay errors"). A code is an
 * opaque string, so compare [FunctionsException.code] with these constants and keep a default branch: new codes may be
 * added.
 */
public object RelayErrorCode {
    public const val BAD_REQUEST: String = "bad_request"
    public const val UNAUTHORIZED: String = "unauthorized"
    public const val FORBIDDEN: String = "forbidden"
    public const val FUNCTIONS_DISABLED: String = "functions_disabled"
    public const val FUNCTION_NOT_FOUND: String = "function_not_found"
    public const val PAYLOAD_TOO_LARGE: String = "payload_too_large"
    public const val RATE_LIMITED: String = "rate_limited"
    public const val QUOTA_EXCEEDED: String = "quota_exceeded"
    public const val TEAM_CAPACITY: String = "team_capacity"
    public const val FUNCTION_CRASHED: String = "function_crashed"
    public const val RESPONSE_TOO_LARGE: String = "response_too_large"
    public const val RUNTIME_UNAVAILABLE: String = "runtime_unavailable"
    public const val FUNCTION_TIMEOUT: String = "function_timeout"
}

// ---------------------------------------------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------------------------------------------

/**
 * A streamed answer, available as soon as its headers arrive. [chunks] delivers the body piece by piece, each piece
 * exactly as the engine hands it over (no waiting for a line feed or a full buffer); server-sent events pass through
 * unparsed. Collect [chunks] once.
 *
 * The request stays open until the body ends, the collection stops (an early `break`/`take`, an exception, a cancelled
 * collector), or [cancel]/[close] is called. Call [close] (or use `use { }`) when you may not collect at all.
 * A body cut short (lost connection, [cancel] while collecting) ends the flow with a [FunctionsTransportException],
 * never as if it were complete.
 */
public class FunctionStream internal constructor(
    public val status: Int,
    headers: Map<String, String>,
    private val channel: ReceiveChannel<ByteArray>,
    private val job: Job,
) : AutoCloseable {
    public val headers: Map<String, String> = headers.mapKeys { it.key.lowercase() }

    /** A header by name, looked up case-insensitively. */
    public fun header(name: String): String? = headers[name.lowercase()]

    /** The body as chunks of bytes. Can be collected once. */
    public val chunks: Flow<ByteArray> = channel.consumeAsFlow().onCompletion { job.cancel() }

    /** Read the whole remaining body into one array. */
    public suspend fun readBytes(): ByteArray {
        var out = ByteArray(0)
        chunks.collect { out += it }
        return out
    }

    /** Stop the request. A collector still running ends with a cancellation [FunctionsTransportException]. */
    public fun cancel() {
        job.cancel()
    }

    override fun close(): Unit = cancel()
}

// ---------------------------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------------------------

/**
 * Calls to a project's Functions at `{base}/functions/v1/{name}`. No project id is needed: the key identifies the
 * project. Needs Functions to be enabled for the project. There are no client retries (a call is not assumed to be
 * idempotent).
 *
 * Cancelling the calling coroutine cancels the request and throws `CancellationException`, as everywhere in Kotlin
 * coroutines; it is not turned into a [FunctionsTransportException].
 */
public class FunctionsClient internal constructor(private val http: HttpLayer, private val scope: CoroutineScope) {
    public companion object {
        /** The default timeout: the longest wall clock of any function. */
        public val DEFAULT_TIMEOUT: Duration = 150.seconds
    }

    /**
     * Call a function and return its answer. [name] may carry a sub-path (`hello/a/b`). [method] defaults to POST;
     * [query] adds query parameters; [headers] win over the client-wide headers and over the inferred `Content-Type`
     * (a per-call `Content-Type` is sent even without a body). `apikey` is always the client's key and cannot be
     * overridden; the signed-in user's token is sent as `Authorization` unless [headers] has a non-blank one.
     *
     * [timeout] covers the whole call, headers and body (default 150 s). A non-2xx answer throws
     * [FunctionsRelayException] or [FunctionsHttpException]; no answer throws [FunctionsTransportException]. A
     * malformed [name], method or header throws [IllegalArgumentException] before any request is sent.
     */
    public suspend fun invoke(
        name: String,
        body: FunctionBody? = null,
        headers: Map<String, String> = emptyMap(),
        method: String = "POST",
        query: Map<String, String> = emptyMap(),
        timeout: Duration = DEFAULT_TIMEOUT,
    ): FunctionResponse {
        val request = buildRequest(name, body, headers, method, query)
        val response = try {
            withTimeout(timeout) {
                val r = http.client.request(request)
                FunctionResponse(r.status.value, r.headerMap(), r.bodyAsBytes())
            }
        } catch (e: TimeoutCancellationException) {
            throw FunctionsTransportException("The call did not finish within $timeout", cause = e)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw transportError(e)
        }
        if (response.status in 200..299) return response
        throw failure(response)
    }

    /**
     * Call a function and decode its 2xx body into `T` (a `@Serializable` class). Errors are as for [invoke]; a body
     * that does not decode throws the `SerializationException`.
     */
    public suspend inline fun <reified T> invokeAs(
        name: String,
        body: FunctionBody? = null,
        headers: Map<String, String> = emptyMap(),
        method: String = "POST",
        query: Map<String, String> = emptyMap(),
        timeout: Duration = DEFAULT_TIMEOUT,
        format: KJson = BasefyioJson,
    ): T = invoke(name, body, headers, method, query, timeout).decode(format)

    /**
     * Call a function and read its body as it arrives. Returns when the response headers arrive; [timeout] (default
     * 150 s) covers that wait only, and the body may then stay silent for as long as it likes. A non-2xx answer is
     * read to the end and thrown as [FunctionsRelayException] or [FunctionsHttpException], exactly as [invoke] does.
     *
     * ```kotlin
     * bf.functions.stream("chat", FunctionBody.text("hello")).use { s ->
     *     s.chunks.collect { print(it.decodeToString()) }
     * }
     * ```
     */
    public suspend fun stream(
        name: String,
        body: FunctionBody? = null,
        headers: Map<String, String> = emptyMap(),
        method: String = "POST",
        query: Map<String, String> = emptyMap(),
        timeout: Duration = DEFAULT_TIMEOUT,
    ): FunctionStream {
        val request = buildRequest(name, body, headers, method, query)
        val head = CompletableDeferred<Pair<Int, Map<String, String>>>()
        val channel = Channel<ByteArray>(Channel.BUFFERED)
        val job = scope.launch {
            try {
                http.client.prepareRequest(request).execute { response ->
                    head.complete(response.status.value to response.headerMap())
                    val source = response.bodyAsChannel()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val n = source.readAvailable(buffer, 0, buffer.size)
                        if (n < 0) break
                        if (n > 0) channel.send(buffer.copyOf(n))
                    }
                    // A body closed by an error reads as an end; report it as the failure it is.
                    source.closedCause?.let { throw it }
                }
                channel.close()
            } catch (e: CancellationException) {
                val err = FunctionsTransportException(
                    "The stream was cancelled before its body was complete", isCancellation = true, cause = e,
                )
                head.completeExceptionally(err)
                channel.close(err)
                throw e
            } catch (e: Throwable) {
                val err = transportError(e)
                head.completeExceptionally(err)
                channel.close(err)
            }
        }
        val (status, responseHeaders) = try {
            withTimeout(timeout) { head.await() }
        } catch (e: TimeoutCancellationException) {
            job.cancel()
            throw FunctionsTransportException("No response headers within $timeout", cause = e)
        } catch (e: CancellationException) {
            job.cancel()
            throw e
        }
        val stream = FunctionStream(status, responseHeaders, channel, job)
        if (status in 200..299) return stream
        val bytes = try {
            stream.readBytes()
        } catch (e: CancellationException) {
            stream.cancel()
            throw e
        } catch (e: Exception) {
            throw transportError(e)
        }
        throw failure(FunctionResponse(status, responseHeaders, bytes))
    }

    // -----------------------------------------------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------------------------------------------

    private suspend fun buildRequest(
        name: String,
        body: FunctionBody?,
        callHeaders: Map<String, String>,
        method: String,
        query: Map<String, String>,
    ): HttpRequestBuilder {
        val segments = name.split("/")
        require(
            name.isNotEmpty() && '?' !in name && '#' !in name &&
                segments.none { it.isEmpty() || it == "." || it == ".." },
        ) {
            "invalid function name \"$name\": use name or name/sub/path with no empty, '.' or '..' segment and no '?' or '#'"
        }
        // A method or header that could split the request line or a header (CR, LF, NUL, a space in a method) is a
        // programming error, raised before any request like an invalid name.
        require(isToken(method)) { "invalid method \"$method\": use an HTTP method name such as POST or GET" }
        for ((key, value) in callHeaders) {
            require(isToken(key)) { "invalid header name \"$key\"" }
            require(value.none { it == '\r' || it == '\n' || it == '\u0000' }) {
                "invalid value for header \"$key\": it contains a line break or NUL"
            }
        }

        val sortedQuery = query.entries.sortedBy { it.key }.map { it.key to it.value }
        val url = http.baseUrl + "/functions/v1/" + segments.joinToString("/") { encode(it) } + queryString(sortedQuery)

        // Order of precedence, lowest to highest: client-wide headers, the inferred Content-Type, per-call headers,
        // then the session bearer (only when the call set no Authorization). apikey is set last, so nothing overrides it.
        // With no body no Content-Type goes out, even a client-wide one; a per-call Content-Type is always sent.
        var contentType: String? = body?.contentType
        val plain = linkedMapOf<String, String>()
        fun put(k: String, v: String) {
            plain.keys.firstOrNull { it.equals(k, ignoreCase = true) }?.let { plain.remove(it) }
            plain[k] = v
        }
        for ((k, v) in http.defaultHeaders) if (!k.equals("content-type", ignoreCase = true)) put(k, v)
        var callerAuthorization = false
        for ((k, v) in callHeaders) {
            when {
                k.equals("content-type", ignoreCase = true) -> contentType = v
                k.equals("authorization", ignoreCase = true) -> {
                    // An empty or blank per-call Authorization is ignored: the session token is sent as usual.
                    if (v.isBlank()) continue
                    callerAuthorization = true
                    put(k, v)
                }
                else -> put(k, v)
            }
        }
        if (!callerAuthorization) {
            val token = http.tokenProvider()
            if (!token.isNullOrEmpty()) put("Authorization", "Bearer $token")
        }
        put("apikey", http.apiKey)

        val parsedType = contentType?.let {
            try {
                ContentType.parse(it)
            } catch (e: Exception) {
                throw IllegalArgumentException("invalid Content-Type \"$it\"", e)
            }
        }
        return HttpRequestBuilder().apply {
            url(url)
            this.method = HttpMethod(method.uppercase())
            expectSuccess = false
            for ((k, v) in plain) headers.append(k, v)
            when {
                body != null -> setBody(ByteArrayContent(body.encoded(), parsedType))
                parsedType != null -> setBody(EmptyContent(parsedType))
            }
        }
    }

    private class EmptyContent(override val contentType: ContentType) : OutgoingContent.NoContent()

    private fun failure(response: FunctionResponse): FunctionsException {
        val isRelay = listOf("x-bf-relay-error", "x-relay-error").any {
            response.header(it)?.trim()?.lowercase() == "true"
        }
        if (isRelay) {
            val body = parseJsonOrNull(response.data) as? JsonObject
            val message = body?.get("message").primitiveText()?.takeIf { it.isNotEmpty() }
                ?: "Function relay error (status ${response.status})"
            return FunctionsRelayException(message, response.status, relayCode(body?.get("code")), response)
        }
        val parsed = HttpLayer.errorFrom(response.data, response.status)
        return FunctionsHttpException(parsed.message, response.status, parsed.code, response)
    }

    /** A missing or null `code` is null, a string stays as it is, a number becomes its string form. */
    private fun relayCode(value: JsonElement?): String? = when (value) {
        null, JsonNull -> null
        is JsonPrimitive -> value.content
        else -> null
    }
}

/** An RFC 9110 token: what a method or a header name may consist of. */
internal fun isToken(s: String): Boolean =
    s.isNotEmpty() && s.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "!#$%&'*+-.^_`|~" }

internal fun transportError(e: Throwable): FunctionsException =
    e as? FunctionsException ?: FunctionsTransportException(e.message ?: e::class.simpleName ?: "network error", cause = e)
