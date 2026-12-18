// The latest to decide first, the lists going to what a notification
// is about (no longer to what just came in, 2026-12-04), words written halfway kept, the terminals only there
// when there is one, a tab closed while its task runs asking first, the login item on once, and the words for
// Claude never shown as the person's.

import AppKit
import ServiceManagement
import SwiftUI
import XCTest
@testable import CouchShip

private let now = ISO.date("2026-12-03T10:20:00.000Z")!
private func iso(_ min: Int) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60))) }
private func card(_ id: String, _ min: Int, here: Bool = true, task: String = "t1", extra: String = "") -> String {
    #"{"id":"\#(id)","kind":"permission","task_id":"\#(task)","since":"\#(iso(min))","choices":["allow","deny"],"tool":"bash","command":"ls","answer_here":\#(here)\#(extra)}"#
}
private func waiting(_ id: String, _ min: Int) -> String {
    #"{"id":"\#(id)","name":"\#(id)","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(iso(0))","waiting_in_window":true,"in_window":{"kind":"permission","since":"\#(iso(min))","place":"background"}}"#
}
private func state(_ cards: [String], _ tasks: [String] = []) -> UIState {
    UIState.decode(Data(#"{"badge":\#(cards.count),"mini":{"cards":[\#(cards.joined(separator: ","))],"tasks":[\#(tasks.joined(separator: ","))]}}"#.utf8))
}

final class LatestFirstTests: XCTestCase {
    /// Those waiting in their own windows stand among the cards by time, in both windows.
    func testCardsAndWindowsByTime() {
        let s = state([card("old", 900), card("new", 1)], [waiting("w", 360)])
        XCTAssertEqual(DecideModel(s).items.map(\.id), ["new", "win:w", "old"])
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.items.map(\.id), ["new", "win:w", "old"])
        XCTAssertEqual(m.open, "new")
        // The window's question is the latest: it is the open one.
        XCTAssertEqual(MiniModel(state([card("old", 900)], [waiting("w", 1)]), now: now).open, "win:w")
    }

    /// Answered, the next row is taken, a card or one waiting in its window, as they stand in the list.
    func testNextIsTheNextRow() {
        let w = waiting("w", 360), rows = ["new", "win:w", "old"]
        XCTAssertEqual(Waiting.opened("new", DecideModel(state([card("old", 900)], [w])).items, rows: rows), "win:w")
        XCTAssertEqual(Waiting.opened("old", DecideModel(state([], [w])).items, rows: rows), "win:w", "the last one: the one above")
    }

    /// The mini window hides none of those waiting in their windows, however many cards there are.
    func testWindowsDoNotTakeTheThreePlaces() {
        let s = state((1...5).map { card("c\($0)", $0) }, [waiting("w", 900)])
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.items.map(\.id), ["c1", "c2", "c3", "win:w"])
        XCTAssertEqual(m.moreCards, 2)
    }

    /// A notification about the fifth one: it is in the list and open.
    @MainActor func testNotificationOpensItsOwnCard() {
        let s = state((1...5).map { card("c\($0)", $0) } + [card("plan", 9, here: false)])
        let sel = MiniSelection()
        let c5 = s.mini.cards.first { $0.id == "c5" }!
        sel.open(c5, in: s)
        let m = MiniModel(s, now: now, picked: sel.picked, allCards: sel.allCards)
        XCTAssertTrue(m.items.contains { $0.id == "c5" })
        XCTAssertEqual(m.open, "c5")
        XCTAssertNil(sel.page)
        sel.reset()
        sel.open(s.mini.cards.first { $0.id == "c2" }!, in: s)
        XCTAssertFalse(sel.allCards, "among the three: the rest stay folded")
        sel.open(s.mini.cards.first { $0.id == "plan" }!, in: s)
        XCTAssertEqual(sel.page, .card("plan"), "its full text needs a page")
    }

    /// “Done, one step left” is gone (the computer no longer guesses merges
    /// from git): committed tasks are listed with the others, nothing in a “one step left” list.
    func testNothingIsHalfwayAnyMore() {
        func t(_ id: String, _ min: Int) -> String {
            #"{"id":"\#(id)","name":"\#(id)","project":"p","stage":"committed","busy":false,"window":"open","tier":"ask","last_activity":"\#(iso(min))"}"#
        }
        XCTAssertEqual(TasksModel(state([], [t("new", 1), t("old", 90)]), now: now).halfway.map(\.id), [])
    }
}

