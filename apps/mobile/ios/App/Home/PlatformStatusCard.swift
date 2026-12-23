import BasefyioKit
import BasefyioUI
import SwiftUI

/// The rules of this card are in `apps/mobile/SPEC.md`.
struct PlatformStatusCard: View {
    let content: PlatformStatusModel.Content
    let isLoading: Bool
    let retry: () -> Void

    var body: some View {
        Card {
            Text(Strings.homeStatusTitle)
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityAddTraits(.isHeader)

            switch content {
            case .loading:
                ProgressView { Text(Strings.homeStatusLoading) }
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, minHeight: 120)
            case .failed:
                Text(Strings.homeStatusLoadFailed)
                    .foregroundStyle(Theme.textPrimary)
                    .accessibilityIdentifier("home.status.loadFailed")
                RetryButton(isLoading: isLoading, retry: retry)
            case .loaded(let status, let couldNotRefresh):
                if couldNotRefresh {
                    RefreshNotice(isLoading: isLoading, retry: retry)
                }
                LoadedStatus(status: status)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.status.card")
    }
}

private struct RetryButton: View {
    let isLoading: Bool
    let retry: () -> Void

    var body: some View {
        Button(action: retry) { Text(Strings.commonRetry) }
            .buttonStyle(.bordered)
            .disabled(isLoading)
            .accessibilityIdentifier("home.status.retry")
    }
}

/// Says that the status below is the last one that arrived.
private struct RefreshNotice: View {
    let isLoading: Bool
    let retry: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            StatusLabel(Strings.homeStatusRefreshFailed, tone: .warning)
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("home.status.refreshFailed")
                .frame(maxWidth: .infinity, alignment: .leading)
            RetryButton(isLoading: isLoading, retry: retry)
                .controlSize(.small)
        }
    }
}

private struct LoadedStatus: View {
    let status: PlatformStatus

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            StatusLabel(status.overall.overallTitle, tone: status.overall.tone)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.textPrimary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("home.status.overall")
            if let generatedAt = status.generatedAt {
                Text(Strings.homeStatusUpdated(time: StatusText.time(generatedAt)))
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .accessibilityIdentifier("home.status.updated")
            }
        }

        if !status.components.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                // Each row repeats this for VoiceOver.
                Text(Strings.homeStatusAvailability)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.bottom, 4)
                    .accessibilityHidden(true)
                ForEach(status.components) { component in
                    Divider().overlay(Theme.border)
                    ComponentRow(component: component)
                }
            }
        }
    }
}

private struct ComponentRow: View {
    let component: PlatformStatus.Component

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 12))

        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(component.label)
                    .foregroundStyle(Theme.textPrimary)
                StatusLabel(component.state.title, tone: component.state.tone)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(StatusText.availability(component.availability30d))
                .monospacedDigit()
                .foregroundStyle(Theme.textPrimary)
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(StatusText.description(of: component)))
        .accessibilityIdentifier("home.status.component.\(component.id)")
    }
}

private extension ServiceState {
    var tone: StatusTone {
        switch self {
        case .operational: .success
        case .degraded: .warning
        case .down: .danger
        case .unknown: .neutral
        }
    }
}
