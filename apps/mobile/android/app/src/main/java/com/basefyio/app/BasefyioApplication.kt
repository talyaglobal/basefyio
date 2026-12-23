package com.basefyio.app

import android.app.Application
import android.os.Build
import android.provider.Settings
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.network.clientHeaderValue
import com.basefyio.app.core.session.DeviceDetails
import com.basefyio.app.core.session.KeystoreStore
import com.basefyio.app.core.session.Session
import com.basefyio.app.core.session.SessionModel
import com.basefyio.app.core.session.SignInCallback
import com.basefyio.app.core.workspace.WorkspaceModel
import java.time.Instant
import kotlinx.coroutines.MainScope
import okhttp3.HttpUrl.Companion.toHttpUrl

class BasefyioApplication : Application() {
    val signInCallback = SignInCallback(BuildConfig.DASHBOARD_URL)

    /** Set by the first activity, before anything below is used. Always null in release builds. */
    var replacements: Replacements? = null

    private val scope = MainScope()

    val sessionModel: SessionModel by lazy {
        val api = BasefyioApi.create(
            clientHeaderValue(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
            BuildConfig.API_URL.toHttpUrl(),
        ) { replacements?.let { addInterceptor(it.server) } }
        val store = replacements?.store ?: KeystoreStore.create(this)
        SessionModel(
            session = Session(api, store, scope),
            store = store,
            callback = signInCallback,
            device = DeviceDetails(
                name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL,
                model = Build.MODEL,
                osVersion = Build.VERSION.RELEASE,
            ),
            appVersion = BuildConfig.VERSION_NAME,
            scope = scope,
        )
    }

    val workspaceModel: WorkspaceModel by lazy {
        WorkspaceModel(sessionModel.workspace, replacements?.planned, scope, replacements?.now ?: Instant::now)
    }
}
