package com.basefyio

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull

/** What a table call returns. [count] is the total number of rows that match the filters (before limit) on reads. */
public class QueryResult(public val rows: List<JsonObject>, public val count: Int?) {
    /** The rows decoded into `T` (a `@Serializable` class). */
    public inline fun <reified T> decode(json: Json = BasefyioJson): List<T> = rows.map { json.decodeFromJsonElement<T>(it) }
}

private val FILTER_OPERATORS = setOf(
    "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "match", "imatch", "in", "is", "isdistinct",
    "fts", "plfts", "phfts", "wfts", "cs", "cd", "ov", "sl", "sr", "nxl", "nxr", "adj",
)
private val TEXT_SEARCH_OP = Regex("^(fts|plfts|phfts|wfts)\\([A-Za-z_][A-Za-z0-9_]*\\)$")

/** Render one operand the way the data API reads it. */
public fun formatValue(v: Any?): String = when (v) {
    null -> "null"
    is Boolean -> if (v) "true" else "false"
    is String -> v
    is JsonPrimitive -> v.content
    else -> v.toString()
}

private fun formatListItem(v: Any?): String? {
    val s = formatValue(v)
    if (s.none { it in ",()'\" \t\r\n" }) return s
    if ('"' !in s) return "\"$s\""
    if ('\'' !in s) return "'$s'"
    return null
}

/**
 * One table operation, built fluently and sent with [execute]. Build errors (an unknown operator, a negative limit)
 * are kept and thrown by [execute], so a chain never has to check each step.
 *
 * ```kotlin
 * val res = bf.from("todos").select("id,title").eq("done", false).order("id").limit(20).execute()
 * bf.from("todos").insert(mapOf("title" to "write docs")).execute()
 * bf.from("todos").update(mapOf("done" to true)).eq("id", 7).execute()
 * bf.from("todos").delete().eq("id", 7).execute()
 * ```
 *
 * The server caps [limit] at 1000 rows per request; page with [range] or [offset].
 */
public class Query internal constructor(private val http: HttpLayer, private val table: String) {
    private var op = "select"
    private var cols = "*"
    private val filters = mutableListOf<Pair<String, String>>()
    private val orderBy = mutableListOf<String>()
    private var limitN: Int? = null
    private var offsetN: Int? = null
    private var singleRow = false
    private var body: JsonElement? = null
    private var prefer: String? = null
    private var failure: BasefyioException? = null

    init {
        if (table.isEmpty()) failure = BasefyioException("table name must be a non-empty string")
    }

    private fun fail(m: String): Query {
        if (failure == null) failure = BasefyioException(m)
        return this
    }

    /**
     * Read rows. After [insert], [update] or [delete] it does not turn the write into a read: it names the columns the
     * write returns.
     */
    public fun select(columns: String = "*"): Query = apply {
        if (op != "select") prefer = "return=representation"
        cols = columns.trim().ifEmpty { "*" }
    }

    /** Insert one row (a JSON object) or several (a JSON array of objects). */
    public fun insert(rows: JsonElement, returning: Boolean = true): Query = apply {
        op = "insert"; cols = "*"; body = rows; prefer = if (returning) "return=representation" else null
    }

    /** Insert one row given as a JSON object. */
    public fun insert(row: JsonObject, returning: Boolean = true): Query = insert(row as JsonElement, returning)

    /** Insert one row given as a map. */
    public fun insert(row: Map<String, Any?>, returning: Boolean = true): Query = insert(jsonOf(row), returning)

    /** Insert several rows given as maps. */
    public fun insert(rows: List<Map<String, Any?>>, returning: Boolean = true): Query = insert(jsonOf(rows), returning)

    /** Update the rows selected by the filters. The data API refuses an update without a filter. */
    public fun update(values: JsonObject, returning: Boolean = true): Query = apply {
        op = "update"; cols = "*"; body = values; prefer = if (returning) "return=representation" else null
    }

    public fun update(values: Map<String, Any?>, returning: Boolean = true): Query =
        update(jsonOf(values) as JsonObject, returning)

    /** Delete the rows selected by the filters. The data API refuses a delete without a filter. */
    public fun delete(returning: Boolean = true): Query = apply {
        op = "delete"; cols = "*"; prefer = if (returning) "return=representation" else null
    }

    public fun filter(column: String, operator: String, value: Any?): Query {
        if (!validOperator(operator)) return fail("unknown filter operator \"$operator\"")
        filters += column to "$operator.${formatValue(value)}"
        return this
    }

    private fun validOperator(o: String) = o in FILTER_OPERATORS || TEXT_SEARCH_OP.matches(o)

    public fun eq(column: String, value: Any?): Query = filter(column, "eq", value)
    public fun neq(column: String, value: Any?): Query = filter(column, "neq", value)
    public fun gt(column: String, value: Any?): Query = filter(column, "gt", value)
    public fun gte(column: String, value: Any?): Query = filter(column, "gte", value)
    public fun lt(column: String, value: Any?): Query = filter(column, "lt", value)
    public fun lte(column: String, value: Any?): Query = filter(column, "lte", value)

