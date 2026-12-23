package com.basefyio.app.core.network

import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.GET

interface BasefyioApi {
    @GET("platform-status/public")
    suspend fun platformStatus(): PlatformStatus

    companion object {
        val PRODUCTION_URL: HttpUrl = "https://api.basefyio.com/api/".toHttpUrl()

        internal val json = Json {
            ignoreUnknownKeys = true
            coerceInputValues = true
        }

        fun create(clientHeader: String, baseUrl: HttpUrl = PRODUCTION_URL): BasefyioApi {
            val client = OkHttpClient.Builder()
                .addInterceptor(ClientHeaderInterceptor(clientHeader))
                .callTimeout(20, TimeUnit.SECONDS)
                .build()
            return Retrofit.Builder()
                .baseUrl(baseUrl)
                .client(client)
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
                .create(BasefyioApi::class.java)
        }
    }
}
