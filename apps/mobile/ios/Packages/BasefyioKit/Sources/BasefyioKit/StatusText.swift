import Foundation

/// How the status card words things. The rules are in `apps/mobile/SPEC.md`.
public enum StatusText {
    public static let missing = "—"

    /// Two decimals, rounded down, so 99.999 never reads as 100%.
    public static func availability(_ percent: Double?, locale: Locale = .current) -> String {
        guard let percent else { return missing }
        return percent.formatted(
            .percent.scale(1).precision(.fractionLength(2)).rounded(rule: .down).locale(locale)
        )
    }

    /// The time of day, following the device's language, time zone and 12/24-hour setting.
    public static func time(_ date: Date, locale: Locale = .autoupdatingCurrent, timeZone: TimeZone = .autoupdatingCurrent) -> String {
        date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone))
    }

    /// One sentence for screen readers.
    public static func description(of component: PlatformStatus.Component) -> LocalizedStringResource {
        let state = String(localized: component.state.title)
        guard let percent = component.availability30d else {
            return Strings.homeStatusComponentDescriptionNoData(component: component.label, state: state)
        }
        return Strings.homeStatusComponentDescription(
            component: component.label, state: state, availability: availability(percent)
        )
    }
}

extension ServiceState {
    /// The state of one component.
    public var title: LocalizedStringResource {
        switch self {
        case .operational: Strings.homeStatusStateOperational
        case .degraded: Strings.homeStatusStateDegraded
        case .down: Strings.homeStatusStateDown
        case .unknown: Strings.homeStatusStateUnknown
        }
    }

    /// The line that sums up the platform.
    public var overallTitle: LocalizedStringResource {
        switch self {
        case .operational: Strings.homeStatusOverallOperational
        case .degraded: Strings.homeStatusOverallDegraded
        case .down: Strings.homeStatusOverallDown
        case .unknown: Strings.homeStatusOverallUnknown
        }
    }
}