    /** `LIKE`; `*` in the pattern is a wildcard (`%` works too). */
    public fun like(column: String, pattern: String): Query = filter(column, "like", pattern)
    public fun ilike(column: String, pattern: String): Query = filter(column, "ilike", pattern)

    /** Array/JSON containment (`@>`); pass the Postgres literal, e.g. `{a,b}`. */
    public fun contains(column: String, value: String): Query = filter(column, "cs", value)

    /** `IS NULL`, `IS TRUE`, `IS FALSE` or `IS UNKNOWN`: [value] is null, a Boolean or the string "unknown". */
    public fun isValue(column: String, value: Any?): Query {
        when {
            value == null -> filters += column to "is.null"
            value is Boolean -> filters += column to "is.$value"
            value == "unknown" -> filters += column to "is.unknown"
            else -> return fail("isValue() expects null, a Boolean or \"unknown\"")
        }
        return this
    }

    /** `column IN (…)`. An empty list matches no rows. */
    public fun inList(column: String, values: List<Any?>): Query {
        val items = mutableListOf<String>()
        for (v in values) {
            items += formatListItem(v)
                ?: return fail("inList() cannot send \"${formatValue(v)}\": it contains both quote characters. Use sql() for this value.")
        }
        filters += column to "in.(${items.joinToString(",")})"
        return this
    }

    /** Negate one condition: `column=not.operator.value`. */
    public fun not(column: String, operator: String, value: Any?): Query {
        if (!validOperator(operator)) return fail("unknown filter operator \"$operator\"")
        filters += column to "not.$operator.${formatValue(value)}"
        return this
    }

    /** OR a group of conditions in the data API's own syntax, e.g. `status.eq.active,role.eq.admin`. */
    public fun or(conditions: String): Query = apply { filters += "or" to group(conditions) }
    public fun and(conditions: String): Query = apply { filters += "and" to group(conditions) }

    /** Full-text search: [type] is fts, plfts, phfts or wfts; [config] names the text search configuration. */
    public fun textSearch(column: String, query: String, type: String = "fts", config: String? = null): Query {
        if (type !in setOf("fts", "plfts", "phfts", "wfts")) return fail("text search type must be fts, plfts, phfts or wfts")
        filters += column to "${config?.let { "$type($it)" } ?: type}.$query"
        return this
    }

    public fun order(column: String, descending: Boolean = false): Query = apply {
        orderBy += "$column.${if (descending) "desc" else "asc"}"
    }

    public fun limit(n: Int): Query = if (n < 0) fail("limit must be a non-negative integer") else apply { limitN = n }
    public fun offset(n: Int): Query = if (n < 0) fail("offset must be a non-negative integer") else apply { offsetN = n }

    /** Rows [start] to [end] inclusive, zero-based. */
    public fun range(start: Int, end: Int): Query =
        if (start < 0 || end < start) fail("range must be 0 <= start <= end") else apply { offsetN = start; limitN = end - start + 1 }

    /** Return only the first row. */
    public fun single(): Query = apply { singleRow = true; limitN = 1 }

    /** The query string as (key, value) pairs, in the order they are sent. */
    public val params: List<Pair<String, String>>
        get() {
            val out = mutableListOf<Pair<String, String>>()
            if (op == "select" || cols != "*") out += "select" to cols
            if (op != "insert") out += filters
            if (op == "select") {
                if (orderBy.isNotEmpty()) out += "order" to orderBy.joinToString(",")
                limitN?.let { out += "limit" to it.toString() }
                offsetN?.let { out += "offset" to it.toString() }
            }
            return out
        }

    public suspend fun execute(): QueryResult {
        failure?.let { throw it }
        if ((op == "update" || op == "delete") && (offsetN != null || (limitN != null && !singleRow))) {
            throw BasefyioException("limit, offset and range do not apply to $op(): it changes every row the filters match")
        }
        val path = "/rest/v1/${encode(table)}"
        val headers = prefer?.let { mapOf("Prefer" to it) } ?: emptyMap()
        val raw = when (op) {
            "select" -> http.json("GET", path, query = params)
            "insert" -> http.json("POST", path, query = params, body = body, extraHeaders = headers)
            "update" -> http.json("PATCH", path, query = params, body = body, extraHeaders = headers)
            else -> http.json("DELETE", path, query = params, extraHeaders = headers)
        }
        var rows: List<JsonObject> = emptyList()
        var count: Int? = null
        when (raw) {
            is JsonArray -> rows = raw.objects()
            is JsonObject -> {
                rows = raw["data"].objects()
                count = (raw["count"] as? JsonPrimitive)?.intOrNull
            }
            else -> {}
        }
        if (singleRow && rows.size > 1) rows = rows.take(1)
        return QueryResult(rows, count)
    }
}

private fun group(conditions: String): String {
    val c = conditions.trim()
    return if (c.startsWith("(") && c.endsWith(")")) c else "($c)"
}
