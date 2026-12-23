import Foundation

// What the app knows about a team: its projects, plan and notifications. Installed apps outlive server changes, so
// decoding is lenient; the rules are in `apps/mobile/SPEC.md`, sections 12 to 16.

enum APIDate {
    static func parse(_ string: String) -> Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(string))
            ?? (try? Date.ISO8601FormatStyle().parse(string))
    }
}

private extension KeyedDecodingContainer {
    /// `nil` when the field is missing or has the wrong type.
    func optional<Value: Decodable>(_ key: Key, as type: Value.Type = Value.self) -> Value? {
        try? decode(Value.self, forKey: key)
    }

    /// Like `optional`, and `nil` for a blank text.
    func text(_ key: Key) -> String? {
        optional(key, as: String.self).flatMap { $0.allSatisfy(\.isWhitespace) ? nil : $0 }
    }

    func date(_ key: Key) -> Date? {
        optional(key, as: String.self).flatMap(APIDate.parse)
    }

    func list<Value: Decodable>(_ key: Key, of type: Value.Type = Value.self) -> [Value]? {
        optional(key, as: [Lenient<Value>].self)?.compactMap(\.value)
    }
}

/// State of a project. A value this version does not know is kept and shown as the server wrote it.
public enum ProjectState: Sendable, Hashable {
    case active, settingUp, asleep, failed, deactivated
    case unknown(String)

    init(server: String) {
        self = switch server {
        case "ACTIVE": .active
        case "PAUSED": .asleep
        case "PROVISIONING": .settingUp
        case "FAILED": .failed
        case "DEACTIVATED": .deactivated
        default: .unknown(server)
        }
    }

    /// Place in the project list: what needs attention comes first.
    var order: Int {
        switch self {
        case .failed: 0
        case .settingUp: 1
        case .active: 2
        case .asleep: 3
        case .deactivated: 4
        case .unknown: 5
        }
    }
}

/// The answer of `GET /mobile/v1/home`.
public struct TeamSummary: Sendable, Equatable, Decodable {
    public struct Projects: Sendable, Equatable, Decodable {
        public let active: Int
        public let asleep: Int
        public let settingUp: Int
        public let failed: Int
        public let deactivated: Int

        /// Projects in the list. Deactivated ones are not in it.
        public var listed: Int { active + asleep + settingUp + failed }

        private enum CodingKeys: String, CodingKey {
            case active, sleeping, settingUp, failed, deactivated
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            active = values.optional(.active) ?? 0
            asleep = values.optional(.sleeping) ?? 0
            settingUp = values.optional(.settingUp) ?? 0
            failed = values.optional(.failed) ?? 0
            deactivated = values.optional(.deactivated) ?? 0
        }
    }

    public struct Unread: Sendable, Equatable, Decodable {
        public let critical: Int
        public let warning: Int

        private enum CodingKeys: String, CodingKey {
            case critical, warning
        }

        init(critical: Int, warning: Int) {
            self.critical = critical
            self.warning = warning
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            self.init(critical: values.optional(.critical) ?? 0, warning: values.optional(.warning) ?? 0)
        }
    }

    public let projects: Projects
    public let unread: Unread
    /// `nil` when the user may not see it.
    public let usage: PlanUsage?

    private enum CodingKeys: String, CodingKey {
        case projects, unreadNotifications, usage
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        projects = try values.decode(Projects.self, forKey: .projects)
        unread = values.optional(.unreadNotifications) ?? Unread(critical: 0, warning: 0)
        usage = values.optional(.usage)
    }
}

/// How much of the plan is used.
public struct PlanUsage: Sendable, Equatable, Decodable {
    public enum Metric: String, Sendable, Decodable {
        case projects, members, storage, database, bandwidth
        case apiRequests = "api_requests"
        case activeUsers = "mau"
    }

    public enum Level: String, Sendable {
        case normal
        /// 80% or more.
        case near
        /// 100% or more.
        case reached
    }

    public struct Meter: Sendable, Equatable, Identifiable, Decodable {
        enum Unit: String, Decodable { case count, bytes }

        public let metric: Metric
        let unit: Unit
        let used: Int64
        /// `nil` when the plan has no limit for it.
        let limit: Int64?

        public var id: Metric { metric }

        /// Used part of the limit, 1 for all of it. A limit of zero is reached from the start.
        public var share: Double? {
            limit.map { $0 > 0 ? Double(used) / Double($0) : 1 }
        }

        /// Whole percent, rounded down, so 79.9% does not read as 80%.
        public var percent: Int? {
            limit.map { $0 > 0 ? Int(used.multipliedReportingOverflow(by: 100).partialValue / $0) : 100 }
        }

