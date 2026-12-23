import Foundation

/// The servers this build talks to. Release builds always use production.
public struct AppConfig: Sendable {
    /// The app's page in the App Store. Not known before the app has an App Store record; without it the
    /// "Update required" screen has no button.
    public static let storeURL: URL? = nil

    public let apiURL: URL
    /// The dashboard, where the user signs in. Its host is also in `App/Basefyio.entitlements`.
    public let dashboardURL: URL

    public static let production = AppConfig(
        apiURL: URL(string: "https://api.basefyio.com/api")!,
        dashboardURL: URL(string: "https://app.basefyio.com")!
    )

    public init(apiURL: URL, dashboardURL: URL) {
        self.apiURL = apiURL
        self.dashboardURL = dashboardURL
    }

    /// Debug builds take another server from the launch arguments
    /// `-apiURL http://localhost:4000/api -dashboardURL http://localhost:3000`.
    public static var current: AppConfig {
        #if DEBUG
        func override(_ name: String) -> URL? {
            UserDefaults.standard.string(forKey: name).flatMap(URL.init(string:))
        }
        return AppConfig(
            apiURL: override("apiURL") ?? production.apiURL,
            dashboardURL: override("dashboardURL") ?? production.dashboardURL
        )
        #else
        return production
        #endif
    }
}