/// The notification's own way in, with the app's real windows (1.5, 1.6; a click on the system's banner
/// calls `noteClicked` with the card in it).
@MainActor
final class NotificationClickTests: XCTestCase {
    func testWithTheMainWindowOpenAndWithout() throws {
        let app = AppDelegate()
        let before = app.store.ui
        defer { app.store.show(before); app.mini.reset() }
        app.store.show(state((1...5).map { card("c\($0)", $0) } + [card("plan", 9, here: false)]))
        // Open, on another page: Home goes to that card; the mini window stays away.
        app.openMain(page: "settings", task: nil, card: nil)
        let jumps = app.route.jump
        app.noteClicked("com.apple.UNNotificationDefaultActionIdentifier", card: "c5")
        XCTAssertEqual(app.route.page, "decide")
        XCTAssertEqual(app.route.card, "c5")
        XCTAssertEqual(app.route.jump, jumps + 1)
        XCTAssertFalse(app.miniShown)
        // “Main window” in the mini window: Home goes to the latest, whatever was open there.
        app.openMain(page: "decide", task: nil, card: nil)
        XCTAssertNil(app.route.card)
        XCTAssertEqual(app.route.jump, jumps + 2)
        // Not open: the mini window, that card open in it although it is the fifth.
        app.closeMain()
        app.noteClicked("com.apple.UNNotificationDefaultActionIdentifier", card: "c5")
        XCTAssertEqual(app.route.jump, jumps + 2, "the main window is left alone")
        XCTAssertEqual(MiniModel(app.store.ui, now: now, picked: app.mini.picked, allCards: app.mini.allCards).open, "c5")
        app.noteClicked("com.apple.UNNotificationDefaultActionIdentifier", card: "plan")
        XCTAssertEqual(app.mini.page, .card("plan"))
    }
}

/// Where the mini window's list stands: opened from the menu bar always at its very
/// top, whatever it was scrolled to and whatever came while it was closed; something coming in while it is
/// looked at moves nothing in sight and opens nothing.
@MainActor
final class MiniTopTests: XCTestCase {
    private let sel = MiniSelection()
    private let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
    private var window: NSWindow!

