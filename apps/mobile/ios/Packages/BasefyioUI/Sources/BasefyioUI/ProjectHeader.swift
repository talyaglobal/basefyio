import BasefyioKit
import SwiftUI

extension ProjectState {
    /// The header of a project takes the state: a lit stage while it answers requests, a plain surface otherwise.
    @MainActor @ViewBuilder public var headerSurface: some View {
        switch self {
        case .active: StageBackground()
        case .settingUp: Theme.brandContainer
        case .failed: Theme.dangerContainer
        case .asleep, .deactivated, .unknown: Theme.surfaceHighest
        }
    }

    /// The same colour for the navigation bar above it.
    public var headerColor: Color {
        switch self {
        case .active: Theme.stage
        case .settingUp: Theme.brandContainer
        case .failed: Theme.dangerContainer
        case .asleep, .deactivated, .unknown: Theme.surfaceHighest
        }
    }

    /// Text on the header is light in both themes.
    public var headerIsStage: Bool { self == .active }
}

/// The name of the project, its state and what can be done about it.
public struct ProjectHeader: View {
    /// Waking and putting to sleep; `nil` while the app cannot do it.
    public struct Control {
        let action: WorkspaceModel.Action
        let run: () -> Void

        public init(action: WorkspaceModel.Action, run: @escaping () -> Void) {
            self.action = action
            self.run = run
        }
    }

    private let project: Project
    private let parent: String?
    private let control: Control?

    public init(project: Project, parent: String?, control: Control?) {
        self.project = project
        self.parent = parent
        self.control = control
    }

