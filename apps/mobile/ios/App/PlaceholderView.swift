import BasefyioKit
import BasefyioUI
import SwiftUI

/// A tab that is not built yet and only says so.
struct PlaceholderView: View {
    let title: LocalizedStringResource
    let message: LocalizedStringResource
    let systemImage: String

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label { Text(message).font(.body) } icon: { Image(systemName: systemImage) }
            }
            .foregroundStyle(Theme.textPrimary, Theme.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .navigationTitle(Text(title))
        }
    }
}
