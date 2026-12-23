import XCTest
@testable import Basefyio

final class AuthTests: XCTestCase {
    func testSignInKeepsTheSessionAndLaterCallsCarryTheBearer() async throws {
        let c = try makeClient { req, _ in
            switch req.url!.path {
            case "/api/rest/v1/auth/signin": return jsonReply(["accessToken": "at1", "refreshToken": "rt1", "expiresIn": 3600, "userId": "u1"])
            case "/api/rest/v1/auth/me": return jsonReply(["id": "u1"])
            default: return jsonReply([])
            }
        }
        try await c.auth.signIn(email: "a@b.co", password: "pw", captchaToken: "cap")
        XCTAssertEqual(bodyJSON(0)["captchaToken"] as? String, "cap")
        XCTAssertNil(MockProtocol.requests[0].request.value(forHTTPHeaderField: "Authorization"))
        let user = try await c.auth.getUser()
        XCTAssertEqual(user["id"] as? String, "u1")
        XCTAssertEqual(lastRequest().value(forHTTPHeaderField: "Authorization"), "Bearer at1")
        XCTAssertEqual(c.auth.session?.userId, "u1")
        c.auth.signOut()
        XCTAssertNil(c.auth.session)
        do {
            _ = try await c.auth.getUser()
            XCTFail("getUser without a session must fail")
        } catch is BasefyioError {}
    }

    func testSignUpSendsOnlyTheOptionalFieldsThatWereGiven() async throws {
        let c = try makeClient { _, _ in jsonReply(["accessToken": "a", "refreshToken": "r", "expiresIn": 60]) }
        try await c.auth.signUp(email: "a@b.co", password: "pw", firstName: "Ada")
        let b = bodyJSON()
        XCTAssertEqual(b["firstName"] as? String, "Ada")
        XCTAssertNil(b["lastName"])
        XCTAssertNil(b["captchaToken"])
    }

    func testATokenAboutToExpireIsRefreshedBeforeItIsUsed() async throws {
        let c = try makeClient { req, _ in
            switch req.url!.path {
            case "/api/rest/v1/auth/signin": return jsonReply(["accessToken": "at1", "refreshToken": "rt1", "expiresIn": 10])
            case "/api/rest/v1/auth/refresh": return jsonReply(["accessToken": "at2", "refreshToken": "rt2", "expiresIn": 3600])
            default: return jsonReply([])
            }
        }
        try await c.auth.signIn(email: "a@b.co", password: "pw")
        _ = try await c.from("t").execute()
        XCTAssertEqual(MockProtocol.requests.map { $0.request.url!.lastPathComponent }, ["signin", "refresh", "t"])
        XCTAssertEqual(lastRequest().value(forHTTPHeaderField: "Authorization"), "Bearer at2")
    }

    func testARefusedRefreshEndsTheSession() async throws {
        let c = try makeClient { req, _ in
            req.url!.path.hasSuffix("/signin") ? jsonReply(["accessToken": "a", "refreshToken": "r", "expiresIn": 3600]) : jsonReply(["message": "invalid"], status: 401)
        }
        try await c.auth.signIn(email: "a@b.co", password: "pw")
        do {
            _ = try await c.auth.refresh()
            XCTFail("expected an error")
        } catch is BasefyioError {}
        XCTAssertNil(c.auth.session)
    }

    func testARateLimitOrAnOutageDoesNotEndTheSession() async throws {
        for status in [403, 429, 503] {
            let c = try makeClient { req, _ in
                req.url!.path.hasSuffix("/signin") ? jsonReply(["accessToken": "a", "refreshToken": "r", "expiresIn": 3600]) : jsonReply(["message": "later"], status: status)
            }
            try await c.auth.signIn(email: "a@b.co", password: "pw")
            do {
                _ = try await c.auth.refresh()
                XCTFail("expected an error")
            } catch is BasefyioError {}
            XCTAssertEqual(c.auth.session?.accessToken, "a", "\(status)")
        }
    }

    func testARefreshThatAnswersAfterSignOutDoesNotSignBackIn() async throws {
        final class Box: @unchecked Sendable { var auth: AuthClient? }
        let box = Box()
        let c = try makeClient { req, _ in
            if req.url!.path.hasSuffix("/signin") { return jsonReply(["accessToken": "a", "refreshToken": "r", "expiresIn": 3600]) }
            box.auth?.signOut()
            return jsonReply(["accessToken": "late", "refreshToken": "r2", "expiresIn": 3600])
        }
        box.auth = c.auth
        try await c.auth.signIn(email: "a@b.co", password: "pw")
        do {
            _ = try await c.auth.refresh()
            XCTFail("expected an error")
        } catch is BasefyioError {}
        XCTAssertNil(c.auth.session)
    }

    func testATokenSetOverASessionIsNotRefreshedBackToTheOldUser() async throws {
        let c = try makeClient { req, _ in
            req.url!.path.hasSuffix("/signin") ? jsonReply(["accessToken": "a", "refreshToken": "r", "expiresIn": 0]) : jsonReply([])
        }
        try await c.auth.signIn(email: "a@b.co", password: "pw")
        c.auth.setAccessToken("ext")
        _ = try await c.from("t").execute()
        XCTAssertEqual(lastRequest().value(forHTTPHeaderField: "Authorization"), "Bearer ext")
        XCTAssertEqual(MockProtocol.requests.count, 2)
    }

    func testRequestsMadeDuringARefreshShareIt() async throws {
        let c = try makeClient { req, _ in
            if req.url!.path.hasSuffix("/signin") { return jsonReply(["accessToken": "old", "refreshToken": "r", "expiresIn": 0]) }
            if req.url!.path.hasSuffix("/refresh") { return jsonReply(["accessToken": "new", "refreshToken": "r2", "expiresIn": 3600]) }
            return jsonReply([])
        }
        try await c.auth.signIn(email: "a@b.co", password: "pw")
        async let a = c.from("t").execute()
        async let b = c.from("t").execute()
        _ = try await (a, b)
        let paths = MockProtocol.requests.map { $0.request.url!.path }
        XCTAssertEqual(paths.filter { $0.hasSuffix("/refresh") }.count, 1)
        for r in MockProtocol.requests where r.request.url!.path.hasSuffix("/t") {
            XCTAssertEqual(r.request.value(forHTTPHeaderField: "Authorization"), "Bearer new")
        }
    }

    func testATokenSetFromOutsideIsNeverRefreshed() async throws {
        let c = try makeClient { _, _ in jsonReply([]) }
        c.auth.setAccessToken("ext")
        _ = try await c.from("t").execute()
        XCTAssertEqual(lastRequest().value(forHTTPHeaderField: "Authorization"), "Bearer ext")
        XCTAssertEqual(MockProtocol.requests.count, 1)
    }
}
