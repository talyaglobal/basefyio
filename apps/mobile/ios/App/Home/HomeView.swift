import BasefyioKit
import BasefyioUI
import SwiftUI

struct HomeView: View {
    let model: PlatformStatusModel

    var body: some View {
        NavigationStack {
            ScrollView {
                PlatformStatusCard(content: model.content, isLoading: model.isLoading) {
                    Task { await model.refresh() }
                }
                .frame(maxWidth: 640)
                .padding()
                .frame(maxWidth: .infinity)
            }
            .background(Theme.background)
            .refreshable { await model.refresh() }
            .navigationTitle(Text(Strings.commonTabsHome))
        }
        .task { await model.loadIfNeeded() }
    }
}
