import BasefyioKit
import BasefyioUI
import SwiftUI

struct HomeView: View {
    let model: PlatformStatusModel

    var body: some View {
        NavigationStack {
            ScrollView {
                PlatformStatusCard(phase: model.phase) {
                    Task { await model.retry() }
                }
                .frame(maxWidth: 640)
                .padding()
                .frame(maxWidth: .infinity)
            }
            .background(Theme.background)
            .refreshable { await model.refresh() }
            .navigationTitle("Home")
        }
        .task { await model.loadIfNeeded() }
    }
}
