import Foundation
import Observation

/// Why a sign-in did not work, as far as the user can do something about it.
public enum SignInFailure: String, Sendable, CaseIterable {
    /// The request that starts a sign-in failed.
    case offline, busy, unavailable
    /// The page ended with an error.
    case accountLocked, tooManyAttempts, wrongAccount, noSignInMethod
    /// Everything else, including what this version does not know.
    case other

    /// For the request that starts a sign-in.
    init(_ error: any Error) {
        self = switch error {
        case is URLError: .offline
        case APIError.server(_, code: ErrorCode.rateLimited, _): .busy
        case APIError.server(_, code: ErrorCode.unavailable, _): .unavailable
        default: .other
        }
    }

    /// For `error` in the callback address.
    init(callbackError: String?) {
        self = switch callbackError {
        case "account_locked": .accountLocked
        case "too_many_attempts": .tooManyAttempts
        case "wrong_account": .wrongAccount
        case "no_sign_in_method": .noSignInMethod
        default: .other
        }
    }

    public var message: LocalizedStringResource {
        switch self {
        case .offline: Strings.signInFailedOffline
        case .busy: Strings.signInFailedBusy
        case .unavailable: Strings.signInFailedUnavailable
        case .accountLocked: Strings.signInFailedAccountLocked
        case .tooManyAttempts: Strings.signInFailedTooManyAttempts
        case .wrongAccount: Strings.signInFailedWrongAccount
        case .noSignInMethod: Strings.signInFailedNoSignInMethod
        case .other: Strings.signInFailedOther
        }
    }
}

/// What the app says about this device when it signs in.
public struct DeviceDetails: Sendable {
    let name: String
    let model: String
    let osVersion: String

    public init(name: String, model: String, osVersion: String) {
        self.name = name
        self.model = model
        self.osVersion = osVersion
    }
}

/// Signing in, the account and signing out, as the screens show them. The rules are in `apps/mobile/SPEC.md`,
/// sections 6 to 10.
@MainActor
@Observable
public final class SessionModel {
    public enum SignIn: Equatable {
        case idle
        case waitingForBrowser
        case exchanging
        case denied
        case failed(SignInFailure)
    }

    public enum AccountState: Equatable {
        case loading
        case failed
        case loaded(Account)
    }

    public enum SignOut: Equatable {
        case idle, running, failed
    }

    /// Opens the page in the system browser sheet and returns the address it ended at, or `nil` when the user closed
    /// it. Tests replace it.
    public typealias Browser = @MainActor (URL, SignInCallback) async throws -> URL?

    public var phase: Session.Phase { session.phase }
    public private(set) var signIn = SignIn.idle
    public private(set) var account = AccountState.loading
    public private(set) var signOut = SignOut.idle
    public var teamID: String? {
        guard case .loaded(let account) = account else { return nil }
        return Self.selectedTeam(of: account.teams.map(\.id), stored: storedTeamID)
    }

    let session: Session
    private let callback: SignInCallback
    private let device: DeviceDetails
    private let defaults: UserDefaults
    private var storedTeamID: String?
    private var loading: Task<Void, Never>?

    private static let teamKey = "selectedTeamID"

    public convenience init(
        config: AppConfig,
        client: ClientInfo,
        device: DeviceDetails,
        store: any SessionStore = KeychainStore(),
        defaults: UserDefaults = .standard,
        transport: @escaping @Sendable (URLRequest) async throws -> (Data, URLResponse) = {
            try await URLSession.shared.data(for: $0)
        }
    ) {
        let api = APIClient(baseURL: config.apiURL, client: client, transport: transport)
        self.init(
            session: Session(api: api, store: store),
            callback: SignInCallback(dashboardURL: config.dashboardURL),
            device: device,
            defaults: defaults
        )
    }

    init(session: Session, callback: SignInCallback, device: DeviceDetails, defaults: UserDefaults) {
        self.session = session
        self.callback = callback
        self.device = device
        self.defaults = defaults
        storedTeamID = defaults.string(forKey: Self.teamKey)
    }

    /// At launch, and again when the app comes to the front and the storage could not be read before.
    public func start() async {
        guard phase == .starting else { return }
        session.restore()
        await loadAccount()
    }

    /// The public platform status, for Home.
    public func platformStatus() async throws -> PlatformStatus {
        try await session.send(.platformStatus)
    }

    // MARK: Signing in

