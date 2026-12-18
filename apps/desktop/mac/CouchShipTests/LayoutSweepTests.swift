// The layout sweep (after 「No phone connected yet」 was squeezed a letter a line):
// every screenshot scenario (scripts/scenarios*.py, the ones shots.py takes) laid out in an
// offscreen window at its sizes, at the page's narrowest (540, beside the terminals) and without the
// terminals at 1040; then every piece of
// text the window shows is checked:
// - squeezed: a few letters a line (the text got far less width than it needs);
// - cut: one line, narrower than the words need even at the smallest font the app uses (12pt);
// - outside: past the window's left or right edge.
// Nothing is shown on screen and the mouse is not touched. Run it with xcodebuild's
// `-testLanguage zh-Hans` (other languages when needed); when /tmp/cs-layout exists, each layout is also saved there
// as a picture, /tmp/cs-layout/<lang>/<kind>-<scenario>-<w>x<h>.png. Several windows share this
// machine: `TEST_RUNNER_CS_LAYOUT_DIR=<folder> xcodebuild …` saves into that folder instead.
// `TEST_RUNNER_CS_LAYOUT_ONLY=usage,auto` looks only at the scenarios whose names start so, and
// `TEST_RUNNER_CS_LAYOUT_DARK=1` at every one in the dark too (a picture each, at its first size).

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

