import BasefyioKit
import SwiftUI

struct InboxView: View {
    var body: some View {
        SignedOutView(title: Strings.commonTabsInbox, message: Strings.inboxSignedOut, systemImage: "tray") {}
    }
}
