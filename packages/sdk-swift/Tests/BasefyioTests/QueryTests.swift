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

    func testSelectAfterAWriteNamesTheColumnsItReturns() async throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        try await c.from("t").insert(["a": 1], returning: false).select("id").execute()
        try await c.from("t").update(["a": 1]).eq("id", 7).select("id").execute()
        try await c.from("t").delete().eq("id", 7).select().execute()
        let calls = MockProtocol.requests.map { "\($0.request.httpMethod!) \($0.request.url!.query ?? "")" }
        XCTAssertEqual(calls, ["POST select=id", "PATCH select=id&id=eq.7", "DELETE id=eq.7"])
        for r in MockProtocol.requests { XCTAssertEqual(r.request.value(forHTTPHeaderField: "Prefer"), "return=representation") }
    }

    func testALimitOnAnUpdateOrDeleteIsRefused() async throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        for q in [c.from("t").delete().eq("a", 1).limit(1), c.from("t").update(["a": 1]).eq("a", 1).range(0, 1)] {
            do {
                _ = try await q.execute()
                XCTFail("expected an error")
            } catch is BasefyioError {}
        }
        XCTAssertTrue(MockProtocol.requests.isEmpty)
        try await c.from("t").update(["a": 1]).eq("id", 1).single().execute()
        XCTAssertEqual(MockProtocol.requests.count, 1)
    }

    func testNumbersOfAReturnedRowStayNumbersAndDatesKeepMilliseconds() throws {
        let row = try JSONSerialization.jsonObject(with: Data(#"{"one":1,"zero":0,"yes":true,"half":0.5}"#.utf8)) as! JSON
        XCTAssertEqual(formatValue(row["one"]), "1")
        XCTAssertEqual(formatValue(row["zero"]), "0")
        XCTAssertEqual(formatValue(row["yes"]), "true")
        XCTAssertEqual(formatValue(row["half"]), "0.5")
        XCTAssertEqual(formatValue(true), "true")
        XCTAssertEqual(formatValue(1), "1")
        XCTAssertEqual(formatValue(Date(timeIntervalSince1970: 0.5)), "1970-01-01T00:00:00.500Z")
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
