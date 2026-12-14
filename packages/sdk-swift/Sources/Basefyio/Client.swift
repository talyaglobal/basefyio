import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A client for one project.
///
/// ```swift
/// let bf = try BasefyioClient(url: "https://api.basefyio.com", key: "<anon key>", projectId: "<project id>")
/// let todos = try await bf.from("todos").select().eq("done", false).execute()
/// ```
///
/// The `rest/v1` routes identify the project from the key, so `projectId` is only required for `storage` and `sql`.
public final class BasefyioClient: @unchecked Sendable {
    public let auth: AuthClient
    public let projectId: String?
    private let http: HTTPLayer

    /// The normalised base URL every request goes to.
    public var apiURL: String { http.baseURL }

    public init(
        url: String = "https://api.basefyio.com",
        key: String,
        projectId: String? = nil,
        headers: [String: String] = [:],
        session: URLSession = .shared,
        autoRefresh: Bool = true
    ) throws {
        if key.isEmpty { throw BasefyioError("Missing key. Pass the project key as key:.") }
        let layer = HTTPLayer(baseURL: try normalizeBaseURL(url), apiKey: key, headers: headers, session: session)
        let auth = AuthClient(layer, autoRefresh: autoRefresh)
        layer.tokenProvider = { await auth.bearer() }
        self.http = layer
        self.auth = auth
        self.projectId = projectId
    }

    /// Calls to the project's Functions. Needs no `projectId`: the key identifies the project.
    public var functions: FunctionsClient { FunctionsClient(http) }

    /// Start a query on `table`.
    public func from(_ table: String) -> Query { Query(http, table) }

    /// Call a database function by name with named arguments.
    public func rpc(_ fn: String, _ args: JSON = [:]) async throws -> [JSON] {
        let data = try await http.json("POST", "/rest/v1/rpc/\(encode(fn))", body: .init(json: args))
        return (data as? [Any])?.compactMap { $0 as? JSON } ?? []
    }

    /// Run a SQL statement with bound values (`$1`, `$2` …): pass values in `params`, never inside the query
    /// string. Needs `projectId`.
    public func sql(_ query: String, _ params: [Any] = []) async throws -> [JSON] {
        guard let projectId, !projectId.isEmpty else { throw BasefyioError("projectId is required for sql(); pass projectId:.") }
        var body: JSON = ["projectId": projectId, "query": query]
        if !params.isEmpty { body["params"] = params }
        let data = try await http.json("POST", "/sql/execute", body: .init(json: body)) as? JSON
        return (data?["rows"] as? [Any])?.compactMap { $0 as? JSON } ?? []
    }

    /// The project's buckets. Needs `projectId`.
    public func storage() throws -> StorageClient {
        guard let projectId, !projectId.isEmpty else { throw BasefyioError("projectId is required for storage; pass projectId:.") }
        return StorageClient(http, projectId: projectId)
    }
}
