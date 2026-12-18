// “Your clone” in Settings walked through: the real core behind a socket (crates/core/tests/clone_acts/door.rs, the server and the
// AI stood in for), the page in a window that is never shown, and its own switches and buttons pressed. Runs when
// `DOOR_SOCK` names that socket (`TEST_RUNNER_DOOR_SOCK`); otherwise nothing.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

@MainActor
final class CloneSettingsWalkTests: XCTestCase {
    private var store: StateStore!
    private var route = MainRoute()
    private var window: NSWindow!
    private var shots = 0
    private var c: CloneSettings { CloneSettings(store) }
    private var s: CloneState { CloneState(store) }

    private func ax(_ o: NSObject, _ k: String) -> Any? { o.responds(to: NSSelectorFromString(k)) ? o.value(forKey: k) : nil }
    private func find(_ e: Any, _ label: String, _ roles: [NSAccessibility.Role], depth: Int = 0) -> NSObject? {
        guard depth < 70, let o = e as? NSObject else { return nil }
        if let r = (ax(o, "accessibilityRole") as? String).map(NSAccessibility.Role.init(rawValue:)), roles.contains(r) {
            let names = [ax(o, "accessibilityLabel") as? String, ax(o, "accessibilityTitle") as? String]
            if names.contains(where: { $0 == label }) { return o }
        }
        for c in ax(o, "accessibilityChildren") as? [Any] ?? [] { if let f = find(c, label, roles, depth: depth + 1) { return f } }
        return nil
    }
    private func wait(_ what: String, _ ok: () -> Bool) async throws {
        let end = Date().addingTimeInterval(8)
        while !ok() {
            if Date() > end { shot("stuck"); XCTFail("waited for \(what), on \(route.page)"); throw CancellationError() }
            try await Task.sleep(for: .milliseconds(30))
        }
        try await Task.sleep(for: .milliseconds(200))
        window.contentView?.layoutSubtreeIfNeeded()
    }
    private func press(_ label: String, _ roles: [NSAccessibility.Role] = [.button, .checkBox]) async throws {
        var o: NSObject?
        try await wait("「\(label)」") { o = find(window.contentView as Any, label, roles); return o != nil }
        // SwiftUI's own elements take it without saying so in a protocol.
        let go = NSSelectorFromString("accessibilityPerformPress")
        XCTAssertTrue(o!.responds(to: go), "「\(label)」 can't be pressed")
        _ = o!.perform(go)
        try await Task.sleep(for: .milliseconds(150))
    }
    private func shot(_ name: String) {
        guard let out = ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"], let v = window.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
        shots += 1
        v.cacheDisplay(in: v.bounds, to: rep)
        let d = URL(fileURLWithPath: out).appendingPathComponent("walk")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try? rep.representation(using: .png, properties: [:])?.write(to: d.appendingPathComponent(String(format: "%02d-%@.png", shots, name)))
    }

