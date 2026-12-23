import AuthenticationServices
import Foundation

/// The address at which the browser hands the sign-in back to the app, and how it is read. Everything about that
/// address is in this file; the rules are in `apps/mobile/SPEC.md`, section 8.
///
/// Release builds accept only the page `/mobile-callback` of the dashboard, a link that no other app can claim. For
/// that the dashboard has to name the app: set `MOBILE_IOS_APP_ID` there to `<Team ID>.com.basefyio.app`. Debug
/// builds, which are not signed for that domain, use the custom scheme.
public struct SignInCallback: Sendable {
    enum Result: Equatable {
        case code(String)
        case denied
        case failed(SignInFailure)
    }

    static let path = "/mobile-callback"

    let dashboardURL: URL
    #if DEBUG
    static let customScheme = "basefyio"
    /// Tests turn it off to see what a release build does.
    var acceptsCustomScheme = true
    #endif

    public init(dashboardURL: URL) {
        self.dashboardURL = dashboardURL
    }

    /// What the system browser sheet waits for.
    public var forBrowser: ASWebAuthenticationSession.Callback {
        #if DEBUG
        .customScheme(Self.customScheme)
        #else
        .https(host: dashboardURL.host() ?? "", path: Self.path)
        #endif
    }

    /// `nil` when the address is not the callback.
    func parse(_ url: URL) -> Result? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), isCallback(parts) else { return nil }
        func value(_ name: String) -> String? { parts.queryItems?.first { $0.name == name }?.value }
        if let code = value("code"), !code.isEmpty { return .code(code) }
        let error = value("error")
        return error == "access_denied" ? .denied : .failed(SignInFailure(callbackError: error))
    }

    private func isCallback(_ url: URLComponents) -> Bool {
        guard url.user == nil, url.password == nil else { return false }
        #if DEBUG
        if acceptsCustomScheme, url.scheme == Self.customScheme {
            return url.host == "auth" && url.path == "/callback" && url.port == nil
        }
        #endif
        return url.scheme?.lowercased() == dashboardURL.scheme
            && url.host?.lowercased() == dashboardURL.host()
            && url.port == dashboardURL.port
            && url.path == Self.path
    }
}