    private func open(_ s: UIState) {
        Seen.shared.mini = true
        store.show(s)
        let host = NSHostingView(rootView: MiniView(store: store, sel: sel, nav: MiniNav(answer: { _, _, _ in }, open: { _, _, _ in }, dismissHint: {})))
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: MiniMetrics.width, height: 640), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        wait()
    }
    private func wait(_ s: TimeInterval = 1) {
        let end = Date().addingTimeInterval(s)
        while Date() < end {
            window.contentView?.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        }
    }
    private func scroll(_ v: NSView?) -> NSScrollView? {
        guard let v else { return nil }
        if let s = v as? NSScrollView { return s }
        for c in v.subviews { if let s = scroll(c) { return s } }
        return nil
    }
    private func y() throws -> CGFloat {
        let s = try XCTUnwrap(scroll(window.contentView), "the list scrolls")
        return s.contentView.bounds.minY + s.contentInsets.top
    }
    private func drag(to y: CGFloat) throws {
        let s = try XCTUnwrap(scroll(window.contentView))
        s.contentView.scroll(to: NSPoint(x: 0, y: y))
        s.reflectScrolledClipView(s.contentView)
        wait(0.3)
        XCTAssertGreaterThan(try self.y(), 100, "scrolled down")
    }
    private let tasks = (1...5).map { waiting("w\($0)", 100 + $0) }
    private func cards(_ new: Int...) -> [String] { new.map { card("n\($0)", $0) } + (1...3).map { card("c\($0)", $0 + 30) } }

    override func tearDown() { Seen.shared.mini = true; window?.contentView = nil }

    func testOpensAtTheTop() throws {
        open(state(cards(), tasks))
        XCTAssertEqual(try y(), 0, accuracy: 1)
        // Scrolled down, closed, opened again.
        try drag(to: 200)
        sel.reset()
        wait()
        XCTAssertEqual(try y(), 0, accuracy: 1, "not where it was left")
        // Something came while it was closed.
        try drag(to: 200)
        Seen.shared.mini = false
        store.show(state(cards(5), tasks))
        wait()
        XCTAssertNil(sel.picked)
        XCTAssertEqual(sel.jump, 0, "closed: it goes nowhere")
        sel.reset()
        Seen.shared.mini = true
        wait()
        XCTAssertEqual(try y(), 0, accuracy: 1)
        // Come while closed, seen by the view only as it opens.
        try drag(to: 200)
        store.show(state(cards(2, 5), tasks))
        sel.reset()
        wait()
        XCTAssertEqual(sel.jump, 0)
        XCTAssertEqual(try y(), 0, accuracy: 1)
    }

    /// What is looked at stays, the new one goes on top (before that it jumped to the new one).
    func testComingInWhileOpen() throws {
        open(state(cards(), tasks))
        XCTAssertEqual(sel.kept, "c1", "the first one is open")
        // Looked at from the top: what comes in shows there, and does not take the open one's place.
        store.show(state(cards(5), tasks))
        wait()
        XCTAssertEqual(try y(), 0, accuracy: 1)
        XCTAssertEqual(sel.model(store.ui, now: now).open, "c1")
        XCTAssertNil(sel.picked)
        // Scrolled down: what is in sight stays where it is.
        // Far enough for two of them in French and Spanish too, where the status card has a line more.
        try drag(to: 240)
        let before = try tops()
        store.show(state(cards(2, 5), tasks))
        wait()
        let after = try tops()
        let seen = before.filter { $0.value > 60 && $0.value < 500 }.keys
        XCTAssertGreaterThan(seen.count, 1, "rows in sight: \(before)")
        for k in seen { XCTAssertEqual(try XCTUnwrap(after[k], "\(k) is still there"), before[k]!, accuracy: 1.5, "\(k) moved") }
        XCTAssertGreaterThan(try y(), 250, "more above it now")
        // For a notification: the one it is about, in sight.
        sel.reset()
        sel.open(store.ui.mini.cards.first { $0.id == "c3" }!, in: store.ui)
        wait()
        XCTAssertGreaterThan(try y(), 50, "further down: gone to")
        XCTAssertEqual(sel.model(store.ui, now: now).open, "c3")
    }

    /// One solid orange button. A suggestion open, what waits is closed; a card picked, the suggestion is.
    func testOneThingIsOpen() {
        let batch = #"{"batch_id":"b","suggestions":[{"item_id":"1","stable_key":"k1","title":"a","action_kind":"can_run"}]}"#
        let s = UIState.decode(Data(#"{"mini":{"cards":[\#(card("c1", 1)),\#(card("c2", 2))],"daily":{"pending":1,"batch":\#(batch)}}}"#.utf8))
        XCTAssertEqual(sel.model(s, now: now).open, "c1")
        sel.suggestion = "k1"
        XCTAssertNil(sel.model(s, now: now).open)
        sel.pick("c2")
        XCTAssertNil(sel.suggestion)
        XCTAssertEqual(sel.model(s, now: now).open, "c2")
        sel.suggestion = "gone"
        XCTAssertEqual(sel.model(s, now: now).open, "c2", "one that left the list closes nothing")
    }

    /// Where each task's name stands in the window (from its top).
    private func tops() throws -> [String: CGFloat] {
        var v: CFTypeRef?
        _ = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute as CFString, &v)
        window.contentView?.layoutSubtreeIfNeeded()
        var out: [String: CGFloat] = [:]
        func walk(_ e: Any, _ depth: Int) {
            guard depth < 40, let o = e as? NSObject else { return }
            func ax(_ k: String) -> Any? { o.responds(to: NSSelectorFromString(k)) ? o.value(forKey: k) : nil }
            if (ax("accessibilityRole") as? String) == NSAccessibility.Role.button.rawValue, let f = (ax("accessibilityFrame") as? NSValue)?.rectValue,
               let t = ax("accessibilityLabel") as? String, let name = t.split(whereSeparator: { " ,，、".contains($0) }).map(String.init).first(where: { $0.hasPrefix("w") && $0.count == 2 }) {
                out[name] = window.frame.maxY - f.maxY
            }
            for c in ax("accessibilityChildren") as? [Any] ?? [] { walk(c, depth + 1) }
        }
        walk(window.contentView!, 0)
        return out
    }
}

