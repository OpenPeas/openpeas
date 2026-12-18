// The money on a task's last line stays whole, Home's lists and what opens
// over them, suggestions handled on the page keeping their line.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

private let now = ISO.date("2026-12-01T10:20:00.000Z")!

private func task(_ id: String, stage: String = "doing", busy: Bool = false, extra: String = "") -> String {
    #"{"id":"\#(id)","name":"任务 \#(id)","project":"p","stage":"\#(stage)","busy":\#(busy),"window":"open","tier":"ask","last_activity":"2026-12-01T10:19:00.000Z"\#(extra)}"#  // zh-ok: Chinese UI text
}

private let batch = #"""
{"batch_id":"b1","day":"2026-12-01","status":"ok","suggestions":[
 {"item_id":"s1","stable_key":"k1","title":"one","action_kind":"can_run"},
 {"item_id":"s2","stable_key":"k2","title":"two","action_kind":"cannot_help"},
 {"item_id":"s3","stable_key":"k3","title":"three","action_kind":"can_run","taken":"ignore"},
 {"item_id":"s4","stable_key":"k4","title":"four","action_kind":"can_run"},
 {"item_id":"s5","stable_key":"k5","title":"five","action_kind":"can_run"}],"revisit":[]}
"""#

private func state(cards: String = "", tasks: [String], daily: Bool = true) -> UIState {
    let d = daily ? #","daily":{"pending":4,"batch":\#(batch)}"# : ""
    return UIState.decode(Data(#"{"badge":0,"mini":{"cards":[\#(cards)],"tasks":[\#(tasks.joined(separator: ","))]\#(d)}}"#.utf8))
}

@MainActor
final class OptimizeTests: XCTestCase {
    // MARK: Home

    /// The lists hold what they should: “Working on it” and “Saved” eight each before “All”, the suggestions all.
    func testHomeLists() {
        let s = state(tasks: [task("h1", stage: "committed"), task("h2", stage: "released", extra: #","release_check":true"#), task("h3", stage: "committed"),
                              task("h4", stage: "committed"), task("r1", busy: true), task("r2", busy: true), task("d1")])
        let h = HomeModel(s)
        XCTAssertEqual(h.running.map(\.id), ["r1", "r2"])
        // “Recent tasks”: the “Tasks” page's own rows (what runs by itself folded the same), less what is
        // already above, by when each last began to work
        let rows = Set(TasksModel(s, now: .now).rows.map(\.id))
        XCTAssertTrue(h.recent.allSatisfy { rows.contains($0.id) && $0.id != "r1" && $0.id != "r2" })
        XCTAssertEqual(h.recent.count, min(10, rows.subtracting(["r1", "r2"]).count), "ten (was five)")
        XCTAssertEqual(h.suggestions.map(\.stableKey), ["k1", "k2", "k4", "k5"], "one handled already is not offered again")
        XCTAssertEqual(HomeModel.runShow, 5, "运行中 five, the rest after 「还有 {N} 件」 (was eight and 「全部」)")  // zh-ok: Chinese UI text
        XCTAssertEqual(PageHost.kind("tasks"), "tasks", "「全部」 of 最近的任务 goes to 「任务」")  // zh-ok: Chinese UI text
    }

    /// A thing is there once. What asks something is not among those at work, nor among those done; put off
    /// counts as asking.
    func testAThingIsThereOnce() {
        let ask = { (t: String, later: Bool) in #"{"id":"c\#(t)","kind":"question","task_id":"\#(t)","question":"?","options":[],"answer_here":true\#(later ? #","later":true"# : "")}"# }
        let iw = #","waiting_in_window":true,"in_window":{"waits_for":"input","place":"terminal","since":"2026-12-01T10:00:00.000Z"}"#
        let s = state(cards: [ask("a", false), ask("b", true), ask("h1", false)].joined(separator: ","),
                      tasks: [task("a", busy: true), task("b", busy: true), task("w", busy: true, extra: iw), task("r", busy: true),
                              task("h1", stage: "committed"), task("h2", stage: "committed")])
        let h = HomeModel(s), m = MiniModel(s, now: now)
        XCTAssertEqual(DecideModel(s).items.map(\.taskId).sorted(), ["a", "h1", "w"])
        XCTAssertEqual(DecideModel.later(s).map(\.taskId), ["b"])
        XCTAssertEqual(h.running.map(\.id), ["r"])
        XCTAssertFalse(h.recent.contains { ["a", "h1", "w", "r"].contains($0.id) }, "what waits or is at work is not in 「最近的任务」 too")  // zh-ok: Chinese UI text
        XCTAssertEqual(m.running.map(\.id), ["r"])
        XCTAssertEqual(m.items.map(\.taskId).sorted(), ["a", "h1", "w"])
    }

    /// What was clicked is open over the list while it is there; nothing clicked, the list.
    func testWhatOpensOverTheList() {
        let s = state(tasks: [task("r1", busy: true), task("r2", busy: true)]), h = HomeModel(s)
        XCTAssertNil(HomeModel.over(nil, s, h))
        XCTAssertEqual(HomeModel.over("task:r2", s, h), .task("r2"))
        XCTAssertEqual(HomeModel.over("sugg:k2", s, h), h.suggestions.first { $0.stableKey == "k2" }.map(HomeModel.Over.suggestion))
        XCTAssertNil(HomeModel.over("task:gone", s, h), "a task that left: back to the list")
        XCTAssertNil(HomeModel.over("sugg:k3", s, h), "a suggestion handled meanwhile too")
    }

    /// with nothing at all, no list has anything (only the usage and one “New task” card show).
    func testHomeEmpty() {
        let h = HomeModel(state(tasks: [], daily: false))
        XCTAssertTrue(h.recent.isEmpty && h.running.isEmpty && h.suggestions.isEmpty)
        XCTAssertTrue(DecideModel(state(tasks: [], daily: false)).items.isEmpty)
    }

    /// what the mini window and the menu open (`openMain(page: "decide", card:)`) lands on Home
    /// with that card picked, nothing else picked over it; the rail's first item is “Home”, a house.
    func testOpeningLandsOnHomeWithTheCard() {
        let r = MainRoute()
        r.pick = "task:t1"
        r.go("decide", card: "c9")
        XCTAssertEqual(r.page, "decide")
        XCTAssertEqual(r.card, "c9")
        XCTAssertNil(r.pick, "a new opening clears what was picked before")
        XCTAssertEqual(PageHost.kind("decide"), "decide")
        XCTAssertEqual(Rail.top.first?.key, "rail.home")
        XCTAssertEqual(Rail.top.first?.symbol, "house")
        XCTAssertNotEqual(L("rail.home"), L("mini.decide"), "「等你决定」 is not the page's name any more")  // zh-ok: Chinese UI text
    }

    // MARK: a handled suggestion keeps its line

    /// handled on the page, it leaves the cards and its line (with “Undo”) stays: nothing
    /// takes it away after a few seconds (the main window keeps it).
    func testHandledSuggestionKeepsItsLine() {
        let s = state(tasks: [])
        let acted = ["k1": Acted(action: "ignore", title: "one", item: "s1", batch: "b1")]
        let h = HomeModel(s, acted: Set(acted.keys))
        XCTAssertFalse(h.suggestions.contains { $0.stableKey == "k1" }, "no card for it")
        XCTAssertEqual(h.lines(acted).map(\.key), ["k1"], "its line is there; one handled before is not listed")
    }

    /// The lines come from the computer's `taken`, as on “Today”: leaving Home (nothing kept on
    /// the page) and coming back, the handled one still has its line, which can be taken back.
    /// The line goes after 4 seconds everywhere: coming back, one handled before has no
    /// line and no card.
    func testHandledLineSurvivesLeavingHome() throws {
        let back = HomeModel(state(tasks: []))
        XCTAssertEqual(back.lines([:]).map(\.key), [], "handled before (taken: ignore): no line, no card")
        XCTAssertFalse(back.suggestions.contains { $0.stableKey == "k3" })
    }

    // MARK: “What you did”

    /// The block's title follows the switch; “Go live” is “Publish a new version” everywhere but Chinese.
    func testRecapTitleFollowsTheSwitch() throws {
        let cal = Calendar.current
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        let yday = f.string(from: cal.date(byAdding: .day, value: -1, to: .now)!)
        let older = f.string(from: cal.date(byAdding: .day, value: -4, to: .now)!)
        func recap(_ day: String) -> Recap {
            Recap(.obj(["periods": .obj([
                "day": .obj(["from": .str(day), "to": .str(day)]),
                "week": .obj(["from": .str(older), "to": .str(f.string(from: .now))]),
                "all": .obj(["from": .str(older), "to": .str(f.string(from: .now))]),
            ])]))!
        }
        var k: RecapPeriod.Kind? = nil
        let b = RecapBlock(recap: recap(yday), period: Binding(get: { k }, set: { k = $0 }), picked: nil, pick: { _ in }, dayWord: { $0 })
        XCTAssertEqual(b.title(b.recap.period(.day)!), L("recap.titleYesterday"))
        XCTAssertEqual(b.title(b.recap.period(.week)!), L("recap.titleWeek"))
        XCTAssertEqual(b.title(b.recap.period(.all)!), L("recap.titleAll"))
        let o = RecapBlock(recap: recap(older), period: Binding(get: { k }, set: { k = $0 }), picked: nil, pick: { _ in }, dayWord: { $0 })
        XCTAssertEqual(o.title(o.recap.period(.day)!), L("recap.titleOn %@", Recap.date(older)))
        XCTAssertNotEqual(L("recap.titleWeek"), L("recap.titleAll"))
    }

    /// Numbers as the app's language writes them, not the Mac's region.
    func testNumbersInTheLanguagesWay() {
        XCTAssertEqual(Fmt.num(1204, locale: Locale(identifier: "fr")).unicodeScalars.filter { CharacterSet.decimalDigits.contains($0) }.count, 4)
        XCTAssertTrue(Fmt.num(1204, locale: Locale(identifier: "fr")).contains("\u{202F}") || Fmt.num(1204, locale: Locale(identifier: "fr")).contains("\u{00A0}"), "1 204 in French")
        XCTAssertEqual(Fmt.num(3.5, digits: 1, locale: Locale(identifier: "fr")), "3,5")
        XCTAssertEqual(Fmt.num(3.5, digits: 1, locale: Locale(identifier: "es")), "3,5")
        XCTAssertEqual(Fmt.num(1204, locale: Locale(identifier: "en")), "1,204")
        XCTAssertEqual(Fmt.num(3.0, digits: 1, locale: Locale(identifier: "en")), "3", "no 「.0」")
        XCTAssertEqual(Recap.count(1204), Fmt.num(1204), "the recap's counts go through the language's way")
    }

    /// A row of “What you did” opens its task by its id even when the task list does not have it;
    /// the computer answering with nothing for it (record cleared) is told apart from a task it has.
    func testRecapTaskClearedOrKept() {
        let cleared = UIState.decode(Data(#"{"mini":{"tasks":[]},"main":{"page":"task","task_id":"t9","detail":{"task_id":"t9"},"diff":{"task_id":"t9","files":[],"error":"no_folder"}}}"#.utf8))
        XCTAssertTrue(TasksPage.cleared(cleared, "t9"))
        let kept = UIState.decode(Data(#"{"mini":{"tasks":[]},"main":{"page":"task","task_id":"t9","detail":{"task_id":"t9","started_at":"2026-11-28T09:00:00.000Z","messages":[{"who":"claude","text":"好了","at":"2026-11-28T10:00:00.000Z"}]},"diff":{"task_id":"t9","files":[],"error":"no_folder"}}}"#.utf8))  // zh-ok: Chinese UI text
        XCTAssertFalse(TasksPage.cleared(kept, "t9"), "kept on this computer though not in the task list: its page opens")
        let notYet = UIState.decode(Data(#"{"mini":{"tasks":[]},"main":{"page":"today"}}"#.utf8))
        XCTAssertFalse(TasksPage.cleared(notYet, "t9"), "not answered yet: not called cleared")
        let r = MainRoute()
        r.todayReturn = ("recap:done", "week")
        r.go("task", task: "t9")
        XCTAssertNotNil(r.todayReturn, "kept while on the task")
        r.go("usage")
        XCTAssertNil(r.todayReturn, "dropped going elsewhere")
    }

    // MARK: the money stays whole

    /// In a line too short for all of it, “Usage …” gives way and “$243.10” is whole, at the right edge.
    func testMoneyStaysWholeWhenUsageIsCut() throws {
        let t = try XCTUnwrap(TaskItem.decodeOne(#"{"id":"t1","name":"a","project":"p","model_label":"Opus 5.5","usage":{"tokens":96900000000,"usd":243.1}}"#))
        let money = t.usageMoney ?? ""
        XCTAssertEqual(money, "$243.10")
        for width: CGFloat in [150, 190, 230] {
            let size = CGSize(width: width, height: 60)
            let host = NSHostingView(rootView: CostLine(t).frame(width: width, alignment: .leading).frame(width: width, height: 60, alignment: .topLeading))
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            var v: CFTypeRef?
            _ = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute as CFString, &v)
            var frames: [(String, CGRect)] = []
            collect(host, into: &frames)
            let m = try XCTUnwrap(frames.first { $0.0 == money }, "\(width): the money is there")
            let need = (money as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 13)]).width   // money and usage use the same font
            XCTAssertGreaterThanOrEqual(m.1.width + 1, need, "\(width): 「\(money)」 whole (\(m.1.width) for \(need))")
            XCTAssertEqual(m.1.maxX - host.window!.frame.minX, width, accuracy: 1.5, "\(width): at the right edge, so that the money of one card stands under the next")
            let u = frames.first { $0.0 == t.usageShort }
            if let u { XCTAssertLessThanOrEqual(u.1.maxX, m.1.minX + 1, "\(width): the usage ends before the money") }
            window.contentView = nil
        }
    }

    // MARK: the core's real recap

    /// The `daily.recap` the core sends (a copy of its test output): the three stretches decode, the
    /// money is a decimal, and what was answered on the phone comes out in words.
    func testRealRecapFromTheCore() throws {
        let j = UIState.decode(Data(#"{"main":{"page":"today","recap":{"day":"2026-11-30","gap_days":[],"items":[{"done":true,"name":"任务 t2","project":"proj","task_ref":"t2"}],"periods":{"all":{"detail_from":"2026-11-20","from":"2026-11-20","lists":{"auto":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2","text":"git status"}],"claude":[{"min":30,"name":"b","project":"proj","task_ref":"t2"}],"commands":[{"n":1,"name":"a","project":"proj","task_ref":"t1"}],"done":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"files":[{"added":8,"files":3,"name":"b","project":"proj","removed":4,"task_ref":"t2"},{"added":2,"files":1,"name":"a","project":"proj","removed":1,"task_ref":"t1"}],"merges":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"phone":[{"at":"2026-12-01T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2","text":"allow"}],"releases":[],"usage":[{"name":"b","project":"proj","task_ref":"t2","tokens":1000,"usd":1.25}]},"stats":{"auto":1,"claude_min":30,"commands":1,"done":1,"files":4,"lines_added":10,"lines_removed":5,"merges":1,"phone":1,"releases":0,"tokens":1000,"usd":1.25},"to":"2026-12-01"},"day":{"from":"2026-11-30","lists":{"auto":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2","text":"git status"}],"claude":[],"commands":[],"done":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"files":[{"added":4,"files":2,"name":"b","project":"proj","removed":2,"task_ref":"t2"}],"merges":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"phone":[],"releases":[],"usage":[{"name":"b","project":"proj","task_ref":"t2","tokens":1000,"usd":1.25}]},"stats":{"auto":1,"claude_min":0,"commands":0,"done":1,"files":2,"lines_added":4,"lines_removed":2,"merges":1,"phone":0,"releases":0,"tokens":1000,"usd":1.25},"to":"2026-11-30"},"week":{"from":"2026-11-25","lists":{"auto":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2","text":"git status"}],"claude":[{"min":30,"name":"b","project":"proj","task_ref":"t2"}],"commands":[],"done":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"files":[{"added":8,"files":3,"name":"b","project":"proj","removed":4,"task_ref":"t2"}],"merges":[{"at":"2026-11-30T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2"}],"phone":[{"at":"2026-12-01T10:00:00.000Z","name":"任务 t2","project":"proj","task_ref":"t2","text":"allow"}],"releases":[],"usage":[{"name":"b","project":"proj","task_ref":"t2","tokens":1000,"usd":1.25}]},"stats":{"auto":1,"claude_min":30,"commands":0,"done":1,"files":3,"lines_added":8,"lines_removed":4,"merges":1,"phone":1,"releases":0,"tokens":1000,"usd":1.25},"to":"2026-12-01"}},"stats":{"commits":0,"merges":1,"projects":0,"windows":0}}}}"#.utf8)).main  // zh-ok: Chinese UI text
        let r = try XCTUnwrap(TodayData(j).recap)
        XCTAssertEqual(r.periods.map(\.kind), [.day, .week, .all])
        let day = try XCTUnwrap(r.period(.day))
        XCTAssertEqual(day.stats.usd, 1.25)
        XCTAssertEqual(RecapMetric.usd.value(day), "$1.25")
        XCTAssertEqual(day.lists["done"]?.first?.taskRef, "t2")
        XCTAssertEqual(r.period(.all)?.detailFrom, "2026-11-20")
        XCTAssertEqual(RecapList.answered("allow"), L("recap.ans.allow"))
        XCTAssertEqual(RecapList.answered("deny"), L("recap.ans.deny"))
        XCTAssertEqual(RecapList.answered("merge"), L("recap.ans.merge"))
        XCTAssertEqual(RecapList.answered("改成「用邮箱收验证码」"), "改成「用邮箱收验证码」", "a pick's own words stay")  // zh-ok: Chinese UI text
    }

    private func collect(_ e: Any, into out: inout [(String, CGRect)], depth: Int = 0) {
        guard depth < 30, let o = e as? NSObject else { return }
        func ax(_ k: String) -> Any? { o.responds(to: NSSelectorFromString(k)) ? o.value(forKey: k) : nil }
        if (ax("accessibilityRole") as? String) == NSAccessibility.Role.staticText.rawValue,
           let text = (ax("accessibilityValue") as? String) ?? (ax("accessibilityLabel") as? String),
           let f = (ax("accessibilityFrame") as? NSValue)?.rectValue {
            out.append((text, f))
        }
        for c in ax("accessibilityChildren") as? [Any] ?? [] { collect(c, into: &out, depth: depth + 1) }
    }
}
