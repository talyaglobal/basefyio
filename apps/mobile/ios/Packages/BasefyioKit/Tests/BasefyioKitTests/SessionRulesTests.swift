import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, sections 6 to 10: the scenarios both apps run.
@MainActor
struct SessionRulesTests {
    private struct Scenario: Decodable {
        struct Request: Decodable {
            struct Answer: Decodable {
                let status: Int?
                let code: String?
                let body: String?
                let retryAfter: Int?
            }

            let expect: String
            let bearer: String?
            /// The refresh token in the body.
            let sends: String?
            /// The refresh token in the store when the request arrives.
            let stored: String?
            let answer: Answer
        }

        struct Outcome: Decodable {
            let shows: String
            let stored: String?
            let account: String?
            let signIn: String?
            let signOut: String?
        }

        let name: String
        let run: String
        let signedIn: Bool?
        let accessToken: String?
        let browser: String?
        let requests: [Request]
        let then: Outcome
    }

    @Test func followsTheSharedScenarios() async throws {
        let scenarios = try Fixture.decode("session-rules", as: [Scenario].self)
        #expect(scenarios.count > 50)
        for scenario in scenarios { try await run(scenario) }
    }

    private func run(_ scenario: Scenario) async throws {
        let name = Comment(rawValue: scenario.name)
        let signedIn = scenario.signedIn == true
        let store = MemoryStore(refreshToken: signedIn ? "refresh-1" : nil, deviceID: signedIn ? "device-1" : nil)
        let server = StubServer { request, index in
            guard index < scenario.requests.count else {
                Issue.record("One request too many: \(request.line)")
                return .noNetwork
            }
            let expected = scenario.requests[index]
            #expect(request.line == expected.expect, name)
            #expect(request.bearer == expected.bearer, name)
            #expect(request.body["refreshToken"] == expected.sends, name)
            #expect(try store.read(.refreshToken) == expected.stored, name)
            guard let status = expected.answer.status else { return .noNetwork }
            if let body = expected.answer.body { return .status(status, try Fixture.data("api/\(body)")) }
            if let code = expected.answer.code { return try .error(status, code, retryAfter: expected.answer.retryAfter) }
            return .status(status, Data("<html></html>".utf8))
        }
        let model = makeModel(server, store: store, accessToken: scenario.accessToken)

        switch scenario.run {
        case "load":
            await model.start()
        case "loadTwice":
            await model.start()
            await model.loadAccount()
        case "signOut":
            model.session.restore()
            await model.signOutOfThisDevice()
        case "signIn":
            await model.start()
            await model.signIn { page, _ in
                #expect(page.absoluteString.hasPrefix("https://app.basefyio.com/mobile-authorize?state="))
                return scenario.browser == "closed" ? nil : URL(string: scenario.browser!)
            }
        default:
            Issue.record("Unknown run in \(scenario.name)")
        }

        #expect(await server.requests.count == scenario.requests.count, name)
        #expect("\(model.phase)" == scenario.then.shows, name)
        #expect(try store.read(.refreshToken) == scenario.then.stored, name)
        if signedIn || scenario.then.stored != nil { #expect(try store.read(.deviceID) == "device-1", name) }
        #expect("\(model.signOut)" == scenario.then.signOut ?? "idle", name)
        if let account = scenario.then.account {
            let shown = switch model.account {
            case .loading: "loading"
            case .failed: "failed"
            case .loaded: "loaded"
            }
            #expect(shown == account, name)
        }
        if let signIn = scenario.then.signIn {
            let shown = if case .failed(let failure) = model.signIn { "failed.\(failure)" } else { "\(model.signIn)" }
            #expect(shown == signIn, name)
        }
    }

    private struct MinimumVersion: Decodable {
        let minimum: String?
        let current: String
        let updateRequired: Bool
    }

    @Test func minimumVersionIsComparedNumberByNumber() throws {
        for item in try Fixture.decode("minimum-version", as: [MinimumVersion].self) {
            #expect(SessionModel.isTooOld(item.current, minimum: item.minimum) == item.updateRequired, "\(item)")
        }
    }

    private struct SelectedTeam: Decodable {
        let name: String
        let teams: [String]
        let stored: String?
        let selected: String?
    }

    @Test func selectedTeamFollowsTheSharedCases() throws {
        for item in try Fixture.decode("selected-team", as: [SelectedTeam].self) {
            #expect(SessionModel.selectedTeam(of: item.teams, stored: item.stored) == item.selected, "\(item.name)")
        }
    }
}
