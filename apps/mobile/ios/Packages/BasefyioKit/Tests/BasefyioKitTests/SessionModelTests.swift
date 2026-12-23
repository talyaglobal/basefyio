import Foundation
import Testing
@testable import BasefyioKit

/// What the shared scenarios cannot express: requests at the same time, bodies and what outlives a launch.
@MainActor
struct SessionModelTests {
    @Test func requestsAtTheSameTimeShareOneRefresh() async throws {
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        let server = StubServer { request, _ in
            if request.line == "POST /auth/refresh" {
                // Long enough for every other request to be refused meanwhile.
                try await Task.sleep(for: .milliseconds(100))
                return try .ok("refreshed")
            }
            return try request.bearer == "access-2" ? .ok("bootstrap") : .error(401, "unauthorized")
        }
        let session = makeModel(server, store: store, accessToken: "access-1").session
        session.restore()

        let loads = (0..<8).map { _ in Task { try await session.sendAuthorized(.bootstrap, as: Account.self) } }
        for load in loads { #expect(try await load.value.email == "ada@example.com") }

        let lines = await server.requests.map(\.line)
        #expect(lines.filter { $0 == "POST /auth/refresh" }.count == 1)
        #expect(lines.filter { $0 == "GET /mobile/v1/bootstrap" }.count == 16)
    }

    @Test func aFailedRefreshIsSharedToo() async throws {
        let server = StubServer { request, _ in
            if request.line == "POST /auth/refresh" { try await Task.sleep(for: .milliseconds(100)) }
            return try request.line == "POST /auth/refresh" ? .error(503, "unavailable") : .error(401, "unauthorized")
        }
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        let session = makeModel(server, store: store, accessToken: "access-1").session
        session.restore()

        let loads = (0..<8).map { _ in Task { try await session.sendAuthorized(.bootstrap) } }
        for load in loads {
            await #expect(throws: APIError.server(status: 503, code: "unavailable")) { try await load.value }
        }
        #expect(await server.requests.filter { $0.line == "POST /auth/refresh" }.count == 1)
        #expect(session.phase == .signedIn)
    }

    @Test func aCallerThatGoesAwayDoesNotLoseTheNewRefreshToken() async throws {
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        let (started, signal) = AsyncStream.makeStream(of: Void.self)
        let server = StubServer { request, _ in
            if request.line == "POST /auth/refresh" {
                signal.yield()
                try await Task.sleep(for: .milliseconds(50))
                return try .ok("refreshed")
            }
            return try .ok("bootstrap")
        }
        let session = makeModel(server, store: store).session
        session.restore()
        let load = Task { try await session.sendAuthorized(.bootstrap) }
        for await _ in started { break }
        load.cancel()
        _ = await load.result
        #expect(try store.read(.refreshToken) == "refresh-2")
    }

    @Test func signInSendsTheNonceAndTheDevice() async throws {
        let store = MemoryStore(deviceID: "device-0")
        let server = StubServer { request, _ in
            switch request.line {
            case "POST /auth/mobile/start": try .ok("login-started")
            case "POST /auth/mobile/exchange": try .ok("session")
            default: try .ok("bootstrap")
            }
        }
        let model = makeModel(server, store: store)
        await model.start()
        await model.signIn { _, _ in URL(string: "https://app.basefyio.com/mobile-callback?code=code-1") }

        let start = await server.requests[0].body
        let exchange = await server.requests[1]
        #expect(try #require(start["nonce"]).wholeMatch(of: /[0-9a-f]{64}/) != nil)
        #expect(start["platform"] == "ios")
        #expect(start["deviceName"] == "Test phone")
        #expect(start["appVersion"] == "0.1.0")
        #expect(exchange.body["nonce"] == start["nonce"])
        #expect(exchange.body["code"] == "code-1")
        #expect(exchange.device["id"] == "device-0")
        #expect(exchange.device["model"] == "iPhone18,1")
        #expect(exchange.device["osVersion"] == "26.0")
        #expect(exchange.device["timezone"]?.isEmpty == false)
        #expect(try store.read(.deviceID) == "device-1")
        #expect(model.phase == .signedIn)
    }

    @Test func everyNonceIsNewAndHas64HexCharacters() {
        let nonces = (0..<200).map { _ in SessionModel.makeNonce() }
        #expect(Set(nonces).count == nonces.count)
        #expect(nonces.allSatisfy { $0.wholeMatch(of: /[0-9a-f]{64}/) != nil })
    }

    @Test func onlyOneSignInRunsAtATime() async {
        let server = StubServer { _, _ in try .ok("login-started") }
        let model = makeModel(server, store: MemoryStore())
        await model.start()
        await model.signIn { _, _ in
            #expect(model.signIn == .waitingForBrowser)
            await model.signIn { _, _ in nil }
            return nil
        }
        #expect(await server.requests.count == 1)
    }

    @Test func aPageThatIsNoWebPageIsNotOpened() async {
        let server = StubServer { _, _ in .status(200, Data(#"{"authorizeUrl": "tel:123"}"#.utf8)) }
        let model = makeModel(server, store: MemoryStore())
        await model.start()
        await model.signIn { _, _ in
            Issue.record("Opened")
            return nil
        }
        #expect(model.signIn == .failed(.other))
    }

    @Test func aLockedStorageIsNotASignOut() async {
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        store.setLocked(true)
        let server = StubServer { request, _ in
            try .ok(request.line == "POST /auth/refresh" ? "refreshed" : "bootstrap")
        }
        let model = makeModel(server, store: store)
        await model.start()
        #expect(model.phase == .starting)
        store.setLocked(false)
        await model.start()
        #expect(model.phase == .signedIn)
        guard case .loaded = model.account else { Issue.record("No account"); return }
    }

    @Test func theSelectedTeamOutlivesALaunch() async {
        let defaults = UserDefaults(suiteName: "test-\(UUID().uuidString)")!
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        let server = StubServer { request, _ in
            try .ok(request.line == "POST /auth/refresh" ? "refreshed" : "bootstrap")
        }
        let first = makeModel(server, store: store, defaults: defaults)
        #expect(first.teamID == nil)
        await first.start()
        #expect(first.teamID == "team-1")
        first.selectTeam("team-2")
        #expect(first.teamID == "team-2")

        let second = makeModel(server, store: store, defaults: defaults)
        await second.start()
        #expect(second.teamID == "team-2")
    }

    @Test func anOldVersionIsBlockedOnThePublicStatusToo() async {
        let server = StubServer { _, _ in try .error(426, "upgrade_required") }
        let model = makeModel(server, store: MemoryStore())
        await model.start()
        await #expect(throws: APIError.server(status: 426, code: "upgrade_required")) { try await model.platformStatus() }
        #expect(model.phase == .updateRequired)
    }

    @Test func aRouteIsLeftAloneOnlyAsLongAsRetryAfterSays() async {
        let server = StubServer { _, index in
            try index == 0 ? .error(429, "rate_limited", retryAfter: 30) : .ok("bootstrap")
        }
        var time = ContinuousClock.now
        let store = MemoryStore(refreshToken: "refresh-1", deviceID: "device-1")
        let model = makeModel(server, store: store, accessToken: "access-1", now: { time })
        await model.start()
        time += .seconds(29)
        await model.loadAccount()
        #expect(model.account == .failed)
        #expect(await server.requests.count == 1)
        time += .seconds(1)
        await model.loadAccount()
        #expect(await server.requests.count == 2)
        #expect(model.account != .failed)
    }

    private struct Failure: Decodable {
        let failure: String
        let key: String
        let text: String
    }

    @Test func everyFailureHasItsText() throws {
        let cases = try Fixture.decode("sign-in-failures", as: [Failure].self)
        #expect(Set(cases.map(\.failure)) == Set(SignInFailure.allCases.map(\.rawValue)))
        for item in cases {
            let message = try #require(SignInFailure(rawValue: item.failure)).message
            #expect(message.key == item.key)
            #expect(String(localized: message) == item.text)
        }
    }
}
