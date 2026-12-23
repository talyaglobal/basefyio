import BasefyioKit
import BasefyioUI
import SwiftUI

/// The rules of this screen are in `apps/mobile/SPEC.md`, section 16.
struct InboxView: View {
    let workspace: WorkspaceModel

    @State private var path: [String] = []
    @State private var category: Notice.Category?

    var body: some View {
        if let inbox = workspace.inbox {
            NavigationStack(path: $path) {
                content(inbox)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.ground)
                    .navigationTitle(Text(Strings.commonTabsInbox))
                    .navigationDestination(for: String.self) { ProjectView(id: $0, workspace: workspace) { path.append($0) } }
            }
            .task { await inbox.loadIfNeeded() }
        } else {
            PlaceholderView(title: Strings.commonTabsInbox, message: Strings.inboxPlaceholder, systemImage: "tray")
        }
    }

    @ViewBuilder private func content(_ inbox: Loader<[Notice]>) -> some View {
        switch inbox.content {
        case .loading:
            ProgressView { Text(Strings.inboxLoading) }.foregroundStyle(Theme.textSecondary)
        case .failed:
            LoadFailure(message: Strings.inboxLoadFailed, id: "inbox.loadFailed") { Task { await inbox.refresh() } }
        case .loaded([], _, _):
            EmptyInbox()
        case .loaded(let notices, let at, let couldNotRefresh):
            list(Inbox(notices, category: category), inbox, couldNotRefresh ? at : nil)
        }
    }

    private func list(_ shown: Inbox, _ inbox: Loader<[Notice]>, _ staleSince: Date?) -> some View {
        List {
            Section {
                VStack(spacing: 16) {
                    CategoryFilter(filters: shown.filters, selection: $category)
                    if let staleSince {
                        StaleNotice(age: WorkspaceText.relative(staleSince, now: workspace.now()), isLoading: inbox.isLoading) {
                            Task { await inbox.refresh() }
                        }
                        .padding(.horizontal, 20)
                    }
                }
                .padding(.bottom, 4)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
            .listSectionSpacing(8)
            .listSectionMargins(.horizontal, 0)
            ForEach(shown.groups) { group in
                Section {
                    ForEach(group.notices) { row($0) }
                } header: {
                    NoticeGroupHeader(group: group)
                }
                .listRowBackground(Theme.card)
                .listRowSeparatorTint(Theme.border)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .animation(.default, value: shown)
        .refreshable { await inbox.refresh() }
    }

    private func row(_ notice: Notice) -> some View {
        Button {
            Task { await workspace.markRead(notice.id) }
            if let project = notice.projectID { path.append(project) }
        } label: {
            NoticeRow(notice: notice, now: workspace.now())
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if notice.isUnread {
                // VoiceOver offers the same action in its rotor.
                Button { Task { await workspace.markRead(notice.id) } } label: {
                    Label { Text(Strings.inboxMarkRead) } icon: { Image(systemName: "envelope.open") }
                }
                .tint(Theme.brand)
            }
        }
        .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
    }
}

private struct EmptyInbox: View {
    var body: some View {
        ContentUnavailableView {
            Label {
                Text(Strings.inboxEmptyTitle).font(Theme.display(24, relativeTo: .title2)).foregroundStyle(Theme.textPrimary)
            } icon: {
                Image(systemName: "tray")
                    .font(.system(size: 30, weight: .medium))
                    .foregroundStyle(Theme.brandText)
                    .frame(width: 76, height: 76)
                    .background(Theme.brandContainer, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            }
        } description: {
            Text(Strings.inboxEmptyMessage).foregroundStyle(Theme.textSecondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("inbox.empty")
    }
}
