import Foundation
@testable import BasefyioKit

/// A store in memory that can refuse, as the Keychain does before the first unlock.
final class MemoryStore: SessionStore, @unchecked Sendable {
    struct Locked: Error {}

    private let lock = NSLock()
    private var items: [SessionItem: String]
    private var isLocked = false

    init(refreshToken: String? = nil, deviceID: String? = nil) {
        items = [:]
        items[.refreshToken] = refreshToken
        items[.deviceID] = deviceID
    }

    func setLocked(_ locked: Bool) { lock.withLock { isLocked = locked } }

    func read(_ item: SessionItem) throws -> String? {
        try lock.withLock {
            if isLocked { throw Locked() }
            return items[item]
        }
    }

    func write(_ value: String?, to item: SessionItem) throws {
        try lock.withLock {
            if isLocked { throw Locked() }
            items[item] = value
        }
    }
}

/// Answers requests from a function and remembers them.
actor StubServer {
    struct Request: Sendable {
        let line: String
        let bearer: String?
        let body: [String: String]
        let device: [String: String]
    }

    enum Answer {
        case status(Int, Data, retryAfter: Int? = nil)
        case noNetwork
    }

    private(set) var requests: [Request] = []
    private let answer: @Sendable (Request, Int) async throws -> Answer

    init(answer: @escaping @Sendable (Request, Int) async throws -> Answer) {
        self.answer = answer
    }

    nonisolated var transport: APIClient.Transport {
        { request in try await self.respond(to: request) }
    }

    private func respond(to request: URLRequest) async throws -> (Data, URLResponse) {
        guard request.value(forHTTPHeaderField: ClientInfo.headerName) == "ios/0.1.0 (1)" else {
            throw URLError(.badServerResponse)
        }
        let path = request.url!.path().replacing("/api", with: "", maxReplacements: 1)
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let seen = Request(
            line: "\(request.httpMethod!) \(path)",
            bearer: request.value(forHTTPHeaderField: "Authorization")?.replacing("Bearer ", with: ""),
            body: body.compactMapValues { $0 as? String },
            device: body["device"] as? [String: String] ?? [:]
        )
        requests.append(seen)
        switch try await answer(seen, requests.count - 1) {
        case .noNetwork:
            throw URLError(.notConnectedToInternet)
        case .status(let status, let data, let retryAfter):
            let response = HTTPURLResponse(
                url: request.url!, statusCode: status, httpVersion: nil,
                headerFields: retryAfter.map { ["Retry-After": "\($0)"] }
            )!
            return (data, response)
        }
    }
}

extension StubServer.Answer {
    static func ok(_ fixture: String) throws -> Self { .status(200, try Fixture.data("api/\(fixture)")) }

    static func error(_ status: Int, _ code: String, retryAfter: Int? = nil) throws -> Self {
        .status(status, try JSONSerialization.data(withJSONObject: [
            "statusCode": status, "code": code, "message": "…", "timestamp": "2026-12-23T12:00:00.000Z",
        ] as [String: Any]), retryAfter: retryAfter)
    }
}

@MainActor
func makeModel(
    _ server: StubServer, store: MemoryStore, accessToken: String? = nil, now: @escaping () -> ContinuousClock.Instant = { .now },
    defaults: UserDefaults = UserDefaults(suiteName: "test-\(UUID().uuidString)")!
) -> SessionModel {
    let api = APIClient(
        baseURL: AppConfig.production.apiURL, client: ClientInfo(version: "0.1.0", build: "1"),
        transport: server.transport
    )
    return SessionModel(
        session: Session(api: api, store: store, accessToken: accessToken, now: now),
        callback: SignInCallback(dashboardURL: AppConfig.production.dashboardURL),
        device: DeviceDetails(name: "Test phone", model: "iPhone18,1", osVersion: "26.0"),
        defaults: defaults
    )
}