@MainActor
final class DraftTests: XCTestCase {
    /// Words on a card and in a task's box are there again after the page went somewhere else.
    func testPicksAndWordsStayWithTheirCard() {
        Drafts.shared.card["c1"] = ("先别合", "own")  // zh-ok: Chinese UI text
        var p = PartsAnswer()
        p.pick(0, "o1", multi: true)
        p.pick(0, "o3", multi: true)
        Drafts.shared.parts["c2"] = p
        Drafts.shared.task["t1"] = "再改一下"  // zh-ok: Chinese UI text
        defer { Drafts.shared.card = [:]; Drafts.shared.parts = [:]; Drafts.shared.task = [:] }
        XCTAssertEqual(Drafts.shared.card["c1"]?.text, "先别合")  // zh-ok: Chinese UI text
        XCTAssertNil(Drafts.shared.card["c2"])
        XCTAssertEqual(Drafts.shared.parts["c2"]?.picks, [0: ["o1", "o3"]])
    }
}

@MainActor
final class TerminalFitTests: XCTestCase {
    private func fit(_ tabs: Int, ours: Bool = true, hidden: Bool, auto: Bool = true, asked: Bool = false) -> TerminalDock.Fit {
        TerminalDock.fit(tabs: tabs, ours: ours, hidden: hidden, auto: auto, asked: asked)
    }

    /// The number at “Terminal”: every tab open, one dragged out included, one closed not.
    @MainActor func testTheNumberCountsEveryTabOpen() {
        let x = Terminals.shared, one = { (id: String) in Session(id: id, cwd: "/", pid: nil, busy: true, place: .terminal) }
        defer { x.pose([:], tabs: []) }
        x.pose(["t1": one("a"), "t2": one("b"), "t3": one("c")], tabs: ["t1", "t2"])
        XCTAssertEqual(x.count, 2)
        XCTAssertEqual(x.unopened, ["t3"])
        let g = x.split("t2")
        XCTAssertEqual(x.tabs(g), ["t2"])
        XCTAssertEqual(x.count, 2, "on its own it still counts")
        x.hide("t2")
        XCTAssertEqual(x.count, 1)
        XCTAssertEqual(x.unopened, ["t2", "t3"])
    }

    func testOnlyThereWithSomethingInIt() {
        XCTAssertEqual(fit(0, hidden: false), .away, "the last tab went")
        XCTAssertEqual(fit(0, hidden: true), .stay)
        XCTAssertEqual(fit(0, hidden: false, asked: true), .stay, "opened by hand while empty: it stays")
        XCTAssertEqual(fit(1, hidden: true), .up, "a task started from CouchShip")
        XCTAssertEqual(fit(1, hidden: true, auto: false), .stay, "put away by hand: only the number goes up")
        XCTAssertEqual(fit(1, ours: false, hidden: true), .stay, "what runs on a schedule does not bring it up")
        XCTAssertEqual(fit(2, hidden: false), .stay)
    }

