import BasefyioKit
import BasefyioUI
import SwiftUI

struct AccountView: View {
    let client: ClientInfo

    var body: some View {
        SignedOutView(
            title: Strings.commonTabsAccount, message: Strings.accountSignedOut, systemImage: "person.crop.circle"
        ) {
            Text(Strings.accountVersion(version: client.version, build: client.build))
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .accessibilityIdentifier("account.version")
        }
    }
}
