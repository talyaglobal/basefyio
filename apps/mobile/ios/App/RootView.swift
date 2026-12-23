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

    init(client: ClientInfo, fetchStatus: @escaping @Sendable () async throws -> PlatformStatus) {
        self.client = client
        _status = State(initialValue: PlatformStatusModel(fetch: fetchStatus))
    }

    var body: some View {
        TabView(selection: $selection) {
            Tab(value: Section.home) {
                HomeView(model: status)
            } label: {
                Label { Text(Strings.commonTabsHome) } icon: { Image(systemName: "house") }
            }
            .accessibilityIdentifier("tab.home")

            Tab(value: Section.inbox) {
                InboxView()
            } label: {
                Label { Text(Strings.commonTabsInbox) } icon: { Image(systemName: "tray") }
            }
            .accessibilityIdentifier("tab.inbox")

            Tab(value: Section.usage) {
                UsageView()
            } label: {
                Label { Text(Strings.commonTabsUsage) } icon: { Image(systemName: "chart.bar") }
            }
            .accessibilityIdentifier("tab.usage")

            Tab(value: Section.account) {
                AccountView(client: client)
            } label: {
                Label { Text(Strings.commonTabsAccount) } icon: { Image(systemName: "person.crop.circle") }
            }
            .accessibilityIdentifier("tab.account")
        }
        .tint(Theme.brand)
    }
}