@MainActor
final class LayoutSweepTests: XCTestCase {
    /// Where pictures go: `CS_LAYOUT_DIR`, else /tmp/cs-layout.
    private var layoutDir: String { ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] ?? "/tmp/cs-layout" }
    struct Problem: CustomStringConvertible {
        let at: String
        let kind: String
        let text: String
        let frame: CGRect
        var description: String {
            "\(at): \(kind) 「\(text.prefix(60))」 \(Int(frame.minX)),\(Int(frame.minY)) \(Int(frame.width))×\(Int(frame.height))"
        }
    }

    /// The page at its narrowest with the terminals beside it at their narrowest, and a tall window.
    static let beside = CGSize(width: 540 + TerminalDock.gap + TerminalDock.minBlock, height: 1700)

    /// Words cut on purpose: one-line rows that end in 「…」 by design (long task titles, commands,
    /// file paths, a project's branch list). Matched against the start of the text.
    /// The “Needs input · Allow …” line: said in one line, no wrapping; when it does not fit the second half is dropped and
    /// the words “Needs input” in front stay whole.
    static let cutOnPurpose: [String] = [L("tasks.stNeed")]
    /// Each question asked in an expanded card (one line each, cut with an ellipsis when it does not fit, the full sentence on hover) has no fixed start: the sentences are worked out from the cards in this scenario.
    private var cutByDesign: Set<String> = []

    /// A task's “Usage 96.9 million” before its money gives way when the line is short
    /// (the money stays whole, the usage is cut at its end).
    static func usageCut(_ text: String) -> Bool {
        let p = L("task.usageShort %@", "\u{1}").components(separatedBy: "\u{1}")
        guard p.count == 2, !(p[0] + p[1]).trimmingCharacters(in: .whitespaces).isEmpty else { return false }
        return text.hasPrefix(p[0]) && text.hasSuffix(p[1]) && text.count < 40
    }

    private static func darkToo(_ name: String) -> Bool {
        name.hasPrefix("o1203-") || name.hasPrefix("f1204-") || ProcessInfo.processInfo.environment["CS_LAYOUT_DARK"] != nil
    }
    /// The scenarios asked for (`CS_LAYOUT_ONLY`), all of them otherwise.
    private static let only = ProcessInfo.processInfo.environment["CS_LAYOUT_ONLY"]?.split(separator: ",").map(String.init)
    private static func wanted(_ names: some Sequence<String>) -> [String] {
        names.filter { n in only?.contains { n.hasPrefix($0) } ?? true }.sorted()
    }

    /// Pieces of text looked at (the sweep must actually see the pages).
    private var texts = 0

    private var lang: String { Bundle.main.preferredLocalizations.first ?? "?" }

    private func scenarios() throws -> [String: Any] {
        // `CS_SCENARIOS_JSON=<file>` (dump_scenarios.py's output, made beforehand): read it instead of
        // running the script. On a Mac with the repo on an external disk, python started from the test
        // app sometimes waits forever opening the script there (2026-12-01).
        if let f = ProcessInfo.processInfo.environment["CS_SCENARIOS_JSON"] {
            let data = try Data(contentsOf: URL(fileURLWithPath: f))
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        let script = LaunchRepo.root.appendingPathComponent("apps/desktop/mac/scripts/dump_scenarios.py")
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        p.arguments = [script.path]
        let out = Pipe()
        p.standardOutput = out
        try p.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        XCTAssertEqual(p.terminationStatus, 0, "dump_scenarios.py failed")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testEveryScenarioInThisLanguage() throws {
        wakeAccessibility()
        let all = try scenarios()
        var problems: [Problem] = []
        var count = 0
        texts = 0
        let mains = try XCTUnwrap(all["main"] as? [String: [String: Any]])
        for name in Self.wanted(mains.keys) {
            let sc = mains[name]!
            var sizes = (sc["sizes"] as? [[Double]] ?? []).map { CGSize(width: $0[0], height: $0[1]) }
            let args = sc["args"] as? [String] ?? []
            let waking = args.firstIndex(of: "-CouchShipPage").map { args.indices.contains($0 + 1) && args[$0 + 1] == "clone" } ?? false
            // The narrowest page there is (540, beside the narrowest terminals), tall enough that what
            // is scrolled to is looked at too; and the page alone, as wide as a window without them.
            // Waking the clone is always in its own window, always that size.
            for s in waking ? [CloneWindow.size] : [Self.beside, CGSize(width: 1040, height: 680)] where !sizes.contains(s) { sizes.append(s) }
            // The first steps have the window to themselves, so `beside` never shows them at 540: the
            // window alone at its narrowest (“Connected” cut on the right).
            if name.hasPrefix("apd") { sizes.append(CGSize(width: 540, height: 860)) }
            for size in sizes {
                problems += try autoreleasepool { try check(kind: "main", name: name, sc: sc, size: size) }
                count += 1
            }
            // Looked at in the dark too.
            if Self.darkToo(name), FileManager.default.fileExists(atPath: layoutDir), let s = sizes.first {
                problems += try autoreleasepool { try check(kind: "main", name: name, sc: sc, size: s, dark: true) }
            }
        }
        let minis = try XCTUnwrap(all["mini"] as? [String: [String: Any]])
        for name in Self.wanted(minis.keys) {
            let tall = (minis[name]!["args"] as? [String] ?? []).contains("-CouchShipTall")
            problems += try autoreleasepool { try check(kind: "mini", name: name, sc: minis[name]!, size: CGSize(width: MiniMetrics.width, height: tall ? 1400 + MiniMetrics.footer : 640)) }
            count += 1
            if Self.darkToo(name), FileManager.default.fileExists(atPath: layoutDir) {
                problems += try autoreleasepool { try check(kind: "mini", name: name, sc: minis[name]!, size: CGSize(width: MiniMetrics.width, height: tall ? 1400 + MiniMetrics.footer : 640), dark: true) }
            }
        }
        Arg.override = nil
        UpdateState.shared.phase = .none
        let report = "\(texts) texts in \(count) layouts\n" + problems.map(\.description).joined(separator: "\n")
        if FileManager.default.fileExists(atPath: layoutDir) {
            try? report.write(toFile: "\(layoutDir)/\(lang)-report.txt", atomically: true, encoding: .utf8)
        }
        if Self.only == nil { XCTAssertGreaterThan(count, 150, "the sweep laid out \(count) screens") }
        XCTAssertGreaterThan(texts, count * 5, "the sweep saw only \(texts) texts in \(count) layouts")
        let bad = problems.filter { $0.kind != "wrapped" }
        XCTAssertTrue(bad.isEmpty, "\(lang): \(bad.count) text problems in \(count) layouts:\n" + bad.map(\.description).joined(separator: "\n"))
    }

    /// The checks themselves: the two layouts that reached the person on 2026-11-23 are caught.
    func testTheChecksCatchWhatReachedThePerson() throws {
        wakeAccessibility()
        func problems(_ v: some View, width: CGFloat) -> [Problem] {
            let size = CGSize(width: width, height: 600)
            let host = NSHostingView(rootView: v.frame(width: width, height: 600, alignment: .topLeading))
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            var out: [Problem] = []
            walk(host, window: window, size: size, at: "sample", into: &out)
            return out
        }
        // 「No phone connected yet」 squeezed a letter a line beside the button.
        let squeezed = HStack(spacing: 8) {
            Text("No phone connected yet").font(.system(size: 14, weight: .semibold))
            Text("Connect Phone").fixedSize()
            Text("70.1M tokens today").fixedSize()
        }
        XCTAssertFalse(problems(squeezed, width: 250).isEmpty, "a letter a line is caught")
        // 「Running low · Resets at 3:00 PM」 broken mid-word in a narrow column.
        let broken = Text("Running low · Resets at 3:00 PM").font(.system(size: 12.5)).frame(width: 44, alignment: .leading)
        XCTAssertFalse(problems(broken, width: 300).isEmpty, "a word broken in the middle is caught")
        // A sentence wrapping between words reads fine.
        // 「Disconnect This Computer」 folded inside a pill half the width it needs.
        let cramped = Button("Disconnect This Computer") {}.buttonStyle(PillStyle(kind: .primary, height: 40, font: 14.5)).frame(width: 150)
        XCTAssertFalse(problems(cramped, width: 300).isEmpty, "a title folded inside its button is caught")
        let fine = Text("When a window asks you something, it shows up here").font(.system(size: 12.5)).frame(width: 220, alignment: .leading)
        XCTAssertTrue(problems(fine, width: 300).isEmpty, "a sentence wrapping between words is not a problem")
    }

    /// The two limits as bars, 5 hours over 7 days, in both windows, in this run's language; normal, running low, used up.
    func testQuotaBarsStackWhole() throws {
        wakeAccessibility()
        let soon = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
        let later = ISO8601DateFormatter().string(from: Date().addingTimeInterval(4 * 86400))
        for (h5, d7) in [(49, 36), (14, 62), (0, 55)] {   // percent left: normal, running low, used up
            let json = #"{"h5":{"pct":\#(h5),"reset_at":"\#(soon)"},"d7":{"pct":\#(d7),"reset_at":"\#(later)"}}"#
            let quota = try UIState.decoder.decode(Quotas.self, from: Data(json.utf8))
            for width: CGFloat in [MiniMetrics.width - 20 - 32, 360 - 32] {
                let size = CGSize(width: width, height: 300)
                let host = NSHostingView(rootView: QuotaRow(quota: quota).environment(\.a11ySplit, true)
                    .frame(width: width, height: 300, alignment: .topLeading))
                let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
                window.contentView = host
                host.layoutSubtreeIfNeeded()
                RunLoop.current.run(until: Date().addingTimeInterval(0.05))
                var frames: [(String, CGRect)] = []
                collect(host, into: &frames)
                let h5Frame = frames.first { $0.0.hasPrefix(L("quota.h5")) }?.1
                let d7Frame = frames.first { $0.0.hasPrefix(L("quota.d7")) }?.1
                XCTAssertNotNil(h5Frame, "\(h5)/\(d7) at \(width): the 5-hour limit is there")
                XCTAssertNotNil(d7Frame, "\(h5)/\(d7) at \(width): the 7-day limit is there")
                if let a = h5Frame, let b = d7Frame {
                    // Accessibility frames are in screen coordinates, y up: 7 days is lower on screen.
                    XCTAssertLessThan(b.maxY, a.minY + 1, "\(h5)/\(d7) at \(width): 7 days sits under 5 hours")
                }
                var problems: [Problem] = []
                walk(host, window: window, size: size, at: "quota \(h5)/\(d7) \(Int(width))", into: &problems)
                let bad = problems.filter { $0.kind != "wrapped" }   // a long reset time may wrap between words
                XCTAssertTrue(bad.isEmpty, bad.map(\.description).joined(separator: "\n"))
            }
        }
    }

    private func collect(_ e: Any, into out: inout [(String, CGRect)], depth: Int = 0) {
        guard depth < 30, let o = e as? NSObject else { return }
        if (ax(o, "accessibilityRole") as? String) == NSAccessibility.Role.staticText.rawValue,
           let text = (ax(o, "accessibilityValue") as? String) ?? (ax(o, "accessibilityLabel") as? String),
           let f = (ax(o, "accessibilityFrame") as? NSValue)?.rectValue {
            out.append((text, f))
        }
        for c in ax(o, "accessibilityChildren") as? [Any] ?? [] { collect(c, into: &out, depth: depth + 1) }
    }

    private func check(kind: String, name: String, sc: [String: Any], size: CGSize, dark: Bool = false) throws -> [Problem] {
        let args = sc["args"] as? [String] ?? []
        Arg.override = ["CouchShip"] + args
        let state = try JSONSerialization.data(withJSONObject: sc["state"] ?? [:])
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(UIState.decode(state))
        let shown = store.ui.mini
        cutByDesign = Set(shown.cards.flatMap { c in CardText.goLines(c, task: shown.tasks.first { $0.id == c.taskId }).rows })
        UpdateState.shared.phase = switch Arg.value("-CouchShipUpdate") {
        case "ask": .ask
        case "new": .available("1.0.1")
        case "updating": .updating
        case "fail": .failed
        default: .none
        }
        // Waking the clone is drawn with a picture, as its drawings are; without one it is the first letter of the name.
        CloneFace.shared.image = name.hasPrefix("clone-") && !name.hasSuffix("-noface") ? Self.face : nil
        let root: AnyView
        if kind == "mini" {
            let sel = MiniSelection()
            sel.hint = Arg.has("-CouchShipHint")
            sel.applyArgs(store.ui)
            root = AnyView(MiniView(store: store, sel: sel, nav: MiniNav(answer: { _, _, _ in }, open: { _, _, _ in }, dismissHint: {})))
        } else {
            let route = MainRoute()
            route.go(Arg.value("-CouchShipPage") ?? "decide", task: Arg.value("-CouchShipTask"), card: Arg.value("-CouchShipSelect"))
            if let k = Arg.value("-CouchShipExplain") { route.overlay = k }
            route.peopleFromArgs()
            // Waking the clone is a window of its own.
            root = route.page == "clone" ? AnyView(CloneSetupPage(store: store, route: route)) : AnyView(MainView(store: store, route: route))
        }
        TerminalDock.shared.pose(size == Self.beside ? .right : .hidden, page: 540)
        let host = NSHostingView(rootView: root.environment(\.locale, Locale(identifier: lang)).environment(\.a11ySplit, true))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        host.frame = NSRect(origin: .zero, size: size)
        // A card that opens its own page is still fading in: waited for.
        for _ in 0..<(["-CouchShipSelect", "-CouchShipPick", "-CouchShipPage", "-CouchShipActed", "-CouchShipTasksView"].contains(where: args.contains) ? 18 : 4) {
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        }
        let at = "\(kind) \(name) \(Int(size.width))×\(Int(size.height))"
        if FileManager.default.fileExists(atPath: layoutDir) {
            save(host, to: "\(layoutDir)/\(lang)/\(kind)-\(name)-\(Int(size.width))x\(Int(size.height))\(dark ? "-dark" : "").png")
        }
        var out: [Problem] = []
        walk(host, window: window, size: size, at: at, into: &out)
        // Let go of at once (with `autoreleasepool` around every call): several hundred pages kept to the
        // end of the test ran SwiftUI's graph full, and it aborts then (2026-12-12).
        window.contentView = nil
        window.isReleasedWhenClosed = false
        window.close()
        return out
    }

    /// The made-up picture of the drawings: a lake and hills.
    static let face: NSImage? = NSImage(data: Data("""
    <svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#9FD3F0"/><stop offset=".55" stop-color="#E6F3F4"/><stop offset=".56" stop-color="#9CCB7E"/><stop offset="1" stop-color="#5E9E57"/>
    </linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="46" cy="16" r="6" fill="#FFF4CF"/>
    <path d="M0 40q12-9 26-3t38-4v31H0Z" fill="#7DB868"/><path d="M0 50q18-8 34-2t30-3v19H0Z" fill="#4E8C4A"/></svg>
    """.utf8))

    /// SwiftUI builds the text list only once an assistive app has asked: ask once, as one would
    /// (own process, nothing on screen; verified 2026-11-23, without it every page reads empty).
    private func wakeAccessibility() {
        var v: CFTypeRef?
        _ = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute as CFString, &v)
    }

    private func ax(_ o: NSObject, _ k: String) -> Any? {
        o.responds(to: NSSelectorFromString(k)) ? o.value(forKey: k) : nil
    }

    private func walk(_ e: Any, window: NSWindow, size: CGSize, at: String, into out: inout [Problem], depth: Int = 0) {
        guard depth < 60, let o = e as? NSObject else { return }
        let role = (ax(o, "accessibilityRole") as? String).map { NSAccessibility.Role(rawValue: $0) }
        if let role, role == .staticText || role == .button {
            let value = ax(o, "accessibilityValue") as? String
            let text = (value?.isEmpty == false ? value : nil) ?? (ax(o, "accessibilityLabel") as? String) ?? ""
            if !text.trimmingCharacters(in: .whitespaces).isEmpty, let screen = (ax(o, "accessibilityFrame") as? NSValue)?.rectValue {
                texts += 1
                let f = CGRect(x: screen.minX - window.frame.minX, y: screen.minY - window.frame.minY, width: screen.width, height: screen.height)
                if let p = judge(text: text, frame: f, role: role, size: size, at: at) { out.append(p) }
            }
        }
        for c in ax(o, "accessibilityChildren") as? [Any] ?? [] {
            walk(c, window: window, size: size, at: at, into: &out, depth: depth + 1)
        }
    }

    /// One piece of text: squeezed, cut, or outside the window; nil when it reads whole.
    private func judge(text: String, frame f: CGRect, role: NSAccessibility.Role, size: CGSize, at: String) -> Problem? {
        guard f.width > 0, f.height > 0, f.maxY > 0, f.minY < size.height else { return nil }  // scrolled away
        let letters = text.filter { !$0.isWhitespace }.count
        let need12 = (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12)]).width
        // Squeezed: a few letters a line, so far taller than one line and given a small part of
        // the width its words need (a rail button is tall too, but as wide as its word).
        if letters >= 4 && f.height > 40 && f.width < 40 && f.width * 3 < need12 {
            return Problem(at: at, kind: "squeezed", text: text, frame: f)
        }
        // A word broken in the middle (2026-11-23 「Runnin」「g low」): on more than one line, and
        // one of its words is wider than the text's width even at 12pt. Chinese, Japanese and
        // Korean wrap between characters anyway, so only words of other letters count; a file path
        // longer than the pane has to break.
        if role == .staticText && f.height > 24 {
            // A hyphenated name (「checkout-flow-fix」, a window title) breaks at its hyphens.
            for w in text.split(whereSeparator: \.isWhitespace) where w.count >= 2 && !w.contains("/") && !w.contains("-") && w.unicodeScalars.allSatisfy({ $0.value < 0x2E80 }) {
                let ww = (String(w) as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12)]).width
                if ww > f.width + 2 { return Problem(at: at, kind: "broken", text: text, frame: f) }
            }
        }
        // A pill-sized button whose title doesn't fit inside it on one line (2026-11-23
        // 「Disconnect / This Computer」 folded in a 40-high pill).
        // Pills only: 24–44 high and clearly wider than high (a text link is as wide as its words,
        // an icon button is square and reads its description, a card reads all its lines).
        if role == .button && f.height >= 24 && f.height <= 44 && f.width > f.height * 1.8
            && !text.contains("\n") && !text.contains(", ") && !text.contains("、") {
            let need = (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12)]).width
            if need > f.width - 12 { return Problem(at: at, kind: "cramped", text: text, frame: f) }
        }
        if f.minX < -1 || f.maxX > size.width + 1 { return Problem(at: at, kind: "outside", text: text, frame: f) }
        // A short label folded onto a second line: not enough width for it (2026-11-23,
        // 「5 hours ·」 over 「62% used」). Big titles are one tall line, so the words are measured.
        // Only noted, for a person to look at (a two-word table heading on two lines reads fine);
        // sentences and grouped elements (“3, Project”) are left out.
        if role == .staticText && f.height >= 30 && !text.contains("\n") && !text.contains("、") && !text.contains(", ") {
            let need = (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 13)]).width
            if need <= 160 && need > f.width + 3 { return Problem(at: at, kind: "wrapped", text: text, frame: f) }
        }
        if role == .staticText && f.height <= 24 && !text.contains("\n") {
            // The size its line is set in: a system font's line is 1.19 times its size, the Chinese,
            // Japanese and Korean fonts' lines are taller.
            let cjk = text.unicodeScalars.contains { $0.value >= 0x2E80 }
            // A heading with small words after it on the same line is measured as the small words.
            // A narrow table is drawn as "heading  cell" lines (TableWell's stacked layout), 1.5 smaller than the text around it.
            let tableLine = !text.contains("  ·  ") && text.contains("  ")
            let size = text.contains("  ·  ") ? 12 : max(12, (f.height / (cjk ? 1.4 : 1.22)).rounded(.down)) - (tableLine ? 1.5 : 0)
            let need = (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: size)]).width
            if need > f.width + 3 && !Self.cutOnPurpose.contains(where: { text.hasPrefix($0) }) && !cutByDesign.contains(text) && !Self.usageCut(text) {
                return Problem(at: at, kind: "cut", text: text, frame: f)
            }
        }
        return nil
    }

    private func save(_ v: NSView, to path: String) {
        guard let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
        v.cacheDisplay(in: v.bounds, to: rep)
        let url = URL(fileURLWithPath: path)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
    }
}

/// The repo, from this file's path: <repo>/apps/desktop/mac/CouchShipTests/LayoutSweepTests.swift.
enum LaunchRepo {
    static let root: URL = {
        var u = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { u.deleteLastPathComponent() }
        return u
    }()
}
