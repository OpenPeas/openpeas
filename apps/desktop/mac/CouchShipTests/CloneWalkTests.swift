// The whole way through waking the clone, on the page itself: a real core (with a stand-in for Claude and for the server) on the
// other end of the socket, and only keys pressed, in a window that is never shown. Runs when `WALK_SOCK` names that socket
// (`TEST_RUNNER_WALK_SOCK`, and `TEST_RUNNER_WALK_DIR`, the folder where the stand-ins look how to behave); otherwise nothing.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

/// Takes keys as a window in front does, without being on screen.
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var isKeyWindow: Bool { true }
}

@MainActor
final class CloneWalkTests: XCTestCase {
    private var dir: URL { URL(fileURLWithPath: ProcessInfo.processInfo.environment["WALK_DIR"] ?? "/tmp") }
    private var store: StateStore!
    private var route = MainRoute()
    private var window: NSWindow!
    private var shots = 0
    private var seen: [String] = []

    private var s: CloneState { CloneState(store) }

    private func wait(_ what: String, _ seconds: Double = 12, _ ok: () -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while !ok() {
            if Date() > end { shot("stuck"); XCTFail("waited for \(what); on \(s.screen ?? "nil") \(s.question?.kind ?? "") here=\(s.here) thinking=\(s.thinking) first=\(String(describing: window.firstResponder))"); throw CancellationError() }
            try await Task.sleep(for: .milliseconds(30))
        }
        // Drawn, and the keys where they belong.
        try await Task.sleep(for: .milliseconds(150))
        window.contentView?.layoutSubtreeIfNeeded()
    }

    private enum Key: UInt16 { case enter = 36, space = 49, esc = 53, left = 123, right = 124, down = 125, up = 126 }
    private func press(_ k: Key, _ mods: NSEvent.ModifierFlags = []) async throws {
        let c = switch k {
        case .enter: "\r"
        case .space: " "
        case .esc: "\u{1B}"
        case .left: "\u{F702}"
        case .right: "\u{F703}"
        case .down: "\u{F701}"
        case .up: "\u{F700}"
        }
        // The Mac's own input method would take Return for itself.
        (window.firstResponder as? NSTextView)?.inputContext?.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
        let arrows: NSEvent.ModifierFlags = k.rawValue >= 123 ? [.numericPad, .function] : []
        for t in [NSEvent.EventType.keyDown, .keyUp] {
            let e = try XCTUnwrap(NSEvent.keyEvent(with: t, location: .zero, modifierFlags: mods.union(arrows), timestamp: ProcessInfo.processInfo.systemUptime,
                                                   windowNumber: window.windowNumber, context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: k.rawValue))
            if t == .keyDown, mods.contains(.command), window.performKeyEquivalent(with: e) { break }
            window.sendEvent(e)
        }
        try await Task.sleep(for: .milliseconds(80))
    }
    private func type(_ t: String) async throws {
        let v = try XCTUnwrap(window.firstResponder as? NSTextView, "nothing is being written in on \(s.screen ?? "") \(s.question?.kind ?? "")")
        v.insertText(t, replacementRange: NSRange(location: NSNotFound, length: 0))
        try await Task.sleep(for: .milliseconds(120))
    }

    private func shot(_ name: String) {
        guard let out = ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"], let v = window.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
        shots += 1
        v.cacheDisplay(in: v.bounds, to: rep)
        let d = URL(fileURLWithPath: out).appendingPathComponent("walk")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try? rep.representation(using: .png, properties: [:])?.write(to: d.appendingPathComponent(String(format: "%02d-%@.png", shots, name)))
    }
    private func mood(_ m: String?) throws {
        let f = dir.appendingPathComponent("mood")
        if let m { try m.write(to: f, atomically: true, encoding: .utf8) } else { try? FileManager.default.removeItem(at: f) }
    }

