import BasefyioKit
import BasefyioUI
import SwiftUI

/// The rules of this screen are in `apps/mobile/SPEC.md`, sections 1 to 5 and 12 to 14.
struct HomeView: View {
    let session: SessionModel
    let workspace: WorkspaceModel
    let status: PlatformStatusModel
    let openInbox: () -> Void

    @State private var path: [String] = []
    @State private var showsParts = false

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(spacing: 0) {
                    HeaderSurface(surface: StageBackground()) { stage }
                    VStack(spacing: 28) {
                        if case .loaded(let team, let at, let couldNotRefresh) = team?.content {
                            if couldNotRefresh {
                                StaleNotice(
                                    age: WorkspaceText.relative(at, now: workspace.now()), isLoading: self.team?.isLoading == true
                                ) { Task { await self.team?.refresh() } }
                            }
                            if !team.rows.isEmpty {
                                ProjectListCard(rows: team.rows, deactivated: team.summary.projects.deactivated) { path.append($0) }
                            }
                            if let usage = team.summary.usage, !usage.meters.isEmpty { UsageCard(usage: usage) }
                        }
                        PlatformStatusCard(
                            content: status.content, isLoading: status.isLoading,
                            retry: { Task { await status.refresh() } }, showDetails: { showsParts = true }
                        )
                    }
                    .frame(maxWidth: 640)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 24)
                    .frame(maxWidth: .infinity)
                }
            }
            .background(Theme.ground)
            .refreshable {
                async let status: Void = status.refresh()
                async let team: Void? = team?.refresh()
                _ = await (status, team)
            }
            .navigationTitle(Text(Strings.commonTabsHome))
            .navigationBarTitleDisplayMode(.inline)
            .headerBar(Theme.stage, isDark: true)
            .toolbar {
                // The name of the team takes the place of the title.
                ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
                ToolbarItem(placement: .topBarLeading) { TeamMenu(session: session) }
                    .sharedBackgroundVisibility(.hidden)
            }
            .navigationDestination(for: String.self) { ProjectView(id: $0, workspace: workspace) { path.append($0) } }
            .sheet(isPresented: $showsParts) { PartsSheet(status: status) }
        }
        .task { await status.loadIfNeeded() }
        .task(id: session.teamID) { await team?.loadIfNeeded() }
    }

    private var team: Loader<Workspace>? { session.teamID.map(workspace.team) }

    @ViewBuilder private var stage: some View {
        if case .failed = session.account {
            StageMessage(.failed) { Task { await session.loadAccount() } }
        } else if case .loaded = session.account, team == nil {
            StageMessage(.noTeam)
        } else {
            switch team?.content {
            case .loaded(let team, _, _):
                if team.rows.isEmpty { StageMessage(.empty) } else { TeamStage(summary: team.summary, openInbox: openInbox) }
            case .failed:
                StageMessage(.failed) { Task { await team?.refresh() } }
            case .loading, nil:
                StageMessage(.loading)
            }
        }
    }
}

extension View {
    /// Continues the header of a screen under the navigation bar.
    func headerBar(_ color: Color, isDark: Bool) -> some View {
        modifier(HeaderBar(color: color, isDark: isDark))
    }
}

private struct HeaderBar: ViewModifier {
    let color: Color
    let isDark: Bool
    @Environment(\.self) private var environment

    func body(content: Content) -> some View {
        content
            // Resolved here: a dark bar would take the dark value of the colour, also above a light stage.
            .toolbarBackground(Color(color.resolve(in: environment)), for: .navigationBar)
            .toolbarBackgroundVisibility(.visible, for: .navigationBar)
            .toolbarColorScheme(isDark ? .dark : nil, for: .navigationBar)
    }
}

/// The mark, the name of the team and, with more than one team, the choice of another.
private struct TeamMenu: View {
    let session: SessionModel

    var body: some View {
        if case .loaded(let account) = session.account, let team = account.teams.first(where: { $0.id == session.teamID }) {
            if account.teams.count > 1 {
                Menu {
                    Picker(selection: Binding { team.id } set: { session.selectTeam($0) }) {
                        ForEach(account.teams) { Text(verbatim: $0.name).tag($0.id) }
                    } label: {
                        Text(Strings.homeSwitchTeam)
                    }
                } label: {
                    label(team.name, isMenu: true)
                }
                .accessibilityLabel(Text(verbatim: team.name))
                .accessibilityHint(Text(Strings.homeSwitchTeam))
                .accessibilityIdentifier("home.team")
            } else {
                label(team.name, isMenu: false).accessibilityIdentifier("home.team")
            }
        } else {
            mark
        }
    }

    private var mark: some View {
        LogoMark().fill(Theme.onStage).frame(width: 24, height: 24).accessibilityHidden(true)
    }

    private func label(_ name: String, isMenu: Bool) -> some View {
        HStack(spacing: 10) {
            mark
            Text(verbatim: name)
                .font(Theme.display(19, relativeTo: .headline))
                .foregroundStyle(Theme.onStage)
                .lineLimit(1)
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            if isMenu {
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.stageMuted)
                    .accessibilityHidden(true)
            }
        }
        .fixedSize()
    }
}

private struct PartsSheet: View {
    let status: PlatformStatusModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                if case .loaded(let status, _) = status.content { PlatformParts(status: status).padding(16) }
            }
            .background(Theme.ground)
            .navigationTitle(Text(Strings.homeStatusDetails))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: {
                        Label { Text(Strings.commonClose) } icon: { Image(systemName: "xmark") }
                    }
                    .accessibilityIdentifier("home.status.close")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