    func testEverythingOnThePageChangesWhatTheCoreHas() async throws {
        guard let sock = ProcessInfo.processInfo.environment["DOOR_SOCK"], !sock.isEmpty else { return }
        // SwiftUI makes its accessibility tree only once somebody asks for it.
        var asked: CFTypeRef?
        _ = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute as CFString, &asked)
        store = StateStore(client: CoreClient(socketPath: sock, version: "0.0.0"))
        store.start()
        defer { store.stop() }
        TerminalDock.shared.pose(.hidden, page: 540)
        Arg.override = ["CouchShip"]
        defer { Arg.override = nil }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 4600), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = NSHostingView(rootView: MainView(store: store, route: route))
        try await wait("the core") { self.s.there && self.s.awake }
        route.go("settings")
        try await press(L("clone.yours"))
        try await wait("the page") { self.route.page == CloneSettingsPage.name }
        shot("page")

        // The line about him: the one proposed, taken with a click.
        let idea = try XCTUnwrap(c.idea)
        try await press(L("cset.linerUse"))
        try await wait("the line") { self.c.oneLiner == idea && self.c.idea == nil }

        // Off and on again, by the server.
        let was = s.online
        try await press(L("clone.online"), [.checkBox])
        try await wait("the other way") { self.s.online != was }
        try await press(L("clone.online"), [.checkBox])
        try await wait("back") { self.s.online == was }

        // Every switch of the page, each seen in what the core has then.
        let switches: [(String, () -> Bool)] = [
            (L("clone.quietGender"), { self.s.hideGender }), (L("clone.quietAge"), { self.s.hideAge }), (L("cset.chitchat"), { self.c.chitchat }),
            (L("cw.does.answer"), { self.c.does["answer"]! }), (L("cw.does.send_materials"), { self.c.does["send_materials"]! }),
            (L("cset.follow"), { self.c.does["follow_up"]! }), (L("cset.accept"), { self.c.does["accept_files"]! }),
            (L("cset.game"), { self.c.skills["game"]! }), (L("cset.page"), { self.c.skills["page"]! }), (L("cset.intro"), { self.c.skills["intro"]! }),
            (L("cset.quiz"), { self.c.skills["quiz"]! }), (L("cset.approval"), { self.c.approval }),
        ] + s.topics.map { t in (t.label, { self.s.topics.first { $0.id == t.id }!.on }) }
        for (name, on) in switches {
            let before = on()
            try await press(name, [.checkBox])
            try await wait("「\(name)」 changed") { on() != before }
        }
        shot("switched")

        // “Professional judgment” is asked about once more.
        try await press(L("cset.pro"), [.checkBox])
        shot("pro-sure")
        XCTAssertFalse(c.judges, "not before he says so")
        try await press(L("clone.proOpen"))
        try await wait("opened") { self.c.judges }

        // What has no switch, through the same door as the page.
        let e = CloneEdit(store)
        e.set("pricing", ["pricing": "price_list", "prices": "改一个页面：300 元\n上门装一次：200 元", "do": ["quote": true]])  // zh-ok: Chinese UI text
        try await wait("the prices") { self.c.prices.count == 2 && self.s.pricing == "price_list" }
        e.set("visitor_daily_limit", ["visitor_daily_limit": NSNull()])
        e.set("total_daily_limit", ["total_daily_limit": 1000])
        e.set("build_per_visitor", ["build_per_visitor": 5])
        e.set("build_daily_limit", ["build_daily_limit": 10])
        try await wait("the numbers") { self.c.visitorLimit == nil && self.c.totalLimit == 1000 && self.c.perVisitor == 5 && self.c.perDay == 10 }
        e.set("no_go", ["no_go": ["前公司的事"]])  // zh-ok: Chinese UI text
        e.set("name", ["name": "小宁"])  // zh-ok: Chinese UI text
        try await wait("the name") { self.s.noGo == ["前公司的事"] && self.s.name == "小宁" }  // zh-ok: Chinese UI text
        let line = try XCTUnwrap(s.about?.daily.first)
        e.set("line", ["about_me": [["section": "daily", "line_id": line.id, "text": "周末爱睡懒觉"]]])  // zh-ok: Chinese UI text
        try await wait("the sentence") { self.s.about?.daily.first?.text == "周末爱睡懒觉" }  // zh-ok: Chinese UI text

        // A file, then a page that may not be fetched.
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("cset-\(UUID().uuidString).txt")
        try "剪发 80 元，染发 200 元起。".write(to: f, atomically: true, encoding: .utf8)  // zh-ok: Chinese UI text
        defer { try? FileManager.default.removeItem(at: f) }
        let shelf = CloneShelf(e.flow, type: "clone.settings.set")
        shelf.add([f])
        try await wait("the file") { self.s.files.count == 1 && shelf.reading.isEmpty }
        XCTAssertEqual(s.files.first?.canSend, false)
        // Asked what it is about, on the page itself; that kind is open from then on.
        XCTAssertEqual(s.files.first?.asks, true)
        XCTAssertEqual(s.topics.first { $0.id == "work" }?.on, false, "turned off above")
        shot("about-file")
        try await press(try XCTUnwrap(s.topics.first { $0.id == "work" }).label, [.button])
        try await press(L("clone.ok"))
        try await wait("what it is about") { self.s.files.first?.topics == ["work"] && self.s.files.first?.asks == false }
        XCTAssertEqual(s.topics.first { $0.id == "work" }?.on, true)
        shelf.let_(try XCTUnwrap(s.files.first), go: true)
        try await wait("may be sent") { self.s.files.first?.canSend == true }
        shelf.add(page: "https://192.168.1.1/") { XCTFail("never") }
        try await wait("refused") { shelf.problem == L("clone.err.address") }
        XCTAssertEqual(s.files.count, 1, "what was there stays")
        shot("changed")

        // His own rules.
        CloneSettingsPage.go(route, "rules")
        e.set("rules", ["rules": [["name": "报名", "text": "要问姓名、人数、哪天。"]]])  // zh-ok: Chinese UI text
        try await wait("the rule") { self.c.rules == [.init(name: "报名", text: "要问姓名、人数、哪天。")] }  // zh-ok: Chinese UI text
        shot("rules")

        // A file taken off: asked first, where it stands.
        CloneSettingsPage.go(route)
        try await press(L("clone.fileOff") + " " + (try XCTUnwrap(s.files.first)).name)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(s.files.count, 1, "not before he says so")
        shot("file-sure")
        try await press(L("clone.fileOff"))
        try await wait("off the list") { self.s.files.isEmpty }
        XCTAssertTrue(FileManager.default.fileExists(atPath: f.path), "the file itself stays")

        // The questions: new until looked at, one off, one of his own.
        XCTAssertEqual(c.quiz.first?.seen, false)
        CloneSettingsPage.go(route, "quiz")
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(c.quiz.first?.seen, false, "nobody is asked it before he says so")
        shot("quiz-new")
        try await press(L("cset.quizUse"))
        try await wait("looked over") { self.c.quiz.first?.seen == true }
        try await press(try XCTUnwrap(c.quiz.first).text, [.checkBox])
        try await wait("not asked") { self.c.quiz.first?.on == false }
        e.set("q", ["text": L("cset.quizAsk"), "options": ["爱吃辣", "会开飞机", "怕狗"], "answer": 1], type: "clone.quiz.add")  // zh-ok: Chinese UI text
        try await wait("his own") { self.c.quiz.count == 2 }
        shot("quiz")

        // A word to everyone: looked at first.
        CloneSettingsPage.go(route, "tell")
        var better: String?
        e.set("tell", ["text": "下周出差", "to": "all"], type: "clone.broadcast.preview") { better = $0.whole["rewritten"] as? String }  // zh-ok: Chinese UI text
        try await wait("written out") { better != nil }

        // Whom it remembers: one muted by his own hand, a fact gone, then all of it.
        CloneSettingsPage.go(route, "people")
        try await wait("two people") { self.c.people.count == 2 }
        shot("people")
        let bob = try XCTUnwrap(c.people.first { !$0.web })
        CloneSettingsPage.go(route, "person:" + bob.id)
        try await press(L("cset.mute"), [.checkBox])
        try await wait("muted") { self.c.people.first { $0.id == bob.id }?.muted == true }
        try await press(L("cset.delete") + ", " + bob.facts[0].text)
        shot("fact-sure")
        try await press(L("cset.delete"))
        try await wait("the fact gone") { self.c.people.first { $0.id == bob.id }?.facts.isEmpty == true }
        try await press(L("cset.forgetOne"))
        shot("forget-sure")
        try await press(L("cset.forget"))
        try await wait("forgotten, and back at the list") { self.c.people.count == 1 && self.route.page == CloneSettingsPage.name + ":people" }

        // All over again: asked first, then asleep, and the waking opens.
        CloneSettingsPage.go(route)
        try await press(L("cset.again"))
        shot("again-sure")
        XCTAssertTrue(s.awake, "nothing yet")
        try await press(L("clone.againDo"))
        try await wait("waking again") { !self.s.awake && CloneWindow.shared.isOpen }
        XCTAssertTrue(c.people.isEmpty, "whom it remembered is gone")
        XCTAssertEqual(c.address, "openpeas.com/u/ning.dev", "the address stays")
        shot("again")
    }
}
