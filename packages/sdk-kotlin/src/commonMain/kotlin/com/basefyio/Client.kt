package com.basefyio

import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * A client for one project.
 *
 * ```kotlin
 * val bf = BasefyioClient(url = "https://api.basefyio.com", key = "<anon key>", projectId = "<project id>")
 * val todos = bf.from("todos").select().eq("done", false).execute()
 * ```
 *
 * The `rest/v1` routes and Functions identify the project from the key, so [projectId] is only required for
 * [storage] and [sql].
 *
 * Without [httpClient] the client builds its own Ktor `HttpClient` with the engine found on the classpath (OkHttp,
 * which this package brings on the JVM and Android) and no request or socket timeout of its own, so a long function
 * call or a silent stream is not cut by the engine; the Functions calls apply their own timeouts. A client you pass in
 * is used as it is: give it no shorter timeouts than your longest function call, and close it yourself. [close]
 * releases what this client created.
 */
public class BasefyioClient(
    url: String = "https://api.basefyio.com",
    key: String,
    public val projectId: String? = null,
    headers: Map<String, String> = emptyMap(),
    httpClient: HttpClient? = null,
    autoRefresh: Boolean = true,
) : AutoCloseable {
    private val ownsHttpClient = httpClient == null
    private val client: HttpClient
    private val http: HttpLayer
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Sign-in, sign-up, sign-out and the session. */
    public val auth: AuthClient

    /** Calls to the project's Functions. Needs no [projectId]: the key identifies the project. */
    public val functions: FunctionsClient

    init {
        require(key.isNotEmpty()) { "Missing key. Pass the project key as key." }
        val base = normalizeBaseUrl(url)
        client = httpClient ?: defaultHttpClient()
        http = HttpLayer(base, key, headers, client)
        auth = AuthClient(http, autoRefresh)
        http.tokenProvider = { auth.bearer() }
        functions = FunctionsClient(http, scope)
    }

    /** The normalised base URL every request goes to. */
    public val apiUrl: String get() = http.baseUrl

    /** Start a query on [table]. */
    public fun from(table: String): Query = Query(http, table)

    /** Call a database function by name with named arguments. */
    public suspend fun rpc(fn: String, args: JsonObject = JsonObject(emptyMap())): List<JsonObject> =
        http.json("POST", "/rest/v1/rpc/${encode(fn)}", body = args).objects()

    /** Call a database function by name with named arguments given as a map. */
    public suspend fun rpc(fn: String, args: Map<String, Any?>): List<JsonObject> = rpc(fn, jsonOf(args) as JsonObject)

    /**
     * Run a SQL statement with bound values (`$1`, `$2` …): pass values in [params], never inside the query string.
     * Needs [projectId].
     */
    public suspend fun sql(query: String, params: List<Any?> = emptyList()): List<JsonObject> {
        val project = projectId?.takeIf { it.isNotEmpty() }
            ?: throw BasefyioException("projectId is required for sql(); pass projectId.")
        val body = buildJsonObject {
            put("projectId", project)
            put("query", query)
            if (params.isNotEmpty()) put("params", jsonOf(params) as JsonArray)
        }
        val data = http.json("POST", "/sql/execute", body = body) as? JsonObject
        return data?.get("rows").objects()
    }

    /** The project's buckets. Needs [projectId]. */
    public fun storage(): StorageClient {
        val project = projectId?.takeIf { it.isNotEmpty() }
            ?: throw BasefyioException("projectId is required for storage; pass projectId.")
        return StorageClient(http, project)
    }

    /** Stop open streams and close the HTTP client this client created (a client you passed in stays open). */
    override fun close() {
        scope.cancel()
        if (ownsHttpClient) client.close()
    }
}

internal fun defaultHttpClient(): HttpClient = HttpClient {
    install(HttpTimeout) {
        requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
        socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
        connectTimeoutMillis = 30_000
    }
}
