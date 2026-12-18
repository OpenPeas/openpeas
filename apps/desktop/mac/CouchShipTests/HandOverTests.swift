// Handing over to the Claude desktop app automatically: the core says which to hand over, the UI only picks the moment.

import XCTest
@testable import CouchShip

@MainActor
final class HandOverTests: XCTestCase {
    private let a = HandOver.Item(window: "w1", cwd: "/a"), b = HandOver.Item(window: "w2", cwd: "/b")

    func testReadsTheCoresList() {
        let s = JSON.parse(#"{"home":"desktop","hand_over":[{"window":"w1","cwd":"/a"},{"window":"w2"}]}"#)
        XCTAssertEqual(HandOver.items(s), [a])
        XCTAssertEqual(Prefs(s).home, "desktop")
        XCTAssertEqual(HandOver.items(JSON.parse("{}")), [])
        XCTAssertFalse(Prefs(s).homePicked)
        XCTAssertTrue(Prefs(JSON.parse(#"{"home":"terminal","home_picked":true}"#)).homePicked)
        XCTAssertEqual(Prefs(JSON.parse("{}")).home, "terminal")
    }

    // Handed over right away whether in use or not: also when the Claude window is in front, as long as it is open.
    func testWhileTheClaudeAppRunsEvenInUse() {
        XCTAssertNil(HandOver.pick([a], running: false, reading: nil))
        XCTAssertEqual(HandOver.pick([a, b], running: true, reading: nil), a)
    }

    func testNotTheTerminalBeingLookedAt() {
        XCTAssertEqual(HandOver.pick([a, b], running: true, reading: "w1"), b)
        XCTAssertNil(HandOver.pick([a], running: true, reading: "w1"))
    }
}
