import BasefyioKit
import SwiftUI

/// The top of Home: how many projects the team has and how they are.
public struct TeamStage: View {
    private let summary: TeamSummary
    private let openInbox: () -> Void

    public init(summary: TeamSummary, openInbox: @escaping () -> Void) {
        self.summary = summary
        self.openInbox = openInbox
    }

    private var parts: [(state: ProjectState, count: Int)] {
        [(.active, summary.projects.active), (.settingUp, summary.projects.settingUp),
         (.asleep, summary.projects.asleep), (.failed, summary.projects.failed)].filter { $0.count > 0 }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ProjectCount(count: summary.projects.listed)
            VStack(alignment: .leading, spacing: 12) {
                StateBar(parts: parts)
                FlowLayout {
                    ForEach(parts, id: \.state) { LegendItem(state: $0.state, count: $0.count) }
                }
            }
            UnreadRow(unread: summary.unread, open: openInbox)
        }
        .padding(.top, 4)
        .padding(.bottom, 20)
    }
}

/// "7 projects", with the number as the largest thing on the screen.
private struct ProjectCount: View {
    let count: Int

    var body: some View {
        Text(styled)
            .foregroundStyle(Theme.onStage)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("home.projects.count")
    }

    private var styled: AttributedString {
        var text = AttributedString(localized: Strings.homeProjectsCount(count: count))
        text.font = Theme.display(26, relativeTo: .title)
        if let number = text.range(of: WorkspaceText.number(Int64(count))) {
            text[number].font = Theme.display(68, relativeTo: .largeTitle)
        }
        return text
    }
}

/// One line, divided like the projects of the team.
private struct StateBar: View {
    let parts: [(state: ProjectState, count: Int)]

    var body: some View {
        GeometryReader { geometry in
            let gap: CGFloat = 4
            let total = CGFloat(max(1, parts.map(\.count).reduce(0, +)))
            let width = geometry.size.width - gap * CGFloat(max(0, parts.count - 1))
            HStack(spacing: gap) {
                ForEach(parts, id: \.state) { part in
                    let shape = RoundedRectangle(cornerRadius: 5, style: .continuous)
                    shape.fill(part.state.stageColor)
                        .overlay {
                            // The track colour of a sleeping project is close to the stage.
                            if part.state == .asleep { shape.strokeBorder(Theme.stageMuted, lineWidth: 1.5) }
                        }
                        .frame(width: width * CGFloat(part.count) / total)
                }
            }
        }
        .frame(height: 18)
        .accessibilityHidden(true)
    }
}

private struct LegendItem: View {
    let state: ProjectState
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: state.symbol)
                .foregroundStyle(state == .asleep ? Theme.stageMuted : state.stageColor)
                .accessibilityHidden(true)
            Text(verbatim: WorkspaceText.number(Int64(count))).fontWeight(.semibold).foregroundStyle(Theme.onStage)
            Text(verbatim: state.title).foregroundStyle(Theme.stageMuted)
        }
        .font(.subheadline)
        .accessibilityElement(children: .combine)
    }
}

private struct UnreadRow: View {
    let unread: TeamSummary.Unread
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                FlowLayout {
                    if unread.critical > 0 {
                        item(Strings.homeUnreadCritical(count: unread.critical), "xmark.octagon.fill", Theme.stageDanger)
                    }
                    if unread.warning > 0 {
                        item(Strings.homeUnreadWarning(count: unread.warning), "exclamationmark.triangle.fill", Theme.onStage)
                    }
                    if unread.critical + unread.warning == 0 {
                        item(Strings.homeUnreadNone, "checkmark.circle.fill", Theme.stageMuted)
                    }
                }
                Image(systemName: "chevron.forward")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.stageMuted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(Theme.stageChip, in: RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text(Strings.homeUnreadOpen))
        .accessibilityIdentifier("home.unread")
    }

    private func item(_ text: LocalizedStringResource, _ symbol: String, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).foregroundStyle(color).accessibilityHidden(true)
            Text(text).foregroundStyle(Theme.onStage)
        }
        .font(.subheadline.weight(.semibold))
    }
}

/// Home without projects, while they load, and when that failed. All three keep the stage.
public struct StageMessage: View {
    public enum Kind { case empty, loading, failed, noTeam }

    private let kind: Kind
    private let retry: () -> Void

    public init(_ kind: Kind, retry: @escaping () -> Void = {}) {
        self.kind = kind
        self.retry = retry
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch kind {
            case .loading:
                HStack(spacing: 12) {
                    ProgressView().tint(Theme.onStage)
                    Text(Strings.homeLoading).foregroundStyle(Theme.stageMuted)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("home.loading")
            case .empty:
                title(Strings.homeEmptyTitle, id: "home.empty")
                Text(Strings.homeEmptyMessage(address: "app.basefyio.com"))
                    .foregroundStyle(Theme.stageMuted)
                    .fixedSize(horizontal: false, vertical: true)
            case .noTeam:
                title(Strings.accountNoTeams, id: "home.noTeam")
            case .failed:
                title(Strings.homeLoadFailed, id: "home.loadFailed")
                Button(action: retry) {
                    Text(Strings.commonRetry).fontWeight(.semibold).foregroundStyle(Theme.stage).padding(.horizontal, 12)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(Theme.onStage)
                .accessibilityIdentifier("home.retry")
            }
        }
        .frame(maxWidth: .infinity, minHeight: 168, alignment: .bottomLeading)
        .padding(.bottom, 24)
    }

    private func title(_ text: LocalizedStringResource, id: String) -> some View {
        Text(text)
            .font(Theme.display(30, relativeTo: .largeTitle))
            .foregroundStyle(Theme.onStage)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(id)
    }
}
