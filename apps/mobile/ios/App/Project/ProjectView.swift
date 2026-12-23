import BasefyioKit
import BasefyioUI
import SwiftUI
import UIKit

/// The rules of this screen are in `apps/mobile/SPEC.md`, section 15.
struct ProjectView: View {
    let id: String
    let workspace: WorkspaceModel
    let open: (String) -> Void

    @State private var asksToSleep = false

    var body: some View {
        let loader = workspace.project(id)
        // The list knows the name and the state before the page has loaded.
        let project = detail?.project ?? workspace.project(named: id)
        ScrollView {
            VStack(spacing: 0) {
                if let project {
                    HeaderSurface(surface: project.state.headerSurface) {
                        ProjectHeader(
                            project: project, parent: workspace.project(named: project.parentID)?.name, control: control(project)
                        )
                    }
                }
                VStack(spacing: 28) {
                    switch loader.content {
                    case .loading:
                        ProgressView { Text(Strings.projectLoading) }
                            .foregroundStyle(Theme.textSecondary)
                            .frame(maxWidth: .infinity, minHeight: 160)
                    case .failed:
                        LoadFailure(message: Strings.projectLoadFailed, id: "project.loadFailed") { Task { await loader.refresh() } }
                    case .loaded(let detail, let at, let couldNotRefresh):
                        if couldNotRefresh {
                            StaleNotice(age: WorkspaceText.relative(at, now: workspace.now()), isLoading: loader.isLoading) {
                                Task { await loader.refresh() }
                            }
                        }
                        content(detail)
                    }
                }
                .frame(maxWidth: 640)
                .padding(.horizontal, 16)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
        }
        .background(Theme.ground)
        .refreshable { await loader.refresh() }
        .navigationBarTitleDisplayMode(.inline)
        .headerBar(project?.state.headerColor ?? Theme.ground, isDark: project?.state.headerIsStage == true)
        .task { await loader.loadIfNeeded() }
        .alert(
            Text(Strings.projectSleepConfirm(project: project?.name ?? "")), isPresented: $asksToSleep
        ) {
            Button { Task { await workspace.setAwake(false, projectID: id) } } label: { Text(Strings.projectSleep) }
            Button(role: .cancel) {} label: { Text(Strings.commonCancel) }
        } message: {
            Text(Strings.projectSleepConfirmMessage)
        }
    }

    private var detail: ProjectDetail? {
        if case .loaded(let detail, _, _) = workspace.project(id).content { detail } else { nil }
    }

    @ViewBuilder private func content(_ detail: ProjectDetail) -> some View {
        if let setup = detail.setup, !setup.steps.isEmpty { SetupCard(setup: setup) }
        let notices = workspace.notices(of: id)
        if !notices.isEmpty { ProjectNotices(notices: notices, now: workspace.now()) }
        let branches = workspace.branches(of: id)
        if !branches.isEmpty { BranchesCard(branches: branches, open: open) }
        FactsCard(detail: detail) { UIPasteboard.general.string = $0 }
    }

    private func control(_ project: Project) -> ProjectHeader.Control? {
        guard workspace.canChangeProjects, detail?.canManage == true else { return nil }
        return .init(action: workspace.actions[id] ?? .idle) {
            if project.state == .active { asksToSleep = true } else { Task { await workspace.setAwake(true, projectID: id) } }
        }
    }
}

/// A screen that has nothing to show because the first load failed.
struct LoadFailure: View {
    let message: LocalizedStringResource
    let id: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            StatusLabel(message, tone: .danger)
                .font(.headline)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(id)
            Button(action: retry) { Text(Strings.commonRetry) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("\(id).retry")
        }
        .frame(maxWidth: .infinity, minHeight: 200)
    }
}
