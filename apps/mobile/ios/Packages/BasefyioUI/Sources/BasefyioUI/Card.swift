import BasefyioKit
import SwiftUI

/// A bordered surface that groups related content on `Theme.ground`.
public struct Card<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) { content }
            .padding(18)
            .cardSurface()
    }
}

extension View {
    func cardSurface() -> some View {
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        return frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: shape)
            .clipShape(shape)
            .overlay { shape.strokeBorder(Theme.border, lineWidth: 1) }
    }
}

/// Parts in a row, or below each other at the accessibility text sizes, where a row would break words.
struct TextRow<Content: View>: View {
    var alignment: VerticalAlignment = .firstTextBaseline
    var spacing: CGFloat = 8
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
        layout { content }
    }
}

/// The heading of a card or of a group of cards.
public struct SectionTitle: View {
    private let title: LocalizedStringResource

    public init(_ title: LocalizedStringResource) { self.title = title }

    public var body: some View {
        Text(title)
            .font(Theme.display(19, relativeTo: .title3))
            .foregroundStyle(Theme.textPrimary)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Says that the data below is the last that arrived, and how old it is.
public struct StaleNotice: View {
    private let age: String
    private let isLoading: Bool
    private let retry: () -> Void

    public init(age: String, isLoading: Bool, retry: @escaping () -> Void) {
        self.age = age
        self.isLoading = isLoading
        self.retry = retry
    }

    public var body: some View {
        TextRow(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                StatusLabel(Strings.commonRefreshFailed, tone: .warning)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                Text(Strings.commonUpdated(time: age))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("stale.notice")
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: retry) { Text(Strings.commonRetry).foregroundStyle(Theme.textPrimary) }
                .buttonStyle(.bordered)
                .disabled(isLoading)
                .accessibilityIdentifier("stale.retry")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Theme.warningContainer, in: RoundedRectangle(cornerRadius: Theme.Radius.lg, style: .continuous))
    }
}