    /// All nine (including “Phones”) and “＋” fit the lowest window, and the items are as before in a usual one.
    func testRailFits() {
        XCTAssertEqual(Rail.each(808), 58)
        for tall: CGFloat in [508, 548, 628] {
            let h = Rail.each(tall)
            XCTAssertLessThanOrEqual(h * 9 + 93, tall + 0.5, "at \(tall)")
            XCTAssertGreaterThanOrEqual(h, 46, "icon 24 and words 13 whole")
        }
    }
}

final class LoginItemTests: XCTestCase {
    private func auto(done: Bool = false, _ status: SMAppService.Status = .notRegistered, screen: String = "mini",
                      path: String = "/Applications/CouchShip.app", test: Bool = false) -> LoginItem.Auto {
        LoginItem.auto(done: done, status: status, screen: screen, path: path, test: test)
    }

    func testOnByItselfOnce() {
        XCTAssertEqual(auto(), .turnOn)
        XCTAssertEqual(auto(path: NSHomeDirectory() + "/Applications/CouchShip.app"), .turnOn)
        XCTAssertEqual(auto(done: true), .no, "turned off later: it stays off, after updates too")
        XCTAssertEqual(auto(.enabled), .done)
        XCTAssertEqual(auto(.requiresApproval), .done, "turned off in System Settings")
        for s in ["", "checking", "APD0", "APD3"] { XCTAssertEqual(auto(screen: s), .no, "the first steps come first: \(s)") }
        XCTAssertEqual(auto(path: "/private/tmp/DerivedData/Build/Products/Debug/CouchShip.app"), .no)
        XCTAssertEqual(auto(test: true), .no)
    }
}

final class OwnWordsTests: XCTestCase {
    private func shown(_ text: String, via: String = "phone", who: String = "you") -> String {
        { () -> String in var m = Message(who: who, text: text, at: nil); m.via = via; return m.shownText }()
    }

    /// 4.6: a button of ours shows as the button, what the person wrote stays as written.
    func testButtonsShowTheirOwnWords() {
        XCTAssertEqual(shown("Go ahead and commit these changes."), L("closing.app.commit"))
        XCTAssertEqual(shown("Go ahead and open a pull request for this branch."), L("closing.app.create_pr"))
        XCTAssertEqual(shown("Merge perf-home into main."), L("closing.app.merge %@", "main"))
        XCTAssertEqual(shown("Merge perf-home into main.", via: "pc"), "Merge perf-home into main.", "typed on the computer")
        XCTAssertEqual(shown("Merge the two lists into one. Then test."), "Merge the two lists into one. Then test.")
        XCTAssertEqual(shown("Go ahead and commit these changes.", who: "claude"), "Go ahead and commit these changes.")
    }
}

