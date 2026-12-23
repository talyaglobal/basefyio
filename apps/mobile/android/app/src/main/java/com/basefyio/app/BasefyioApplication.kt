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
import kotlinx.coroutines.MainScope
import okhttp3.HttpUrl.Companion.toHttpUrl

class BasefyioApplication : Application() {
    val signInCallback = SignInCallback(BuildConfig.DASHBOARD_URL)

    val sessionModel: SessionModel by lazy {
        val api = BasefyioApi.create(
            clientHeaderValue(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
            BuildConfig.API_URL.toHttpUrl(),
        )
        val store = KeystoreStore.create(this)
        val scope = MainScope()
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
}
