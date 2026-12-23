import XCTest

@MainActor
final class LaunchTests: XCTestCase {
    func testLaunchShowsTheFourTabs() {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launch()

        for id in ["tab.home", "tab.inbox", "tab.usage", "tab.account"] {
            let tab = app.descendants(matching: .any)[id].firstMatch
            XCTAssertTrue(tab.waitForExistence(timeout: 30), "\(id) is missing\n\(app.debugDescription)")
        }
        XCTAssertTrue(app.descendants(matching: .any)["home.status.card"].firstMatch.exists)
    }
}
