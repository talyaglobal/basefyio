package com.basefyio

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Turn plain Kotlin values into JSON: `null`, strings, numbers, booleans, [Map]s with string keys, [Iterable]s,
 * arrays and [JsonElement]s (kept as they are). Anything else throws [IllegalArgumentException]; encode your own
 * `@Serializable` classes with `Json.encodeToJsonElement` instead.
 *
 * ```kotlin
 * bf.from("todos").insert(jsonOf(mapOf("title" to "write docs", "done" to false)))
 * ```
 */
public fun jsonOf(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is String -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Char -> JsonPrimitive(value.toString())
    is Map<*, *> -> JsonObject(
        value.entries.associate { (k, v) ->
            require(k is String) { "jsonOf: map keys must be strings, got ${k?.let { it::class.simpleName }}" }
            k to jsonOf(v)
        },
    )
    is Iterable<*> -> JsonArray(value.map(::jsonOf))
    is Array<*> -> JsonArray(value.map(::jsonOf))
    is IntArray -> JsonArray(value.map { JsonPrimitive(it) })
    is LongArray -> JsonArray(value.map { JsonPrimitive(it) })
    is DoubleArray -> JsonArray(value.map { JsonPrimitive(it) })
    is BooleanArray -> JsonArray(value.map { JsonPrimitive(it) })
    else -> throw IllegalArgumentException(
        "jsonOf: cannot turn ${value::class.simpleName} into JSON; encode it with Json.encodeToJsonElement",
    )
}

/** The JSON settings every decode in this package uses unless you pass your own: unknown keys are ignored. */
public val BasefyioJson: Json = Json { ignoreUnknownKeys = true }

internal fun parseJsonOrNull(bytes: ByteArray): JsonElement? =
    try {
        Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true))
    } catch (_: Exception) {
        null
    }

/** The text of a JSON primitive (strings unquoted), or null for JSON null, objects and arrays. */
internal fun JsonElement?.primitiveText(): String? =
    (this as? JsonPrimitive)?.takeUnless { it is JsonNull }?.content

internal fun JsonElement?.objects(): List<JsonObject> =
    (this as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
