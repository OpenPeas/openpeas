// The terminal stayed white in a dark CouchShip, and Chinese copied in it came out garbled.

import AppKit
import SwiftTerm
import XCTest
@testable import CouchShip

@MainActor
final class TerminalThemeTests: XCTestCase {
    func testDarkFollowsClaudesTheme() {
        for app in [true, false] {
            XCTAssertEqual(Ground.dark(theme: "auto", app: app), app)
            XCTAssertTrue(Ground.dark(theme: nil, app: app), "none set is dark")
            for t in ["dark", "dark-daltonized", "dark-ansi"] { XCTAssertTrue(Ground.dark(theme: t, app: app)) }
            for t in ["light", "light-daltonized", "light-ansi"] { XCTAssertFalse(Ground.dark(theme: t, app: app)) }
            XCTAssertFalse(Ground.dark(theme: "custom:paper", app: app) { $0 == "paper" ? "light" : nil })
            XCTAssertTrue(Ground.dark(theme: "custom:gone", app: app))
        }
    }

    /// Told only when Claude Code asked to be (mode 2031), and the background it then asks for is the new one.
    func testTellsWhenTheColoursChange() {
        final class Ear: LocalProcessTerminalView {
            var heard = ""
            override func send(source: TerminalView, data: ArraySlice<UInt8>) { heard += String(decoding: data, as: UTF8.self) }
        }
        let t = Ear(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        XCTAssertFalse(t.getTerminal().colorSchemeUpdates)
        t.feed(text: "\u{1B}[?2031h")
        XCTAssertTrue(t.getTerminal().colorSchemeUpdates)
        t.nativeBackgroundColor = Ground.back(true)
        t.feed(text: "\u{1B}]11;?\u{07}")
        XCTAssertTrue(t.heard.contains("]11;rgb:1"), t.heard.debugDescription)
        t.feed(text: "\u{1B}[?2031l")
        XCTAssertFalse(t.getTerminal().colorSchemeUpdates)
        let v = ClaudeTerminalView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
        v.wear(dark: true)
        XCTAssertEqual(v.nativeBackgroundColor, Ground.back(true))
        v.wear(dark: false)
        XCTAssertEqual(v.nativeBackgroundColor, .white)
    }

    /// `pbcopy` without a language set, as Claude Code's background service runs it.
    private func pbcopy(_ text: String, board: String) throws {
        let p = Process(), i = Pipe()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/pbcopy")
        p.arguments = ["-pboard", board]
        p.environment = ["HOME": NSHomeDirectory()]
        p.standardInput = i
        try p.run()
        i.fileHandleForWriting.write(Data(text.utf8))
        try i.fileHandleForWriting.close()
        p.waitUntilExit()
    }

    func testGarbledCopyIsPutRight() async throws {
        let pb = NSPasteboard(name: .font)
        let text = "自动生成的测试清单，Écriture · “ok” 한국어 🎉"  // zh-ok: Chinese UI text
        let t = Copied.put(text, on: pb)
        try pbcopy(text, board: "font")
        XCTAssertEqual(pb.string(forType: .string), Copied.garbled(text), "pbcopy garbles it as Mac Roman")
        await t?.value
        XCTAssertEqual(pb.string(forType: .string), text)
        // Something else copied right after stays.
        let u = Copied.put(text, on: pb)
        pb.clearContents()
        pb.setString("别的", forType: .string)  // zh-ok: Chinese UI text
        await u?.value
        XCTAssertEqual(pb.string(forType: .string), "别的")  // zh-ok: Chinese UI text
        XCTAssertNil(Copied.put("plain", on: pb))
    }
}
