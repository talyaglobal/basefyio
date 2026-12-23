import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, sections 11 to 16: the cases that the Android tests read too.
struct WorkspaceTests {
    private let english = Locale(identifier: "en-US")
    private let utc = TimeZone(identifier: "UTC")!

    private func json(_ name: String) throws -> Any {
        try JSONSerialization.jsonObject(with: Fixture.data(name))
    }

    private func decode<Value: Decodable>(_ json: Any?) throws -> Value {
        try JSONDecoder().decode(Value.self, from: JSONSerialization.data(withJSONObject: try #require(json)))
    }

    @Test func projectStatesHaveTheirText() throws {
        struct Case: Decodable { let server, state, text: String }
        let cases = try Fixture.decode("project-states", as: [Case].self)
        #expect(!cases.isEmpty)
        for item in cases {
            let project: Project = try decode(["id": "p", "status": item.server])
            let name = if case .unknown = project.state { "unknown" } else { "\(project.state)" }
            #expect(name == item.state)
            #expect(project.state.title == item.text)
            #expect((project.state.about == nil) == (item.state == "unknown"))
        }
    }

    @Test func projectsAreOrderedByStateAndBranchesFollowTheirProject() throws {
        struct Row: Decodable, Equatable { let id: String; let branch: Bool }
        let cases = try #require(json("project-order") as? [String: Any])
        let list: ProjectList = try decode(["projects": cases["projects"]!])
        let expected: [Row] = try decode(cases["rows"])
        #expect(!expected.isEmpty)
        #expect(Project.rows(list.projects).map { Row(id: $0.id, branch: $0.isBranch) } == expected)
    }

    @Test func theFullestMeterComesFirst() throws {
        struct Meter: Decodable, Equatable { let metric: String; let percent: Int?; let level, text: String }
        let cases = try #require(json("usage-meters") as? [String: Any])
        let usage: PlanUsage = try decode(["items": cases["items"]!])
        let expected: [Meter] = try decode(cases["meters"])
        #expect(!expected.isEmpty)
        #expect(usage.meters.map {
            Meter(metric: $0.metric.rawValue, percent: $0.percent, level: $0.level.rawValue, text: String(localized: $0.text(locale: english)))
        } == expected)
        #expect(usage.meters.map { $0.level.title == nil } == expected.map { $0.level == "normal" })
    }

    @Test func bytesAreRoundedDown() throws {
        let cases = try #require(json("byte-sizes") as? [[String: Any]])
        #expect(!cases.isEmpty)
        for item in cases {
            for locale in ["en-US", "tr-TR"] {
                let bytes = try #require(item["bytes"] as? NSNumber).int64Value
                #expect(WorkspaceText.bytes(bytes, locale: Locale(identifier: locale)) == item[locale] as? String)
            }
        }
    }

