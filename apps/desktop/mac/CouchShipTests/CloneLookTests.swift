// Waking the clone as it is on his Mac: the window itself (CloneWindow.make), breathing, every screen of it taken from the
// window server. The sweep's pictures are of a still view without a window; they were right for weeks while on his Mac the
// picture was twice its size and lay over the title (2026-12-13). Compared by eye with the finished drawings.
// `TEST_RUNNER_CS_LIVE=<folder> … -only-testing:CouchShipTests/CloneLookTests`; without it nothing. The windows open off the screen.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

@MainActor
final class CloneLookTests: XCTestCase {
    private typealias Grab = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
    /// One of our own windows may be taken without any permission; the SDK only offers the way that asks for one.
    private static let grab: Grab? = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage").map { unsafeBitCast($0, to: Grab.self) }

    /// The first run, every screen of it, in a window as big as it opens (`welcome-small`: as small as it goes).
    func testTheFirstRun() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["CS_LIVE"], !dir.isEmpty else { return }
        let grab = try XCTUnwrap(Self.grab), mains = try Self.scenarios()
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let big = NSSize(width: 1040, height: 680), small = NSSize(width: 940, height: 600), d = UserDefaults.standard
        let was = d.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { d.setVolatileDomain(was, forName: UserDefaults.argumentDomain); Arg.override = nil }
        // The picture's name, the scenario, what was done on it, the window, dark.
        let all: [(String, String, [String], NSSize, Bool)] = [
            ("welcome", "apd1", [], big, false), ("welcome-small", "apd1", [], small, false), ("welcome-dark", "apd1", [], big, true),
            ("first-0-none", "apd0", [], big, false), ("first-1-install", "apd1", [], big, false), ("first-1-running", "apd1", ["-CouchShipSetup", "running"], big, false),
            ("first-1-failed", "apd1", ["-CouchShipSetup", "failed"], big, false), ("first-1-details", "apd1", ["-CouchShipSetup", "details"], big, false),
            ("first-2-ask", "apd3", ["-CouchShipPhoneStep", "ask"], big, false), ("first-2-code", "apd3", ["-CouchShipPhoneStep", "code"], big, false), ("first-2-ask-narrow", "apd3", ["-CouchShipPhoneStep", "ask"], NSSize(width: 540, height: 860), false),
            ("first-2-code-small", "apd3", ["-CouchShipPhoneStep", "code"], small, false),
            ("first-3-done", "apd4", [], big, false), ("first-3-done-small", "apd4", [], small, false), ("first-3-done-dark", "apd4", [], big, true), ("first-3-local", "apd3", ["-CouchShipSetup", "local"], big, false),
            ("first-9-removed", "apdm6", [], big, false), ("first-9-removed-narrow", "apdm6", [], NSSize(width: 540, height: 860), false), ("first-2-code-narrow", "apd3", ["-CouchShipPhoneStep", "code"], NSSize(width: 540, height: 860), false), ("first-3-done-narrow", "apd4", [], NSSize(width: 540, height: 860), false),
        ]
        for (name, scenario, args, size, dark) in all {
            d.setVolatileDomain(["couchship.setup.welcomed": !name.hasPrefix("welcome"), "couchship.phone.hasApp": false], forName: UserDefaults.argumentDomain)
            Arg.override = ["CouchShip"] + args
            let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
            store.show(UIState.decode(try JSONSerialization.data(withJSONObject: try XCTUnwrap(mains[scenario])["state"] ?? [:])))
            let w = NSWindow(contentRect: NSRect(origin: NSPoint(x: -6000, y: 60), size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            w.titleVisibility = .hidden
            w.titlebarAppearsTransparent = true
            w.isReleasedWhenClosed = false
            w.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            w.contentViewController = NSHostingController(rootView: SetupView(store: store, route: MainRoute()).frame(width: size.width, height: size.height))
            w.setContentSize(size)
            w.orderBack(nil)
            w.setFrameOrigin(NSPoint(x: -6000, y: 60))
            if name == "welcome" {
                try await Task.sleep(for: .seconds(1.9))
                try save(grab, w, dir, name + "-halfway")
            }
            try await Task.sleep(for: .seconds(name.hasPrefix("welcome") ? 4.5 : 1.6))
            try save(grab, w, dir, name)
            w.orderOut(nil)
            w.contentViewController = nil
        }
    }

    private static func scroll(in v: NSView?) -> NSScrollView? {
        guard let v else { return nil }
        if let s = v as? NSScrollView, s.hasVerticalScroller || s.documentView != nil { return s }
        for c in v.subviews { if let s = scroll(in: c) { return s } }
        return nil
    }

    private static func scenarios() throws -> [String: [String: Any]] {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        p.arguments = [LaunchRepo.root.appendingPathComponent("apps/desktop/mac/scripts/dump_scenarios.py").path]
        p.standardOutput = out
        try p.run()
        let all = try XCTUnwrap(JSONSerialization.jsonObject(with: out.fileHandleForReading.readDataToEndOfFile()) as? [String: Any])
        return try XCTUnwrap(all["main"] as? [String: [String: Any]])
    }

    private func save(_ grab: Grab, _ w: NSWindow, _ dir: String, _ name: String) throws {
        let img = try XCTUnwrap(grab(.null, 1 << 3, UInt32(w.windowNumber), 1 << 0)?.takeRetainedValue(), name)
        try NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    func testTheRealWindow() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["CS_LIVE"], !dir.isEmpty else { return }
        let grab = try XCTUnwrap(Self.grab)
        let mains = try Self.scenarios()
        let only = env["CS_LAYOUT_ONLY"]?.split(separator: ",").map(String.init)
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        defer { Arg.override = nil; CloneFace.shared.image = nil }
        for name in mains.keys.sorted() where name.hasPrefix("clone-") && only?.contains(where: { name.hasPrefix($0) }) ?? true {
            let sc = mains[name]!, args = sc["args"] as? [String] ?? []
            guard let i = args.firstIndex(of: "-CouchShipPage"), args[i + 1] == "clone" else { continue }
            Arg.override = ["CouchShip"] + args
            let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
            store.show(UIState.decode(try JSONSerialization.data(withJSONObject: sc["state"] ?? [:])))
            CloneFace.shared.image = env["CS_NOFACE"] != nil || name.hasSuffix("-noface") ? nil : LayoutSweepTests.face
            let w = CloneWindow.make(store, MainRoute())
            w.appearance = NSAppearance(named: env["CS_DARK"] != nil ? .darkAqua : .aqua)
            w.setFrameOrigin(NSPoint(x: -6000, y: 60))
            w.orderBack(nil)
            CloneWindow.fit(w)
            // Off every screen: whoever is at this Mac sees nothing of it (the clone must not keep grabbing the desktop).
            w.setFrameOrigin(NSPoint(x: -6000, y: 60))
            try await Task.sleep(for: .seconds(name.contains("hello") ? 4 : name.contains("asleep") ? 6 : 3))
            XCTAssertEqual(w.frame.size, CloneWindow.size, name)
            XCTAssertEqual(w.contentView?.bounds.size, CloneWindow.size, name)
            func shoot(_ name: String) throws {
                // The window alone, without its shadow.
                let img = try XCTUnwrap(grab(.null, 1 << 3, UInt32(w.windowNumber), 1 << 0)?.takeRetainedValue(), name)
                try NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
            }
            try shoot(name)
            // Every choice and what is under them are seen without scrolling; a long answer being written, or a long list of what he gave, may scroll.
            if let q = (sc["state"] as? [String: Any])?["clone"] as? [String: Any], let st = q["setup"] as? [String: Any], st["screen"] as? String == "question",
               !name.hasSuffix("own"), !name.contains("materials"), let v = Self.scroll(in: w.contentView), let doc = v.documentView {
                XCTAssertLessThanOrEqual(doc.frame.height, v.contentSize.height + 1, "\(name): goes on below what is seen")
            }
            // Woken: from the left to the middle, the colour coming, then the words.
            if name == "clone-01-asleep", let next = mains["clone-02-hello"]?["state"] {
                store.show(UIState.decode(try JSONSerialization.data(withJSONObject: next)))
                for (i, wait) in [0.35, 0.8, 2.6].enumerated() {
                    try await Task.sleep(for: .seconds(wait))
                    try shoot(name + "-woken-\(i + 1)")
                }
            }
            w.orderOut(nil)
            w.contentView = nil
        }
    }
}
