import XCTest
@testable import Basefyio

final class ClientTests: XCTestCase {
    func testBaseURLGetsTheAPIPrefix() throws {
        XCTAssertEqual(try normalizeBaseURL("https://a.test"), "https://a.test/api")
        XCTAssertEqual(try normalizeBaseURL("https://a.test/api/"), "https://a.test/api")
        XCTAssertThrowsError(try normalizeBaseURL("  "))
    }

    func testRefusesToStartWithoutAKey() {
        XCTAssertThrowsError(try BasefyioClient(url: "https://a.test", key: ""))
    }

    func testStorageAndSQLNeedAProjectID() async throws {
        let c = try BasefyioClient(url: "https://a.test", key: "k")
        XCTAssertThrowsError(try c.storage())
        do {
            _ = try await c.sql("select 1")
            XCTFail("sql needs a project id")
        } catch {}
    }

    func testRPCAndSQL() async throws {
        let c = try makeClient { req, _ in
            req.url!.path.hasSuffix("/sql/execute") ? jsonReply(["rows": [["n": 1]]]) : jsonReply([["ok": true]])
        }
        let rows = try await c.rpc("my fn", ["a": 1])
        XCTAssertEqual(rows.first?["ok"] as? Bool, true)
        XCTAssertEqual(MockProtocol.requests[0].request.url!.absoluteString, "https://example.test/api/rest/v1/rpc/my%20fn")
        let sql = try await c.sql("select $1::int as n", [1])
        XCTAssertEqual(sql.first?["n"] as? Int, 1)
        XCTAssertEqual(bodyJSON()["projectId"] as? String, "p1")
    }

    func testErrorsCarryTheStatusCodeAndJoinedMessages() async throws {
        let c = try makeClient { _, _ in jsonReply(["message": ["a is required", "b is invalid"], "code": "PGRST100", "details": "near x"], status: 400) }
        do {
            _ = try await c.from("t").execute()
            XCTFail("expected an error")
        } catch let e as BasefyioError {
            XCTAssertEqual(e.status, 400)
            XCTAssertEqual(e.code, "PGRST100")
            XCTAssertEqual(e.message, "a is required; b is invalid")
            XCTAssertEqual(e.details, "near x")
        }
    }

    func testAnErrorWithoutABodyFallsBackToTheStatus() async throws {
        let c = try makeClient { _, _ in (503, [:], Data()) }
        do {
            _ = try await c.from("t").execute()
            XCTFail("expected an error")
        } catch let e as BasefyioError {
            XCTAssertEqual(e.status, 503)
            XCTAssertTrue(e.message.contains("503"))
        }
    }

    func testFormatValue() {
        XCTAssertEqual(formatValue(nil), "null")
        XCTAssertEqual(formatValue(true), "true")
        XCTAssertEqual(formatValue(7), "7")
        XCTAssertEqual(formatValue("x"), "x")
    }
}
