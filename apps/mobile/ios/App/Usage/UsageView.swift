import BasefyioKit
import SwiftUI

struct UsageView: View {
    var body: some View {
        SignedOutView(title: Strings.commonTabsUsage, message: Strings.usageSignedOut, systemImage: "chart.bar") {}
    }
}
