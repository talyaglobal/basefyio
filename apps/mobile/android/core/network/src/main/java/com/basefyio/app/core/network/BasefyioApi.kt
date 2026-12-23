package com.basefyio.app.core.network

import java.util.concurrent.TimeUnit
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

// Paths and shapes of the mobile API, all in this file. Written by hand until the client is generated from the
// contract. The rules for reading an account are in apps/mobile/SPEC.md, section 9; home and
// projects are in Workspace.kt.

interface BasefyioApi {
    @GET("platform-status/public")
    suspend fun platformStatus(): PlatformStatus

    @POST("auth/mobile/start")
    suspend fun startSignIn(@Body body: StartSignInBody): StartedSignIn

    @POST("auth/mobile/exchange")
    suspend fun exchange(@Body body: ExchangeBody): DeviceSession

    @POST("auth/refresh")
    suspend fun refresh(@Body body: RefreshBody): RefreshedSession

    @GET("mobile/v1/bootstrap")
    suspend fun bootstrap(@Header("Authorization") bearer: String): Account

    @GET("mobile/v1/home")
    suspend fun home(@Header("Authorization") bearer: String, @Query("teamId") teamId: String): TeamSummary

    @GET("mobile/v1/projects")
    suspend fun projects(@Header("Authorization") bearer: String, @Query("teamId") teamId: String): ProjectList

    @GET("mobile/v1/projects/{id}")
    suspend fun project(@Header("Authorization") bearer: String, @Path("id") id: String): ProjectDetail

    @DELETE("mobile/v1/devices/{id}")
    suspend fun signOut(@Header("Authorization") bearer: String, @Path("id") deviceId: String)

    companion object {
        internal val json = Json { ignoreUnknownKeys = true }

        /** [configure] lets tests answer requests without a server. */
        fun create(
            clientHeader: String,
            baseUrl: HttpUrl,
            retryAfter: RetryAfterInterceptor = RetryAfterInterceptor(),
            configure: OkHttpClient.Builder.() -> Unit = {},
        ): BasefyioApi {
            val client = OkHttpClient.Builder()
                .addInterceptor(ClientHeaderInterceptor(clientHeader))
                .addInterceptor(retryAfter)
                .callTimeout(20, TimeUnit.SECONDS)
                .apply(configure)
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

/** Codes the app reacts to. Any other code is a failure like any other. */
object ErrorCode {
    const val RATE_LIMITED = "rate_limited"
    const val UNAVAILABLE = "unavailable"
    const val DEVICE_NOT_FOUND = "device_not_found"
}

/** An answer that is a failure. [code] is its stable name; null when the answer does not have the API's error shape. */
class ApiException(val status: Int, val code: String?) : Exception("$status $code")

/** Runs a request and turns a failed answer into an [ApiException]. */
suspend fun <T> BasefyioApi.call(request: suspend BasefyioApi.() -> T): T = try {
    request()
} catch (e: HttpException) {
    val code = try {
        val body = e.response()?.errorBody()?.string().orEmpty()
        (BasefyioApi.json.parseToJsonElement(body) as? JsonObject)?.string("code")
    } catch (_: Exception) {
        null
    }
    throw ApiException(e.code(), code)
}

@Serializable
class StartSignInBody(val nonce: String, val platform: String, val deviceName: String, val appVersion: String)

@Serializable
class StartedSignIn(val authorizeUrl: String)

@Serializable
class ExchangeBody(val code: String, val nonce: String, val device: Device) {
    @Serializable
    class Device(
        /** The id of an earlier sign-in on this device, so it is not listed twice. Null is not sent. */
        val id: String? = null,
        val model: String,
        val osVersion: String,
        val locale: String,
        val timezone: String,
    )
}

@Serializable
class DeviceSession(val deviceId: String, val accessToken: String, val refreshToken: String)

@Serializable
class RefreshBody(val refreshToken: String)

@Serializable
class RefreshedSession(
    val accessToken: String,
    /** Replaces the stored one. Without it the stored one stays valid. */
    val refreshToken: String? = null,
)

/** The answer of `GET /mobile/v1/bootstrap`: who is signed in, and what this version may do. */
@Serializable(with = AccountSerializer::class)
data class Account(
    val email: String,
    /** Null when the user has not given a name. */
    val name: String? = null,
    val teams: List<Team> = emptyList(),
    /** Names of the feature flags that are on. */
    val features: Set<String> = emptySet(),
    /** Oldest supported version of the Android app. */
    val minimumVersion: String? = null,
)

data class Team(val id: String, val name: String, val role: TeamRole)

enum class TeamRole { OWNER, ADMIN, MEMBER }

internal object AccountSerializer : KSerializer<Account> {
    override val descriptor: SerialDescriptor = JsonElement.serializer().descriptor

    override fun deserialize(decoder: Decoder): Account {
        val body = (decoder as JsonDecoder).decodeJsonElement() as? JsonObject
        val user = body?.get("user") as? JsonObject
        val email = user?.string("email") ?: throw SerializationException("Not an account")
        return Account(
            email = email,
            name = user.string("name")?.takeUnless(String::isBlank),
            teams = (body["teams"] as? JsonArray).orEmpty().mapNotNull(::team),
            features = (body["features"] as? JsonObject).orEmpty().filterValues(::isTrue).keys,
            minimumVersion = (body["minimumVersions"] as? JsonObject)?.string("android"),
        )
    }

    override fun serialize(encoder: Encoder, value: Account) =
        throw SerializationException("The app never sends an account")

    private fun team(element: JsonElement): Team? {
        val item = element as? JsonObject ?: return null
        return Team(
            id = item.string("id") ?: return null,
            name = item.string("name") ?: return null,
            role = TeamRole.entries.firstOrNull { it.name == item.string("role") } ?: TeamRole.MEMBER,
        )
    }

    private fun isTrue(element: JsonElement) =
        element is JsonPrimitive && !element.isString && element.booleanOrNull == true
}
