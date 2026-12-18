// the banners' extra fields, an explain screen laid over the
// page (closing back to it), and the core config's PATH helper.

import XCTest
@testable import CouchShip

final class SystemTests: XCTestCase {
    func testMinVersionBannerAndOrder() {
        let s = UIState.decode(Data(#"{"banners":[{"kind":"min_version","min":"1.2.0"},{"kind":"plugin_broken","count":2},{"kind":"no_claude"}]}"#.utf8))
        XCTAssertEqual(s.banners.first?.min, "1.2.0")
        XCTAssertEqual(Banner.top(s.banners, coreDown: false)?.kind, "min_version")
        XCTAssertEqual(s.banners[1].count, 2)
    }

    @MainActor
    func testExplainLaysOverThePage() {
        let r = MainRoute()
        r.go("tasks")
        r.go("explain:no_claude")
        XCTAssertEqual(r.page, "tasks", "the page under it stays")
        XCTAssertEqual(r.overlay, "no_claude")
    }

    @MainActor
    func testUpdatePhases() {
        let u = UpdateState()
        XCTAssertEqual(u.phase, .none)
        u.phase = .available("1.0.1")
        u.dismiss()
        XCTAssertEqual(u.phase, .none)
    }

    func testLoginPathHasTheShellsPath() {
        let p = CoreLauncher.loginPath()
        XCTAssertNotNil(p)
        XCTAssertTrue(p?.contains("/usr/bin") ?? false)
    }
}
