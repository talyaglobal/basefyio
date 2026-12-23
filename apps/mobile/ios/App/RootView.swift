import BasefyioKit
import BasefyioUI
import SwiftUI

struct RootView: View {
    private enum Section: Hashable {
        case home, inbox, usage, account
    }

    @State private var selection = Section.home
    @State private var status: PlatformStatusModel

    private let client: ClientInfo

    init(client: ClientInfo) {
        self.client = client
        let api = APIClient(client: client)
        _status = State(initialValue: PlatformStatusModel { try await api.platformStatus() })
    }

    var body: some View {
        TabView(selection: $selection) {
            Tab("Home", systemImage: "house", value: Section.home) {
                HomeView(model: status)
            }
            .accessibilityIdentifier("tab.home")

            Tab("Inbox", systemImage: "tray", value: Section.inbox) {
                InboxView()
            }
            .accessibilityIdentifier("tab.inbox")

            Tab("Usage", systemImage: "chart.bar", value: Section.usage) {
                UsageView()
            }
            .accessibilityIdentifier("tab.usage")

            Tab("Account", systemImage: "person.crop.circle", value: Section.account) {
                AccountView(client: client)
            }
            .accessibilityIdentifier("tab.account")
        }
        .tint(Theme.brand)
    }
}
