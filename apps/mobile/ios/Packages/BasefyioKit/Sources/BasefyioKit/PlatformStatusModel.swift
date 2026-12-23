import Foundation
import Observation

/// Loads the platform status for the Home tab.
@MainActor
@Observable
public final class PlatformStatusModel {
    public enum Phase: Equatable {
        case loading
        case loaded(PlatformStatus)
        case failed
    }

    public private(set) var phase: Phase = .loading

    private let fetch: @Sendable () async throws -> PlatformStatus

    public init(fetch: @escaping @Sendable () async throws -> PlatformStatus) {
        self.fetch = fetch
    }

    /// First load, when the screen appears. Does nothing once a status is on screen.
    public func loadIfNeeded() async {
        if case .loaded = phase { return }
        await retry()
    }

    /// Shows the loading state, then loads.
    public func retry() async {
        phase = .loading
        await refresh()
    }

    /// Reloads and keeps what is on screen until the answer arrives (pull to refresh).
    public func refresh() async {
        do {
            phase = .loaded(try await fetch())
        } catch {
            // Leaving the screen cancels the request; that is not a failure to report.
            if Task.isCancelled { return }
            phase = .failed
        }
    }
}
