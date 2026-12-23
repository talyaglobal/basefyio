package com.basefyio.app.core.session

import com.basefyio.app.core.network.ApiException
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.network.DeviceSession
import com.basefyio.app.core.network.RefreshBody
import com.basefyio.app.core.network.call
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/**
 * The session of this device: its tokens, and the one place that sends requests with them. The rules are in
 * `apps/mobile/SPEC.md`, sections 6 and 7. The state is only touched on the main thread.
 *
 * [scope] outlives the screens and is not cancelled by a failure in it.
 */
class Session(
    private val api: BasefyioApi,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private var accessToken: String? = null,
) {
    enum class Phase {
        /** Until the storage has been read. */
        STARTING,
        SIGNED_OUT,
        SIGNED_IN,

        /** This version is no longer served. Only a newer version of the app gets out of it. */
        UPDATE_REQUIRED,
    }

    /** The request needs a session and there is none, or it has just ended. */
    class Ended : Exception()

    private val mutablePhase = MutableStateFlow(Phase.STARTING)
    val phase: StateFlow<Phase> = mutablePhase.asStateFlow()

    var deviceId: String? = null
        private set
    private var refreshToken: String? = null
    private var refreshing: Deferred<String>? = null

    /**
     * Reads the storage at launch. When it cannot be read yet, the app stays at [Phase.STARTING] and asks again
     * later: that must not look like a sign-out.
     */
    suspend fun restore(): Unit = onMain {
        if (phase.value != Phase.STARTING) return@onMain
        try {
            deviceId = store.read(SessionItem.DEVICE_ID)
            refreshToken = store.read(SessionItem.REFRESH_TOKEN)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@onMain
        }
        mutablePhase.value =
            if (refreshToken != null && deviceId != null) Phase.SIGNED_IN else Phase.SIGNED_OUT
    }

    /** Takes over the session that a sign-in returned. */
    suspend fun begin(session: DeviceSession) = onMain {
        deviceId = session.deviceId
        refreshToken = session.refreshToken
        accessToken = session.accessToken
        save(SessionItem.DEVICE_ID, session.deviceId)
        save(SessionItem.REFRESH_TOKEN, session.refreshToken)
        mutablePhase.value = Phase.SIGNED_IN
    }

    /** Forgets the session. The device id stays. */
    suspend fun end() = onMain {
        refreshToken = null
        accessToken = null
        save(SessionItem.REFRESH_TOKEN, null)
        if (phase.value != Phase.UPDATE_REQUIRED) mutablePhase.value = Phase.SIGNED_OUT
    }

    fun requireUpdate() {
        mutablePhase.value = Phase.UPDATE_REQUIRED
    }

    /**
     * Sends a request that needs no session. Every request goes through here, so 426 blocks the app whichever
     * request meets it.
     */
    suspend fun <T> send(request: suspend BasefyioApi.() -> T): T = try {
        api.call(request)
    } catch (e: ApiException) {
        if (e.status == 426) requireUpdate()
        throw e
    }

    /** Sends a request with the access token. On 401 it refreshes the session once and repeats the request. */
    suspend fun <T> sendAuthorized(request: suspend BasefyioApi.(bearer: String) -> T): T = onMain {
        val token = accessToken ?: return@onMain sendWith(freshToken(insteadOf = null), request)
        try {
            sendWith(token, request)
        } catch (e: ApiException) {
            if (e.status != 401) throw e
            sendWith(freshToken(insteadOf = token), request)
        }
    }

    private suspend fun <T> sendWith(token: String, request: suspend BasefyioApi.(String) -> T): T =
        send { request("Bearer $token") }

    /** An access token other than [insteadOf]. However many requests ask at the same time, one refresh runs. */
    private suspend fun freshToken(insteadOf: String?): String {
        accessToken?.takeIf { it != insteadOf }?.let { return it }
        // In the scope of the session: a caller that goes away must not lose the new tokens.
        val attempt = refreshing
            ?: scope.async(Dispatchers.Main) { refreshTokens() }.also { refreshing = it }
        return attempt.await()
    }

    private suspend fun refreshTokens(): String {
        try {
            val sent = refreshToken ?: throw Ended()
            val new = try {
                send { refresh(RefreshBody(sent)) }
            } catch (e: ApiException) {
                if (e.status != 400 && e.status != 401) throw e
                // The only answer that ends a session.
                if (refreshToken == sent) end()
                throw Ended()
            }
            if (refreshToken != sent) throw Ended()
            val kept = new.refreshToken ?: sent
            refreshToken = kept
            if (kept != sent) save(SessionItem.REFRESH_TOKEN, kept)
            // The user may have signed out during the write.
            if (refreshToken != kept) throw Ended()
            accessToken = new.accessToken
            return new.accessToken
        } finally {
            refreshing = null
        }
    }

    /** A failed write is not worth signing the user out: the session goes on from memory. */
    private suspend fun save(item: SessionItem, value: String?) {
        try {
            store.write(item, value)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    private suspend fun <T> onMain(block: suspend () -> T): T = withContext(Dispatchers.Main.immediate) { block() }
}
