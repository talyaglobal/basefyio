import XCTest

@MainActor
class UITestCase: XCTestCase {
    let app = XCUIApplication()

    /// `session` names a script of `SessionScript.swift`; nil starts the app as a user has it. `status` scripts the
    /// answers of the status endpoint, for example "ok,fail".
    func launch(session: String? = "signedIn", status: String? = nil, _ more: String...) {
        continueAfterFailure = true
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + more
        if let session { app.launchArguments += ["-sessionScript", session] }
        if let status { app.launchArguments += ["-statusScript", status] }
        app.launch()
    }

    /// The workflow runs the tests that call this again on a simulator set to dark, with SCREENSHOTS=dark.
    func keepScreen(_ name: String) {
        keepScreenshot("\(name)-\(ProcessInfo.processInfo.environment["SCREENSHOTS"] ?? "light")")
    }

    func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    func assertAppears(_ element: XCUIElement, _ name: String, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), "\(name) is missing\n\(app.debugDescription)", line: line)
    }

    func keepScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
