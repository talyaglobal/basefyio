import Foundation

public enum AvailabilityFormat {
    /// Formats a 0–100 percentage with at most two decimals. Rounds down, so 99.999 never reads as 100%.
    public static func string(_ percentage: Double, locale: Locale = .current) -> String {
        percentage.formatted(
            .percent.scale(1).precision(.fractionLength(0...2)).rounded(rule: .down).locale(locale)
        )
    }
}
