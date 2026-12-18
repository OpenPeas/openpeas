// The background is started again when it fails (explain.core2): only after a
// failure (not after Quit or Uninstall), with a growing wait so a core that keeps failing doesn't
// spin, and the wait starts over once it ran a while.

import XCTest
@testable import CouchShip

final class RestartTests: XCTestCase {
    func testOnlyAfterAFailure() {
        var r = CoreRestart()
        XCTAssertNil(r.after(status: 0, crashed: false, ranFor: 300), "a clean exit (Quit, Uninstall) stays stopped")
        XCTAssertNotNil(r.after(status: 1, crashed: false, ranFor: 300))
        XCTAssertNotNil(r.after(status: 9, crashed: true, ranFor: 300))
        r.stopping = true
        XCTAssertNil(r.after(status: 1, crashed: false, ranFor: 300), "the app is quitting")
    }

    func testBackoff() {
        var r = CoreRestart()
        let waits = (0..<8).compactMap { _ in r.after(status: 1, crashed: false, ranFor: 0.5) }
        XCTAssertEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60])
        // Ran a minute or more: it was working, start over.
        XCTAssertEqual(r.after(status: 1, crashed: false, ranFor: 90), 1)
    }
}
