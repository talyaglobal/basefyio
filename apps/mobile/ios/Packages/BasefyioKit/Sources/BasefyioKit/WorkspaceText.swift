import Foundation

/// How numbers, ages and names of the team are worded. The rules are in `apps/mobile/SPEC.md`, section 11.
public enum WorkspaceText {
    public static func number(_ value: Int64, locale: Locale = .current) -> String {
        value.formatted(.number.locale(locale))
    }

    /// The largest unit that gives 1 or more, base 1024. One decimal, rounded down, and none when it is zero.
    public static func bytes(_ value: Int64, locale: Locale = .current) -> String {
        let units = ["B", "KB", "MB", "GB", "TB"]
        var (size, unit) = (Double(value), 0)
        while size >= 1024, unit < units.count - 1 {
            size /= 1024
            unit += 1
        }
        let text = size.formatted(.number.precision(.fractionLength(0...1)).rounded(rule: .down).locale(locale))
        return "\(text) \(units[unit])"
    }

    public static func percent(_ value: Int, locale: Locale = .current) -> String {
        value.formatted(.percent.locale(locale))
    }

    /// The age of something, or its date after a week.
    public static func relative(_ date: Date, now: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let seconds = Int(now.timeIntervalSince(date))
        let resource: LocalizedStringResource
        switch seconds {
        case ..<60: resource = Strings.commonTimeJustNow
        case ..<3600: resource = Strings.commonTimeMinutes(count: number(Int64(seconds / 60), locale: locale))
        case ..<86400: resource = Strings.commonTimeHours(count: number(Int64(seconds / 3600), locale: locale))
        case ..<604_800: resource = Strings.commonTimeDays(count: number(Int64(seconds / 86400), locale: locale))
        default: return day(date, locale: locale, timeZone: timeZone)
        }
        return String(localized: resource)
    }

    public static func day(_ date: Date, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.dateStyle = .medium
        formatter.timeStyle = .none
        return formatter.string(from: date)
    }

    /// `eu-central` has a name; a region this version does not know shows as the server wrote it.
    public static func region(_ region: String) -> String {
        region == "eu-central" ? String(localized: Strings.projectFactsRegionEuCentral) : region
    }

    /// Up to two capital letters for the picture of a person.
    public static func initials(name: String?, email: String) -> String {
        let words = (name ?? email).split(whereSeparator: { $0 == " " || $0 == "@" || $0 == "." })
        let letters = name == nil ? words.prefix(1) : (words.count > 1 ? [words[0], words[words.count - 1]] : words.prefix(1))
        return letters.compactMap(\.first).map { $0.uppercased() }.joined()
    }
}

extension ProjectState {
    public var title: String {
        switch self {
        case .active: String(localized: Strings.projectStateActive)
        case .asleep: String(localized: Strings.projectStateAsleep)
        case .settingUp: String(localized: Strings.projectStateSettingUp)
        case .failed: String(localized: Strings.projectStateFailed)
        case .deactivated: String(localized: Strings.projectStateDeactivated)
        case .unknown(let server): server.isEmpty ? StatusText.missing : server
        }
    }

    /// What the state means for the project; `nil` for a state this version does not know.
    public var about: LocalizedStringResource? {
        switch self {
        case .active: Strings.projectAboutActive
        case .asleep: Strings.projectAboutAsleep
        case .settingUp: Strings.projectAboutSettingUp
        case .failed: Strings.projectAboutFailed
        case .deactivated: Strings.projectAboutDeactivated
        case .unknown: nil
        }
    }
}

extension Project.DatabaseType {
    public var title: LocalizedStringResource {
        switch self {
        case .relational: Strings.projectFactsRelational
        case .nosql: Strings.projectFactsNosql
        }
    }
}

extension ProjectDetail.Setup {
    public var progress: LocalizedStringResource {
        Strings.projectSetupProgress(
            done: WorkspaceText.number(Int64(steps.count { $0.state == .done })), total: WorkspaceText.number(Int64(steps.count))
        )
    }
}

