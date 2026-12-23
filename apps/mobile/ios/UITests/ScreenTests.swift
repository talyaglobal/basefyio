import XCTest

/// The signed-in screens with the data of the demo mode. The workflow runs this class in light and in dark and keeps
/// the screenshots.
final class ScreenTests: UITestCase {
    private func launch(demo: String, _ more: String...) {
        continueAfterFailure = true
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-selectedTeamID", "none", "-demo", demo] + more
        app.launch()
    }

    private func openProject(_ slug: String) {
        assertAppears(element("home.project.\(slug)"), slug)
        // It may be behind the tab bar.
        for _ in 0..<4 where !element("home.project.\(slug)").isHittable { app.swipeUp(velocity: .slow) }
        element("home.project.\(slug)").tap()
        assertAppears(element("project.copySlug"), "the details of \(slug)")
    }

    private func goBack() {
        app.navigationBars.buttons.firstMatch.tap()
    }

    func testHome() {
        launch(demo: "data")
        assertAppears(element("home.projects.count"), "the number of projects")
        XCTAssertEqual(element("home.projects.count").label, "7 projects")
        XCTAssertEqual(element("home.unread").label, "1 critical alert, 2 warnings")
        keepScreen("ios-home-data")

        app.swipeUp()
        assertAppears(element("home.usage.storage"), "the usage")
        XCTAssertEqual(
            element("home.usage.storage").label, "File storage: 26.4 GB of 30 GB, 88%. Close to the limit."
        )
        XCTAssertFalse(element("home.usage.members").exists)
        keepScreen("ios-home-usage")
        element("home.usage.toggle").tap()
        XCTAssertEqual(element("home.usage.members").label, "Team members: 5, no limit.")
        element("home.usage.toggle").tap()

        for _ in 0..<3 { app.swipeUp() }
        XCTAssertEqual(element("home.status.days").label, "Availability by day, last 30 days. Lowest day: 98.33%.")
        keepScreen("ios-home-platform")
        element("home.status.details").tap()
        assertAppears(element("home.status.component.api"), "the parts")
        keepScreen("ios-home-parts")
    }

    func testAnotherTeam() {
        launch(demo: "data")
        assertAppears(element("home.team"), "the team")
        element("home.team").tap()
        assertAppears(app.buttons["Harbor Lane"], "the other team")
        app.buttons["Harbor Lane"].tap()
        assertAppears(element("home.empty"), "the team without projects")
        XCTAssertEqual(element("home.team").label, "Harbor Lane")
    }

    func testHomeWithoutProjects() {
        launch(demo: "empty")
        assertAppears(element("home.empty"), "No projects yet")
        XCTAssertFalse(element("home.projects.count").exists)
        keepScreen("ios-home-empty")

        element("tab.inbox").tap()
        assertAppears(element("inbox.empty"), "the empty inbox")
        keepScreen("ios-inbox-empty")
    }

    func testHomeThatCannotBeLoaded() {
        launch(demo: "failed")
        assertAppears(element("home.loadFailed"), "the failure")
        XCTAssertTrue(element("home.retry").exists)
        XCTAssertTrue(element("home.status.overall").waitForExistence(timeout: 10))
        keepScreen("ios-home-failed")
        element("tab.inbox").tap()
        assertAppears(element("inbox.loadFailed"), "the failure of the inbox")
    }

    func testDataThatIsOldSaysSo() {
        launch(demo: "stale")
        assertAppears(element("home.projects.count"), "the number of projects")
        let start = element("home.projects.count").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 500)))
        assertAppears(element("stale.notice"), "the notice")
        XCTAssertEqual(element("stale.notice").label, "Could not refresh, Updated 3 min ago")
        XCTAssertTrue(element("home.projects.count").exists)
        keepScreen("ios-home-stale")
    }

    func testProjects() {
        launch(demo: "data")
        for (slug, state, name) in [
            ("invoice-archive", "Setup failed", "failed"), ("loyalty-app", "Setting up", "setup"),
            ("storefront", "Active", "active"), ("analytics-lab", "Asleep", "asleep"),
        ] {
            openProject(slug)
            XCTAssertEqual(element("project.state").label, state)
            XCTAssertEqual(element("project.sleep").exists, name == "active")
            XCTAssertEqual(element("project.wake").exists, name == "asleep")
            keepScreen("ios-project-\(name)")
            goBack()
        }
    }

    func testWakingAndPuttingToSleep() {
        launch(demo: "data")
        openProject("analytics-lab")
        element("project.wake").tap()
        assertAppears(element("project.sleep"), "Put to sleep, once it is awake")
        XCTAssertEqual(element("project.state").label, "Active")
        element("project.sleep").tap()
        assertAppears(app.alerts.staticTexts["Put Analytics lab to sleep?"], "the question")
        app.alerts.buttons["Put to sleep"].tap()
        assertAppears(element("project.wake"), "Wake up, once it is asleep")
    }

    func testInbox() {
        launch(demo: "data")
        assertAppears(element("home.unread"), "the unread alerts")
        element("home.unread").tap()
        let critical = element("inbox.notice.notice-1")
        assertAppears(critical, "the critical notice")
        XCTAssertTrue(critical.label.hasPrefix("Unread. Critical. Setup failed. "), critical.label)
        keepScreen("ios-inbox-mixed")

        critical.swipeLeft(velocity: .slow)
        assertAppears(app.buttons["Mark as read"], "Mark as read")
        keepScreen("ios-inbox-swipe")
        app.buttons["Mark as read"].tap()
        let read = NSPredicate(format: "label BEGINSWITH 'Critical. Setup failed. '")
        wait(for: [expectation(for: read, evaluatedWith: critical)], timeout: 10)

        element("inbox.filter.backups").tap()
        XCTAssertTrue(element("inbox.filter.backups").isSelected)
        assertAppears(element("inbox.notice.notice-4"), "a backup")
        XCTAssertTrue(critical.waitForNonExistence(timeout: 5))

        element("tab.home").tap()
        assertAppears(element("home.unread"), "Home again")
        XCTAssertEqual(element("home.unread").label, "2 warnings")
    }

    func testAccount() {
        launch(demo: "data")
        element("tab.account").tap()
        assertAppears(element("account.name"), "the name")
        keepScreen("ios-account-default")
    }

    /// The largest text size: everything has to stay reachable and unclipped. The screenshots are the evidence.
    func testLargestText() {
        launch(demo: "data", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL")
        assertAppears(element("home.projects.count"), "the number of projects")
        // Something wider than the screen would push the content over both edges.
        XCTAssertGreaterThanOrEqual(element("home.projects.count").frame.minX, 16)
        keepScreen("ios-home-largest")
        app.swipeUp()
        keepScreen("ios-home-largest2")
        openProject("invoice-archive")
        XCTAssertGreaterThanOrEqual(element("project.name").frame.minX, 16)
        keepScreen("ios-project-largest")
        app.swipeUp()
        keepScreen("ios-project-largest2")
        goBack()
        // SwiftUI drops the identifiers of the tabs once a page was pushed and popped; the labels stay.
        app.tabBars.buttons["Inbox"].tap()
        assertAppears(element("inbox.filter.all"), "the filter")
        keepScreen("ios-inbox-largest")
        app.tabBars.buttons["Account"].tap()
        keepScreen("ios-account-largest")
    }
}
