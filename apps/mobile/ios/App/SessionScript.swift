#if DEBUG
import BasefyioKit
import Foundation

/// A server, a browser and a store for the UI tests: `-sessionScript <name>`. Not in release builds.
actor SessionScript {
    enum Name: String {
        /// Signed out; everything works.
        case signIn
        /// Signed out; the user chooses Deny in the browser.
        case denied
        /// Signed out; the first request gets no answer.
        case offline
        /// Signed in; everything works.
        case signedIn
        /// Signed in; the first attempt to sign out is answered 503.
        case signOutFails
        /// Signed in; the server no longer serves this version.
        case tooOld
        /// Like `signIn`, but with the real Keychain, which is emptied first when the app gets `-emptyKeychain`.
        case keychain
    }

    private final class Store: SessionStore, @unchecked Sendable {
        private let lock = NSLock()
        private var items: [SessionItem: String]

        init(_ items: [SessionItem: String]) { self.items = items }
        func read(_ item: SessionItem) -> String? { lock.withLock { items[item] } }
        func write(_ value: String?, to item: SessionItem) { lock.withLock { items[item] = value } }
    }

    nonisolated let name: Name
    nonisolated let store: any SessionStore
    private var failed = false

    init?() {
        guard let name = UserDefaults.standard.string(forKey: "sessionScript").flatMap(Name.init) else { return nil }
        self.name = name
        switch name {
        case .keychain:
            store = KeychainStore(service: "com.basefyio.app.uitests")
            if CommandLine.arguments.contains("-emptyKeychain") {
                for item in SessionItem.allCases { try? store.write(nil, to: item) }
            }
        case .signedIn, .signOutFails, .tooOld:
            store = Store([.refreshToken: "refresh-0", .deviceID: "device-1"])
        case .signIn, .denied, .offline:
            store = Store([:])
        }
    }

    nonisolated var browser: SessionModel.Browser {
        { [name] _, _ in
            try await Task.sleep(for: .seconds(2))
            return URL(string: "basefyio://auth/callback?" + (name == .denied ? "error=access_denied" : "code=code-1"))
        }
    }

    func respond(to request: URLRequest) throws -> (Data, URLResponse) {
        let (status, body) = try answer(request.httpMethod ?? "GET", request.url!.lastPathComponent)
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (Data(body.utf8), response)
    }

    private func answer(_ method: String, _ path: String) throws -> (Int, String) {
        switch path {
        case "public":
            return (200, StatusScript.payload)
        case "start":
            if name == .offline, !failed {
                failed = true
                throw URLError(.notConnectedToInternet)
            }
            return (200, #"{"state": "1", "authorizeUrl": "https://app.basefyio.com/mobile-authorize?state=1"}"#)
        case "exchange":
            return (200, #"{"deviceId": "device-1", "accessToken": "a", "refreshToken": "r", "expiresIn": 300, "tokenType": "Bearer"}"#)
        case "refresh":
            return (201, #"{"accessToken": "b", "refreshToken": "s", "expiresIn": 300}"#)
        case "bootstrap":
            if name == .tooOld { return (426, #"{"statusCode": 426, "code": "upgrade_required", "message": "Update"}"#) }
            return (200, """
            {"minimumVersions": {"ios": "0.0.0", "android": "0.0.0"}, "features": {},
             "user": {"id": "user-1", "email": "ada@example.com", "name": "Ada Example"},
             "teams": [{"id": "team-1", "name": "Acme", "role": "OWNER"},
                       {"id": "team-2", "name": "Side project", "role": "MEMBER"}]}
            """)
        case "home", "projects":
            // These tests are about the session; the demo mode has the projects.
            return (503, #"{"statusCode": 503, "code": "unavailable", "message": "Try again"}"#)
        default:
            if name == .signOutFails, !failed {
                failed = true
                return (503, #"{"statusCode": 503, "code": "unavailable", "message": "Try again"}"#)
            }
            return (200, #"{"sessionEnded": true}"#)
        }
    }
}
#endif
