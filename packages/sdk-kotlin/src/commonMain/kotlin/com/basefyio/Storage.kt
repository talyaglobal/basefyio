package com.basefyio

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.random.Random

/**
 * Buckets of one project. What a key may do depends on its authority: with the anon key alone only download is open;
 * a signed-in user may list, upload, remove and sign URLs; bucket management needs the service key.
 */
public class StorageClient internal constructor(private val http: HttpLayer, private val projectId: String) {
    private val base get() = "/projects/${encode(projectId)}/storage"

    public suspend fun listBuckets(): List<JsonObject> = http.json("GET", "$base/buckets").objects()

    public suspend fun createBucket(name: String, isPublic: Boolean = false): JsonObject =
        obj(http.json("POST", "$base/buckets", body = buildJsonObject { put("name", name); put("public", isPublic) }))

    public suspend fun deleteBucket(name: String) {
        http.json("DELETE", "$base/buckets/${encode(name)}")
    }

    public suspend fun updateBucket(name: String, isPublic: Boolean): JsonObject =
        obj(http.json("PATCH", "$base/buckets/${encode(name)}", body = buildJsonObject { put("public", isPublic) }))

    /** Object operations of one bucket. */
    public fun from(bucket: String): BucketApi = BucketApi(http, projectId, bucket)
}

/** Object operations of one bucket. */
public class BucketApi internal constructor(
    private val http: HttpLayer,
    private val projectId: String,
    private val bucket: String,
) {
    private val base get() = "/projects/${encode(projectId)}/storage/buckets/${encode(bucket)}"

    public suspend fun list(prefix: String = ""): List<JsonObject> =
        http.json("GET", "$base/objects", query = if (prefix.isEmpty()) emptyList() else listOf("prefix" to prefix)).objects()

    /**
     * Upload [data] as [path]. A single upload is capped by the platform (500 MB by default) and by the bucket's file
     * size limit.
     */
    public suspend fun upload(path: String, data: ByteArray, contentType: String = "application/octet-stream"): JsonObject {
        val filename = path.split("/").last().ifEmpty { "file" }.filterNot { it in "\"\r\n" }
        // Different for every upload, so the file's own bytes cannot contain it.
        val boundary = "basefyio-" + Random.nextBytes(16).joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
        val head = "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$filename\"\r\n" +
            "Content-Type: $contentType\r\n\r\n"
        val body = head.encodeToByteArray() + data + "\r\n--$boundary--\r\n".encodeToByteArray()
        val raw = http.send(
            "POST", "$base/objects", query = listOf("path" to path),
            body = HttpLayer.Body(body, "multipart/form-data; boundary=$boundary"),
        )
        return obj(parseJsonOrNull(raw.body))
    }

    public suspend fun download(path: String): ByteArray =
        http.send("GET", "$base/objects/download", query = listOf("path" to path)).body

    public suspend fun remove(paths: List<String>) {
        http.json("DELETE", "$base/objects", body = buildJsonObject { put("paths", JsonArray(paths.map(::JsonPrimitive))) })
    }

    /** A time-limited URL for one object; [expiresIn] is in seconds. */
    public suspend fun createSignedUrl(path: String, expiresIn: Int = 3600): String {
        val r = obj(http.json("GET", "$base/objects/url", query = listOf("path" to path, "expiry" to expiresIn.toString())))
        return r["url"].primitiveText() ?: ""
    }

    /** The permanent URL of an object in a public bucket, or null when the bucket is private. */
    public suspend fun publicUrl(path: String): String? {
        val r = obj(http.json("GET", "$base/public-url", query = listOf("path" to path)))
        return if ((r["public"] as? JsonPrimitive)?.booleanOrNull == true) r["url"].primitiveText() else null
    }
}

private fun obj(value: JsonElement?): JsonObject = value as? JsonObject ?: throw BasefyioException("unexpected response")
