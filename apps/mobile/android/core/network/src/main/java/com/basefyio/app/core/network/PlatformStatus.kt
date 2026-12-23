package com.basefyio.app.core.network

import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * `GET /api/platform-status/public`, limited to what the app shows. Installed apps outlive server
 * changes, so reading is lenient; the rules are in `apps/mobile/SPEC.md`, section 1.
 */
@Serializable(with = PlatformStatusSerializer::class)
data class PlatformStatus(
    val overall: ServiceState,
    val components: List<StatusComponent> = emptyList(),
    val generatedAt: Instant? = null,
)

data class StatusComponent(
    val id: String,
    val label: String,
    val state: ServiceState,
    /** Percentage from 0 to 100; null when nothing was measured. */
    val availability30d: Double?,
    /** One entry per day, oldest first. */
    val days: List<StatusDay> = emptyList(),
)

/** [day] is `2026-12-23`, in UTC; [percent] is null when nothing was measured. */
data class StatusDay(val day: String, val percent: Double?)

enum class ServiceState(val serverName: String) {
    OPERATIONAL("operational"),
    DEGRADED("degraded"),
    DOWN("down"),
    UNKNOWN("unknown");

    companion object {
        fun from(value: String?): ServiceState = entries.firstOrNull { it.serverName == value } ?: UNKNOWN
    }
}

internal object PlatformStatusSerializer : KSerializer<PlatformStatus> {
    override val descriptor: SerialDescriptor = JsonElement.serializer().descriptor

    override fun deserialize(decoder: Decoder): PlatformStatus {
        val body = (decoder as JsonDecoder).decodeJsonElement() as? JsonObject
        val overall = body?.string("overall")
        val components = body?.get("components") as? JsonArray
        if (body == null || (overall == null && components == null)) {
            throw SerializationException("Not a platform status payload")
        }
        return PlatformStatus(
            overall = ServiceState.from(overall),
            components = components.orEmpty().mapNotNull(::component),
            generatedAt = body.string("generatedAt")?.let(::instant),
        )
    }

    override fun serialize(encoder: Encoder, value: PlatformStatus) =
        throw SerializationException("The app never sends a platform status")

    private fun component(element: JsonElement): StatusComponent? {
        val item = element as? JsonObject ?: return null
        val id = item.string("probe") ?: return null
        return StatusComponent(
            id = id,
            label = item.string("label")?.takeUnless(String::isBlank) ?: id,
            state = ServiceState.from(item.string("state")),
            availability30d = (item["last30d"] as? JsonObject)?.number("availabilityPct"),
            days = (item["days"] as? JsonArray).orEmpty().mapNotNull { day ->
                (day as? JsonObject)?.let { StatusDay(it.string("day") ?: return@let null, it.number("availabilityPct")) }
            },
        )
    }
}

internal fun instant(text: String): Instant? = try {
    OffsetDateTime.parse(text).toInstant()
} catch (_: DateTimeException) {
    null
}

private fun JsonObject.number(key: String): Double? =
    (this[key] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull

/** The text under [key]; null when it is missing or not a text. */
internal fun JsonObject.string(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