    @Test func agesAreShort() throws {
        struct Case: Decodable { let at, now, text: String }
        let cases = try Fixture.decode("relative-time", as: [Case].self)
        #expect(!cases.isEmpty)
        for item in cases {
            let (at, now) = (try #require(APIDate.parse(item.at)), try #require(APIDate.parse(item.now)))
            #expect(WorkspaceText.relative(at, now: now, locale: english, timeZone: utc) == item.text)
        }
    }

    @Test func aDayIsAsGoodAsItsWeakestPart() throws {
        let cases = try #require(json("availability-strip") as? [[String: Any]])
        #expect(!cases.isEmpty)
        for item in cases {
            let name = Comment(rawValue: item["name"] as! String)
            let components: [PlatformStatus.Component] = try (item["components"] as! [[[Any]]]).enumerated().map { index, days in
                try decode(["probe": "\(index)", "days": days.map { ["day": $0[0], "availabilityPct": $0[1]] }])
            }
            let strip = AvailabilityStrip(components)
            #expect(strip.days.first?.id == item["first"] as? String, name)
            #expect(strip.days.last?.id == item["last"] as? String, name)
            #expect(strip.days.isEmpty || strip.days.count == 30, name)
            let values = Dictionary(uniqueKeysWithValues: strip.days.compactMap { day in day.percent.map { (day.id, $0) } })
            #expect(values == item["values"] as? [String: Double], name)
            #expect(strip.lowest == item["lowest"] as? Double, name)
        }
    }

    private struct Group: Decodable, Equatable { let project: String?; let unread: Int; let notices: [String] }
    private struct Filter: Decodable, Equatable { let category: String; let unread: Int }

    private func groups(_ inbox: Inbox) -> [Group] {
        inbox.groups.map { Group(project: $0.projectID, unread: $0.unread, notices: $0.notices.map(\.id)) }
    }

    @Test func theInboxIsGroupedByProjectAndUrgency() throws {
        let cases = try #require(json("inbox-groups") as? [String: Any])
        let notices = (try decode(cases["notices"]) as [Lenient<Notice>]).compactMap(\.value)
        #expect(groups(Inbox(notices)) == (try decode(cases["groups"])))
        #expect(Inbox(notices).filters.map { Filter(category: $0.category.rawValue, unread: $0.unread) } == (try decode(cases["filters"])))
        let filtered = try #require(cases["filtered"] as? [String: Any])
        let category = try #require(Notice.Category(rawValue: filtered["category"] as! String))
        #expect(groups(Inbox(notices, category: category)) == (try decode(filtered["groups"])))
        #expect(Inbox(notices, category: category).filters == Inbox(notices).filters)
        #expect(Inbox.badge(notices) == cases["badge"] as? Int)
    }

    @Test func homeIsReadLeniently() throws {
        struct Counts: Decodable, Equatable { let active, asleep, settingUp, failed, deactivated: Int }
        let cases = try #require(json("home-decoding") as? [[String: Any]])
        #expect(!cases.isEmpty)
        for item in cases {
            let name = Comment(rawValue: item["name"] as! String)
            guard !(item["counts"] is NSNull) else {
                #expect(throws: (any Error).self, name) { try decode(item["body"]) as TeamSummary }
                continue
            }
            let home: TeamSummary = try decode(item["body"])
            let counts = home.projects
            #expect(Counts(active: counts.active, asleep: counts.asleep, settingUp: counts.settingUp, failed: counts.failed,
                           deactivated: counts.deactivated) == (try decode(item["counts"])), name)
            #expect(counts.listed == item["listed"] as? Int, name)
            #expect(home.unread.critical == item["critical"] as? Int, name)
            #expect(home.unread.warning == item["warning"] as? Int, name)
            #expect(home.usage?.planName == item["plan"] as? String, name)
            #expect(home.usage?.meters.count == item["meters"] as? Int, name)
        }
    }

    /// The demo is what the owner and the screenshots see: every part of it has to be readable.
    @Test func theDemoIsComplete() throws {
        let demo = try #require(json("demo/demo") as? [String: Any])
        let account: Account = try decode(demo["bootstrap"])
        for team in account.teams {
            let home: TeamSummary = try decode((demo["home"] as? [String: Any])?[team.id])
            let projects: [Project] = try decode((demo["projects"] as? [String: Any])?[team.id])
            #expect(home.projects.listed == projects.count)
            #expect(home.projects.failed == projects.count { $0.state == .failed })
            for project in projects {
                let detail: ProjectDetail = try decode((demo["project"] as? [String: Any])?[project.id])
                #expect(detail.project == project)
                #expect((detail.setup != nil) == [.failed, .settingUp].contains(project.state))
            }
        }
        let status: PlatformStatus = try decode(demo["status"])
        #expect(AvailabilityStrip(status.components).days.count == 30)
        #expect(Inbox.badge(try decode(demo["notices"])) == 3)
    }

    @Test func initialsComeFromTheName() {
        #expect(WorkspaceText.initials(name: "John Mercer", email: "x@example.com") == "JM")
        #expect(WorkspaceText.initials(name: "Ada", email: "x@example.com") == "A")
        #expect(WorkspaceText.initials(name: nil, email: "ada.example@example.com") == "A")
    }
}

