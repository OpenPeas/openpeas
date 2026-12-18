// Does XCUITest on the Mac move the person's mouse and bring the app to
// the front, and what does it need? A probe, not a check of the app: it writes what it saw to
// the test log (a line starting PROBE:) for the record. The runner is sandboxed: it cannot write /tmp. Run it only when nobody is using the computer.

import AppKit
import XCTest

final class MouseProbeUITests: XCTestCase {
    func testWhatAClickDoesToTheMouseAndTheFrontApp() throws {
        let before = NSEvent.mouseLocation
        let frontBefore = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        let app = XCUIApplication()
        app.launchArguments = ["-CouchShipOpenMain"]
        // No core: the shell shows its "can't reach" line, which is all this probe needs.
        app.launchEnvironment = ["COUCHSHIP_DATA_DIR": NSTemporaryDirectory() + "couchship-uitest-none"]
        app.launch()
        let window = app.windows.firstMatch
        let shown = window.waitForExistence(timeout: 10)
        let frontAfterLaunch = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        let afterLaunch = NSEvent.mouseLocation
        var clicked = false
        if shown {
            window.click()
            clicked = true
        }
        let afterClick = NSEvent.mouseLocation
        let frontAfterClick = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        let report: [String: Any] = [
            "windowShown": shown, "clicked": clicked,
            "mouseBefore": [before.x, before.y], "mouseAfterLaunch": [afterLaunch.x, afterLaunch.y],
            "mouseAfterClick": [afterClick.x, afterClick.y],
            "mouseMovedByLaunch": before != afterLaunch, "mouseMovedByClick": afterLaunch != afterClick,
            "windowTitle": shown ? window.title : "", "windowFrame": shown ? "\(window.frame)" : "",
            "frontBefore": frontBefore, "frontAfterLaunch": frontAfterLaunch, "frontAfterClick": frontAfterClick,
        ]
        let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
        print("PROBE:" + String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\n", with: " "))
        app.terminate()
        XCTAssertTrue(shown, "the main window opened")
    }
}
