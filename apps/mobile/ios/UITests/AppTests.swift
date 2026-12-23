import XCTest

final class AppTests: UITestCase {
    /// The app as a user gets it, with the real Keychain and nothing scripted.
    func testLaunchWithoutASessionShowsTheSignInScreen() {
        launch(session: nil)
        assertAppears(element("signIn.signIn"), "Sign in")
        XCTAssertTrue(element("signIn.createAccount").exists)
        XCTAssertFalse(element("tab.home").exists)
    }

    func testSignedInShowsTheFourTabs() {
        launch()
        for id in ["tab.home", "tab.inbox", "tab.usage", "tab.account"] { assertAppears(element(id), id) }
        XCTAssertTrue(element("home.status.card").exists)
        for (tab, text) in [
            ("tab.inbox", "Notifications are not available in this version yet."),
            ("tab.usage", "Plan and usage are not available in this version yet."),
        ] {
            element(tab).tap()
            assertAppears(app.staticTexts[text], text)
        }
    }

    /// The projects cannot be loaded in these scripts. The rest of Home does not depend on them.
    func testHomeKeepsThePlatformStatusWhenTheProjectsFail() {
        launch(status: "ok")
        assertAppears(element("home.loadFailed"), "the failure")
        XCTAssertTrue(element("home.retry").exists)
        XCTAssertTrue(element("home.status.overall").exists)
    }

    private func openAccount() {
        assertAppears(element("tab.account"), "the Account tab")
        element("tab.account").tap()
    }

    private func signOut() {
        element("account.signOut").tap()
        assertAppears(app.alerts.staticTexts["Sign out of this device?"], "the question")
        app.alerts.buttons["Sign out"].tap()
    }

    func testSignInShowsTheAccountAndSignOutLeavesIt() {
        // The app remembers the chosen team, also from an earlier run of this test. An unknown team means no choice.
        launch(session: "signIn", "-selectedTeamID", "none")
        assertAppears(element("signIn.signIn"), "Sign in")
        keepScreen("ios-signin-default")
        element("signIn.signIn").tap()
        assertAppears(element("signIn.progress"), "the progress")

        openAccount()
        assertAppears(element("account.name"), "the name")
        XCTAssertEqual(element("account.name").label, "Ada Example")
        XCTAssertEqual(element("account.email").label, "ada@example.com")
        XCTAssertEqual(element("account.version").label, "Version 0.1.0 (1)")
        XCTAssertTrue(element("account.team.team-1").isSelected)
        element("account.team.team-2").tap()
        XCTAssertTrue(element("account.team.team-2").isSelected)
        XCTAssertFalse(element("account.team.team-1").isSelected)

        element("account.signOut").tap()
        assertAppears(app.alerts.buttons["Cancel"], "Cancel")
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(element("account.name").exists)

        signOut()
        assertAppears(element("signIn.signIn"), "Sign in, after signing out")
        XCTAssertFalse(element("tab.account").exists)
    }

    func testDenySaysSo() {
        launch(session: "denied")
        assertAppears(element("signIn.createAccount"), "Create account")
        element("signIn.createAccount").tap()
        assertAppears(element("signIn.denied"), "the notice")
        XCTAssertEqual(element("signIn.denied").label, "Sign-in was cancelled. This device has no access to your account.")
        XCTAssertTrue(element("signIn.signIn").exists)
    }

    func testFailedSignInOffersRetry() {
        launch(session: "offline")
        assertAppears(element("signIn.signIn"), "Sign in")
        element("signIn.signIn").tap()
        assertAppears(element("signIn.failed"), "the failure")
        XCTAssertEqual(
            element("signIn.failed").label, "Could not reach basefyio. Check your connection and try again."
        )
        keepScreen("ios-signin-failed")
        element("signIn.retry").tap()
        assertAppears(element("tab.home"), "Home after Retry")
    }

    func testFailedSignOutKeepsTheUserSignedIn() {
        launch(session: "signOutFails")
        openAccount()
        assertAppears(element("account.name"), "the name")
        signOut()
        assertAppears(element("account.signOutFailed"), "the failure")
        XCTAssertEqual(element("account.signOutFailed").label, "Could not sign out")
        XCTAssertTrue(element("account.name").exists)
        element("account.signOutRetry").tap()
        assertAppears(element("signIn.signIn"), "Sign in, after Retry")
    }

    func testAnOldVersionIsBlocked() {
        launch(session: "tooOld")
        assertAppears(app.staticTexts["Update required"], "Update required")
        XCTAssertFalse(element("tab.home").exists)
        keepScreen("ios-update-required")
    }

    /// The real Keychain keeps the session from one launch to the next.
    func testTheSessionOutlivesARestart() {
        launch(session: "keychain", "-emptyKeychain")
        assertAppears(element("signIn.signIn"), "Sign in")
        element("signIn.signIn").tap()
        assertAppears(element("tab.home"), "Home")
        app.terminate()

        launch(session: "keychain")
        openAccount()
        assertAppears(element("account.name"), "the name after a restart")
        signOut()
        assertAppears(element("signIn.signIn"), "Sign in, after signing out")
        app.terminate()

        launch(session: "keychain")
        assertAppears(element("signIn.signIn"), "Sign in, after another restart")
    }

    func testEveryStateHasItsText() {
        launch(status: "ok")
        assertAppears(element("home.status.overall"), "the overall line")
        XCTAssertEqual(element("home.status.overall").label, "Some systems degraded")
        XCTAssertTrue(element("home.status.updated").label.hasPrefix("Updated "))
        element("home.status.details").tap()
        assertAppears(element("home.status.component.api"), "the parts")
        for (id, text) in [
            ("api", "API: Operational. 30-day availability: 99.97%."),
            ("auth", "Auth: Degraded. 30-day availability: 99.99%."),
            ("storage", "Storage: Down. 30-day availability: no data."),
            ("realtime", "Realtime: Unknown. 30-day availability: no data."),
        ] {
            XCTAssertEqual(element("home.status.component.\(id)").label, text)
        }
        keepScreenshot("ios-states-light")
    }

    func testFailedFirstLoadOffersRetry() {
        launch(status: "fail,ok")
        assertAppears(app.staticTexts["Could not load status"], "the failure text")
        XCTAssertFalse(element("home.status.overall").exists)
        keepScreenshot("ios-load-failed")

        element("home.status.retry").tap()
        assertAppears(element("home.status.overall"), "the status after Retry")
        XCTAssertFalse(app.staticTexts["Could not load status"].exists)
    }

    func testFailedRefreshKeepsTheStatus() {
        launch(status: "ok,fail,ok")
        assertAppears(element("home.status.overall"), "the overall line")

        let start = element("home.status.updated").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 500)))

        assertAppears(element("home.status.refreshFailed"), "the notice")
        XCTAssertEqual(element("home.status.refreshFailed").label, "Could not refresh")
        XCTAssertEqual(element("home.status.overall").label, "Some systems degraded")
        keepScreenshot("ios-refresh-failed")

        element("home.status.retry").tap()
        XCTAssertTrue(element("home.status.refreshFailed").waitForNonExistence(timeout: 30))
        XCTAssertTrue(element("home.status.overall").exists)
    }
}
