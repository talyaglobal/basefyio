import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What a table call returns. `count` is the total number of rows that match the filters (before limit) on reads.
public struct QueryResult {
    public let rows: [JSON]
    public let count: Int?
}

private let filterOperators: Set<String> = [
    "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "match", "imatch", "in", "is", "isdistinct",
    "fts", "plfts", "phfts", "wfts", "cs", "cd", "ov", "sl", "sr", "nxl", "nxr", "adj",
]
private let textSearchOp = try! NSRegularExpression(pattern: "^(fts|plfts|phfts|wfts)\\([A-Za-z_][A-Za-z0-9_]*\\)$")

/// The value when it really is a Bool. `as? Bool` alone also accepts the numbers 0 and 1 of a decoded JSON row, so a
/// filter on `row["id"]` would send `true` for row 1.
private func boolValue(_ v: Any) -> Bool? {
    if type(of: v) == Bool.self { return v as? Bool }
    if type(of: v) == Int8.self { return nil }
    guard let n = v as? NSNumber, String(cString: n.objCType) == "c" else { return nil }
    return n.boolValue
}

/// Render one operand the way the data API reads it.
public func formatValue(_ v: Any?) -> String {
    switch v {
    case nil: return "null"
    case let v? where boolValue(v) != nil: return boolValue(v)! ? "true" : "false"
    case let d as Date:
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    case let s as String: return s
    case let v?: return "\(v)"
    }
}

private func formatListItem(_ v: Any?) -> String? {
    let s = formatValue(v)
    if s.rangeOfCharacter(from: CharacterSet(charactersIn: ",()'\" \t\r\n")) == nil { return s }
    if !s.contains("\"") { return "\"\(s)\"" }
    if !s.contains("'") { return "'\(s)'" }
    return nil
}

/// One table operation, built fluently and sent with `execute()`. Build errors (an unknown operator, a negative
/// limit) are kept and thrown by `execute()`, so a chain never has to check each step.
///
/// ```swift
/// let res = try await bf.from("todos").select("id,title").eq("done", false).order("id").limit(20).execute()
/// try await bf.from("todos").insert(["title": "write docs"]).execute()
/// try await bf.from("todos").update(["done": true]).eq("id", 7).execute()
/// try await bf.from("todos").delete().eq("id", 7).execute()
/// ```
///
/// The server caps `limit` at 1000 rows per request; page with `range` or `offset`.
public final class Query {
    private let http: HTTPLayer
    private let table: String
    private var op = "select"
    private var cols = "*"
    private var filters: [(String, String)] = []
    private var orderBy: [String] = []
    private var limitN: Int?
    private var offsetN: Int?
    private var singleRow = false
    private var body: Any?
    private var prefer: String?
    private var failure: BasefyioError?

    init(_ http: HTTPLayer, _ table: String) {
        self.http = http
        self.table = table
        if table.isEmpty { failure = BasefyioError("table name must be a non-empty string") }
    }

    private func fail(_ m: String) { if failure == nil { failure = BasefyioError(m) } }

    /// Read rows. After `insert`, `update` or `delete` it does not turn the write into a read: it names the columns the
    /// write returns.
    @discardableResult public func select(_ columns: String = "*") -> Query {
        if op != "select" { prefer = "return=representation" }
        let c = columns.trimmingCharacters(in: .whitespaces)
        cols = c.isEmpty ? "*" : c
        return self
    }

    /// Insert one row (a dictionary) or several (an array of dictionaries).
    @discardableResult public func insert(_ rows: Any, returning: Bool = true) -> Query {
        op = "insert"; cols = "*"; body = rows; prefer = returning ? "return=representation" : nil
        return self
    }

    /// Update the rows selected by the filters. The data API refuses an update without a filter.
    @discardableResult public func update(_ values: JSON, returning: Bool = true) -> Query {
        op = "update"; cols = "*"; body = values; prefer = returning ? "return=representation" : nil
        return self
    }

    /// Delete the rows selected by the filters. The data API refuses a delete without a filter.
    @discardableResult public func delete(returning: Bool = true) -> Query {
        op = "delete"; cols = "*"; prefer = returning ? "return=representation" : nil
        return self
    }

    @discardableResult public func filter(_ column: String, _ opName: String, _ value: Any?) -> Query {
        guard validOperator(opName) else { fail("unknown filter operator \"\(opName)\""); return self }
        filters.append((column, "\(opName).\(formatValue(value))"))
        return self
    }

    private func validOperator(_ o: String) -> Bool {
        filterOperators.contains(o) || textSearchOp.firstMatch(in: o, range: NSRange(o.startIndex..., in: o)) != nil
    }

    @discardableResult public func eq(_ c: String, _ v: Any?) -> Query { filter(c, "eq", v) }
    @discardableResult public func neq(_ c: String, _ v: Any?) -> Query { filter(c, "neq", v) }
    @discardableResult public func gt(_ c: String, _ v: Any?) -> Query { filter(c, "gt", v) }
    @discardableResult public func gte(_ c: String, _ v: Any?) -> Query { filter(c, "gte", v) }
    @discardableResult public func lt(_ c: String, _ v: Any?) -> Query { filter(c, "lt", v) }
    @discardableResult public func lte(_ c: String, _ v: Any?) -> Query { filter(c, "lte", v) }

