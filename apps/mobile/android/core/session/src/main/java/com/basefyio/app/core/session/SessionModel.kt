package com.basefyio.app.core.session

import com.basefyio.app.core.network.Account
import com.basefyio.app.core.network.ApiException
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.network.ErrorCode
import com.basefyio.app.core.network.ExchangeBody
import com.basefyio.app.core.network.PlatformStatus
import com.basefyio.app.core.network.StartSignInBody
import com.basefyio.app.core.network.WorkspaceApi
import java.security.SecureRandom
import java.util.Locale
import java.util.TimeZone
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface SignInState {
    data object Idle : SignInState

    data object WaitingForBrowser : SignInState

    data object Exchanging : SignInState

    data object Denied : SignInState

    data class Failed(val reason: SignInFailure) : SignInState
}

sealed interface AccountState {
    data object Loading : AccountState

    data object Failed : AccountState

    data class Loaded(val account: Account) : AccountState
}

enum class SignOutState { IDLE, RUNNING, FAILED }

data class SessionUiState(
    val signIn: SignInState = SignInState.Idle,
    val account: AccountState = AccountState.Loading,
    val signOut: SignOutState = SignOutState.IDLE,
    /** The team the user chose last; see [teamId]. */
    val storedTeamId: String? = null,
) {
    val teamId: String?
        get() = (account as? AccountState.Loaded)?.let { loaded ->
            selectedTeam(loaded.account.teams.map { it.id }, storedTeamId)
        }
}

/** What the app says about this device when it signs in. */
class DeviceDetails(val name: String, val model: String, val osVersion: String)

/**
 * Opens the page in the system browser. The browser answers later, through [SessionModel.onCallback],
 * [SessionModel.onBrowserClosed] or [SessionModel.onBrowserFailed]. Tests replace it.
 */
fun interface SignInBrowser {
    fun open(page: String)
}

/**
 * Signing in, the account and signing out, as the screens show them. The rules are in `apps/mobile/SPEC.md`,
 * sections 6 to 10. Call it on the main thread. One instance lives as long as the process, because the browser may
 * answer an activity other than the one that opened it. [scope] runs on the main thread.
 */
