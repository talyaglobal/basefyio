import BasefyioKit
import SwiftUI

/// The projects of a team. Tapping one opens it.
public struct ProjectListCard: View {
    private let rows: [Project.Row]
    private let deactivated: Int
    private let open: (String) -> Void

    public init(rows: [Project.Row], deactivated: Int, open: @escaping (String) -> Void) {
        self.rows = rows
        self.deactivated = deactivated
        self.open = open
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(Strings.homeProjectsTitle).padding(.horizontal, 4)
            VStack(spacing: 0) {
                ForEach(rows) { row in
                    if row != rows.first {
                        Divider().overlay(Theme.border).padding(.leading, row.isBranch ? 98 : 68)
                    }
                    Button { open(row.id) } label: { ProjectRow(row: row) }
                        .buttonStyle(RowButtonStyle())
                        .accessibilityIdentifier("home.project.\(row.project.slug)")
                }
            }
            .cardSurface()
            if deactivated > 0 {
                Text(Strings.homeProjectsDeactivated(count: deactivated))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .padding(.horizontal, 4)
            }
        }
    }
}

struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .background(configuration.isPressed ? Theme.surfaceHigh : .clear)
    }
}

private struct ProjectRow: View {
    let row: Project.Row
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let project = row.project
        let large = dynamicTypeSize.isAccessibilitySize
        let layout = large
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
        HStack(spacing: 12) {
            if row.isBranch {
                Image(systemName: "arrow.turn.down.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.outline)
                    .frame(width: 18)
                    .accessibilityHidden(true)
            }
            StateTile(state: project.state)
            layout {
                VStack(alignment: .leading, spacing: 3) {
                    if row.isBranch {
                        Text(verbatim: project.branchName ?? project.name)
                            .font(Theme.mono(15, relativeTo: .body))
                            .foregroundStyle(Theme.textPrimary)
                    } else {
                        Text(verbatim: project.name)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Theme.textPrimary)
                        Text(verbatim: project.slug)
                            .font(Theme.mono(13, relativeTo: .footnote))
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .multilineTextAlignment(.leading)
                Text(verbatim: project.state.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(project.state.color)
            }
            if !large {
                Image(systemName: "chevron.forward")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.outline)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, row.isBranch ? 9 : 12)
        .accessibilityElement(children: .combine)
    }
}