        public var level: Level {
            switch percent ?? 0 {
            case 100...: .reached
            case 80...: .near
            default: .normal
            }
        }
    }

    public let planName: String?
    /// The fullest first, those without a limit last.
    public let meters: [Meter]

    private enum CodingKeys: String, CodingKey {
        case planName, items
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        planName = values.text(.planName)
        let items = values.list(.items, of: Meter.self) ?? []
        meters = items.enumerated()
            .sorted { ($0.element.share ?? -1, $1.offset) > ($1.element.share ?? -1, $0.offset) }
            .map(\.element)
    }
}

/// A project in the list of a team.
public struct Project: Sendable, Equatable, Identifiable, Decodable {
    public enum DatabaseType: String, Sendable, Decodable {
        case relational = "RELATIONAL"
        case nosql = "NOSQL"
    }

    public let id: String
    public let name: String
    public let slug: String
    public let state: ProjectState
    public let databaseType: DatabaseType?
    public let parentID: String?
    public let branchName: String?
    public let createdAt: Date?
    public let updatedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, name, slug, status, databaseType, parentProjectId, branchName, createdAt, updatedAt
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        slug = values.text(.slug) ?? id
        name = values.text(.name) ?? slug
        state = ProjectState(server: values.text(.status) ?? "")
        databaseType = values.optional(.databaseType)
        parentID = values.text(.parentProjectId)
        branchName = values.text(.branchName)
        createdAt = values.date(.createdAt)
        updatedAt = values.date(.updatedAt)
    }

    public struct Row: Sendable, Equatable, Identifiable {
        public let project: Project
        /// A preview branch below the project it belongs to.
        public let isBranch: Bool
        public var id: String { project.id }
    }

    /// The list as Home shows it: by state, then name; branches directly below their project, by branch name.
    public static func rows(_ projects: [Project]) -> [Row] {
        func ordered(_ projects: [Project], by name: (Project) -> String) -> [Project] {
            projects.sorted {
                if $0.state.order != $1.state.order { return $0.state.order < $1.state.order }
                let order = name($0).compare(name($1), options: [.caseInsensitive, .numeric])
                return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
            }
        }
        let ids = Set(projects.map(\.id))
        let branches = Dictionary(grouping: projects.filter { $0.parentID.map(ids.contains) == true }, by: { $0.parentID! })
        let main = projects.filter { $0.parentID.map(ids.contains) != true }
        return ordered(main, by: \.name).flatMap { project in
            let own = (branches[project.id] ?? []).sorted { ($0.branchName ?? $0.name) < ($1.branchName ?? $1.name) }
            return [Row(project: project, isBranch: false)] + own.map { Row(project: $0, isBranch: true) }
        }
    }
}

struct ProjectList: Sendable, Decodable {
    let projects: [Project]

    private enum CodingKeys: String, CodingKey {
        case projects
    }

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        projects = try values.decode([Lenient<Project>].self, forKey: .projects).compactMap(\.value)
    }
}

/// The answer of `GET /mobile/v1/projects/{id}`.
public struct ProjectDetail: Sendable, Equatable, Decodable {
    public struct Setup: Sendable, Equatable, Decodable {
        public struct Step: Sendable, Equatable, Identifiable, Decodable {
            public enum State: String, Sendable, Decodable {
                case pending, running, done, failed
            }

            public let id: String
            let label: String?
            public let state: State

            private enum CodingKeys: String, CodingKey {
                case key, label, state
            }

            public init(from decoder: any Decoder) throws {
                let values = try decoder.container(keyedBy: CodingKeys.self)
                id = try values.decode(String.self, forKey: .key)
                label = values.text(.label)
                state = values.optional(.state) ?? .pending
            }
        }

        public let error: String?
        public let steps: [Step]

        private enum CodingKeys: String, CodingKey {
            case error, steps
        }

        public init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            error = values.text(.error)
            steps = values.list(.steps) ?? []
        }
    }

    public let project: Project
    public let region: String?
    public let canManage: Bool
    public let lastImportAt: Date?
    public let setup: Setup?

    private enum CodingKeys: String, CodingKey {
        case region, canManage, lastImportAt, setup
    }

    public init(from decoder: any Decoder) throws {
        project = try Project(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        region = values.text(.region)
        canManage = values.optional(.canManage) ?? false
        lastImportAt = values.date(.lastImportAt)
        setup = values.optional(.setup)
    }
}

/// A notification. The mobile API has no route for them yet; this is the planned shape.
public struct Notice: Sendable, Equatable, Identifiable, Decodable {
    public enum Severity: String, Sendable, Decodable, CaseIterable {
        case critical, warning, info
    }

