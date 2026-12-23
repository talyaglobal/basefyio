import Foundation

/// Identifies this app to the API, so the server can tell which app versions are in use.
public struct ClientInfo: Sendable, Equatable {
    public static let headerName = "X-Basefyio-Client"

    public let platform: String
    public let version: String
    public let build: String

    public init(platform: String = "ios", version: String, build: String) {
        self.platform = platform
        self.version = version
        self.build = build
    }

    /// Reads the version and build from the app's Info.plist.
    public init(bundle: Bundle) {
        let info = bundle.infoDictionary ?? [:]
        self.init(
            version: info["CFBundleShortVersionString"] as? String ?? "0",
            build: info["CFBundleVersion"] as? String ?? "0"
        )
    }

    /// For example `ios/0.1.0 (1)`.
    public var headerValue: String {
        "\(platform)/\(version) (\(build))"
    }
}
