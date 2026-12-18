// The shortcut model's refusals: ⌘Q and the rest of the system's own.

import Carbon.HIToolbox
import XCTest
@testable import CouchShip

final class LaunchR3ModelTests: XCTestCase {
    // combinations the system uses (⌘Space, ⌘Tab, ⌘Q…) are refused; a free one is not.
    func testL_MAC_257_SystemCombinationsIncludingCmdQAreRefused() throws {
        for t in ["cmd+q", "cmd+space", "cmd+tab", "cmd+shift+tab", "cmd+w", "cmd+h", "cmd+m", "ctrl+space",
                  "cmd+opt+space", "cmd+shift+3", "cmd+shift+4", "cmd+shift+5", "cmd+opt+escape", "ctrl+cmd+q", "cmd+shift+q"] {
            let k = try XCTUnwrap(Hotkey(text: t), t)
            XCTAssertTrue(k.systemTaken, "\(t) is the system's")
        }
        let q = try XCTUnwrap(Hotkey(text: "cmd+q"))
        XCTAssertEqual(q.keyCode, UInt32(kVK_ANSI_Q))
        XCTAssertEqual(q.modifiers, UInt32(cmdKey))
        for t in ["cmd+shift+k", "ctrl+opt+c", "cmd+opt+p"] {
            XCTAssertFalse(try XCTUnwrap(Hotkey(text: t)).systemTaken, "\(t) is free")
        }
    }
}
