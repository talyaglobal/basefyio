import XCTest
@testable import Basefyio

final class StorageTests: XCTestCase {
    func testUploadSendsAMultipartFileWithThePathInTheQuery() async throws {
        let c = try makeClient { _, _ in jsonReply(["path": "me/photo.png"]) }
        let res = try await c.storage().from("avatars").upload(path: "me/photo.png", data: Data("PNGDATA".utf8), contentType: "image/png")
        let r = MockProtocol.requests.last!
        XCTAssertEqual(r.request.httpMethod, "POST")
        XCTAssertEqual(r.request.url!.path, "/api/projects/p1/storage/buckets/avatars/objects")
        XCTAssertEqual(queryItems(r.request)["path"], "me/photo.png")
        XCTAssertTrue((r.request.value(forHTTPHeaderField: "Content-Type") ?? "").hasPrefix("multipart/form-data; boundary="))
        let text = String(decoding: r.body, as: UTF8.self)
        XCTAssertTrue(text.contains("filename=\"photo.png\""))
        XCTAssertTrue(text.contains("PNGDATA"))
        XCTAssertEqual(res["path"] as? String, "me/photo.png")
    }

    func testListDownloadRemoveAndSignedURLCallTheDocumentedRoutes() async throws {
        let c = try makeClient { req, _ in
            let p = req.url!.path
            if p.hasSuffix("/objects/download") { return (200, [:], Data("raw bytes".utf8)) }
            if p.hasSuffix("/objects/url") { return jsonReply(["url": "https://signed"]) }
            if p.hasSuffix("/public-url") { return jsonReply(["public": false]) }
            if req.httpMethod == "DELETE" { return (204, [:], Data()) }
            return jsonReply([["name": "a.txt"]])
        }
        let b = try c.storage().from("docs")
        let listed = try await b.list(prefix: "reports/")
        let bytes = try await b.download(path: "a.txt")
        let signed = try await b.createSignedURL(path: "a.txt", expiresIn: 600)
        try await b.remove(["a.txt", "b.txt"])
        let publicURL = try await b.publicURL(path: "a.txt")
        XCTAssertEqual(listed.count, 1)
        XCTAssertEqual(String(decoding: bytes, as: UTF8.self), "raw bytes")
        XCTAssertEqual(signed, "https://signed")
        XCTAssertNil(publicURL)
        let calls = MockProtocol.requests.map { "\($0.request.httpMethod!) \($0.request.url!.path.components(separatedBy: "/buckets/").last!)" }
        XCTAssertEqual(calls, ["GET docs/objects", "GET docs/objects/download", "GET docs/objects/url", "DELETE docs/objects", "GET docs/public-url"])
        XCTAssertEqual(queryItems(MockProtocol.requests[0].request)["prefix"], "reports/")
        XCTAssertEqual(queryItems(MockProtocol.requests[2].request)["expiry"], "600")
    }

    func testBucketManagement() async throws {
        let c = try makeClient { _, _ in jsonReply(["name": "x", "public": true]) }
        let s = try c.storage()
        _ = try await s.createBucket("x", isPublic: true)
        _ = try await s.updateBucket("x", isPublic: false)
        try await s.deleteBucket("x")
        let calls = MockProtocol.requests.map { "\($0.request.httpMethod!) \($0.request.url!.path)" }
        XCTAssertEqual(calls, ["POST /api/projects/p1/storage/buckets", "PATCH /api/projects/p1/storage/buckets/x", "DELETE /api/projects/p1/storage/buckets/x"])
    }
}
