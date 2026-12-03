import XCTest
@testable import Basefyio

final class QueryTests: XCTestCase {
    func testSelectBuildsTheQueryStringAndReadsRowsAndCount() async throws {
        let c = try makeClient { _, _ in jsonReply(["data": [["id": 1], ["id": 2]], "count": 42]) }
        let res = try await c.from("todos").select("id,title").eq("done", false).gte("id", 1).order("id", descending: true).limit(2).offset(4).execute()
        let r = lastRequest()
        XCTAssertEqual(r.httpMethod, "GET")
        XCTAssertEqual(r.url!.path, "/api/rest/v1/todos")
        XCTAssertEqual(queryItems(r), ["select": "id,title", "done": "eq.false", "id": "gte.1", "order": "id.desc", "limit": "2", "offset": "4"])
        XCTAssertEqual(r.value(forHTTPHeaderField: "apikey"), "anon-key")
        XCTAssertNil(r.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(res.rows.count, 2)
        XCTAssertEqual(res.count, 42)
    }

    func testFiltersRenderTheWayTheDataAPIReadsThem() throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        let q = c.from("t").inList("status", ["open", "in progress", "a,b"]).isValue("deleted_at", nil).not("role", "eq", "admin").or("a.eq.1,b.eq.2")
        let params = Dictionary(uniqueKeysWithValues: q.params)
        XCTAssertEqual(params["status"], "in.(open,\"in progress\",\"a,b\")")
        XCTAssertEqual(params["deleted_at"], "is.null")
        XCTAssertEqual(params["role"], "not.eq.admin")
        XCTAssertEqual(params["or"], "(a.eq.1,b.eq.2)")
    }

    func testValuesWithReservedCharactersSurviveInTheURL() async throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        _ = try await c.from("t").eq("name", "a&b=c+d").execute()
        XCTAssertEqual(queryItems(lastRequest())["name"], "eq.a&b=c+d")
    }

    func testMistakesInAQueryAreThrownByExecuteBeforeAnyRequest() async throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        for q in [c.from("t").filter("a", "bogus", 1), c.from("t").limit(-1), c.from(""), c.from("t").inList("a", ["both'\""])] {
            do {
                _ = try await q.execute()
                XCTFail("expected an error")
            } catch is BasefyioError {}
        }
        XCTAssertTrue(MockProtocol.requests.isEmpty)
    }

    func testInsertUpdateDeleteUseTheRightVerbsFiltersAndPreferHeader() async throws {
        let c = try makeClient { _, _ in jsonReply([["id": 7]]) }
        _ = try await c.from("todos").insert(["title": "x"]).execute()
        _ = try await c.from("todos").update(["done": true]).eq("id", 7).execute()
        _ = try await c.from("todos").delete(returning: false).eq("id", 7).execute()
        let calls = MockProtocol.requests.map { "\($0.request.httpMethod!) \($0.request.url!.path)?\($0.request.url!.query ?? "")" }
        XCTAssertEqual(calls, ["POST /api/rest/v1/todos?", "PATCH /api/rest/v1/todos?id=eq.7", "DELETE /api/rest/v1/todos?id=eq.7"])
        XCTAssertEqual(bodyJSON(0)["title"] as? String, "x")
        XCTAssertEqual(MockProtocol.requests[0].request.value(forHTTPHeaderField: "Prefer"), "return=representation")
        XCTAssertNil(MockProtocol.requests[2].request.value(forHTTPHeaderField: "Prefer"))
    }

    func testRangeAndSingle() throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: c.from("t").range(10, 19).params)["limit"], "10")
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: c.from("t").range(10, 19).params)["offset"], "10")
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: c.from("t").single().params)["limit"], "1")
    }
}
