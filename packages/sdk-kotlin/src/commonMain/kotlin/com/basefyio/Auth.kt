package com.basefyio

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant

/** What the sign-up, sign-in and refresh routes return. */
public data class Tokens(
    val accessToken: String,
    val refreshToken: String,
    val expiresIn: Int,
    val userId: String?,
) {
    internal companion object {
        fun from(json: JsonElement?): Tokens? {
            val o = json as? JsonObject ?: return null
            val access = o["accessToken"].primitiveText()?.takeIf { it.isNotEmpty() } ?: return null
            return Tokens(
                accessToken = access,
                refreshToken = o["refreshToken"].primitiveText() ?: "",
                expiresIn = (o["expiresIn"] as? JsonPrimitive)?.intOrNull ?: 300,
                userId = o["userId"].primitiveText(),
            )
        }
    }
}

/** The signed-in user's state kept on the client. */
public data class Session(
    val accessToken: String,
    val refreshToken: String,
    /** Null when no expiry is known (a token set with [AuthClient.setAccessToken]); such a session is never refreshed. */
    val expiresAt: Instant?,
    val userId: String?,
)

/**
 * Signs users up and in and keeps their session on the client. After [signIn] every request carries
 * `Authorization: Bearer <token>` beside the project key, so the data API runs as that user. With auto refresh (the
 * default) a token about to expire is refreshed right before it is used; concurrent calls share one refresh.
 */
public class AuthClient internal constructor(
    private val http: HttpLayer,
    private val autoRefresh: Boolean,
    private val now: () -> Instant = { Clock.System.now() },
) {
    private val state = MutableStateFlow<Session?>(null)
    private val refreshLock = Mutex()

    /** The current session, or null when signed out. */
    public val session: Session? get() = state.value

    /** The session as it changes: sign-in, refresh, sign-out. */
    public val sessionFlow: StateFlow<Session?> = state.asStateFlow()

    public suspend fun signUp(
        email: String,
        password: String,
        firstName: String? = null,
        lastName: String? = null,
        captchaToken: String? = null,
    ): Tokens = tokenCall(
        "/rest/v1/auth/signup",
        buildJsonObject {
            put("email", email)
            put("password", password)
            firstName?.let { put("firstName", it) }
            lastName?.let { put("lastName", it) }
            captchaToken?.let { put("captchaToken", it) }
        },
    )

    /** [captchaToken] is only needed when the project turned on bot protection. */
    public suspend fun signIn(email: String, password: String, captchaToken: String? = null): Tokens = tokenCall(
        "/rest/v1/auth/signin",
        buildJsonObject {
            put("email", email)
            put("password", password)
            captchaToken?.let { put("captchaToken", it) }
        },
    )

    /** Forget the session on this client. There is no server-side session to end. */
    public fun signOut() {
        state.value = null
    }

    /** The signed-in user, as the API describes it. */
    public suspend fun getUser(): JsonObject {
        if (session == null) throw BasefyioException("Not signed in")
        return http.json("GET", "/rest/v1/auth/me") as? JsonObject ?: throw BasefyioException("unexpected response")
    }

    /**
     * Exchange the refresh token for new tokens. A refusal of the token (400 or 401) ends the session; any
     * other failure (no connection, 429, 5xx) keeps it so the caller can retry.
     */
    public suspend fun refresh(): Tokens {
        val s = session
        if (s == null || s.refreshToken.isEmpty()) throw BasefyioException("No refresh token available")
        try {
            val data = http.json("POST", "/rest/v1/auth/refresh", body = buildJsonObject { put("refreshToken", s.refreshToken) }, auth = false)
            val tokens = Tokens.from(data) ?: throw BasefyioException("unexpected response")
            // Signed out, or somebody else signed in, while the request was under way.
            if (!replaceSession(s.refreshToken, newSession(tokens))) throw BasefyioException("The session has ended")
            return tokens
        } catch (e: BasefyioException) {
            if (e.status == 400 || e.status == 401) replaceSession(s.refreshToken, null)
            throw e
        }
    }

    /**
     * Use an access token obtained elsewhere. No expiry is known, so it is never refreshed. It replaces the current
     * session, whose refresh token belongs to another sign-in.
     */
    public fun setAccessToken(token: String) {
        state.value = Session(accessToken = token, refreshToken = "", expiresAt = null, userId = null)
    }

    /** The token to send with the next request, refreshing it first when it is about to expire. */
    internal suspend fun bearer(): String? {
        if (autoRefresh && needsRefresh(session)) {
            refreshLock.withLock {
                // Another caller may have refreshed while this one waited.
                if (needsRefresh(session)) runCatching { refresh() }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
            }
        }
        return session?.accessToken
    }

    private fun needsRefresh(s: Session?): Boolean {
        val exp = s?.expiresAt ?: return false
        return s.refreshToken.isNotEmpty() && now() >= exp - 30.seconds
    }

    private suspend fun tokenCall(path: String, body: JsonObject): Tokens {
        val tokens = Tokens.from(http.json("POST", path, body = body, auth = false)) ?: throw BasefyioException("unexpected response")
        setSession(tokens)
        return tokens
    }

    private fun setSession(t: Tokens) {
        state.value = newSession(t)
    }

    private fun newSession(t: Tokens) = Session(t.accessToken, t.refreshToken, now() + t.expiresIn.seconds, t.userId)

    /** Changes the session only while it is still the one with this refresh token. */
    private fun replaceSession(refreshToken: String, next: Session?): Boolean {
        while (true) {
            val held = state.value
            if (held?.refreshToken != refreshToken) return false
            if (state.compareAndSet(held, next)) return true
        }
    }
}
