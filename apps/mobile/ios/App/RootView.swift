import BasefyioKit
import BasefyioUI
import SwiftUI

/// Shows the screen that belongs to the state of the session.
struct RootView: View {
    let model: SessionModel
    let workspace: WorkspaceModel
    let client: ClientInfo
    let testBrowser: SessionModel.Browser?
    let fetchStatus: @Sendable () async throws -> PlatformStatus

    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch model.phase {
            case .starting: Theme.background.ignoresSafeArea()
            case .signedOut: SignInView(model: model, testBrowser: testBrowser)
            case .signedIn: MainTabs(model: model, workspace: workspace, client: client, fetchStatus: fetchStatus)
            case .updateRequired: UpdateRequiredView()
            }
        }
        .tint(Theme.brand)
        // Also when the app comes to the front: the Keychain may have been locked at the launch.
        .task(id: scenePhase) { await model.start() }
        .onChange(of: model.phase) { if model.phase == .signedOut { workspace.clear() } }
    }
}

private struct MainTabs: View {
    private enum Section: Hashable {
        case home, inbox, usage, account
    }

    @State private var selection = Section.home
    @State private var status: PlatformStatusModel

    private let model: SessionModel
    private let workspace: WorkspaceModel
    private let client: ClientInfo

    init(
        model: SessionModel, workspace: WorkspaceModel, client: ClientInfo,
        fetchStatus: @escaping @Sendable () async throws -> PlatformStatus
    ) {
        self.model = model
        self.workspace = workspace
        self.client = client
        _status = State(initialValue: PlatformStatusModel(fetch: fetchStatus))
    }

    var body: some View {
        TabView(selection: $selection) {
            Tab(value: Section.home) {
                HomeView(session: model, workspace: workspace, status: status) { selection = .inbox }
            } label: {
                Label { Text(Strings.commonTabsHome) } icon: { Image(systemName: "house") }
            }
            .accessibilityIdentifier("tab.home")

            Tab(value: Section.inbox) {
                InboxView(workspace: workspace)
            } label: {
                Label { Text(Strings.commonTabsInbox) } icon: { Image(systemName: "tray") }
            }
            .badge(workspace.badge)
            .accessibilityIdentifier("tab.inbox")

            Tab(value: Section.usage) {
                UsageView()
            } label: {
                Label { Text(Strings.commonTabsUsage) } icon: { Image(systemName: "chart.bar") }
            }
            .accessibilityIdentifier("tab.usage")

            Tab(value: Section.account) {
                AccountView(model: model, client: client)
            } label: {
                Label { Text(Strings.commonTabsAccount) } icon: { Image(systemName: "person.crop.circle") }
            }
            .accessibilityIdentifier("tab.account")
        }
        // For the number on the tab.
        .task { await workspace.inbox?.loadIfNeeded() }
    }
}