    /// "Sign in" and "Create account" both do this; the user chooses on the page.
    public func signIn(with browser: Browser) async {
        guard signIn != .waitingForBrowser, signIn != .exchanging else { return }
        signIn = .waitingForBrowser
        let nonce = Self.makeNonce()

        let page: URL
        do {
            let body = StartSignInBody(
                nonce: nonce, platform: session.api.client.platform, deviceName: device.name,
                appVersion: session.api.client.version
            )
            page = try await session.send(.startSignIn(body), as: StartedSignIn.self).authorizeUrl
        } catch {
            signIn = .failed(SignInFailure(error))
            return
        }

        let result: SignInCallback.Result
        do {
            // The system refuses other schemes with a crash.
            guard ["http", "https"].contains(page.scheme?.lowercased()) else { throw URLError(.unsupportedURL) }
            guard let end = try await browser(page, callback) else {
                signIn = .idle
                return
            }
            result = callback.parse(end) ?? .failed(.other)
        } catch {
            result = .failed(.other)
        }

        switch result {
        case .denied: signIn = .denied
        case .failed(let reason): signIn = .failed(reason)
        case .code(let code): await exchange(code, nonce: nonce)
        }
    }

    private func exchange(_ code: String, nonce: String) async {
        signIn = .exchanging
        let body = ExchangeBody(
            code: code, nonce: nonce,
            device: .init(
                id: session.deviceID, model: device.model, osVersion: device.osVersion,
                locale: Locale.preferredLanguages.first, timezone: TimeZone.autoupdatingCurrent.identifier
            )
        )
        do {
            let new: DeviceSession = try await session.send(.exchange(body))
            session.begin(new)
            signIn = .idle
        } catch {
            // Whatever went wrong, the code is spent or about to expire: only a new start helps.
            signIn = .failed(.other)
            return
        }
        await loadAccount()
    }

    /// 32 random bytes as 64 lower-case hex characters.
    static func makeNonce() -> String {
        var random = SystemRandomNumberGenerator()
        return (0..<32).map { _ in
            let byte = String(UInt8.random(in: .min ... .max, using: &random), radix: 16)
            return byte.count == 1 ? "0" + byte : byte
        }.joined()
    }

    // MARK: The account

    /// Loads the account, or waits for the load that is already running.
    public func loadAccount() async {
        guard phase == .signedIn else { return }
        if let loading { return await loading.value }
        // A task of its own, because SwiftUI cancels the task of a view that goes away.
        let task = Task {
            account = .loading
            do {
                let loaded: Account = try await session.sendAuthorized(.bootstrap)
                guard !Task.isCancelled else { return }
                if Self.isTooOld(session.api.client.version, minimum: loaded.minimumVersion) { session.requireUpdate() }
                account = .loaded(loaded)
            } catch {
                guard !Task.isCancelled else { return }
                account = .failed
            }
            loading = nil
        }
        loading = task
        await task.value
    }

    public func selectTeam(_ id: String) {
        storedTeamID = id
        defaults.set(id, forKey: Self.teamKey)
    }

    /// The stored choice while the user is in that team, otherwise the first team.
    static func selectedTeam(of ids: [String], stored: String?) -> String? {
        stored.flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
    }

    /// Compares number by number. A minimum that is no version is ignored.
    static func isTooOld(_ version: String, minimum: String?) -> Bool {
        func numbers(_ text: String) -> [Int]? {
            let parts = text.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
            return parts.contains(nil) ? nil : parts.compactMap { $0 }
        }
        guard let minimum = minimum.flatMap(numbers), let version = numbers(version) else { return false }
        for index in 0..<max(minimum.count, version.count) {
            let (have, need) = (index < version.count ? version[index] : 0, index < minimum.count ? minimum[index] : 0)
            if have != need { return have < need }
        }
        return false
    }

    // MARK: Signing out

    public func signOutOfThisDevice() async {
        guard phase == .signedIn, signOut != .running, let deviceID = session.deviceID else { return }
        signOut = .running
        do {
            try await session.sendAuthorized(.signOut(deviceID: deviceID))
            leave()
        } catch is Session.Ended {
            leave()
        } catch APIError.server(status: 401, _, _), APIError.server(status: 404, code: ErrorCode.deviceNotFound, _) {
            // The server does not know this session any more.
            leave()
        } catch {
            signOut = phase == .signedIn ? .failed : .idle
        }
    }

    private func leave() {
        session.end()
        signOut = .idle
        loading?.cancel()
        loading = nil
        account = .loading
    }
}
