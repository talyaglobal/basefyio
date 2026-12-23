import XCTest

@MainActor
final class AppTests: XCTestCase {
    private let app = XCUIApplication()

    /// `status` scripts the answers of the status endpoint, for example "ok,fail"; nil uses the live one.
    private func launch(status: String?) {
        continueAfterFailure = true
        if let status { app.launchArguments = ["-statusScript", status] }
        app.launch()
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func assertAppears(_ element: XCUIElement, _ name: String, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), "\(name) is missing\n\(app.debugDescription)", line: line)
    }

    private func keepScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testLaunchShowsTheFourTabs() {
        launch(status: nil)
        for id in ["tab.home", "tab.inbox", "tab.usage", "tab.account"] { assertAppears(element(id), id) }
        XCTAssertTrue(element("home.status.card").exists)
    }

    func testEveryStateHasItsText() {
        launch(status: "ok")
        assertAppears(element("home.status.overall"), "the overall line")
        XCTAssertEqual(element("home.status.overall").label, "Some systems degraded")
        XCTAssertTrue(element("home.status.updated").label.hasPrefix("Updated "))
        for (id, text) in [
            ("api", "API: Operational. 30-day availability: 99.97%."),
            ("auth", "Auth: Degraded. 30-day availability: 99.99%."),
            ("storage", "Storage: Down. 30-day availability: no data."),
            ("realtime", "Realtime: Unknown. 30-day availability: no data."),
        ] {
            XCTAssertEqual(element("home.status.component.\(id)").label, text)
        }
        keepScreenshot("ios-states")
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

    func testSignedOutTabsSaySo() {
        launch(status: "ok")
        for (tab, text) in [
            ("tab.inbox", "Sign in to see your notifications"),
            ("tab.usage", "Sign in to see your plan and usage"),
            ("tab.account", "Sign in to see your account and team"),
        ] {
            assertAppears(element(tab), tab)
            element(tab).tap()
            assertAppears(app.staticTexts[text], text)
            XCTAssertTrue(app.staticTexts["Sign-in is not available in this version yet."].exists)
        }
        XCTAssertEqual(element("account.version").label, "Version 0.1.0 (1)")
        keepScreenshot("ios-account")
    }
}