    /// In the order of the filter.
    public enum Category: String, Sendable, Decodable, CaseIterable {
        case security, billing, usage, backups, activity, team, feedback, product
    }

    public let id: String
    public let severity: Severity
    /// `nil` for a category this version does not know. It is in the list, but has no filter.
    public let category: Category?
    public let projectID: String?
    public let projectName: String?
    public let title: String
    public let message: String?
    public let createdAt: Date?
    public internal(set) var isUnread: Bool
    /// As the server sent it. The order follows this, so a group does not move away under the finger that reads it.
    let arrivedUnread: Bool

    private enum CodingKeys: String, CodingKey {
        case id, severity, category, projectId, projectName, title, message, createdAt, readAt
    }

    public init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        severity = values.optional(.severity) ?? .info
        category = values.optional(.category)
        projectID = values.text(.projectId)
        projectName = values.text(.projectName)
        message = values.text(.message)
        createdAt = values.date(.createdAt)
        arrivedUnread = values.text(.readAt) == nil
        isUnread = arrivedUnread
    }
}

/// The inbox as the screen shows it.
public struct Inbox: Sendable, Equatable {
    public struct Group: Sendable, Equatable, Identifiable {
        /// `nil` for what belongs to the team or the account.
        public let projectID: String?
        public let projectName: String?
        public let notices: [Notice]
        public var id: String { projectID ?? "" }
        public var unread: Int { notices.count(where: \.isUnread) }

        /// The worst notice that arrived unread decides; a group without one comes last.
        var urgency: Int {
            notices.filter(\.arrivedUnread).map { Notice.Severity.allCases.firstIndex(of: $0.severity)! }.min() ?? .max
        }
    }

    public struct Filter: Sendable, Equatable, Identifiable {
        public let category: Notice.Category
        public let unread: Int
        public var id: Notice.Category { category }
    }

    public let groups: [Group]
    /// Every category that has a notice, whatever the selected one is.
    public let filters: [Filter]

    public init(_ notices: [Notice], category: Notice.Category? = nil) {
        let newestFirst = notices.sorted { ($0.createdAt ?? .distantPast, $1.id) > ($1.createdAt ?? .distantPast, $0.id) }
        filters = Notice.Category.allCases.compactMap { category in
            let own = notices.filter { $0.category == category }
            return own.isEmpty ? nil : Filter(category: category, unread: own.count(where: \.isUnread))
        }
        let shown = newestFirst.filter { category == nil || $0.category == category }
        groups = Dictionary(grouping: shown, by: \.projectID)
            .map { Group(projectID: $0, projectName: $1.lazy.compactMap(\.projectName).first, notices: $1) }
            .sorted {
                if $0.urgency != $1.urgency { return $0.urgency < $1.urgency }
                let (a, b) = ($0.notices[0].createdAt ?? .distantPast, $1.notices[0].createdAt ?? .distantPast)
                return a == b ? $0.id < $1.id : a > b
            }
    }

    /// The number on the tab: unread notices that need attention.
    public static func badge(_ notices: [Notice]) -> Int {
        notices.count { $0.isUnread && $0.severity != .info }
    }
}

/// Availability of the last thirty days, one value per day.
public struct AvailabilityStrip: Sendable, Equatable {
    public struct Day: Sendable, Equatable, Identifiable {
        /// `2026-12-23`, in UTC.
        public let id: String
        /// That of the part with the lowest availability on that day; `nil` when nothing was measured.
        public let percent: Double?
    }

    /// Lowest value on the scale of the chart. A lower day is drawn as the shortest bar.
    public static let floor = 98.0

    /// Thirty days up to the newest one in the answer, or none.
    public let days: [Day]
    public var lowest: Double? { days.compactMap(\.percent).min() }

    public init(_ components: [PlatformStatus.Component]) {
        var lowest: [String: Double] = [:]
        for day in components.flatMap(\.days) {
            guard let percent = day.availabilityPct else { continue }
            lowest[day.day] = min(lowest[day.day] ?? .infinity, percent)
        }
        let format = Date.ISO8601FormatStyle().year().month().day()
        guard let last = components.flatMap(\.days).map(\.day).max().flatMap({ try? format.parse($0) }) else {
            days = []
            return
        }
        days = (0..<30).reversed().map { back in
            let id = last.addingTimeInterval(-86400 * Double(back)).formatted(format)
            return Day(id: id, percent: lowest[id])
        }
    }
}

extension PlatformStatus {
    /// The part with the lowest availability of the last thirty days.
    public var lowestComponent: Component? {
        components.filter { $0.availability30d != nil }.min { $0.availability30d! < $1.availability30d! }
    }
}
