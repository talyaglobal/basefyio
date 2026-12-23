import Foundation
import Observation

/// Loads the platform status for the Home tab. The rules are in `apps/mobile/SPEC.md`, section 5.
@MainActor
@Observable
public final class PlatformStatusModel {
    public enum Content: Equatable {
        case loading
        case failed
        /// `couldNotRefresh` is true when the status is the last one that arrived and a later load failed.
        case loaded(PlatformStatus, couldNotRefresh: Bool)
    }

    public var content: Content {
        if let status { return .loaded(status, couldNotRefresh: lastLoadFailed) }
        return lastLoadFailed && !isLoading ? .failed : .loading
    }

    public var isLoading: Bool { load != nil }

    private var status: PlatformStatus?
    private var lastLoadFailed = false
    private var load: Task<Void, Never>?

    private let fetch: @Sendable () async throws -> PlatformStatus

    public init(fetch: @escaping @Sendable () async throws -> PlatformStatus) {
        self.fetch = fetch
    }

    /// When the screen appears. Does nothing once a status is on screen.
    public func loadIfNeeded() async {
        if status == nil { await refresh() }
    }

    /// Loads again, or waits for the load that is already running.
    ///
    /// The load has its own task: SwiftUI cancels the task of a view that goes away, and that must not read as a
    /// failure.
    public func refresh() async {
        if let load { return await load.value }
        let load = Task {
            do {
                status = try await fetch()
                lastLoadFailed = false
            } catch {
                lastLoadFailed = true
            }
            self.load = nil
        }
        self.load = load
        await load.value
    }
}
