import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Buckets of one project. What a key may do depends on its authority: with the anon key alone only download is
/// open; a signed-in user may list, upload, remove and sign URLs; bucket management needs the service key.
public final class StorageClient: @unchecked Sendable {
    private let http: HTTPLayer
    private let projectId: String

    init(_ http: HTTPLayer, projectId: String) {
        self.http = http
        self.projectId = projectId
    }

    private var base: String { "/projects/\(encode(projectId))/storage" }

    public func listBuckets() async throws -> [JSON] {
        (try await http.json("GET", "\(base)/buckets") as? [Any])?.compactMap { $0 as? JSON } ?? []
    }

    @discardableResult
    public func createBucket(_ name: String, isPublic: Bool = false) async throws -> JSON {
        try object(await http.json("POST", "\(base)/buckets", body: .init(json: ["name": name, "public": isPublic])))
    }

    public func deleteBucket(_ name: String) async throws {
        _ = try await http.json("DELETE", "\(base)/buckets/\(encode(name))")
    }

    @discardableResult
    public func updateBucket(_ name: String, isPublic: Bool) async throws -> JSON {
        try object(await http.json("PATCH", "\(base)/buckets/\(encode(name))", body: .init(json: ["public": isPublic])))
    }

    public func from(_ bucket: String) -> BucketAPI { BucketAPI(http, projectId: projectId, bucket: bucket) }
}

/// Object operations of one bucket.
public final class BucketAPI: @unchecked Sendable {
    private let http: HTTPLayer
    private let projectId: String
    private let bucket: String

    init(_ http: HTTPLayer, projectId: String, bucket: String) {
        self.http = http
        self.projectId = projectId
        self.bucket = bucket
    }

    private var base: String { "/projects/\(encode(projectId))/storage/buckets/\(encode(bucket))" }

    public func list(prefix: String = "") async throws -> [JSON] {
        let q = prefix.isEmpty ? [] : [("prefix", prefix)]
        return (try await http.json("GET", "\(base)/objects", query: q) as? [Any])?.compactMap { $0 as? JSON } ?? []
    }

    /// Upload `data` as `path`. A single upload is capped by the platform (500 MB by default) and by the bucket's file size limit.
    @discardableResult
    public func upload(path: String, data: Data, contentType: String = "application/octet-stream") async throws -> JSON {
        var filename = path.split(separator: "/").last.map(String.init) ?? "file"
        if filename.isEmpty { filename = "file" }
        filename.removeAll { "\"\r\n".contains($0) || $0 == "\r\n" }
        let boundary = "basefyio-\(UUID().uuidString)" // different for every upload, so the file cannot contain it
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(filename)\"\r\nContent-Type: \(contentType)\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return try object(await http.json("POST", "\(base)/objects", query: [("path", path)],
                                          body: .init(data: body, contentType: "multipart/form-data; boundary=\(boundary)")))
    }

    public func download(path: String) async throws -> Data {
        try await http.send("GET", "\(base)/objects/download", query: [("path", path)]).0
    }

    public func remove(_ paths: [String]) async throws {
        _ = try await http.json("DELETE", "\(base)/objects", body: .init(json: ["paths": paths]))
    }

    /// A time-limited URL for one object; `expiresIn` is in seconds.
    public func createSignedURL(path: String, expiresIn: Int = 3600) async throws -> String {
        let r = try object(await http.json("GET", "\(base)/objects/url", query: [("path", path), ("expiry", String(expiresIn))]))
        return (r["url"] as? String) ?? ""
    }

    /// The permanent URL of an object in a public bucket, or nil when the bucket is private.
    public func publicURL(path: String) async throws -> String? {
        let r = try object(await http.json("GET", "\(base)/public-url", query: [("path", path)]))
        return (r["public"] as? Bool) == true ? r["url"] as? String : nil
    }
}

private func object(_ value: Any?) throws -> JSON {
    guard let json = value as? JSON else { throw BasefyioError("unexpected response") }
    return json
}
