// The privacy policy says the Mac checks couchship.com for a new version at launch and about once
// a day. The bundle has to say so too: automatic checks on, every 24 hours. The person's answer to
// “Update automatically from now on?” only decides whether a new version is downloaded by itself.

import XCTest
@testable import CouchShip

final class UpdateCheckTests: XCTestCase {
    func testChecksAtLaunchAndDaily() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)
        XCTAssertEqual(info["SUEnableAutomaticChecks"] as? Bool, true)
        XCTAssertEqual((info["SUScheduledCheckInterval"] as? NSNumber)?.intValue, 86400)
        XCTAssertEqual(info["SUFeedURL"] as? String, "https://openpeas.com/downloads/appcast.xml")
    }

    func testTheAnswerOnlyDecidesDownloading() {
        XCTAssertEqual(AppUpdater.settings(autoUpdate: false), .init(checks: true, downloads: false))
        XCTAssertEqual(AppUpdater.settings(autoUpdate: true), .init(checks: true, downloads: true))
    }
}
