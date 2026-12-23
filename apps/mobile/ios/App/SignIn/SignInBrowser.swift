import AuthenticationServices
import BasefyioKit
import SwiftUI

extension WebAuthenticationSession {
    /// Shows the page in the system browser sheet and returns the address it ended at, or `nil` when the user closed
    /// the sheet. The sheet shares its cookies with Safari, so a user who is signed in there only has to allow this
    /// device.
    @MainActor
    func signInPage(_ page: URL, callback: SignInCallback) async throws -> URL? {
        do {
            return try await authenticate(using: page, callback: callback.forBrowser, additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return nil
        }
    }
}
