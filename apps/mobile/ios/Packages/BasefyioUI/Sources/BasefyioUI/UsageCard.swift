import BasefyioKit
import SwiftUI

/// How much of the plan is used. It never offers another plan.
public struct UsageCard: View {
    private let usage: PlanUsage
    @State private var showsAll = false

    public init(usage: PlanUsage) { self.usage = usage }

    public var body: some View {
        Card {
            HStack(alignment: .firstTextBaseline) {
                SectionTitle(Strings.homeUsageTitle).frame(maxWidth: .infinity, alignment: .leading)
                if let plan = usage.planName {
                    Text(Strings.homeUsagePlan(plan: plan))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Theme.brandContainer, in: Capsule())
                        .accessibilityIdentifier("home.usage.plan")
                }
            }
            ForEach(showsAll ? usage.meters : Array(usage.meters.prefix(3))) { MeterRow(meter: $0) }
            if usage.meters.count > 3 {
                Button { withAnimation { showsAll.toggle() } } label: {
                    Text(showsAll ? Strings.homeUsageShowLess : Strings.homeUsageShowAll)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.brandText)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("home.usage.toggle")
            }
        }
    }
}

private struct MeterRow: View {
    let meter: PlanUsage.Meter

    /// "Close to the limit" is said by the icon and the words; amber beside the gold of the screen would blur it.
    private var color: Color { meter.level == .reached ? Theme.danger : Theme.brand }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    name
                    Spacer(minLength: 12)
                    value
                }
                VStack(alignment: .leading, spacing: 2) {
                    name
                    value
                }
            }
            if let share = meter.share {
                GeometryReader { geometry in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.surfaceHighest)
                        Capsule().fill(color)
                            .frame(width: share <= 0 ? 0 : max(geometry.size.height, geometry.size.width * min(1, share)))
                    }
                }
                .frame(height: 10)
            }
            if let title = meter.level.title {
                StatusLabel(title, tone: meter.level == .near ? .warning : .danger)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(Theme.textPrimary)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: meter.description))
        .accessibilityIdentifier("home.usage.\(meter.metric.rawValue)")
    }

    private var name: some View {
        Text(meter.metric.title).font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize()
    }

    private var value: some View {
        Text(meter.text()).font(.subheadline.monospacedDigit()).foregroundStyle(Theme.textSecondary).fixedSize()
    }
}
