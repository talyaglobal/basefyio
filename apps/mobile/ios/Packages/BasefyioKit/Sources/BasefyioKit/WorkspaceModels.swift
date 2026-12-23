import Foundation
import Observation

/// What the mobile API cannot do yet. Debug builds in demo mode provide it; without it the inbox says that it is not
/// available and projects have no actions.
public struct PlannedRoutes: Sendable {
    let notices: @Sendable () async throws -> [Notice]
    let markRead: @Sendable (_ noticeID: String) async throws -> Void
    let setAwake: @Sendable (_ projectID: String, _ awake: Bool) async throws -> Void

    public init(
        notices: @escaping @Sendable () async throws -> [Notice],
        markRead: @escaping @Sendable (_ noticeID: String) async throws -> Void,
        setAwake: @escaping @Sendable (_ projectID: String, _ awake: Bool) async throws -> Void
    ) {
        self.notices = notices
        self.markRead = markRead
        self.setAwake = setAwake
    }
}

/// Something that is loaded, with the rules of `apps/mobile/SPEC.md`, section 5: data stays on screen while it is
/// loaded again and when that fails, and one load runs at a time.
@MainActor
@Observable
public final class Loader<Value: Sendable & Equatable> {
    public enum Content: Equatable {
        case loading
        case failed
        /// `couldNotRefresh` is true when the value is the last one that arrived and a later load failed.
        case loaded(Value, at: Date, couldNotRefresh: Bool)
    }

    public var content: Content {
        if let loaded { return .loaded(loaded.value, at: loaded.at, couldNotRefresh: lastLoadFailed) }
        return lastLoadFailed && !isLoading ? .failed : .loading
    }

    public var isLoading: Bool { load != nil }
    var value: Value? { loaded?.value }

    private var loaded: (value: Value, at: Date)?
    private var lastLoadFailed = false
    private var load: Task<Void, Never>?

    private let now: @Sendable () -> Date
    private let fetch: @Sendable () async throws -> Value

    init(now: @escaping @Sendable () -> Date, fetch: @escaping @Sendable () async throws -> Value) {
        self.now = now
        self.fetch = fetch
    }

    /// When the screen appears: loads when there is nothing, or when it is older than a minute.
    public func loadIfNeeded() async {
        if let loaded, now().timeIntervalSince(loaded.at) < 60 { return }
        await refresh()
    }

    /// Loads again, or waits for the load that is already running. The load has its own task, because SwiftUI cancels
    /// the task of a view that goes away.
    public func refresh() async {
        if let load { return await load.value }
        let load = Task {
            do {
                let value = try await fetch()
                guard !Task.isCancelled else { return }
                loaded = (value, now())
                lastLoadFailed = false
            } catch {
                guard !Task.isCancelled else { return }
                lastLoadFailed = true
            }
            self.load = nil
        }
        self.load = load
        await load.value
    }

    /// Forgets the value. The answer of a load that is still running is ignored.
    func reset() {
        load?.cancel()
        load = nil
        loaded = nil
        lastLoadFailed = false
    }

    func change(_ change: (inout Value) -> Void) {
        guard var loaded else { return }
        change(&loaded.value)
        self.loaded = loaded
    }
}

/// What Home shows about a team.
public struct Workspace: Sendable, Equatable {
    public let summary: TeamSummary
    public let rows: [Project.Row]
}


/// The signed-in part of the app: one loader per team and per project, and the inbox.
@MainActor
@Observable
public final class WorkspaceModel {
    public enum Action: Equatable {
        case idle, running, failed
    }

    public let now: @Sendable () -> Date
    /// `nil` while the mobile API has no notifications.
    public let inbox: Loader<[Notice]>?
    public private(set) var actions: [String: Action] = [:]

    public var canChangeProjects: Bool { planned != nil }
    /// `nil` when nothing is known yet.
    public var badge: Int { inbox?.value.map(Inbox.badge) ?? 0 }

    @ObservationIgnored private var teams: [String: Loader<Workspace>] = [:]
    @ObservationIgnored private var projects: [String: Loader<ProjectDetail>] = [:]
    private let session: SessionModel
    private let planned: PlannedRoutes?

    public init(session: SessionModel, planned: PlannedRoutes? = nil, now: @escaping @Sendable () -> Date = { .now }) {
        self.session = session
        self.planned = planned
        self.now = now
        inbox = planned.map { Loader(now: now, fetch: $0.notices) }
    }

    public func team(_ id: String) -> Loader<Workspace> {
        if let known = teams[id] { return known }
        let loader = Loader<Workspace>(now: now) { [session] in
            async let summary: TeamSummary = session.session.sendAuthorized(.home(teamID: id))
            async let list: ProjectList = session.session.sendAuthorized(.projects(teamID: id))
            return try await Workspace(summary: summary, rows: Project.rows(list.projects))
        }
        teams[id] = loader
        return loader
    }

    public func project(_ id: String) -> Loader<ProjectDetail> {
        if let known = projects[id] { return known }
        let loader = Loader<ProjectDetail>(now: now) { [session] in
            try await session.session.sendAuthorized(.project(id: id))
        }
        projects[id] = loader
        return loader
    }

    /// The branches of a project, as far as the list of its team is loaded.
    public func branches(of id: String) -> [Project] {
        teams.values.compactMap(\.value).flatMap(\.rows).map(\.project).filter { $0.parentID == id }
    }

    /// The newest three notifications of a project.
    public func notices(of id: String) -> [Notice] {
        Inbox((inbox?.value ?? []).filter { $0.projectID == id }).groups.first.map { Array($0.notices.prefix(3)) } ?? []
    }

    public func project(named id: String?) -> Project? {
        id.flatMap { id in teams.values.compactMap(\.value).flatMap(\.rows).map(\.project).first { $0.id == id } }
    }

    /// Wakes a project or puts it to sleep, then loads it and the teams again.
    public func setAwake(_ awake: Bool, projectID id: String) async {
        guard let planned, actions[id] != .running else { return }
        actions[id] = .running
        do {
            try await planned.setAwake(id, awake)
            await project(id).refresh()
            for team in teams.values { await team.refresh() }
            actions[id] = .idle
        } catch {
            actions[id] = .failed
        }
    }

    /// Shows at once and is not undone when it fails: the notice is unread again after the next refresh.
    public func markRead(_ id: String) async {
        inbox?.change { notices in
            for index in notices.indices where notices[index].id == id { notices[index].isUnread = false }
        }
        guard let planned, (try? await planned.markRead(id)) != nil else { return }
        for team in teams.values { await team.refresh() }
    }

    /// After signing out: the next user must not see anything of this one.
    public func clear() {
        teams.values.forEach { $0.reset() }
        projects.values.forEach { $0.reset() }
        inbox?.reset()
        teams = [:]
        projects = [:]
        actions = [:]
    }
}
