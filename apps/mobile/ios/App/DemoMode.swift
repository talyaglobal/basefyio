#if DEBUG
import BasefyioKit
import Foundation

/// The signed-in app with made-up data, from `apps/mobile/fixtures/demo/demo.json`: `-demo data`. It answers in the
/// shapes of the API, so everything above the network is the real app. Not in release builds.
actor DemoServer {
    enum Scenario: String {
        /// A team with projects in every state, and another without projects.
        case data
        /// Only the team without projects, and no notifications.
        case empty
        /// Home, projects and notifications cannot be loaded.
        case failed
        /// They load once and fail from then on, three minutes later.
        case stale
    }

    private final class Clock: @unchecked Sendable {
        private let lock = NSLock()
        private var value: Date
        init(_ value: Date) { self.value = value }
        var now: Date { lock.withLock { value } }
        func advance(_ seconds: TimeInterval) { lock.withLock { value += seconds } }
    }

    private final class Store: SessionStore, @unchecked Sendable {
        private let lock = NSLock()
        private var items: [SessionItem: String] = [.refreshToken: "demo", .deviceID: "demo"]
        func read(_ item: SessionItem) -> String? { lock.withLock { items[item] } }
        func write(_ value: String?, to item: SessionItem) { lock.withLock { items[item] = value } }
    }

    nonisolated let store: any SessionStore = Store()
    private nonisolated let clock: Clock
    private let scenario: Scenario
    private var data: [String: Any]
    private var hasAnswered = false

    init?() {
        guard let scenario = UserDefaults.standard.string(forKey: "demo").flatMap(Scenario.init) else { return nil }
        guard let url = Bundle.main.url(forResource: "demo", withExtension: "json"),
              let data = try? JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any],
              let now = (data["now"] as? String).flatMap({
                  try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0)
              })
        else { fatalError("demo.json is missing or not readable") }
        self.scenario = scenario
        self.data = data
        clock = Clock(now)
        if scenario == .empty {
            var bootstrap = data["bootstrap"] as! [String: Any]
            bootstrap["teams"] = Array((bootstrap["teams"] as! [Any]).suffix(1))
            self.data["bootstrap"] = bootstrap
            self.data["notices"] = [Any]()
        }
    }

    nonisolated var now: @Sendable () -> Date { { [clock] in clock.now } }

    nonisolated var planned: PlannedRoutes {
        PlannedRoutes(
            notices: { try await self.notices() },
            markRead: { try await self.markRead($0) },
            setAwake: { try await self.setAwake($0, $1) }
        )
    }

    func respond(to request: URLRequest) async throws -> (Data, URLResponse) {
        let url = request.url!
        let path = url.pathComponents.drop { $0 != "v1" }.dropFirst()
        let team = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "teamId" }?.value ?? ""
        let body: Any
        switch path.first ?? url.lastPathComponent {
        case "public": body = data["status"]!
        case "refresh": body = ["accessToken": "demo"]
        case "bootstrap": body = data["bootstrap"]!
        case "home":
            try answerOrFail()
            body = home(team)
        case "projects" where path.count > 1:
            body = (data["project"] as! [String: Any])[path.last!]!
        case "projects":
            if scenario == .failed { throw URLError(.notConnectedToInternet) }
            body = ["projects": (data["projects"] as! [String: Any])[team] ?? []]
        default: body = ["sessionEnded": true]
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        return (try JSONSerialization.data(withJSONObject: body), response)
    }

    private func answerOrFail() throws {
        if scenario == .failed || (scenario == .stale && hasAnswered) {
            if hasAnswered { clock.advance(180) }
            throw URLError(.notConnectedToInternet)
        }
        hasAnswered = true
    }

    /// The numbers of unread notifications follow what was read in the inbox.
    private func home(_ team: String) -> [String: Any] {
        var home = (data["home"] as! [String: [String: Any]])[team]!
        guard team == "team-1" else { return home }
        let unread = (data["notices"] as! [[String: Any]]).filter { $0["readAt"] is NSNull }
        var counts = ["total": unread.count]
        for severity in ["critical", "warning", "info"] { counts[severity] = unread.count { $0["severity"] as? String == severity } }
        home["unreadNotifications"] = counts
        return home
    }

    private func notices() throws -> [Notice] {
        if scenario == .failed { throw URLError(.notConnectedToInternet) }
        return try JSONDecoder().decode([Notice].self, from: JSONSerialization.data(withJSONObject: data["notices"]!))
    }

    private func markRead(_ id: String) throws {
        data["notices"] = (data["notices"] as! [[String: Any]]).map { notice in
            notice["id"] as? String == id ? notice.merging(["readAt": data["now"]!]) { $1 } : notice
        }
    }

    private func setAwake(_ id: String, _ awake: Bool) async throws {
        try await Task.sleep(for: .seconds(1.5))
        let status = awake ? "ACTIVE" : "PAUSED"
        var details = data["project"] as! [String: [String: Any]]
        details[id]?["status"] = status
        data["project"] = details
        var lists = data["projects"] as! [String: [[String: Any]]]
        for team in lists.keys {
            lists[team] = lists[team]!.map { $0["id"] as? String == id ? $0.merging(["status": status]) { $1 } : $0 }
        }
        data["projects"] = lists
        var homes = data["home"] as! [String: [String: Any]]
        if var counts = homes["team-1"]?["projects"] as? [String: Int] {
            counts["active", default: 0] += awake ? 1 : -1
            counts["sleeping", default: 0] += awake ? -1 : 1
            homes["team-1"]!["projects"] = counts
        }
        data["home"] = homes
    }
}
#endif