/// Pictures of what the sweep cannot lay out: the terminals with none open, with one being closed, the
/// rail's numbers; light and dark. `CS_LAYOUT_DIR` as for the sweep.
@MainActor
final class LatestFirstPictures: XCTestCase {
    private var dir: String? { ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] }

    private func draw(_ name: String, _ size: CGSize, dark: Bool = false, _ v: some View) throws {
        guard let dir else { return }
        let host = NSHostingView(rootView: v.frame(width: size.width, height: size.height).background(Color.csPage).foregroundStyle(Color.csText))
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        w.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        w.contentView = host
        for _ in 0..<4 { host.layoutSubtreeIfNeeded(); RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let lang = Bundle.main.preferredLocalizations.first ?? "?"
        let url = URL(fileURLWithPath: "\(dir)/\(lang)/o1203-\(name)\(dark ? "-dark" : "").png")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try rep.representation(using: .png, properties: [:])?.write(to: url)
    }

    func testPictures() throws {
        let t = #"{"id":"t1","name":"每日建议","project":"couchship","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(ISO8601DateFormatter().string(from: .now))"}"#  // zh-ok: Chinese UI text
        let t2 = t.replacingOccurrences(of: "t1", with: "t2").replacingOccurrences(of: "每日建议", with: "移动应用 UI 调整方案")  // zh-ok: Chinese UI text
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(state([], [t, t2]))
        let route = MainRoute()
        defer { Terminals.shared.pose([:], tabs: []); TerminalDock.shared.pose(nil); TerminalDock.shared.pose(.hidden, page: 540) }
        TerminalDock.shared.pose(.right, page: 540)
        let one = { (id: String) in Session(id: id, cwd: "/", pid: nil, busy: true, place: .terminal) }
        for dark in [false, true] {
            Terminals.shared.pose([:], tabs: [])
            try draw("empty", CGSize(width: 640, height: 560), dark: dark, TerminalBlock(store: store, group: 0))
            Terminals.shared.pose(["t1": one("a"), "t2": one("b")], tabs: [])
            try draw("empty-two", CGSize(width: 640, height: 560), dark: dark, TerminalBlock(store: store, group: 0))
            Terminals.shared.pose(["t1": one("a"), "t2": one("b")], tabs: ["t1", "t2"])
            for (n, x) in [("close", TerminalDock.Shutting(task: "t2", group: 0, waits: false)), ("close-waits", .init(task: "t2", group: 0, waits: true)),
                           ("close-stopping", .init(task: "t2", group: 0, waits: false, stopping: true)), ("close-failed", .init(task: "t2", group: 0, waits: false, failed: true))] {
                TerminalDock.shared.pose(x)
                try draw(n, CGSize(width: 640, height: 480), dark: dark, TerminalBlock(store: store, group: 0))
                if n == "close" { try draw("close-narrow", CGSize(width: TerminalDock.minBlock, height: 480), dark: dark, TerminalBlock(store: store, group: 0)) }
            }
            TerminalDock.shared.pose(nil)
            let s = Suggestion(id: "s1", stableKey: "k1", title: "给断线重发补一次丢包的测试", why: "你昨天问过「丢包的情况还没测吧」，到现在确实还没测", detail: "照 30% 丢包跑一遍，坏了就修。",  // zh-ok: Chinese UI text
                               basis: [], actionKind: "start", requiresHuman: false, projectKey: nil, cost: nil, batchId: "b1")
            let tell = SuggestionDetail(store: store, item: .suggestion(s), project: "couchship", go: SuggestionGo(start: {}), act: { _ in })
            try draw("tell", CGSize(width: 442, height: 900), dark: dark, tell)
            Drafts.shared.tell["k1"] = "这个客户已经不做了"  // zh-ok: Chinese UI text
            try draw("tell-kept", CGSize(width: 442, height: 900), dark: dark, tell)
            Drafts.shared.tell["k1"] = nil
            try draw("short-field", CGSize(width: 360, height: 90), dark: dark, TextField("", text: .constant("办公室的 MacBook Pro")).modifier(ShortField()).padding(16))  // zh-ok: Chinese UI text
            for (n, badge, tabs, tall) in [("rail-1", 3, 1, 640), ("rail-12", 12, 12, 640), ("rail-99", 120, 100, 640), ("rail-low", 3, 5, 508), ("rail-none", 0, 0, 548)] as [(String, Int, Int, CGFloat)] {
                var s = state([], [])
                s.badge = badge
                store.show(s)
                let ids = (0..<tabs).map { "x\($0)" }
                Terminals.shared.pose(Dictionary(uniqueKeysWithValues: ids.map { ($0, one($0)) }), tabs: ids)
                try draw(n, CGSize(width: 108, height: tall + 20), dark: dark, Rail(store: store, route: route).padding(10))
            }
            store.show(state([], [t, t2]))
        }
    }
}
