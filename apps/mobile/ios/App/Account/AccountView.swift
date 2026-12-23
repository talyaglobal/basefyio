import BasefyioKit
import BasefyioUI
import SwiftUI

struct AccountView: View {
    let model: SessionModel
    let client: ClientInfo

    @State private var asksToSignOut = false

    var body: some View {
        NavigationStack {
            List {
                Group {
                    switch model.account {
                    case .loading:
                        ProgressView { Text(Strings.accountLoading) }
                            .foregroundStyle(Theme.textSecondary)
                            .frame(maxWidth: .infinity)
                    case .failed:
                        FailureRow(message: Strings.accountLoadFailed, id: "account.loadFailed", retryID: "account.retry") {
                            Task { await model.loadAccount() }
                        }
                    case .loaded(let account):
                        user(account)
                        teams(account)
                    }
                    signOut
                }
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle(Text(Strings.commonTabsAccount))
        }
        .alert(Text(Strings.accountSignOutConfirm), isPresented: $asksToSignOut) {
            Button(role: .destructive) {
                Task { await model.signOutOfThisDevice() }
            } label: {
                Text(Strings.accountSignOut)
            }
            Button(role: .cancel) {} label: { Text(Strings.commonCancel) }
        }
    }

    private func user(_ account: Account) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                if let name = account.name {
                    Text(verbatim: name)
                        .font(.headline)
                        .foregroundStyle(Theme.textPrimary)
                        .accessibilityIdentifier("account.name")
                }
                Text(verbatim: account.email)
                    .foregroundStyle(account.name == nil ? Theme.textPrimary : Theme.textSecondary)
                    .accessibilityIdentifier("account.email")
            }
        }
    }

    private func teams(_ account: Account) -> some View {
        Section {
            if account.teams.isEmpty {
                Text(Strings.accountNoTeams).foregroundStyle(Theme.textSecondary)
            }
            ForEach(account.teams) { team in
                TeamRow(team: team, isSelected: team.id == model.teamID) { model.selectTeam(team.id) }
            }
        } header: {
            Text(Strings.accountTeams)
        }
    }

    private var signOut: some View {
        Section {
            switch model.signOut {
            case .idle:
                Button(role: .destructive) { asksToSignOut = true } label: {
                    Text(Strings.accountSignOut).foregroundStyle(Theme.danger)
                }
                .accessibilityIdentifier("account.signOut")
            case .running:
                Text(Strings.accountSigningOut).foregroundStyle(Theme.textSecondary)
            case .failed:
                FailureRow(message: Strings.accountSignOutFailed, id: "account.signOutFailed", retryID: "account.signOutRetry") {
                    Task { await model.signOutOfThisDevice() }
                }
            }
        } footer: {
            Text(Strings.accountVersion(version: client.version, build: client.build))
                .foregroundStyle(Theme.textSecondary)
                .accessibilityIdentifier("account.version")
        }
    }
}

private struct TeamRow: View {
    let team: Account.Team
    let isSelected: Bool
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: team.name).foregroundStyle(Theme.textPrimary)
                    Text(team.role.title)
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if isSelected {
                    Image(systemName: "checkmark")
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.brand)
                        .accessibilityHidden(true)
                }
            }
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("account.team.\(team.id)")
    }
}

private struct FailureRow: View {
    let message: LocalizedStringResource
    let id: String
    let retryID: String
    let retry: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            StatusLabel(message, tone: .danger)
                .foregroundStyle(Theme.textPrimary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(id)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: retry) { Text(Strings.commonRetry) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(retryID)
        }
    }
}

private extension Account.Team.Role {
    var title: LocalizedStringResource {
        switch self {
        case .owner: Strings.accountRoleOwner
        case .admin: Strings.accountRoleAdmin
        case .member: Strings.accountRoleMember
        }
    }
}
