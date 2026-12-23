import BasefyioKit
import SwiftUI

/// The platform in short: its state, the last thirty days and the weakest part. Tapping it lists every part.
/// The rules of this card are in `apps/mobile/SPEC.md`, sections 1 to 5.
public struct PlatformStatusCard: View {
    private let content: PlatformStatusModel.Content
    private let isLoading: Bool
    private let retry: () -> Void
    private let showDetails: () -> Void

    public init(
        content: PlatformStatusModel.Content, isLoading: Bool, retry: @escaping () -> Void, showDetails: @escaping () -> Void
    ) {
        self.content = content
        self.isLoading = isLoading
        self.retry = retry
        self.showDetails = showDetails
    }

    public var body: some View {
        Card {
            SectionTitle(Strings.homeStatusTitle)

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
                LoadedStatus(status: status, showDetails: showDetails)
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
    let showDetails: () -> Void

    var body: some View {
        OverallStatus(status: status)
        let strip = AvailabilityStrip(status.components)
        if !strip.days.isEmpty { AvailabilityChart(strip: strip) }
        if !status.components.isEmpty {
            Button(action: showDetails) {
                HStack(spacing: 8) {
                    Group {
                        if let lowest = status.lowestComponent {
                            Text(Strings.homeStatusLowest(
                                component: lowest.label, availability: StatusText.availability(lowest.availability30d)
                            ))
                        } else {
                            Text(Strings.homeStatusDetails)
                        }
                    }
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.forward")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.outline)
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text(Strings.homeStatusDetails))
            .accessibilityIdentifier("home.status.details")
        }
    }
}

private struct OverallStatus: View {
    let status: PlatformStatus

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            StatusLabel(status.overall.overallTitle, tone: status.overall.tone)
                .font(.body.weight(.semibold))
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
    }
}

/// Every part of the platform, for the sheet.
public struct PlatformParts: View {
    private let status: PlatformStatus

    public init(status: PlatformStatus) { self.status = status }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Each row repeats this for VoiceOver.
            Text(Strings.homeStatusAvailability)
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.bottom, 6)
                .accessibilityHidden(true)
            ForEach(status.components) { component in
                Divider().overlay(Theme.border)
                ComponentRow(component: component)
            }
        }
        .padding(18)
        .cardSurface()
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
