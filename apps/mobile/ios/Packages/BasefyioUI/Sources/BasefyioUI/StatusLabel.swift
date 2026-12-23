import SwiftUI

/// How a status reads. Each tone has its own symbol shape, so colour never carries the meaning alone.
public enum StatusTone: Sendable {
    case success, warning, danger, neutral

    var symbol: String {
        switch self {
        case .success: "checkmark.circle.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .danger: "xmark.octagon.fill"
        case .neutral: "questionmark.circle.fill"
        }
    }

    var color: Color {
        switch self {
        case .success: Theme.success
        case .warning: Theme.warning
        case .danger: Theme.danger
        case .neutral: Theme.textSecondary
        }
    }
}

/// An icon and a text that state a status together.
public struct StatusLabel: View {
    private let title: LocalizedStringResource
    private let tone: StatusTone

    public init(_ title: LocalizedStringResource, tone: StatusTone) {
        self.title = title
        self.tone = tone
    }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: tone.symbol)
                .foregroundStyle(tone.color)
                .accessibilityHidden(true)
            Text(title)
        }
    }
}