    func testFromAsleepToHereWithTheKeysAlone() async throws {
        guard let sock = ProcessInfo.processInfo.environment["WALK_SOCK"], !sock.isEmpty else { return }
        store = StateStore(client: CoreClient(socketPath: sock, version: "0.0.0"))
        store.start()
        defer { store.stop() }
        TerminalDock.shared.pose(.hidden, page: 540)
        Arg.override = ["CouchShip"]
        defer { Arg.override = nil }
        window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 680), styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = NSHostingView(rootView: MainView(store: store, route: route))
        CloneWindow.shared.instead = { [unowned self] s, r in self.window.contentView = NSHostingView(rootView: CloneSetupPage(store: s, route: r)) }
        defer { CloneWindow.shared.instead = nil }
        try await wait("the core") { self.s.there }
        XCTAssertTrue(CloneHomeCard.shows(store, hidden: ""))
        CloneDoor.open(store, route)
        try await wait("asleep") { self.s.screen == nil }
        shot("asleep")
        try await press(.enter)
        try await wait("hello") { self.s.screen == "hello" }
        try await press(.enter)

        var closed = false, failed = false, back = false
        while true {
            try await wait("a screen that is ready") { !self.s.thinking && self.s.screen != "hello" }
            guard s.screen == "question", let q = s.question, let id = q.id else { break }
            // Claude does not answer: there is a question all the same (one thought of before may come first), and it says why it can't
            // think; better again, it goes on.
            if failed, s.trouble != nil {
                failed = false
                shot("failed")
                XCTAssertNotNil(s.question?.id)
                try mood(nil)
                let again = try await store.client.action(json: Data(#"{"type":"clone.setup.retry"}"#.utf8))
                XCTAssertTrue(CloneReply(again).ok)
                try await wait("thinking again") { self.s.trouble == nil && !self.s.thinking }
                continue
            }
            seen.append(q.kind)
            shot(q.kind)
            // Closed halfway with Esc and opened again: the very same question.
            if !closed, q.kind == "scene" {
                closed = true
                try await press(.esc)
                XCTAssertEqual(route.page, "decide")
                try await Task.sleep(for: .milliseconds(300))
                XCTAssertTrue(CloneHomeCard.shows(store, hidden: ""), "the card says to go on")
                CloneDoor.open(store, route)
                try await wait("the same question") { self.s.here == id && !self.s.thinking }
                XCTAssertEqual(s.question?.id, id)
            }
            // Back to the one before and on again without answering it twice.
            if !back, q.kind == "hobbies" {
                back = true
                flowBack()
                try await wait("the one before") { self.s.here != id }
                XCTAssertTrue(s.canNext, "answered already")
                XCTAssertNotNil(s.question?.chosen)
                shot("back")
                try await press(.enter)
                try await wait("forward again") { self.s.here == id }
            }
            let here = s.here
            switch q.kind {
            case "gender", "age":
                try await press(.right)
                try await press(.enter)   // picks it
                try await press(.enter)   // goes on
            case "hobbies", "serves":
                try await press(.right)
                try await press(.space)
                try await press(.right)
                try await press(.space)
                shot(q.kind + "-ticked")
                if q.kind == "hobbies" { try mood("failed"); failed = true }
                try await press(.enter)
            case "does":
                try await press(.enter)
            case "price":
                for _ in 0..<3 { try await press(.right) }
                try await press(.enter)
                try await press(.enter)
            case "materials":
                // A file given (the panel that picks it is the system's): listed, not to be sent until he says so.
                let f = dir.appendingPathComponent("小账本介绍.txt")  // zh-ok: Chinese UI text
                try "小账本是一个记账 App，网页和手机都能用，不收费。".write(to: f, atomically: true, encoding: .utf8)  // zh-ok: Chinese UI text
                let r = try await store.client.action(json: JSONSerialization.data(withJSONObject: ["type": "clone.setup.set", "materials": [["path": f.path, "can_send": false]]]))
                XCTAssertTrue(CloneReply(r).ok, "\(r)")
                try await wait("the file listed") { self.s.files.count == 1 }
                XCTAssertEqual(s.files.first?.canSend, false)
                XCTAssertEqual(s.files.first?.readable, true)
                shot("materials-given")
                try await press(.enter)
            case "insight":
                try await press(.enter)
            case "free", "free_work":
                try await type(q.kind == "free" ? "最近迷上了露营，家里有只猫叫煤球" : "自己做记账 App，别人常问收不收费")  // zh-ok: Chinese UI text
                shot(q.kind + "-written")
                try await press(.enter)
            case "tone":
                // Past the six cards: “Show me others”, then one's own words.
                try await press(.down); try await press(.down); try await press(.down); try await press(.down)
                try await press(.enter)
                try await Task.sleep(for: .milliseconds(200))
                try await type("出门转转呀～你呢？")  // zh-ok: Chinese UI text
                shot("tone-own")
                try await press(.enter)
            default:
                try await press(.right)
                try await press(.enter)
            }
            try await wait("after \(q.kind)") { self.s.here != here }
        }
        XCTAssertFalse(failed, "what was wrong was never said")
        XCTAssertEqual(Array(seen.prefix(2)), ["gender", "age"])
        for k in ["either", "scene", "insight", "hobbies", "hobby_more", "view", "tone", "free", "work_fork", "work_what", "work_kind", "serves", "does", "price", "tone_work", "free_work", "materials"] {
            XCTAssertTrue(seen.contains(k), "\(k) was not asked: \(seen)")
        }

        XCTAssertEqual(s.screen, "know")
        shot("know")
        try await press(.enter)
        try await wait("the page") { self.s.screen == "page" && !self.s.thinking }
        let a = try XCTUnwrap(s.about)
        XCTAssertFalse(a.daily.isEmpty)
        XCTAssertNotNil(a.work)
        shot("about")
        // “Sounds like me, go live” there: on to the address, no trial chat any more.
        try await press(.enter)
        try await wait("the address") { self.s.screen == "address" && !self.s.ideas.isEmpty }
        // One that is taken, then the server not reached, then one that is free.
        (window.firstResponder as? NSTextView)?.selectAll(nil)
        try await type("zhouning")
        try await Task.sleep(for: .seconds(1.2))
        shot("address-taken")
        try await press(.enter)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(s.screen, "address", "a name that is taken can't be used")
        let net = dir.appendingPathComponent("offline")
        try "".write(to: net, atomically: true, encoding: .utf8)
        try await Task.sleep(for: .milliseconds(400))
        (window.firstResponder as? NSTextView)?.selectAll(nil)
        try await type("ning.home")
        try await Task.sleep(for: .seconds(1.2))
        shot("address-offline")
        try FileManager.default.removeItem(at: net)
        try await Task.sleep(for: .milliseconds(400))
        (window.firstResponder as? NSTextView)?.selectAll(nil)
        try await type("Ning.Zhou")
        try await Task.sleep(for: .seconds(1.2))
        shot("address-free")
        try await press(.enter)
        try await Task.sleep(for: .milliseconds(400))
        shot("address-sure")
        try await press(.enter, .command)   // nothing: only Return or the button does it
        XCTAssertEqual(s.screen, "address")
        let e = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
        _ = window.performKeyEquivalent(with: e)
        try await wait("here") { self.s.screen == "poster" }
        XCTAssertEqual(s.poster?.address, "openpeas.com/u/ning.zhou")
        XCTAssertTrue(s.awake)
        XCTAssertTrue(s.online)
        shot("poster")
        // “Share”, “Copy link”, then “Not now, go to CouchShip”.
        try await press(.down); try await press(.down); try await press(.down)
        try await press(.enter)
        try await wait("home") { self.route.page == "decide" }
        XCTAssertNil(s.screen)
        XCTAssertFalse(CloneHomeCard.shows(store, hidden: ""), "awake: no card")
        shot("home")
    }

    /// “Back” as its shortcut ⌘[ does.
    private func flowBack() {
        let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "[", charactersIgnoringModifiers: "[", isARepeat: false, keyCode: 33)
        if let e { _ = window.performKeyEquivalent(with: e) }
    }
}