    /// `LIKE`; `*` in the pattern is a wildcard (`%` works too).
    @discardableResult public func like(_ c: String, _ pattern: String) -> Query { filter(c, "like", pattern) }
    @discardableResult public func ilike(_ c: String, _ pattern: String) -> Query { filter(c, "ilike", pattern) }

    /// Array/JSON containment (`@>`); pass the Postgres literal, e.g. `{a,b}`.
    @discardableResult public func contains(_ c: String, _ value: String) -> Query { filter(c, "cs", value) }

    /// `IS NULL`, `IS TRUE`, `IS FALSE` or `IS UNKNOWN`: `value` is nil, a Bool or the string "unknown".
    @discardableResult public func isValue(_ c: String, _ value: Any?) -> Query {
        switch value {
        case nil: filters.append((c, "is.null"))
        case let v? where boolValue(v) != nil: filters.append((c, "is.\(boolValue(v)!)"))
        case let s as String where s == "unknown": filters.append((c, "is.unknown"))
        default: fail("isValue() expects nil, a Bool or \"unknown\"")
        }
        return self
    }

    /// `column IN (…)`. An empty list matches no rows.
    @discardableResult public func inList(_ c: String, _ values: [Any?]) -> Query {
        var items: [String] = []
        for v in values {
            guard let item = formatListItem(v) else { fail("inList() cannot send \"\(formatValue(v))\": it contains both quote characters. Use sql() for this value."); return self }
            items.append(item)
        }
        filters.append((c, "in.(\(items.joined(separator: ",")))"))
        return self
    }

    /// Negate one condition: `column=not.operator.value`.
    @discardableResult public func not(_ c: String, _ opName: String, _ value: Any?) -> Query {
        guard validOperator(opName) else { fail("unknown filter operator \"\(opName)\""); return self }
        filters.append((c, "not.\(opName).\(formatValue(value))"))
        return self
    }

    /// OR a group of conditions in the data API's own syntax, e.g. `status.eq.active,role.eq.admin`.
    @discardableResult public func or(_ conditions: String) -> Query { filters.append(("or", group(conditions))); return self }
    @discardableResult public func and(_ conditions: String) -> Query { filters.append(("and", group(conditions))); return self }

    /// Full-text search: `type` is fts, plfts, phfts or wfts; `config` names the text search configuration.
    @discardableResult public func textSearch(_ c: String, _ query: String, type: String = "fts", config: String? = nil) -> Query {
        guard ["fts", "plfts", "phfts", "wfts"].contains(type) else { fail("text search type must be fts, plfts, phfts or wfts"); return self }
        filters.append((c, "\(config.map { "\(type)(\($0))" } ?? type).\(query)"))
        return self
    }

    @discardableResult public func order(_ column: String, descending: Bool = false) -> Query {
        orderBy.append("\(column).\(descending ? "desc" : "asc")"); return self
    }

    @discardableResult public func limit(_ n: Int) -> Query { if n < 0 { fail("limit must be a non-negative integer") } else { limitN = n }; return self }
    @discardableResult public func offset(_ n: Int) -> Query { if n < 0 { fail("offset must be a non-negative integer") } else { offsetN = n }; return self }

    /// Rows `start` to `end` inclusive, zero-based.
    @discardableResult public func range(_ start: Int, _ end: Int) -> Query {
        if start < 0 || end < start { fail("range must be 0 <= start <= end") } else { offsetN = start; limitN = end - start + 1 }
        return self
    }

    /// Return only the first row.
    @discardableResult public func single() -> Query { singleRow = true; limitN = 1; return self }

    /// The query string as (key, value) pairs, in the order they are sent.
    public var params: [(String, String)] {
        var out: [(String, String)] = []
        if op == "select" || cols != "*" { out.append(("select", cols)) }
        if op != "insert" { out += filters }
        if op == "select" {
            if !orderBy.isEmpty { out.append(("order", orderBy.joined(separator: ","))) }
            if let limitN { out.append(("limit", String(limitN))) }
            if let offsetN { out.append(("offset", String(offsetN))) }
        }
        return out
    }

    @discardableResult
    public func execute() async throws -> QueryResult {
        if let failure { throw failure }
        if op == "update" || op == "delete", offsetN != nil || (limitN != nil && !singleRow) {
            throw BasefyioError("limit, offset and range do not apply to \(op)(): it changes every row the filters match")
        }
        let path = "/rest/v1/\(encode(table))"
        let headers = prefer.map { ["Prefer": $0] } ?? [:]
        let raw: Any?
        switch op {
        case "select": raw = try await http.json("GET", path, query: params)
        case "insert": raw = try await http.json("POST", path, query: params, body: .init(json: body), extraHeaders: headers)
        case "update": raw = try await http.json("PATCH", path, query: params, body: .init(json: body), extraHeaders: headers)
        default: raw = try await http.json("DELETE", path, query: params, extraHeaders: headers)
        }
        var rows: [JSON] = []
        var count: Int?
        if let list = raw as? [Any] {
            rows = list.compactMap { $0 as? JSON }
        } else if let obj = raw as? JSON {
            rows = (obj["data"] as? [Any])?.compactMap { $0 as? JSON } ?? []
            count = obj["count"] as? Int
        }
        if singleRow && rows.count > 1 { rows = [rows[0]] }
        return QueryResult(rows: rows, count: count)
    }
}

private func group(_ conditions: String) -> String {
    let c = conditions.trimmingCharacters(in: .whitespaces)
    return c.hasPrefix("(") && c.hasSuffix(")") ? c : "(\(c))"
}
