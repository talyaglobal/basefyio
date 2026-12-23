import BasefyioKit
import SwiftUI

extension ProjectState {
    /// Every state has its own shape, so colour never carries the meaning alone.
    var symbol: String {
        switch self {
        case .active: "checkmark.circle.fill"
        case .asleep: "moon.fill"
        case .settingUp: "clock.fill"
        case .failed: "xmark.octagon.fill"
        case .deactivated: "minus.circle.fill"
        case .unknown: "questionmark.circle.fill"
        }
    }

    var color: Color {
        switch self {
        case .active: Theme.success
        case .settingUp: Theme.brand
        case .failed: Theme.danger
        case .asleep, .deactivated, .unknown: Theme.textSecondary
        }
    }

    var container: Color {
        switch self {
        case .active: Theme.successContainer
        case .settingUp: Theme.brandContainer
        case .failed: Theme.dangerContainer
        case .asleep, .deactivated, .unknown: Theme.surfaceHigh
        }
    }

    /// The part of the bar on the stage.
    var stageColor: Color {
        switch self {
        case .active: Theme.onStage
        case .settingUp: Theme.stageAccent
        case .failed: Theme.stageDanger
        case .asleep, .deactivated, .unknown: Theme.stageChip
        }
    }
}

/// The state of a project as an icon in a tinted tile.
struct StateTile: View {
    let state: ProjectState
    @ScaledMetric(relativeTo: .body) private var scaledSize: CGFloat = 38
    /// At the largest text sizes the width belongs to the text.
    private var size: CGFloat { min(scaledSize, 56) }

    var body: some View {
        Image(systemName: state.symbol)
            .font(.system(size: size * 0.45, weight: .semibold))
            .foregroundStyle(state.color)
            .frame(width: size, height: size)
            .background(state.container, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// The state of a project as an icon and a word on a pill.
public struct StateChip: View {
    private let state: ProjectState

    public init(_ state: ProjectState) { self.state = state }

    public var body: some View {
        HStack(spacing: 6) {
            Image(systemName: state.symbol)
                .foregroundStyle(state.color)
                .accessibilityHidden(true)
            Text(verbatim: state.title)
                .foregroundStyle(Theme.textPrimary)
        }
        .font(.subheadline.weight(.semibold))
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Theme.card, in: Capsule())
        .accessibilityElement(children: .combine)
    }
}

/// Lays its parts out in lines, like words.
struct FlowLayout: Layout {
    var spacing: CGFloat = 16
    var lineSpacing: CGFloat = 8

    private func lines(_ width: CGFloat, _ subviews: Subviews) -> [[(Int, CGSize)]] {
        var (lines, x): ([[(Int, CGSize)]], CGFloat) = ([[]], 0)
        for (index, view) in subviews.enumerated() {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                lines.append([])
                x = 0
            }
            lines[lines.count - 1].append((index, size))
            x += size.width + spacing
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let lines = lines(width, subviews)
        let height = lines.map { $0.map(\.1.height).max() ?? 0 }.reduce(0, +) + lineSpacing * CGFloat(max(0, lines.count - 1))
        let used = lines.map { $0.map(\.1.width).reduce(0, +) + spacing * CGFloat(max(0, $0.count - 1)) }.max() ?? 0
        return CGSize(width: width.isFinite ? width : used, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for line in lines(bounds.width, subviews) {
            var x = bounds.minX
            let height = line.map(\.1.height).max() ?? 0
            for (index, size) in line {
                subviews[index].place(at: CGPoint(x: x, y: y + (height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += height + lineSpacing
        }
    }
}
