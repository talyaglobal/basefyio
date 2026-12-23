import Foundation
import Observation

/// The session of this device: its tokens, and the one place that sends requests with them. The rules are in
/// `apps/mobile/SPEC.md`, sections 6 and 7.
@MainActor
@Observable
public final class Session {
    public enum Phase: Sendable, Equatable {
        /// Until the storage has been read.
        case starting
        case signedOut
        case signedIn
        /// This version is no longer served. Only a newer version of the app gets out of it.
        case updateRequired
    }

    /// The request needs a session and there is none, or it has just ended.
    struct Ended: Error {}

    public private(set) var phase = Phase.starting

    let api: APIClient
    private let store: any SessionStore
    private var accessToken: String?
    private var refreshToken: String?
    private(set) var deviceID: String?
    private var refreshing: Task<String, any Error>?
    /// Routes that answered 429, and until when they are left alone.
    private var paused: [String: (until: ContinuousClock.Instant, error: APIError)] = [:]
    private let now: () -> ContinuousClock.Instant

    init(
        api: APIClient, store: any SessionStore, accessToken: String? = nil,
        now: @escaping () -> ContinuousClock.Instant = { .now }
    ) {
        self.api = api
        self.store = store
        self.now = now
        self.accessToken = accessToken
    }

    /// Reads the storage at launch. When it cannot be read yet, the app stays at `starting` and asks again later:
    /// that must not look like a sign-out.
    func restore() {
        guard phase == .starting else { return }
        do {
            deviceID = try store.read(.deviceID)
            refreshToken = try store.read(.refreshToken)
        } catch {
            return
        }
        phase = refreshToken != nil && deviceID != nil ? .signedIn : .signedOut
    }

    /// Takes over the session that a sign-in returned.
    func begin(_ session: DeviceSession) {
        save(session.deviceId, to: .deviceID)
        save(session.refreshToken, to: .refreshToken)
        deviceID = session.deviceId
        refreshToken = session.refreshToken
        accessToken = session.accessToken
        phase = .signedIn
    }

    /// Forgets the session. The device id stays.
    func end() {
        save(nil, to: .refreshToken)
        refreshToken = nil
        accessToken = nil
        if phase != .updateRequired { phase = .signedOut }
    }

    func requireUpdate() {
        phase = .updateRequired
    }

    /// Sends a request that needs no session.
    func send<Response: Decodable & Sendable>(_ endpoint: Endpoint, as type: Response.Type = Response.self) async throws -> Response {
        try Self.decode(await send(endpoint, accessToken: nil))
    }

    /// Sends a request with the access token. On 401 it refreshes the session once and repeats the request.
    func sendAuthorized<Response: Decodable & Sendable>(
        _ endpoint: Endpoint, as type: Response.Type = Response.self
    ) async throws -> Response {
        try Self.decode(await sendAuthorized(endpoint))
    }

    @discardableResult
    func sendAuthorized(_ endpoint: Endpoint) async throws -> Data {
        guard let token = accessToken else {
            return try await send(endpoint, accessToken: freshToken(insteadOf: nil))
        }
        do {
            return try await send(endpoint, accessToken: token)
        } catch APIError.server(status: 401, _, _) {
            return try await send(endpoint, accessToken: freshToken(insteadOf: token))
        }
    }

    /// Every request goes through here: 426 blocks the app whichever request meets it, and a route that answered 429
    /// with Retry-After gets no request before that time. Until then the same failure is the answer.
    private func send(_ endpoint: Endpoint, accessToken: String?) async throws -> Data {
        if let pause = paused[endpoint.path] {
            if now() < pause.until { throw pause.error }
            paused[endpoint.path] = nil
        }
        do {
            return try await api.send(endpoint, accessToken: accessToken)
        } catch let error as APIError {
            if error.isUpgradeRequired { requireUpdate() }
            if case .server(status: 429, _, let seconds?) = error, seconds > 0 {
                // The limits are per minute; a longer wait would be a mistake that locks the user out.
                paused[endpoint.path] = (now() + .seconds(min(seconds, 300)), error)
            }
            throw error
        }
    }

    private static func decode<Response: Decodable>(_ data: Data) throws -> Response {
        try JSONDecoder().decode(Response.self, from: data)
    }

    /// An access token other than `rejected`. However many requests ask at the same time, one refresh runs.
    private func freshToken(insteadOf rejected: String?) async throws -> String {
        if let accessToken, accessToken != rejected { return accessToken }
        if let refreshing { return try await refreshing.value }
        guard let sent = refreshToken else { throw Ended() }
        // A task of its own: a caller that goes away must not lose the new refresh token.
        let task = Task {
            defer { refreshing = nil }
            do {
                let new: RefreshedSession = try await send(.refresh(sent))
                guard refreshToken == sent else { throw Ended() }
                if let newRefreshToken = new.refreshToken {
                    save(newRefreshToken, to: .refreshToken)
                    refreshToken = newRefreshToken
                }
                accessToken = new.accessToken
                return new.accessToken
            } catch APIError.server(status: 400, _, _), APIError.server(status: 401, _, _) {
                // The only answer that ends a session.
                if refreshToken == sent { end() }
                throw Ended()
            }
        }
        refreshing = task
        return try await task.value
    }

    /// A failed write is not worth signing the user out: the session goes on from memory.
    private func save(_ value: String?, to item: SessionItem) {
        try? store.write(value, to: item)
    }
}