extension ProjectDetail.Setup.Step {
    public var title: String {
        switch id {
        case "database": String(localized: Strings.projectSetupStepDatabase)
        case "authentication": String(localized: Strings.projectSetupStepAuthentication)
        case "api": String(localized: Strings.projectSetupStepApi)
        default: label ?? id
        }
    }

    public var about: LocalizedStringResource? {
        switch id {
        case "database": Strings.projectSetupStepAboutDatabase
        case "authentication": Strings.projectSetupStepAboutAuthentication
        case "api": Strings.projectSetupStepAboutApi
        default: nil
        }
    }
}

extension ProjectDetail.Setup.Step.State {
    public var title: LocalizedStringResource {
        switch self {
        case .done: Strings.projectSetupStepStateDone
        case .running: Strings.projectSetupStepStateRunning
        case .pending: Strings.projectSetupStepStatePending
        case .failed: Strings.projectSetupStepStateFailed
        }
    }
}

extension PlanUsage.Metric {
    public var title: LocalizedStringResource {
        switch self {
        case .projects: Strings.homeUsageMetricProjects
        case .members: Strings.homeUsageMetricMembers
        case .storage: Strings.homeUsageMetricStorage
        case .database: Strings.homeUsageMetricDatabase
        case .apiRequests: Strings.homeUsageMetricApiRequests
        case .bandwidth: Strings.homeUsageMetricBandwidth
        case .activeUsers: Strings.homeUsageMetricActiveUsers
        }
    }
}

extension PlanUsage.Level {
    /// `nil` while there is nothing to say.
    public var title: LocalizedStringResource? {
        switch self {
        case .normal: nil
        case .near: Strings.homeUsageNear
        case .reached: Strings.homeUsageReached
        }
    }
}

extension PlanUsage.Meter {
    private func format(_ value: Int64, _ locale: Locale) -> String {
        unit == .bytes ? WorkspaceText.bytes(value, locale: locale) : WorkspaceText.number(value, locale: locale)
    }

    /// "24.6 GB of 30 GB".
    public func text(locale: Locale = .current) -> LocalizedStringResource {
        guard let limit else { return Strings.homeUsageNoLimit(used: format(used, locale)) }
        return Strings.homeUsageOfLimit(used: format(used, locale), limit: format(limit, locale))
    }

    /// One sentence for screen readers.
    public var description: String {
        let metric = String(localized: metric.title)
        guard let limit, let percent else {
            return String(localized: Strings.homeUsageDescriptionNoLimit(metric: metric, used: format(used, .current)))
        }
        let text = String(localized: Strings.homeUsageDescription(
            metric: metric, used: format(used, .current), limit: format(limit, .current), share: WorkspaceText.percent(percent)
        ))
        return level.title.map { "\(text) \(String(localized: $0))." } ?? text
    }
}

extension Notice.Severity {
    public var title: LocalizedStringResource {
        switch self {
        case .critical: Strings.inboxSeverityCritical
        case .warning: Strings.inboxSeverityWarning
        case .info: Strings.inboxSeverityInfo
        }
    }
}

extension Notice.Category {
    public var title: LocalizedStringResource {
        switch self {
        case .security: Strings.inboxCategorySecurity
        case .billing: Strings.inboxCategoryBilling
        case .usage: Strings.inboxCategoryUsage
        case .backups: Strings.inboxCategoryBackups
        case .activity: Strings.inboxCategoryActivity
        case .team: Strings.inboxCategoryTeam
        case .feedback: Strings.inboxCategoryFeedback
        case .product: Strings.inboxCategoryProduct
        }
    }
}

extension AvailabilityStrip {
    /// One sentence for screen readers in place of the chart.
    public var description: LocalizedStringResource {
        guard let lowest else { return Strings.homeStatusDaysDescriptionNoData }
        return Strings.homeStatusDaysDescription(availability: StatusText.availability(lowest))
    }
}
