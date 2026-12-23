import BasefyioKit
import BasefyioUI
import SwiftUI

/// Blocks the app when the server no longer serves this version.
struct UpdateRequiredView: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        ContentUnavailableView {
            Label { Text(Strings.updateTitle) } icon: { Image(systemName: "arrow.down.app") }
                .accessibilityIdentifier("update.title")
        } description: {
            Text(Strings.updateMessage).foregroundStyle(Theme.textSecondary)
        } actions: {
            if let store = AppConfig.storeURL {
                PrimaryButton(title: Strings.updateOpen) { openURL(store) }
                    .accessibilityIdentifier("update.open")
            }
        }
        .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
    }
}
