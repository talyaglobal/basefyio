import BasefyioUI
import SwiftUI

struct InboxView: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("Sign in to see your notifications", systemImage: "tray")
            } description: {
                Text("Sign-in is not available in this version yet.")
            }
            .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .navigationTitle("Inbox")
        }
    }
}
