import BasefyioKit
import SwiftUI

@main
struct BasefyioApp: App {
    private let client = ClientInfo(bundle: .main)

    var body: some Scene {
        WindowGroup {
            RootView(client: client, fetchStatus: fetchStatus)
        }
    }

    private var fetchStatus: @Sendable () async throws -> PlatformStatus {
        #if DEBUG
        if let script = StatusScript.fromLaunchArguments() { return { try await script.next() } }
        #endif
        let api = APIClient(client: client)
        return { try await api.platformStatus() }
    }
}
