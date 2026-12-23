package com.basefyio.app

import android.app.Application
import com.basefyio.app.core.network.BasefyioApi
import com.basefyio.app.core.network.clientHeaderValue

class BasefyioApplication : Application() {
    val api: BasefyioApi by lazy {
        BasefyioApi.create(clientHeaderValue(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
    }
}
