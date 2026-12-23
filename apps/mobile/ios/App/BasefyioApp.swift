import BasefyioKit
import SwiftUI

@main
struct BasefyioApp: App {
    private let client = ClientInfo(bundle: .main)

    var body: some Scene {
        WindowGroup {
            RootView(client: client)
        }
    }
}