class SessionModel(
    private val session: Session,
    private val store: SessionStore,
    private val callback: SignInCallback,
    private val device: DeviceDetails,
    private val appVersion: String,
    private val scope: CoroutineScope,
) {
    val phase: StateFlow<Session.Phase> = session.phase

    private val state = MutableStateFlow(SessionUiState())
    val uiState: StateFlow<SessionUiState> = state.asStateFlow()

    private var starting: Job? = null
    private var loading: Job? = null

    /** At launch, and again when the app comes to the front and the storage could not be read before. */
    fun start() {
        if (phase.value != Session.Phase.STARTING || starting?.isActive == true) return
        starting = scope.launch {
            val team = quietly { store.read(SessionItem.TEAM_ID) }
            state.update { it.copy(storedTeamId = team) }
            session.restore()
            loadAccount()
        }
    }

    /** The public platform status, for Home. */
    suspend fun platformStatus(): PlatformStatus = session.send { platformStatus() }

    /** The projects of the user, for Home and the project screen. */
    val workspace: WorkspaceApi = object : WorkspaceApi {
        override suspend fun home(teamId: String) = session.sendAuthorized { home(it, teamId) }
        override suspend fun projects(teamId: String) = session.sendAuthorized { projects(it, teamId) }.projects
        override suspend fun project(id: String) = session.sendAuthorized { project(it, id) }
    }

    // Signing in

    /** "Sign in" and "Create account" both do this; the user chooses on the page. */
    fun signIn(browser: SignInBrowser) {
        val now = state.value.signIn
        if (now == SignInState.WaitingForBrowser || now == SignInState.Exchanging) return
        show(SignInState.WaitingForBrowser)
        scope.launch {
            val nonce = makeNonce()
            try {
                val page = session.send {
                    startSignIn(StartSignInBody(nonce, PLATFORM, device.name, appVersion))
                }.authorizeUrl
                require(page.startsWith("https://") || page.startsWith("http://")) { "Not a web page" }
                store.write(SessionItem.PENDING_NONCE, nonce)
                browser.open(page)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                show(SignInState.Failed(SignInFailure.from(e)))
            }
        }
    }

    /**
     * The browser reached [url]. It may come after [onBrowserClosed], or in a new process; an address that belongs to
     * no sign-in of this device is ignored.
     */
    fun onCallback(url: String) {
        val result = callback.parse(url) ?: return
        start()
        scope.launch {
            starting?.join()
            val before = state.value.signIn
            if (phase.value != Session.Phase.SIGNED_OUT || before == SignInState.Exchanging) return@launch
            show(SignInState.Exchanging)
            val nonce = quietly { store.read(SessionItem.PENDING_NONCE) }
            if (nonce == null) {
                show(before)
                return@launch
            }
            quietly { store.write(SessionItem.PENDING_NONCE, null) }
            when (result) {
                is SignInCallback.Result.Code -> exchange(result.code, nonce)
                SignInCallback.Result.Denied -> show(SignInState.Denied)
                is SignInCallback.Result.Failed -> show(SignInState.Failed(result.reason))
            }
        }
    }

    /** The user closed the browser, or it is a browser that answers with a link instead of a result. */
    fun onBrowserClosed() {
        if (state.value.signIn == SignInState.WaitingForBrowser) show(SignInState.Idle)
    }

    fun onBrowserFailed() {
        if (state.value.signIn == SignInState.WaitingForBrowser) show(SignInState.Failed(SignInFailure.OTHER))
    }

    private suspend fun exchange(code: String, nonce: String) {
        val details = ExchangeBody.Device(
            id = session.deviceId,
            model = device.model,
            osVersion = device.osVersion,
            locale = Locale.getDefault().toLanguageTag(),
            timezone = TimeZone.getDefault().id,
        )
        try {
            session.begin(session.send { exchange(ExchangeBody(code, nonce, details)) })
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Whatever went wrong, the code is spent or about to expire: only a new start helps.
            show(SignInState.Failed(SignInFailure.OTHER))
            return
        }
        show(SignInState.Idle)
        loadAccount()
    }

    private fun show(signIn: SignInState) = state.update { it.copy(signIn = signIn) }

    // The account

    /** Loads the account, unless a load is already running. */
    fun loadAccount() {
        if (phase.value != Session.Phase.SIGNED_IN || loading?.isActive == true) return
        state.update { it.copy(account = AccountState.Loading) }
        loading = scope.launch {
            val loaded = try {
                val account = session.sendAuthorized { bootstrap(it) }
                if (isTooOld(appVersion, account.minimumVersion)) session.requireUpdate()
                AccountState.Loaded(account)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                AccountState.Failed
            }
            state.update { it.copy(account = loaded) }
        }
    }

    fun selectTeam(id: String) {
        state.update { it.copy(storedTeamId = id) }
        scope.launch { quietly { store.write(SessionItem.TEAM_ID, id) } }
    }

    // Signing out

    fun signOut() {
        val deviceId = session.deviceId ?: return
        if (phase.value != Session.Phase.SIGNED_IN || state.value.signOut == SignOutState.RUNNING) return
        state.update { it.copy(signOut = SignOutState.RUNNING) }
        scope.launch {
            val gone = try {
                session.sendAuthorized { signOut(it, deviceId) }
                true
            } catch (e: CancellationException) {
                throw e
            } catch (_: Session.Ended) {
                true
            } catch (e: ApiException) {
                // The server does not know this session any more.
                e.status == 401 || (e.status == 404 && e.code == ErrorCode.DEVICE_NOT_FOUND)
            } catch (_: Exception) {
                false
            }
            if (gone) {
                loading?.cancel()
                session.end()
                state.update { it.copy(signOut = SignOutState.IDLE, account = AccountState.Loading) }
            } else {
                val signedIn = phase.value == Session.Phase.SIGNED_IN
                state.update { it.copy(signOut = if (signedIn) SignOutState.FAILED else SignOutState.IDLE) }
            }
        }
    }

    /** For storage that the app can do without. */
    private suspend fun <T> quietly(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private companion object {
        const val PLATFORM = "android"
    }
}

/** 32 random bytes as 64 lower-case hex characters. */
internal fun makeNonce(): String =
    ByteArray(32).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(Locale.ROOT, it) }

/** The stored choice while the user is in that team, otherwise the first team. */
internal fun selectedTeam(ids: List<String>, stored: String?): String? =
    stored?.takeIf { it in ids } ?: ids.firstOrNull()

/** Compares number by number. A minimum that is no version is ignored. */
internal fun isTooOld(version: String, minimum: String?): Boolean {
    fun numbers(text: String): List<Int>? = text.split('.').map { it.toIntOrNull() ?: return null }
    val need = minimum?.let(::numbers) ?: return false
    val have = numbers(version) ?: return false
    for (index in 0 until maxOf(need.size, have.size)) {
        val difference = (have.getOrElse(index) { 0 }).compareTo(need.getOrElse(index) { 0 })
        if (difference != 0) return difference < 0
    }
    return false
}
