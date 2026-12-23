import BasefyioKit
import SwiftUI

private extension Notice.Severity {
    var symbol: String {
        switch self {
        case .critical: "xmark.octagon.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .info: "info.circle"
        }
    }

    var color: Color {
        switch self {
        case .critical: Theme.danger
        case .warning: Theme.warning
        case .info: Theme.textSecondary
        }
    }

    var container: Color {
        switch self {
        case .critical: Theme.dangerContainer
        case .warning: Theme.warningContainer
        case .info: Theme.surfaceHigh
        }
    }
}

/// One notification. Critical and warning also say so in words.
public struct NoticeRow: View {
    private let notice: Notice
    private let now: Date
    @ScaledMetric(relativeTo: .body) private var scaledSize: CGFloat = 38
    /// At the largest text sizes the width belongs to the text.
    private var size: CGFloat { min(scaledSize, 56) }

    public init(notice: Notice, now: Date) {
        self.notice = notice
        self.now = now
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: notice.severity.symbol)
                .font(.system(size: size * 0.45, weight: .semibold))
                .foregroundStyle(notice.severity.color)
                .frame(width: size, height: size)
                .background(notice.severity.container, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                TextRow {
                    if notice.severity != .info {
                        Text(notice.severity.title)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(notice.severity.color)
                    }
                    if let date = notice.createdAt {
                        Text(verbatim: WorkspaceText.relative(date, now: now))
                            .font(.footnote)
                            .foregroundStyle(Theme.textSecondary)
                    }
                }
                Text(verbatim: notice.title)
                    .fontWeight(notice.isUnread ? .semibold : .regular)
                    .foregroundStyle(Theme.textPrimary)
                if let message = notice.message {
                    Text(verbatim: message).font(.subheadline).foregroundStyle(Theme.textSecondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Circle()
                .fill(notice.isUnread ? Theme.brand : .clear)
                .frame(width: 9, height: 9)
                .padding(.top, 5)
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: spoken))
        .accessibilityIdentifier("inbox.notice.\(notice.id)")
    }

    private var spoken: String {
        [
            notice.isUnread ? String(localized: Strings.inboxUnread) : nil,
            notice.severity == .info ? nil : String(localized: notice.severity.title),
            notice.title, notice.message, notice.createdAt.map { WorkspaceText.relative($0, now: now) },
        ].compactMap { $0 }.joined(separator: ". ")
    }
}

/// The newest notifications of one project, on its page.
public struct ProjectNotices: View {
    private let notices: [Notice]
    private let now: Date

    public init(notices: [Notice], now: Date) {
        self.notices = notices
        self.now = now
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(Strings.projectNotices).padding(.horizontal, 4)
            VStack(spacing: 0) {
                ForEach(notices) { notice in
                    if notice != notices.first { Divider().overlay(Theme.border).padding(.leading, 66) }
                    NoticeRow(notice: notice, now: now).padding(.horizontal, 16).padding(.vertical, 12)
                }
            }
            .cardSurface()
        }
    }
}

/// The project above its notifications.
public struct NoticeGroupHeader: View {
    private let group: Inbox.Group

    public init(group: Inbox.Group) { self.group = group }

    public var body: some View {
        TextRow {
            Group {
                if group.projectID == nil { Text(Strings.inboxAccount) } else { Text(verbatim: group.projectName ?? group.id) }
            }
            .font(Theme.display(19, relativeTo: .title3))
            .foregroundStyle(Theme.textPrimary)
            .frame(maxWidth: .infinity, alignment: .leading)
            if group.unread > 0 {
                Text(Strings.inboxUnreadCount(count: group.unread)).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
        }
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("inbox.group.\(group.projectID ?? "account")")
    }
}

/// Every category that has notifications, and how many of them are unread.
public struct CategoryFilter: View {
    private let filters: [Inbox.Filter]
    @Binding private var selection: Notice.Category?

    public init(filters: [Inbox.Filter], selection: Binding<Notice.Category?>) {
        self.filters = filters
        _selection = selection
    }

    public var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                chip(nil, String(localized: Strings.inboxAll))
                ForEach(filters) { filter in
                    let title = String(localized: filter.category.title)
                    chip(filter.category, filter.unread == 0 ? title : String(localized: Strings.inboxFilter(
                        category: title, count: WorkspaceText.number(Int64(filter.unread))
                    )))
                }
            }
            .padding(.horizontal, 20)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    private func chip(_ category: Notice.Category?, _ title: String) -> some View {
        let selected = selection == category
        return Button { selection = category } label: {
            Text(verbatim: title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(selected ? Theme.onBrand : Theme.textPrimary)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(selected ? Theme.brand : Theme.card, in: Capsule())
                .overlay { if !selected { Capsule().strokeBorder(Theme.border, lineWidth: 1) } }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("inbox.filter.\(category?.rawValue ?? "all")")
    }
}
