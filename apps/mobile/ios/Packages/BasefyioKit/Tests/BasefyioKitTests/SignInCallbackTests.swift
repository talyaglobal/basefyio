import Foundation
import Testing
@testable import BasefyioKit

/// SPEC.md, section 8. In a release build (`swift test -c release`) the debug column does not exist.
struct SignInCallbackTests {
    private struct Case: Decodable {
        let url: String
        let release: String
        let debug: String
    }

    private func read(_ url: String, with callback: SignInCallback) throws -> String {
        switch callback.parse(try #require(URL(string: url))) {
        case .code(let code): "code:\(code)"
        case .denied: "denied"
        case .failed(let reason): "failed.\(reason)"
        case nil: "ignored"
        }
    }

    @Test func readsTheSharedCases() throws {
        let cases = try Fixture.decode("callback", as: [Case].self)
        #expect(!cases.isEmpty)
        var callback = SignInCallback(dashboardURL: AppConfig.production.dashboardURL)
        #if DEBUG
        for item in cases { #expect(try read(item.url, with: callback) == item.debug, "\(item.url)") }
        callback.acceptsCustomScheme = false
        #else
        callback = SignInCallback(dashboardURL: AppConfig.current.dashboardURL)
        #endif
        for item in cases { #expect(try read(item.url, with: callback) == item.release, "\(item.url)") }
    }

    #if !DEBUG
    @Test func aReleaseBuildWaitsForTheClaimedLinkOnProduction() throws {
        #expect(AppConfig.current.apiURL.absoluteString == "https://api.basefyio.com/api")
        let callback = SignInCallback(dashboardURL: AppConfig.current.dashboardURL).forBrowser
        #expect(callback.matchesURL(try #require(URL(string: "https://app.basefyio.com/mobile-callback?code=1"))))
        #expect(!callback.matchesURL(try #require(URL(string: "basefyio://auth/callback?code=1"))))
    }
    #endif
}