/// SPEC.md, section 12: what happens with the data of a team.
@MainActor
struct WorkspaceModelTests {
    private func server(_ failing: @escaping @Sendable (Int) -> Bool = { _ in false }) -> StubServer {
        StubServer { request, index in
            if failing(index) { return .noNetwork }
            let body: Any = request.line.contains("projects/")
                ? ["id": "p", "name": "One", "status": "ACTIVE", "canManage": true]
                : request.line.contains("projects") ? ["projects": [["id": "p", "name": "One", "status": "ACTIVE"]]]
                : ["projects": ["active": 1], "unreadNotifications": ["critical": 1]]
            return .status(200, try JSONSerialization.data(withJSONObject: body))
        }
    }

    private func signedIn(_ server: StubServer) async -> SessionModel {
        let model = makeModel(server, store: MemoryStore(refreshToken: "r", deviceID: "d"), accessToken: "a")
        model.session.restore()
        return model
    }

    @Test func aTeamNeedsBothAnswers() async throws {
        let server = server { $0 == 0 }
        let model = WorkspaceModel(session: await signedIn(server))
        let team = model.team("t")
        #expect(team.content == .loading)
        await team.loadIfNeeded()
        #expect(team.content == .failed)
        await team.refresh()
        #expect(team.value?.rows.map(\.id) == ["p"])
        #expect(team.value?.summary.unread.critical == 1)
        #expect(Set(await server.requests.map(\.line)) == ["GET /mobile/v1/home", "GET /mobile/v1/projects"])
        #expect(model.team("t") === team)
    }

    @Test func dataStaysWhenItCannotBeRefreshedAndIsKeptForAMinute() async throws {
        let clock = TestClock()
        let server = server { $0 > 1 }
        let team = WorkspaceModel(session: await signedIn(server), now: { clock.now }).team("t")
        await team.loadIfNeeded()
        let loadedAt = clock.now
        clock.advance(59)
        await team.loadIfNeeded()
        #expect(await server.requests.count == 2)
        clock.advance(1)
        await team.loadIfNeeded()
        guard case .loaded(_, at: loadedAt, couldNotRefresh: true) = team.content else {
            Issue.record("\(team.content)")
            return
        }
    }

    @Test func nothingIsLeftForTheNextUser() async throws {
        let model = WorkspaceModel(session: await signedIn(server()))
        let team = model.team("t")
        await team.loadIfNeeded()
        #expect(model.project(named: "p") != nil)
        model.clear()
        #expect(model.project(named: "p") == nil)
        #expect(team.content == .loading)
        #expect(model.team("t") !== team)
    }

    @Test func withoutThePlannedRoutesThereIsNoInboxAndNoAction() async {
        let model = WorkspaceModel(session: await signedIn(server()))
        #expect(model.inbox == nil)
        #expect(!model.canChangeProjects)
        #expect(model.badge == 0)
    }

    @Test func readingAndActingGoThroughThePlannedRoutes() async throws {
        let notices: [Notice] = try JSONDecoder().decode([Notice].self, from: Data(#"""
        [{"id": "2", "title": "b"}, {"id": "1", "title": "a", "severity": "critical", "projectId": "p"}]
        """#.utf8))
        let calls = Calls()
        let model = WorkspaceModel(session: await signedIn(server()), planned: PlannedRoutes(
            notices: { notices }, markRead: { await calls.add("read \($0)") },
            setAwake: { id, awake in
                await calls.add("\(id) \(awake)")
                if awake { throw URLError(.timedOut) }
            }
        ))
        await model.inbox?.loadIfNeeded()
        #expect(model.badge == 1)
        #expect(model.notices(of: "p").map(\.id) == ["1"])
        await model.markRead("1")
        #expect(model.badge == 0)
        // Its group stays where it is until the inbox is loaded again.
        #expect(Inbox(model.inbox?.value ?? []).groups.map(\.projectID) == ["p", nil])
        await model.setAwake(false, projectID: "p")
        #expect(model.actions["p"] == .idle)
        await model.setAwake(true, projectID: "p")
        #expect(model.actions["p"] == .failed)
        #expect(await calls.all == ["read 1", "p false", "p true"])
    }
}

private actor Calls {
    private(set) var all: [String] = []
    func add(_ call: String) { all.append(call) }
}

private final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value += seconds } }
}
