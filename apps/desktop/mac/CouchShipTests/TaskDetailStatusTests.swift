// A task's own page: where its changes stand, its conversation in one line of time, the one place that says what it does now, its steps; the same
// rules as the phone's screens/task tests.

import XCTest
@testable import CouchShip

private let now = ISO.date("2026-11-25T10:20:00.000Z")!
private func iso(_ min: Int) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60))) }

private func task(stage: String = "doing", busy: Bool = true, window: String = "open", extra: String = "") -> TaskItem {
    let json = #"{"id":"t1","name":"n","project":"p","stage":"\#(stage)","busy":\#(busy),"window":"\#(window)","tier":"ask","last_activity":"\#(iso(3))"\#(extra)}"#
    return try! JSONDecoder().decode(TaskItem.self, from: Data(json.utf8))
}

private func detail(commands: [(String, Int)] = [], running: [(String, Int)] = [], extra: String = "") -> Detail {
    let c = commands.map { #"{"command":"\#($0.0)","at":"\#(iso($0.1))"}"# }.joined(separator: ",")
    let r = running.map { #"{"command":"\#($0.0)","since":"\#(iso($0.1))"}"# }.joined(separator: ",")
    let json = #"{"task_id":"t1","commands":[\#(c)],"running":[\#(r)]\#(extra)}"#
    return try! JSONDecoder().decode(Detail.self, from: Data(json.utf8))
}

@MainActor
final class TaskDetailStatusTests: XCTestCase {
    func testWhereTheChangesStand() {
        let w = { (stage: String, busy: Bool, files: Int, copy: Bool) in Where.line(stage: stage, busy: busy, files: files, inCopy: copy) }
        XCTAssertEqual(w("doing", true, 3, true), L("where.busy %lld", 3))
        XCTAssertEqual(w("doing", false, 3, true), L("where.unfinished %lld", 3))
        XCTAssertEqual(w("doing", false, 2, false), L("where.direct %lld", 2))
        XCTAssertEqual(w("doing", true, 0, true), L("where.none"))
        XCTAssertEqual(w("no_change", false, 0, false), L("where.none"))
        XCTAssertNil(w("doing", false, 0, false), "right in the project with nothing unsaved: can't tell, so nothing")
        XCTAssertEqual(w("committed", false, 0, true), L("where.saved"), "改好了，都存好了 (no 还没合并)")  // zh-ok: Chinese UI text
        XCTAssertEqual(w("merged", false, 0, true), L("where.merged"))
        XCTAssertEqual(w("released", false, 0, true), L("where.released"))
        XCTAssertEqual(w("verified", false, 0, true), L("where.verified"))
    }

    /// One line says what it does now, with the clock running; stopped or closed, that and what saying something
    /// does. A turn that is done says so itself, in the conversation.
    func testOnePlaceSaysWhatItDoesNow() {
        // “Working · Running a command · 2 min 0 s”: the official names keep their “·”, the same words as on the cards and the phone.
        XCTAssertEqual(NowLines.line(detail(running: [("npm test", 2)]), task: task(), now: now), L("beat.runShort %@", L("dur.ms %lld %lld", 2, 0)))
        XCTAssertEqual(NowLines.line(detail(running: [("a", 2), ("b", 1)]), task: task(), now: now),
                       L("beat.runN %lld %@", 2, L("dur.ms %lld %lld", 2, 0)))
        let thinking = line(#"{"task_id":"t1","turn_started_at":"\#(iso(1))"}"#)
        XCTAssertEqual(NowLines.line(thinking, task: task(), now: now.addingTimeInterval(5)), L("beat.thinking %@", L("dur.ms %lld %lld", 1, 5)))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertTrue(NowLines.line(detail(running: [("npm test", 2)]), task: task(), now: now)?.hasPrefix("运行中 · 跑命令 · ") == true)  // zh-ok: Chinese UI text
            XCTAssertTrue(NowLines.line(thinking, task: task(), now: now)?.hasPrefix("运行中 · ") == true)  // zh-ok: Chinese UI text
            XCTAssertEqual(L("now.turnDone"), "已完成")  // zh-ok: Chinese UI text
            XCTAssertEqual(L("now.stopped"), "已停止")  // zh-ok: Chinese UI text
            XCTAssertEqual(L("now.closed"), "已关闭")  // zh-ok: Chinese UI text
        }
        // A turn that was stopped: “Stopped  worked 2 minutes” (as the phone; it was “This turn was stopped”).
        let stopped2 = Message(who: "note", text: "", at: now, kind: "turn", outcome: "stopped", ms: 120_000)
        XCTAssertEqual(Timeline.endLine(stopped2), Fmt.flat(L("end.stopped %@", Dur.rough(120))))
        XCTAssertEqual(Timeline.endLine(Message(who: "note", text: "", at: now, kind: "turn", outcome: "stopped")), L("end.stoppedQuick"))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual(Timeline.endLine(stopped2), "已停止  做了 " + Dur.rough(120))  // zh-ok: Chinese UI text
            XCTAssertEqual(L("end.stoppedQuick"), "已停止")  // zh-ok: Chinese UI text
        }
        XCTAssertNil(NowLines.line(thinking, task: task(busy: false), now: now))
        XCTAssertNil(NowLines.rest(thinking, task: task(busy: false)), "done: the line of the turn says it")
        for w in ["stopped", "closed", "collapsed"] { XCTAssertNil(NowLines.line(thinking, task: task(window: w), now: now), w) }
        let stopped = NowLines.rest(line(#"{"task_id":"t1","stopped_at":"\#(iso(3))"}"#), task: task(window: "stopped"))
        XCTAssertEqual(stopped?.title, L("now.stopped"))
        XCTAssertEqual(stopped?.hint, L("now.stoppedHint %@", Fmt.time.string(from: now.addingTimeInterval(-180))))
        XCTAssertNil(NowLines.rest(nil, task: task(busy: false, window: "collapsed")), "window put away: no 「窗口没开着」 block")  // zh-ok: Chinese UI text
        XCTAssertNil(NowLines.rest(nil, task: task(busy: false, window: "closed")))
        XCTAssertEqual(Dur.clock(3725), L("dur.hm %lld %lld", 1, 2))
    }

    // “Conversation and steps”: one line in time order.

    private func line(_ json: String) -> Detail {
        try! JSONDecoder().decode(Detail.self, from: Data(json.utf8))
    }

    func testStepsBetweenTwoSentencesFoldIntoOneLine() {
        let d = line(#"""
        {"task_id":"t1","turn_started_at":"\#(iso(20))",
         "messages":[{"who":"you","via":"phone","text":"fix it","at":"\#(iso(20))"},
                     {"who":"claude","mid":true,"text":"Let me look first.","at":"\#(iso(19))"},
                     {"who":"claude","text":"Done.","at":"\#(iso(5))"},
                     {"who":"note","kind":"turn","outcome":"done","ms":900000,"at":"\#(iso(5))"}],
         "commands":[{"command":"npm test","at":"\#(iso(10))","error":true},{"command":"npm test","at":"\#(iso(8))"}],
         "steps":[{"kind":"read","file":"a.ts","at":"\#(iso(18))"},{"kind":"read","file":"a.ts","at":"\#(iso(17))"},
                  {"kind":"read","file":"b.ts","at":"\#(iso(16))"},{"kind":"edit","file":"a.ts","at":"\#(iso(12))"}]}
        """#)
        let items = Timeline.build(d, busy: false, window: "open", running: [])
        guard items.count == 5 else { return XCTFail("\(items)") }
        guard case .message(let you, let queued) = items[0], you.who == "you", !queued else { return XCTFail("\(items[0])") }
        guard case .message(let mid, _) = items[1], mid.mid else { return XCTFail("\(items[1])") }
        guard case .fold(_, let steps) = items[2] else { return XCTFail("\(items[2])") }
        XCTAssertEqual(steps.map(\.kind), [.read, .read, .read, .edit, .run, .run], "in time order")
        XCTAssertEqual(Timeline.summary(steps).replacingOccurrences(of: L("fold.sep"), with: "|"),
                       [L("fold.run %lld", 2), L("fold.edit %lld", 1), L("fold.read %lld", 2)].joined(separator: "|").capFirst)
        XCTAssertEqual(steps.filter(\.error).count, 1)
        guard case .message(let last, _) = items[3], last.text == "Done." else { return XCTFail("\(items[3])") }
        guard case .end(let end) = items[4] else { return XCTFail("\(items[4])") }
        XCTAssertEqual(Timeline.endLine(end), Fmt.flat(L("end.done %@", L("dur.m %lld", 15))))
        // When: after twenty minutes of nothing (there are none here), not at every sentence.
        XCTAssertEqual(Timeline.marks(items, now: now).compactMap { $0 }.count, 1)
    }

    func testWhatRunsIsUnderTheConversationAndYourLastMessageSaysWhenItWaits() {
        let d = line(#"""
        {"task_id":"t1","turn_started_at":"\#(iso(10))",
         "messages":[{"who":"you","via":"pc","text":"add one more","at":"\#(iso(4))"}],
         "commands":[{"command":"npm test","at":"\#(iso(2))"}],
         "running":[{"command":"npm test","since":"\#(iso(2))"}],
         "steps":[{"kind":"agent","what":"research","at":"\#(iso(3))"}]}
        """#)
        let build = { (d: Detail, t: TaskItem) in Timeline.build(d, busy: t.busy, window: t.window, running: CommandsBlock.running(d, task: t)) }
        let items = build(d, task())
        guard case .message(_, let queued) = items.first else { return XCTFail("\(items)") }
        XCTAssertTrue(queued, "said while the turn that started earlier runs: it waits")
        XCTAssertEqual(items.count, 1, "what runs is said once, under the conversation")
        XCTAssertEqual(Timeline.live(d, task: task()).map(\.kind), [.run, .agent])
        // The turn that started after the message is doing it; not working: nothing under it.
        let started = line(#"{"task_id":"t1","turn_started_at":"\#(iso(4))","messages":[{"who":"you","text":"a","at":"\#(iso(4))"}]}"#)
        for t in [task(), task(busy: false)] {
            guard case .message(_, let q) = build(started, t).first else { return XCTFail() }
            XCTAssertFalse(q)
        }
    }

    /// Held at the end, whatever is measured later (a long change drawn line by line, pictures)
    /// puts it back at the last message; the person scrolling up lets go; back at the end by hand holds it again.
    func testHeldAtTheEndUntilThePersonScrollsUp() {
        let view: CGFloat = 600
        // Landed at the end of 5 000 points: the bottom edge is at the viewport's bottom.
        let landed = EndGeo(maxY: 600, height: 5000)
        // A long change's lines come into view: 3 000 points more, the end now below the viewport.
        var s = TaskDetailView.pinStep(pinned: true, was: landed, now: EndGeo(maxY: 3600, height: 8000), viewH: view)
        XCTAssertTrue(s.pinned); XCTAssertTrue(s.stick, "grew while held: back to the end")
        // Shorter (the trimmed copy replaced the kept one): back to the end too.
        s = TaskDetailView.pinStep(pinned: true, was: landed, now: EndGeo(maxY: 600, height: 4000), viewH: view)
        XCTAssertTrue(s.stick)
        // Same height, the bottom edge moved down the screen: the person scrolled up. Let go, nothing moves.
        s = TaskDetailView.pinStep(pinned: true, was: landed, now: EndGeo(maxY: 1400, height: 5000), viewH: view)
        XCTAssertFalse(s.pinned); XCTAssertFalse(s.stick)
        // Let go: what comes does not pull it down (“New activity” says so instead).
        s = TaskDetailView.pinStep(pinned: false, was: EndGeo(maxY: 1400, height: 5000), now: EndGeo(maxY: 1700, height: 5300), viewH: view)
        XCTAssertFalse(s.pinned); XCTAssertFalse(s.stick)
        // Scrolled back to the very end by hand: held again.
        s = TaskDetailView.pinStep(pinned: false, was: EndGeo(maxY: 900, height: 5000), now: EndGeo(maxY: 600, height: 5000), viewH: view)
        XCTAssertTrue(s.pinned)
        // Held and scrolled to the end (its own scroll): stays held.
        s = TaskDetailView.pinStep(pinned: true, was: EndGeo(maxY: 3600, height: 8000), now: EndGeo(maxY: 600, height: 8000), viewH: view)
        XCTAssertTrue(s.pinned); XCTAssertFalse(s.stick)
    }

    /// Scrolling up through a long change, its lines drawn as they come into view make it taller at the
    /// same moment; still the person scrolling up, let go, not pulled back to the end.
    func testScrollingUpWhileLinesAreDrawnLetsGo() {
        let view: CGFloat = 600
        let landed = EndGeo(maxY: 600, height: 5000)
        // Scrolled up 800 and 300 points of lines drawn above: the bottom edge moves 800 + 300 down, the height 300 up.
        let s = TaskDetailView.pinStep(pinned: true, was: landed, now: EndGeo(maxY: 1700, height: 5300), viewH: view)
        XCTAssertFalse(s.pinned); XCTAssertFalse(s.stick)
        // Grew at the end while held and not scrolled: still back to the end.
        let g = TaskDetailView.pinStep(pinned: true, was: landed, now: EndGeo(maxY: 900, height: 5300), viewH: view)
        XCTAssertTrue(g.pinned); XCTAssertTrue(g.stick)
        // The first measure (nothing before it) is not taken for scrolling up.
        let f = TaskDetailView.pinStep(pinned: true, was: EndGeo(), now: EndGeo(maxY: 5600, height: 5000), viewH: view)
        XCTAssertTrue(f.pinned)
    }

    /// When something was said stands in the middle only after twenty minutes of nothing, or on another day.
    func testTimesOnlyInTheMiddle() {
        let at = { (min: Int) in #"{"who":"claude","text":"a","at":"\#(iso(min))"}"# }
        let d = line(#"{"task_id":"t1","messages":[\#([60 * 30, 90, 80, 55, 40, 10].map(at).joined(separator: ","))]}"#)
        let m = Timeline.marks(Timeline.build(d, busy: false, window: "open", running: []), now: now)
        XCTAssertEqual(m.map { $0 != nil }, [true, true, false, true, false, true])
        XCTAssertEqual(m[1], Fmt.time.string(from: now.addingTimeInterval(-90 * 60)), "today: the time alone")
    }
}

private extension String {
    var capFirst: String { prefix(1).uppercased() + dropFirst() }
}

// Claude's window listed 6 steps and was on the 2nd; the mini window said
// only “Thinking · active just now”.
extension TaskDetailStatusTests {
    private func listed(_ steps: [(String, String)], at: Int = 1, turn: Int? = 24, busy: Bool = true) -> TaskItem {
        let items = steps.enumerated().map { #"{"id":"\#($0.offset + 1)","text":"\#($0.element.0)","status":"\#($0.element.1)"}"# }
            .joined(separator: ",")
        let since = turn.map { #","turn_since":"\#(iso($0))""# } ?? ""
        return task(busy: busy, extra: #",\#(since.dropFirst()),"checklist":{"items":[\#(items)],"at":"\#(iso(at))"}"#
            .replacingOccurrences(of: ",,", with: ","))
    }
    private func line(_ t: TaskItem) -> String { TaskState(t).plain.words }

    func testTheMiniWindowSaysTheStepLikeClaudesWindow() {
        let t = listed([("查清验证码 2.0 接入细节", "completed"), ("后台：验证码登录发码 + 人机校验", "in_progress"),  // zh-ok: Chinese UI text
                        ("网站：登录页", "pending"), ("App：登录注册页", "pending"), ("隐私政策", "pending"), ("跑测试、提交", "pending")])  // zh-ok: Chinese UI text
        XCTAssertEqual(t.checklist?.items.count, 6)
        // Done of all, as the ring (not 「2/6」 for the second begun).
        XCTAssertEqual(line(t), "1/6  后台：验证码登录发码 + 人机校验")  // zh-ok: Chinese UI text
        // Running a command: the step still says where it is.
        var cmd = t; cmd.running = "npm test"; cmd.runningSince = now
        XCTAssertEqual(line(cmd), line(t))
        // Quiet for long: that is said whatever the list.
        var quiet = t; quiet.stuckMin = 34
        XCTAssertEqual(line(quiet), L("run.quiet %@", Fmt.waited(34)))
        // No step going: how many are done.
        let none = listed([("a", "completed"), ("b", "pending")])
        XCTAssertEqual(line(none), "1/2  " + L("run.doing"))
    }

    func testAListAllDoneBeforeThisRoundIsNotTheRoundsStep() {
        // Done 30 minutes ago, a new question 5 minutes ago that listed nothing.
        let old = listed([("a", "completed"), ("b", "completed")], at: 30, turn: 5)
        XCTAssertNil(old.checklistNow)
        XCTAssertEqual(line(old), L("run.doing"))
        // Checked off in this round.
        XCTAssertEqual(line(listed([("a", "completed"), ("b", "completed")], at: 1, turn: 5)), "2/2  " + L("run.doing"))
        // The task's own page lists it whatever the round.
        XCTAssertEqual(old.checklist?.at, Dial.At(n: 2, total: 2))
    }
}
