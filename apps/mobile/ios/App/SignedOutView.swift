import BasefyioKit
import BasefyioUI
import SwiftUI

/// A tab that needs an account. Sign-in is not built yet, so it only says so.
struct SignedOutView<Footer: View>: View {
    let title: LocalizedStringResource
    let message: LocalizedStringResource
    let systemImage: String
    @ViewBuilder let footer: Footer

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label { Text(message) } icon: { Image(systemName: systemImage) }
            } description: {
                Text(Strings.commonSignInUnavailable)
            } actions: {
                footer
            }
            .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .navigationTitle(Text(title))
        }
    }
}
