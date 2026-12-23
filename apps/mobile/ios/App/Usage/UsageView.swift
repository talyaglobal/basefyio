import BasefyioUI
import SwiftUI

struct UsageView: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("Sign in to see your usage", systemImage: "chart.bar")
            } description: {
                Text("Sign-in is not available in this version yet.")
            }
            .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .navigationTitle("Usage")
        }
    }
}
