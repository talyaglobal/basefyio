import BasefyioKit
import BasefyioUI
import SwiftUI

struct PlatformStatusCard: View {
    let phase: PlatformStatusModel.Phase
    let retry: () -> Void

    var body: some View {
        Card {
            Text("Platform status")
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityAddTraits(.isHeader)

            switch phase {
            case .loading:
                ProgressView("Loading status…")
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, minHeight: 120)
            case .loaded(let status):
                LoadedStatus(status: status)
            case .failed:
                Text("Could not load status")
                    .foregroundStyle(Theme.textPrimary)
                Button("Retry", action: retry)
                    .buttonStyle(.bordered)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.status.card")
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
                Text("Updated \(generatedAt.formatted(date: .omitted, time: .shortened))")
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
            }
        }

        if !status.components.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                // Each row repeats this for VoiceOver.
                Text("30-day availability")
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.bottom, 4)
                    .accessibilityHidden(true)
                ForEach(status.components) { component in
                    Divider().overlay(Theme.hairline)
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

            Text(availability)
                .monospacedDigit()
                .foregroundStyle(Theme.textPrimary)
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(component.label))
        .accessibilityValue(Text("\(String(localized: component.state.title)), 30-day availability \(availability)"))
    }

    private var availability: String {
        component.availability30d.map { AvailabilityFormat.string($0) } ?? String(localized: "No data")
    }
}

private extension ServiceState {
    var title: LocalizedStringResource {
        switch self {
        case .operational: "Operational"
        case .degraded: "Degraded"
        case .down: "Down"
        case .unknown: "Unknown"
        }
    }

    var overallTitle: LocalizedStringResource {
        switch self {
        case .operational: "All systems operational"
        case .degraded: "Some systems degraded"
        case .down: "Some systems down"
        case .unknown: "Status unknown"
        }
    }

    var tone: StatusTone {
        switch self {
        case .operational: .success
        case .degraded: .warning
        case .down: .danger
        case .unknown: .neutral
        }
    }
}
