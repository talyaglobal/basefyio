package com.basefyio.app.core.network

import okhttp3.Interceptor
import okhttp3.Response

const val CLIENT_HEADER = "X-Basefyio-Client"

/** `android/<versionName> (<versionCode>)`, the form the API uses for its minimum-version gate. */
fun clientHeaderValue(versionName: String, versionCode: Int): String =
    "android/$versionName ($versionCode)"

class ClientHeaderInterceptor(private val value: String) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response =
        chain.proceed(chain.request().newBuilder().header(CLIENT_HEADER, value).build())
}
