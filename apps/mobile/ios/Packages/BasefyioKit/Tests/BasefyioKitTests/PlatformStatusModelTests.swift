import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, section 5.
@MainActor
struct PlatformStatusModelTests {
    private struct Scenario: Decodable {
        let name: String
        let loads: [String]
        let shows: String
        let couldNotRefresh: Bool
    }

    /// Answers in the given order: true is a status, false a failure.
    private actor Server {
        private var answers: [Bool]
        private(set) var requests = 0
        private var gate: CheckedContinuation<Void, Never>?
        private let waits: Bool

        init(_ answers: [Bool], waits: Bool = false) {
            self.answers = answers
            self.waits = waits
        }

        func fetch() async throws -> PlatformStatus {
            requests += 1
            if waits { await withCheckedContinuation { gate = $0 } }
            guard answers.removeFirst() else { throw URLError(.notConnectedToInternet) }
            return try JSONDecoder().decode(PlatformStatus.self, from: Data(#"{"overall": "operational"}"#.utf8))
        }

        func open() -> Bool {
            defer { gate = nil }
            gate?.resume()
            return gate != nil
        }
    }

    @Test func showsWhatTheSharedScenariosSay() async throws {
        let scenarios = try Fixture.decode("refresh-rule", as: [Scenario].self)
        #expect(!scenarios.isEmpty)
        for scenario in scenarios {
            let server = Server(scenario.loads.map { $0 == "ok" })
            let model = PlatformStatusModel { try await server.fetch() }
            #expect(model.content == .loading)
            for _ in scenario.loads { await model.refresh() }

            let shown = switch model.content {
            case .loading: ("loading", false)
            case .failed: ("error", false)
            case .loaded(_, let couldNotRefresh): ("status", couldNotRefresh)
            }
            #expect(shown == (scenario.shows, scenario.couldNotRefresh), Comment(rawValue: scenario.name))
            #expect(!model.isLoading)
        }
    }

    @Test func onlyOneLoadRunsAtATimeAndCancellingTheCallerIsNotAFailure() async throws {
        let server = Server([true], waits: true)
        let model = PlatformStatusModel { try await server.fetch() }
        let first = Task { await model.refresh() }
        let second = Task { await model.refresh() }
        first.cancel()
        while await !server.open() { await Task.yield() }
        await first.value
        await second.value

        #expect(await server.requests == 1)
        guard case .loaded(_, couldNotRefresh: false) = model.content else {
            Issue.record("Expected a status, got \(model.content)")
            return
        }
    }

    @Test func appearingLoadsOnlyWithoutData() async {
        let server = Server([false, true])
        let model = PlatformStatusModel { try await server.fetch() }
        await model.loadIfNeeded()
        #expect(model.content == .failed)
        await model.loadIfNeeded()
        await model.loadIfNeeded()
        #expect(await server.requests == 2)
    }
}
