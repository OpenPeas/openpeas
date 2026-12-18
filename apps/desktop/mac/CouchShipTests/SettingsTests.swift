// “Settings”: the settings read from the core's
// state, the global hotkey written and read back (and the system's own combinations refused), and
// uninstall's six rows from the core's steps plus the app's own last step (the login item).

import Carbon.HIToolbox
import XCTest
@testable import CouchShip

final class SettingsTests: XCTestCase {
    func testReadsTheSettings() {
        let s = UIState.decode(Data(#"""
        {"settings":{"notifications":false,"daily":true,"daily_time":"08:05","retention_days":7,"pinned":false,
         "launch_at_login":true,"hotkey":"cmd+shift+k","keep_awake":true,"presence_quiet":false,
         "about":{"core_version":"1.0.0","claude_version":"2.1.325","plugin_version":"1.0.0","plugin_bundled":"1.0.0"}}}
        """#.utf8))
        let p = Prefs(s.settings)
        XCTAssertFalse(p.notifications)
        XCTAssertTrue(p.daily)
        XCTAssertEqual(p.dailyTime, "08:05")
        XCTAssertEqual(p.retentionDays, 7)
        XCTAssertTrue(p.launchAtLogin)
        XCTAssertEqual(p.hotkey, "cmd+shift+k")
        XCTAssertFalse(p.presenceQuiet)
        XCTAssertEqual(p.claudeVersion, "2.1.325")
        XCTAssertEqual(p.pluginState, .ok)
        // Defaults when the core says nothing.
        let d = Prefs(.null)
        XCTAssertTrue(d.notifications)
        XCTAssertEqual(d.retentionDays, 30)
        XCTAssertNil(d.hotkey)
        XCTAssertEqual(d.pluginState, .unknown)
    }

    func testPluginStateFromVersions() {
        XCTAssertEqual(Prefs.plugin(window: "1.0.0", bundled: "1.0.1"), .old)
        XCTAssertEqual(Prefs.plugin(window: nil, bundled: "1.0.0"), .unknown)
        XCTAssertEqual(Prefs.plugin(window: "1.0.0", bundled: "1.0.0"), .ok)
    }

    func testHotkeyTextRoundTrip() throws {
        let k = try XCTUnwrap(Hotkey(text: "cmd+shift+k"))
        XCTAssertEqual(k.keyCode, UInt32(kVK_ANSI_K))
        XCTAssertEqual(k.modifiers, UInt32(cmdKey | shiftKey))
        XCTAssertEqual(k.text, "cmd+shift+k")
        XCTAssertEqual(k.display, "⇧⌘K")
        XCTAssertNil(Hotkey(text: "k"), "a shortcut needs a modifier")
        XCTAssertNil(Hotkey(text: "cmd+nope"))
        XCTAssertNil(Hotkey(text: ""))
        // The system's own (DSetHotkey): refused, everything else accepted.
        XCTAssertTrue(Hotkey(text: "cmd+space")!.systemTaken)
        XCTAssertTrue(Hotkey(text: "cmd+tab")!.systemTaken)
        XCTAssertFalse(k.systemTaken)
    }

    func testUninstallRows() {
        func rows(_ json: String, login: UninstallRow.State? = nil) -> [UninstallRow] {
            UninstallRow.rows(JSON.parse(json), login: login)
        }
        // Not started: six rows, nothing done.
        XCTAssertEqual(rows("null").map(\.state), Array(repeating: .waiting, count: 6))
        XCTAssertEqual(rows("null").map(\.id), ["plugin", "hook", "settings", "account", "data", "login"])
        // Running: done ones ok, the next one running.
        let r = rows(#"{"state":"running","steps":[{"step":"plugin","ok":true},{"step":"hook","ok":true}]}"#)
        XCTAssertEqual(r.map(\.state), [.ok, .ok, .running, .waiting, .waiting, .waiting])
        // Stopped at the account: the rest not done (Uninstall4).
        let st = rows(#"{"state":"stopped","steps":[{"step":"plugin","ok":true},{"step":"hook","ok":true},{"step":"settings","ok":true},{"step":"account","ok":false,"error":"server"}]}"#)
        XCTAssertEqual(st.map(\.state), [.ok, .ok, .ok, .failed("server"), .notDone, .notDone])
        // The core's part done; the login item is the app's.
        let done = #"{"state":"done","steps":[{"step":"plugin","ok":true},{"step":"hook","ok":true},{"step":"settings","ok":true},{"step":"account","ok":true},{"step":"data","ok":true}]}"#
        XCTAssertEqual(rows(done).last?.state, .running)
        XCTAssertEqual(rows(done, login: .ok).map(\.state), Array(repeating: .ok, count: 6))
    }

    /// “Privacy Policy” and “Terms of Service” open in the app's own language; English where there is no page.
    func testLegalPages() {
        for (lang, at) in ["en": "", "zh-Hans": "/zh", "ja": "/ja", "ko": "/ko", "fr": "/fr", "es": "/es", "de": ""] {
            XCTAssertEqual(AboutPane.legal("terms", in: lang), at + "/legal/terms")
            XCTAssertEqual(AboutPane.legal("privacy-policy", in: lang), at + "/legal/privacy-policy")
        }
    }
}
