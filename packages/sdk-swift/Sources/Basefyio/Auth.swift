import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What the sign-up, sign-in and refresh routes return.
public struct Tokens: Equatable {
    public let accessToken: String
    public let refreshToken: String
    public let expiresIn: Int
    public let userId: String?

    init?(_ json: Any?) {
        guard let j = json as? JSON, let access = j["accessToken"] as? String, !access.isEmpty else { return nil }
        accessToken = access
        refreshToken = (j["refreshToken"] as? String) ?? ""
        expiresIn = (j["expiresIn"] as? Int) ?? 300
        userId = j["userId"] as? String
    }
}

/// The signed-in user's state kept on the client.
public struct Session: Equatable {
    public var accessToken: String
    public let refreshToken: String
    /// nil when no expiry is known (a token set with `setAccessToken`); it is never refreshed.
    public let expiresAt: Date?
    public let userId: String?
}

/// Signs users up and in and keeps their session on the client. After `signIn` every request carries
/// `Authorization: Bearer <token>` beside the project key, so the data API runs as that user. With auto refresh
/// (the default) a token about to expire is refreshed right before it is used.
public final class AuthClient: @unchecked Sendable {
    private let http: HTTPLayer
    private let autoRefresh: Bool
    private let now: () -> Date
    private let lock = NSLock()
    private var current: Session?
    private var refreshCall: (token: String, task: Task<Tokens, Error>)?

    init(_ http: HTTPLayer, autoRefresh: Bool, now: @escaping () -> Date = Date.init) {
        self.http = http
        self.autoRefresh = autoRefresh
        self.now = now
    }

    public var session: Session? { withLock { current } }

    // Locks are only held inside these synchronous helpers, never across an await.
    private func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    @discardableResult
    public func signUp(email: String, password: String, firstName: String? = nil, lastName: String? = nil, captchaToken: String? = nil) async throws -> Tokens {
        var body: JSON = ["email": email, "password": password]
        if let firstName { body["firstName"] = firstName }
        if let lastName { body["lastName"] = lastName }
        if let captchaToken { body["captchaToken"] = captchaToken }
        return try await tokenCall("/rest/v1/auth/signup", body)
    }

    /// `captchaToken` is only needed when the project turned on bot protection.
    @discardableResult
    public func signIn(email: String, password: String, captchaToken: String? = nil) async throws -> Tokens {
        var body: JSON = ["email": email, "password": password]
        if let captchaToken { body["captchaToken"] = captchaToken }
        return try await tokenCall("/rest/v1/auth/signin", body)
    }

    /// Forget the session on this client. There is no server-side session to end.
    public func signOut() { withLock { current = nil } }

    public func getUser() async throws -> JSON {
        guard session != nil else { throw BasefyioError("Not signed in") }
        guard let user = try await http.json("GET", "/rest/v1/auth/me") as? JSON else { throw BasefyioError("unexpected response") }
        return user
    }

    /// Exchange the refresh token for new tokens. A refusal of the token (400 or 401) ends the session;
    /// any other failure (no connection, 429, 5xx) keeps it so the caller can retry.
    /// Calls made while a refresh is under way share it.
    @discardableResult
    public func refresh() async throws -> Tokens {
        let shared: Task<Tokens, Error>? = withLock {
            guard let s = current, !s.refreshToken.isEmpty else { return nil }
            if let running = refreshCall, running.token == s.refreshToken { return running.task }
            let task = Task { try await self.sendRefresh(s) }
            refreshCall = (s.refreshToken, task)
            return task
        }
        guard let shared else { throw BasefyioError("No refresh token available") }
        return try await shared.value
    }

    private func sendRefresh(_ s: Session) async throws -> Tokens {
        defer { withLock { if refreshCall?.token == s.refreshToken { refreshCall = nil } } }
        do {
            let data = try await http.json("POST", "/rest/v1/auth/refresh", body: .init(json: ["refreshToken": s.refreshToken]), auth: false)
            guard let tokens = Tokens(data) else { throw BasefyioError("unexpected response") }
            // Signed out, or somebody else signed in, while the request was under way.
            guard replaceSession(holding: s.refreshToken, with: makeSession(tokens)) else { throw BasefyioError("The session has ended") }
            return tokens
        } catch let e as BasefyioError {
            if e.status == 400 || e.status == 401 { replaceSession(holding: s.refreshToken, with: nil) }
            throw e
        }
    }

    /// Use an access token obtained elsewhere. No expiry is known, so it is never refreshed. It replaces the
    /// current session, whose refresh token belongs to another sign-in.
    public func setAccessToken(_ token: String) {
        withLock { current = Session(accessToken: token, refreshToken: "", expiresAt: nil, userId: nil) }
    }

    /// The token to send with the next request, refreshing it first when it is about to expire.
    func bearer() async -> String? {
        if let s = session, autoRefresh, !s.refreshToken.isEmpty, let exp = s.expiresAt, now() >= exp.addingTimeInterval(-30) {
            _ = try? await refresh()
        }
        return session?.accessToken
    }

    private func tokenCall(_ path: String, _ body: JSON) async throws -> Tokens {
        let data = try await http.json("POST", path, body: .init(json: body), auth: false)
        guard let tokens = Tokens(data) else { throw BasefyioError("unexpected response") }
        setSession(tokens)
        return tokens
    }

    private func setSession(_ t: Tokens) {
        withLock { current = makeSession(t) }
    }

    private func makeSession(_ t: Tokens) -> Session {
        Session(accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: now().addingTimeInterval(TimeInterval(t.expiresIn)), userId: t.userId)
    }

    /// Changes the session only while it is still the one with this refresh token.
    @discardableResult
    private func replaceSession(holding refreshToken: String, with next: Session?) -> Bool {
        withLock {
            guard current?.refreshToken == refreshToken else { return false }
            current = next
            return true
        }
    }
}