    public var body: some View {
        let onStage = project.state.headerIsStage
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                if project.parentID != nil, let parent {
                    Text(Strings.projectFactsBranchOf(project: parent))
                        .font(.subheadline)
                        .foregroundStyle(onStage ? Theme.stageMuted : Theme.textSecondary)
                }
                Text(verbatim: project.parentID == nil ? project.name : project.branchName ?? project.name)
                    .font(Theme.display(36, relativeTo: .largeTitle))
                    .foregroundStyle(onStage ? Theme.onStage : Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("project.name")
            }
            StateChip(project.state).accessibilityIdentifier("project.state")
            if let about = project.state.about {
                Text(about)
                    .foregroundStyle(onStage ? Theme.stageMuted : Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let control { button(control) }
        }
        .padding(.bottom, 24)
    }

    @ViewBuilder private func button(_ control: Control) -> some View {
        let running = control.action == .running
        if project.state == .asleep {
            Button(action: control.run) {
                label(running ? Strings.projectWaking : Strings.projectWake, "sun.max.fill", running, Theme.onBrand)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.brand)
            .controlSize(.large)
            .disabled(running)
            .accessibilityIdentifier("project.wake")
        } else if project.state == .active {
            Button(action: control.run) {
                label(running ? Strings.projectPuttingToSleep : Strings.projectSleep, "moon.fill", running, Theme.onStage)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                    .background(Theme.stageChip, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(running)
            .accessibilityIdentifier("project.sleep")
        }
        if control.action == .failed {
            StatusLabel(Strings.projectActionFailed, tone: .danger)
                .font(.subheadline)
                .foregroundStyle(Theme.textPrimary)
                .padding(10)
                .background(Theme.dangerContainer, in: RoundedRectangle(cornerRadius: Theme.Radius.sm))
                .accessibilityIdentifier("project.actionFailed")
        }
    }

    private func label(_ text: LocalizedStringResource, _ symbol: String, _ running: Bool, _ color: Color) -> some View {
        HStack(spacing: 8) {
            if running { ProgressView().tint(color).controlSize(.small) } else { Image(systemName: symbol).accessibilityHidden(true) }
            Text(text).fontWeight(.semibold)
        }
        .foregroundStyle(color)
    }
}

/// The steps of a setup, as one line of three parts and a list. The running step is the gold one.
public struct SetupCard: View {
    private let setup: ProjectDetail.Setup

    public init(setup: ProjectDetail.Setup) { self.setup = setup }

    public var body: some View {
        Card {
            TextRow {
                SectionTitle(Strings.projectSetupTitle).frame(maxWidth: .infinity, alignment: .leading)
                Text(setup.progress).font(.subheadline).foregroundStyle(Theme.textSecondary)
            }
            if let error = setup.error {
                Text(verbatim: error)
                    .font(.subheadline)
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Theme.dangerContainer, in: RoundedRectangle(cornerRadius: Theme.Radius.sm, style: .continuous))
                    .accessibilityIdentifier("project.setup.error")
            }
            HStack(spacing: 4) {
                ForEach(setup.steps) { step in
                    RoundedRectangle(cornerRadius: 4, style: .continuous).fill(step.state.color)
                }
            }
            .frame(height: 10)
            .accessibilityHidden(true)
            ForEach(setup.steps) { step in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Image(systemName: step.state.symbol)
                        .foregroundStyle(step.state.iconColor)
                        .accessibilityHidden(true)
                    TextRow(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: step.title).fontWeight(.semibold).foregroundStyle(Theme.textPrimary)
                            if let about = step.about {
                                Text(about).font(.footnote).foregroundStyle(Theme.textSecondary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Text(step.state.title).font(.footnote.weight(.medium)).foregroundStyle(Theme.textSecondary)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("project.setup.\(step.id)")
            }
        }
    }
}

private extension ProjectDetail.Setup.Step.State {
    var symbol: String {
        switch self {
        case .done: "checkmark.circle.fill"
        case .running: "clock.fill"
        case .pending: "circle.dotted"
        case .failed: "xmark.octagon.fill"
        }
    }

    var color: Color {
        switch self {
        case .done: Theme.brand
        case .running: Theme.gold
        case .pending: Theme.surfaceHighest
        case .failed: Theme.danger
        }
    }

    var iconColor: Color {
        switch self {
        case .done: Theme.success
        case .running: Theme.brand
        case .pending: Theme.outline
        case .failed: Theme.danger
        }
    }
}

/// What a developer looks up on the move.
public struct FactsCard: View {
    private let detail: ProjectDetail
    private let copy: (String) -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    public init(detail: ProjectDetail, copy: @escaping (String) -> Void) {
        self.detail = detail
        self.copy = copy
    }

    public var body: some View {
        let project = detail.project
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(Strings.projectFactsTitle).padding(.horizontal, 4)
            let tiles = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
            tiles {
                if let database = project.databaseType {
                    tile(Strings.projectFactsDatabase, String(localized: database.title), "cylinder.split.1x2.fill")
                }
                if let region = detail.region {
                    tile(Strings.projectFactsRegion, WorkspaceText.region(region), "globe.europe.africa.fill")
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 0) {
                CopyRow(label: Strings.projectFactsSlug, value: project.slug, id: "project.copySlug", copy: copy)
                Divider().overlay(Theme.border).padding(.leading, 16)
                CopyRow(label: Strings.projectFactsId, value: project.id, id: "project.copyId", copy: copy)
            }
            .cardSurface()
            Card {
                date(Strings.projectFactsCreated, project.createdAt)
                date(Strings.projectFactsImported, detail.lastImportAt)
                date(Strings.projectFactsUpdated, project.updatedAt)
            }
        }
    }

    private func tile(_ label: LocalizedStringResource, _ value: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: symbol).font(.title3).foregroundStyle(Theme.brandText).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.footnote).foregroundStyle(Theme.textSecondary)
                Text(verbatim: value).font(Theme.display(19, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
            }
        }
        .padding(16)
        .frame(maxHeight: .infinity, alignment: .topLeading)
        .cardSurface()
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func date(_ label: LocalizedStringResource, _ date: Date?) -> some View {
        if let date {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text(label).foregroundStyle(Theme.textSecondary)
                    Spacer(minLength: 12)
                    Text(verbatim: WorkspaceText.day(date)).foregroundStyle(Theme.textPrimary)
                }
                VStack(alignment: .leading) {
                    Text(label).foregroundStyle(Theme.textSecondary)
                    Text(verbatim: WorkspaceText.day(date)).foregroundStyle(Theme.textPrimary)
                }
            }
            .font(.subheadline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }
}

private struct CopyRow: View {
    let label: LocalizedStringResource
    let value: String
    let id: String
    let copy: (String) -> Void
    @State private var copied = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Button {
            copy(value)
            copied = true
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(label).font(.footnote).foregroundStyle(Theme.textSecondary)
                    Text(verbatim: value)
                        .font(Theme.mono(13, relativeTo: .subheadline))
                        .foregroundStyle(Theme.textPrimary)
                        .lineLimit(dynamicTypeSize > .xxLarge ? nil : 1)
                        .minimumScaleFactor(0.7)
                        .multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Label {
                    Text(copied ? Strings.commonCopied : Strings.commonCopy)
                } icon: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                }
                .labelStyle(.iconOnly)
                .foregroundStyle(Theme.brandText)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .buttonStyle(RowButtonStyle())
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
        .task(id: copied) {
            guard copied, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
            copied = false
        }
    }
}

/// The preview branches of a project.
public struct BranchesCard: View {
    private let branches: [Project]
    private let open: (String) -> Void

    public init(branches: [Project], open: @escaping (String) -> Void) {
        self.branches = branches
        self.open = open
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(Strings.projectFactsBranches).padding(.horizontal, 4)
            VStack(spacing: 0) {
                ForEach(branches) { branch in
                    Button { open(branch.id) } label: {
                        HStack(spacing: 12) {
                            StateTile(state: branch.state)
                            TextRow(alignment: .center, spacing: 12) {
                                Text(verbatim: branch.branchName ?? branch.name)
                                    .font(Theme.mono(15, relativeTo: .body))
                                    .foregroundStyle(Theme.textPrimary)
                                    .multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                Text(verbatim: branch.state.title)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(branch.state.color)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .accessibilityElement(children: .combine)
                    }
                    .buttonStyle(RowButtonStyle())
                }
            }
            .cardSurface()
        }
    }
}
