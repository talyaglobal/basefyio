import BasefyioKit
import BasefyioUI
import SwiftUI

struct AccountView: View {
    let client: ClientInfo

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ContentUnavailableView {
                        Label("Sign in to see your account", systemImage: "person.crop.circle")
                    } description: {
                        Text("Sign-in is not available in this version yet.")
                    }
                    .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
                    .listRowBackground(Color.clear)
                }
                Section("About") {
                    LabeledContent("Version", value: client.version)
                    LabeledContent("Build", value: client.build)
                }
                .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
                .listRowBackground(Theme.surface)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("Account")
        }
    }
}
