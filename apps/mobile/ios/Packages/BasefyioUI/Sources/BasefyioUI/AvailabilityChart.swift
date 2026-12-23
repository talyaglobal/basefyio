import BasefyioKit
import Charts
import SwiftUI

/// The last thirty days, one bar per day. Today is the gold one.
public struct AvailabilityChart: View {
    private let strip: AvailabilityStrip

    public init(strip: AvailabilityStrip) { self.strip = strip }

    public var body: some View {
        let floor = AvailabilityStrip.floor
        VStack(spacing: 6) {
            Chart(strip.days) { day in
                BarMark(
                    x: .value("day", day.id),
                    yStart: .value("start", floor),
                    // The lowest day keeps a visible stump; a day without data has only a dot on the line.
                    yEnd: .value("availability", day.percent.map { max($0, floor + 0.12) } ?? floor + 0.03),
                    width: .ratio(0.72)
                )
                .cornerRadius(2)
                .foregroundStyle(day.percent == nil ? Theme.outline : day.id == strip.days.last?.id ? Theme.gold : Theme.brand)
            }
            .chartYScale(domain: floor...100)
            .chartXAxis(.hidden)
            .chartYAxis {
                AxisMarks(position: .trailing, values: [floor, 99, 100]) { value in
                    AxisGridLine().foregroundStyle(Theme.border)
                    AxisValueLabel {
                        if let percent = value.as(Double.self) {
                            Text(verbatim: WorkspaceText.percent(Int(percent)))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                }
            }
            .frame(height: 76)
            HStack {
                Text(Strings.homeStatusDaysAgo).frame(maxWidth: .infinity, alignment: .leading)
                Text(Strings.homeStatusToday).padding(.trailing, 34)
            }
            .font(.caption)
            .foregroundStyle(Theme.textSecondary)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(strip.description))
        .accessibilityIdentifier("home.status.days")
    }
}
