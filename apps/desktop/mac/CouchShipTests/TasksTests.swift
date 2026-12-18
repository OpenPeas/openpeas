// the tasks in one list by when each
// last began to work, the latest first; ignored tasks and archived projects left out; how
// each stands in a line, by project, and what came of what was said from the Mac (`results`).

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

private let now = ISO.date("2026-11-16T10:20:00.000Z")!

private func t(_ id: String, stage: String = "doing", busy: Bool = false, min: Int = 1, project: String = "p",
               window: String = "open", extra: String = "") -> String {
    let at = ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60)))
    return #"{"id":"\#(id)","name":"\#(id)","project":"\#(project)","stage":"\#(stage)","busy":\#(busy),"window":"\#(window)","tier":"ask","last_activity":"\#(at)"\#(extra)}"#
}

private func state(_ tasks: [String], cards: [String] = [], results: String = "[]", archived: [String] = []) -> UIState {
    let names = archived.map { #""\#($0)""# }.joined(separator: ",")
    return UIState.decode(Data(#"{"mini":{"computer":{"archived_projects":[\#(names)]},"tasks":[\#(tasks.joined(separator: ","))],"cards":[\#(cards.joined(separator: ","))]},"results":\#(results)}"#.utf8))
}

final class TasksModelTests: XCTestCase {
    /// An older computer says nothing of when each began: by when anything last happened in its window.
    func testOneListTheLatestFirst() {
        func at(_ min: Int) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60))) }
        let s = state([
            t("idle", min: 50), t("running", busy: true, min: 70),
            t("committed", stage: "committed", min: 30, extra: #","commits":3,"branch":"b","committed_at":"\#(at(40))""#),
            t("released", stage: "released", min: 90, extra: #","released_at":"\#(at(80))","release_check":true"#),
            t("merged", stage: "merged", min: 400, extra: #","merged_at":"\#(at(20))","main_branch":"main""#),
            t("chat", stage: "no_change", min: 5), t("closed", min: 600, window: "closed"),
        ])
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.rows.map(\.id), ["chat", "committed", "idle", "running", "released", "merged", "closed"])
        XCTAssertEqual(m.halfway.map(\.id), [], "no 「还差你一步」 list any more")  // zh-ok: Chinese UI text
        let line = { (id: String) in m.state(m.task(id)!).line }
        XCTAssertEqual(line("merged"), StateLine(tag: L("tasks.stMerged %@", "main")))
        XCTAssertEqual(line("chat"), StateLine(tag: L("tasks.noChange")))
        XCTAssertEqual(line("idle"), StateLine(tag: L("tasks.stIdle")))
        XCTAssertEqual(line("closed"), StateLine(tag: L("tasks.windowClosed")))
    }

    /// Three at work for five minutes, each with something happening in it every few seconds: nobody
    /// changes places, on “Tasks”, Home and in the mini window.
    func testAtWorkNobodyChangesPlaces() {
        let turns = ["a": 20, "b": 5, "c": 12]
        func at(_ last: [String: Double]) -> UIState {
            state(turns.keys.sorted().map { id in
                let turn = ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-turns[id]! * 60)))
                let seen = ISO8601DateFormatter().string(from: now.addingTimeInterval(last[id]!))
                return #"{"id":"\#(id)","name":"\#(id)","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(seen)","turn_since":"\#(turn)","last_turn_at":"\#(turn)"}"#
            } + [t("done", min: 0, extra: #","last_turn_at":"2026-11-16T09:50:00.000Z""#)])
        }
        for s in stride(from: 0.0, to: 300, by: 10) {
            let u = at(["a": s + Double(Int(s) % 7), "b": s + Double(Int(s) % 11), "c": s + Double(Int(s) % 13)])
            XCTAssertEqual(TasksModel(u, now: now).rows.map(\.id), ["b", "c", "a", "done"], "the round begun last on top")
            XCTAssertEqual(HomeModel(u).running.map(\.id), ["b", "c", "a"])
            XCTAssertEqual(MiniModel(u, now: now).running.map(\.id), ["b", "c", "a"])
        }
    }

    /// Merged: done, unless its project publishes versions and it is not out yet (`release_check`).
    /// A window at work was gone from Home. Its turn ended with work left running (`background`): still
    /// “Working on it”, saying it waits for that work, no wheel; saved once on the way (`committed`) it stays there till it stops.
    func testWorkLeftRunningStaysAtWork() {
        let bg = #","background":{"n":1,"what":"xcodebuild","since":"2026-11-16T10:15:00.000Z"},"last_turn_at":"2026-11-16T10:00:00.000Z""#
        let s = state([
            t("behind", busy: true, min: 5, extra: bg),
            t("saved", stage: "committed", busy: true, min: 5, extra: bg + #","commits":2,"branch":"b""#),
            t("done", stage: "committed", min: 5, extra: #","commits":2,"branch":"b","last_turn_at":"2026-11-16T09:00:00.000Z""#),
        ])
        XCTAssertEqual(Set(HomeModel(s).running.map(\.id)), ["behind", "saved"])
        XCTAssertEqual(MiniModel(s, now: now).running.map(\.id).sorted(), ["behind", "saved"])
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.halfway.map(\.id), [], "nothing waits for a step guessed from git")
        let st = m.state(m.task("behind")!)
        XCTAssertEqual(st.now, .running)
        XCTAssertTrue(st.behind)
        XCTAssertNil(st.beat, "no 「运行中」 line under it: the line itself says so")  // zh-ok: Chinese UI text
        // The card says only “Working · Background”; open it to see which one
        XCTAssertEqual(st.line, StateLine(tag: L("tasks.stBehind"), tone: .run))
        XCTAssertEqual(st.plain.tag, L("tasks.stBehind"))
        XCTAssertEqual(st.dot, .run, "at work: the grey dot goes on pulsing")
    }

    func testMergedIsTheEndWhereNothingIsPublished() {
        let s = state([t("m", stage: "merged"), t("v", stage: "merged", extra: #","release_check":true"#), t("r", stage: "released")])
        XCTAssertEqual(TasksModel(s, now: now).halfway.map(\.id), [], "no 「去发布」 guessed any more")  // zh-ok: Chinese UI text
        XCTAssertNil(Halfway(s.mini.tasks[1]))
    }

    /// What it did this time, on the one line there is: the first save's line, what Claude said last, else
    /// how many files, else when it was done.
    func testWhatADoneOneSays() {
        func did(_ extra: String) -> String {
            let c = Card.decodeOne(#"{"id":"m","kind":"merge","task_id":"x"\#(extra)}"#)
            return Halfway.merge.did(TaskItem.decodeOne(t("x", stage: "committed"))!, merge: c)
        }
        XCTAssertEqual(did(#","subjects":[" ","列表只画看得见的那几行","加测试"],"last_words":"好了""#), "列表只画看得见的那几行")  // zh-ok: Chinese UI text
        XCTAssertEqual(did(#","last_words":"**首页**不卡了：从 38 帧升到 60 帧。\n\n还有一处没改。""#), "首页不卡了：从 38 帧升到 60 帧。")  // zh-ok: Chinese UI text
        XCTAssertEqual(did(#","files":5,"file_names":["src/a.ts","b/c.ts"]"#), L("merge.files %lld %@", 5, ["a.ts", "c.ts"].joined(separator: L("merge.sep")) + "…"))
        XCTAssertEqual(did(#","files":5"#), L("merge.filesN %lld", 5))
        XCTAssertEqual(did(""), Fmt.with("tasks.atDone %@", now.addingTimeInterval(-60)))
        XCTAssertEqual(Halfway.verify.did(TaskItem.decodeOne(t("y", stage: "released"))!, merge: nil), L("where.released"), "when is not known")
    }

    /// What runs by itself again and again is one row; one waiting on you, one you spoke
    /// in and a name met twice only keep rows of their own.
    func testWhatRunsByItselfIsOneRow() {
        func run(_ i: Int, _ extra: String = "") -> String {
            t("r\(i)", min: i * 15, window: "closed", extra: #","usage":{"tokens":200000,"usd":0.5}"# + extra)
                .replacingOccurrences(of: "\"name\":\"r\(i)\"", with: "\"name\":\"keep alive\"")
        }
        let s = state((1...5).map { run($0) } + [run(6, #","asked":"look again""#), t("mine", min: 20)])
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.rows.map(\.id), ["r1", "mine", "r6"])
        XCTAssertEqual(m.repeats["r1"]?.map(\.id), ["r1", "r2", "r3", "r4", "r5"])
        XCTAssertEqual(m.runs("p\nkeep alive").count, 5)
        let l = m.repeatLine(m.repeats["r1"]!)
        XCTAssertEqual(l.line.words, Fmt.flat(L("tasks.repeatToday %lld", 5)))
        XCTAssertEqual(l.cost?.usage, L("task.usageShort %@", Fmt.tokens(1_000_000)))
        XCTAssertEqual(l.cost?.money, UsageModel.money(2.5))
        let ask = #"{"id":"c","kind":"question","task_id":"r3","closing":true,"question":"?","options":[]}"#
        let w = TasksModel(state((1...5).map { run($0) }, cards: [ask]), now: now)
        XCTAssertEqual(w.rows.map(\.id), ["r1", "r3"])
        XCTAssertTrue(TasksModel(state([run(1), run(2)]), now: now).repeats.isEmpty)
    }

    /// “Later”: out of the decide block, in its own block, the latest first; a window
    /// whose card was put off does not come up by itself.
    func testPutOffIsOutOfWhatWaits() {
        func card(_ id: String, _ min: Int, _ extra: String = "") -> String {
            let at = ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60)))
            return #"{"id":"\#(id)","kind":"question","task_id":"\#(id)","closing":true,"question":"?","options":[],"since":"\#(at)"\#(extra)}"#
        }
        let s = state([t("a", extra: #","waiting_in_window":true"#), t("b")],
                      cards: [card("a", 600, #","later":true"#), card("b", 5), card("d", 30, #","later":true"#)])
        XCTAssertEqual(DecideModel(s).items.map(\.id), ["b"])
        XCTAssertEqual(DecideModel.later(s).map(\.id), ["d", "a"])
        XCTAssertEqual(MiniModel(s, now: now).later.count, 2)
    }

    func testIgnoredTasksAndArchivedProjectsAreLeftOut() {
        let s = state([t("on"), t("ignored", stage: "committed", extra: #","hidden":true"#), t("off", busy: true, project: "old")],
                      archived: ["old"])
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.rows.map(\.id), ["on"])
        XCTAssertTrue(m.halfway.isEmpty)
        XCTAssertEqual(m.hidden.map(\.id), ["ignored"])
        XCTAssertEqual(m.projects.archived.map(\.name), ["old"])
        XCTAssertEqual(m.projects.recent.map(\.name), ["p"])
        XCTAssertEqual(TasksModel(s, now: now, project: "old").rows.map(\.id), ["off"], "inside it they are listed")
        XCTAssertTrue(HomeModel(s).running.isEmpty, "nor on 首页")  // zh-ok: Chinese UI text
        XCTAssertTrue(MiniModel(s, now: now).running.isEmpty, "nor in the mini window")
    }

    func testByProject() {
        let s = state([t("a", project: "shop"), t("b", min: 12000, project: "shop"), t("c", min: 12000, project: "relay")])
        let p = TasksModel(s, now: now).projects
        XCTAssertEqual(p.recent.map(\.name), ["shop"])
        XCTAssertEqual(p.quiet.map(\.name), ["relay"])
        XCTAssertEqual(TasksModel(s, now: now, project: "shop").rows.map(\.id), ["a", "b"])
    }

    /// How a task stands: what it waits for in orange words, what it does, red once it is quiet for
    /// long; never for how long it waited or worked.
    func testHowATaskStands() {
        let card = #"{"id":"c","kind":"permission","task_id":"w","since":"2026-11-16T10:12:00.000Z","answer_here":true,"tool":"bash","command":"npm test","title":"把测试跑一遍"}"#  // zh-ok: Chinese UI text
        let ask = #"{"id":"q","kind":"question","task_id":"ask","since":"2026-11-16T10:12:00.000Z","answer_here":true,"question":"导出用\n哪个数据库？","options":[{"id":"a","label":"A"}]}"#  // zh-ok: Chinese UI text
        let steps = #","checklist":{"items":[{"id":"1","text":"读代码","status":"completed"},{"id":"2","text":"改首页","status":"in_progress"},{"id":"3","text":"跑测试","status":"pending"}]}"#  // zh-ok: Chinese UI text
        let iw = { (k: String) in #","waiting_in_window":true,"in_window":{"waits_for":"\#(k)","place":"terminal","since":"2026-11-16T08:12:00.000Z"}"# }
        let s = state([t("w", busy: true), t("allow", busy: true, extra: iw("permission").replacingOccurrences(of: #""place""#, with: #""asked":"把检查和全部测试跑一遍","place""#)),  // zh-ok: Chinese UI text
                       t("reply", busy: true, extra: iw("input")), t("run", busy: true, extra: #","uncommitted":3"#), t("cmd", busy: true, extra: #","running":{"command":"npm test","since":"2026-11-16T10:00:00.000Z"}"#),
                       t("step", busy: true, extra: steps), t("stuck", busy: true, extra: #","stuck_min":34"# + steps),
                       t("idle", min: 180, extra: #","uncommitted":2"#), t("ask", busy: true, extra: #","uncommitted":2"#)], cards: [card, ask])
        let m = TasksModel(s, now: now), st = { (id: String) in m.state(m.task(id)!) }
        // Which thing it is after what it waits for, then not how many files.
        XCTAssertEqual(st("w").line, StateLine(tag: L("wait.allow"), tone: .wait, text: "把测试跑一遍"))  // zh-ok: Chinese UI text
        XCTAssertEqual(st("ask").line, StateLine(tag: L("status.waiting"), tone: .wait, text: "导出用 哪个数据库？"))  // zh-ok: Chinese UI text
        XCTAssertEqual(st("allow").line, StateLine(tag: L("wait.allow"), tone: .wait, text: "把检查和全部测试跑一遍"))  // zh-ok: Chinese UI text
        XCTAssertEqual(st("reply").line, StateLine(tag: L("wait.reply"), tone: .wait))
        XCTAssertFalse(st("allow").works, "no ring: it waits")
        // Nothing listed: what it does is on the line under it, not said twice.
        XCTAssertEqual(st("run").line, StateLine(text: L("tasks.uncommitted %lld", 3)))
        XCTAssertTrue(st("cmd").line.isEmpty)
        XCTAssertEqual(st("run").beat, .thinking)
        XCTAssertEqual(st("cmd").beat, .running)
        XCTAssertEqual(st("step").beat?.words, L("beat.thinkingNow"))
        for id in ["w", "allow", "reply", "stuck", "idle", "ask"] { XCTAssertNil(st(id).beat, id) }
        XCTAssertNil(st("run").at)
        XCTAssertEqual(st("step").line, StateLine(text: "改首页"))  // zh-ok: Chinese UI text
        XCTAssertEqual(st("step").at, Dial.At(n: 1, total: 3), "done of all: the step going does not count")
        XCTAssertEqual(st("stuck").line, StateLine(tag: L("run.quiet %@", Fmt.waited(34)), tone: .quiet))
        XCTAssertTrue(st("stuck").quiet && st("stuck").works)
        XCTAssertEqual(st("idle").line, StateLine(tag: L("tasks.stIdle"), text: L("tasks.uncommitted %lld", 2)))
        // Without a ring beside it (the mini window) the steps done come first, in green.
        XCTAssertEqual(st("step").plain, StateLine(tag: "1/3", tone: .run, text: "改首页"))  // zh-ok: Chinese UI text
        XCTAssertEqual(st("run").plain, StateLine(tag: L("run.doing"), tone: .run, text: L("tasks.uncommitted %lld", 3)))
        XCTAssertEqual(st("stuck").plain, st("stuck").line)
        // The dot at each one's top right: yellow before grey, the quiet one's does not pulse.
        XCTAssertEqual(["w", "allow", "reply", "ask"].map { st($0).dot }, [.need, .need, .need, .need])
        XCTAssertEqual(["run", "cmd", "step"].map { st($0).dot }, [.run, .run, .run])
        XCTAssertEqual(st("stuck").dot, .still)
        XCTAssertEqual(st("idle").dot, .off)
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            // The official names
            XCTAssertEqual(st("w").line.words, "需要你 · 允许  把测试跑一遍")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("ask").line.tag, "需要你 · 决定")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("reply").line.words, "需要你 · 回话")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("step").beat?.words, "运行中")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("cmd").beat?.words, "运行中 · 跑命令")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("stuck").line.tag, Fmt.waited(34) + "无响应")  // zh-ok: Chinese UI text
            XCTAssertEqual(st("idle").line.tag, "已完成")  // zh-ok: Chinese UI text
            XCTAssertEqual(L("home.running"), "运行中")  // zh-ok: Chinese UI text
            XCTAssertEqual(L("mini.decide"), "需要你")  // zh-ok: Chinese UI text
        }
    }

    // MARK: the dot, the arrangement, pinned and seen

    /// Which dot. Yellow (needs you) before grey (at work) before blue (a new result); a closed window is not at
    /// work; nothing else has one.
    func testWhichDot() {
        let iw = #","waiting_in_window":true"#, un = #","unseen":true"#
        let card = Card.decodeOne(#"{"id":"c","kind":"permission","task_id":"x","tool":"bash","command":"ls","title":"列文件"}"#)  // zh-ok: Chinese UI text
        func dot(_ json: String, asked: Bool = false) -> TaskDot {
            let item = TaskItem.decodeOne(json)!
            let d = TaskState.dotOf(item, asked: asked, now: now)
            XCTAssertEqual(TaskState(item, card: asked ? card : nil, now: now).dot, d, "the line and the dot from the same rule")
            return d
        }
        XCTAssertEqual(dot(t("a", busy: true, extra: un), asked: true), .need, "a card waits: yellow, at work and unseen or not")
        XCTAssertEqual(dot(t("a", busy: true, extra: iw + un)), .need)
        XCTAssertEqual(dot(t("a", busy: true, extra: un)), .run, "at work before unseen")
        XCTAssertEqual(dot(t("a", busy: true, extra: #","stuck_min":40"#)), .still, "no response: grey, not pulsing")
        XCTAssertEqual(dot(t("a", busy: true, extra: #","background":{"n":1,"what":"x"},"last_turn_at":"2026-11-16T10:00:00.000Z""#)), .run, "work left running counts")
        XCTAssertEqual(dot(t("a", extra: un)), .fresh)
        XCTAssertEqual(dot(t("a", window: "closed", extra: un)), .fresh)
        XCTAssertEqual(dot(t("a", busy: true, window: "closed")), .run, "at work is at work, its window shown closed or not")
        XCTAssertEqual(dot(t("a", window: "closed")), .off, "its window closed and not at work")
        XCTAssertEqual(dot(t("a")), .off)
        XCTAssertEqual(dot(t("a", stage: "merged")), .off)
        XCTAssertFalse(TaskItem.decodeOne(t("a"))!.unseen, "an older computer says nothing: not unseen, not pinned")
        XCTAssertFalse(TaskItem.decodeOne(t("a"))!.pinned)
        XCTAssertTrue(TaskItem.decodeOne(t("a", extra: #","unseen":true,"pinned":true"#))!.pinned)
    }

    /// “Unread” in blue, where it got to after it; looked at, where it got to alone; “Stopped”, “Closed”.
    func testANewResultAndTheOtherNames() {
        func line(_ json: String) -> StateLine { TaskState(TaskItem.decodeOne(json)!, now: now).line }
        XCTAssertEqual(line(t("a", extra: #","unseen":true"#)), StateLine(tag: L("tasks.stFresh"), tone: .fresh))
        XCTAssertEqual(line(t("a", stage: "committed", extra: #","unseen":true"#)), StateLine(tag: L("tasks.stFresh"), tone: .fresh, text: L("where.saved")))
        XCTAssertEqual(line(t("a", stage: "merged", extra: #","unseen":true,"main_branch":"main""#)),
                       StateLine(tag: L("tasks.stFresh"), tone: .fresh, text: L("tasks.stMerged %@", "main")))
        XCTAssertEqual(line(t("a", window: "closed", extra: #","unseen":true,"uncommitted":2"#)),
                       StateLine(tag: L("tasks.stFresh"), tone: .fresh, text: L("tasks.uncommitted %lld", 2)))
        XCTAssertEqual(line(t("a", stage: "committed")), StateLine(tag: L("where.saved")), "looked at: as before")
        XCTAssertEqual(line(t("a", window: "stopped")), StateLine(tag: L("tasks.stStopped")), "stopped on the computer: said so in the lists too")
        XCTAssertEqual(line(t("a", window: "closed")), StateLine(tag: L("tasks.windowClosed")))
        // At work, an unseen one says what it does, not “Unread”.
        XCTAssertNotEqual(line(t("a", busy: true, extra: #","unseen":true"#)).tag, L("tasks.stFresh"))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual(line(t("a", stage: "committed", extra: #","unseen":true"#)).words, "有新结果  改好了，都存好了")  // zh-ok: Chinese UI text
            XCTAssertEqual([L("tasks.stStopped"), L("tasks.windowClosed"), L("tasks.stBehind")], ["已停止", "已关闭", "运行中 · 后台"])  // zh-ok: Chinese UI text
        }
    }

    /// What a waiting one needs, in the official names — several questions, a plan, a release; a window that only
    /// says it waits is “Needs input” alone, not guessed.
    func testWhatItNeedsOfYou() {
        func card(_ json: String) -> Card { Card.decodeOne(#"{"id":"c","task_id":"x","# + json + "}")! }
        let task = TaskItem.decodeOne(t("x"))!
        let parts = card(#""kind":"question","questions":[{"question":"图标用哪套？","options":[]},{"question":"类型分几种？","options":[]}]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.need(parts, task: task), StateLine(tag: L("tasks.stAnswerN %lld", 2), tone: .wait, text: "图标用哪套？"))  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.need(card(#""kind":"plan","title":"拆设置页""#), task: task), StateLine(tag: L("tasks.stPlan"), tone: .wait, text: "拆设置页"))  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.need(card(#""kind":"plan","title":"x""#), task: task), StateLine(tag: L("tasks.stPlan"), tone: .wait), "called as its task: not twice")
        XCTAssertEqual(CardText.need(card(#""kind":"release","items":[{"task_id":"a","name":"首页提速"}]"#), task: nil),  // zh-ok: Chinese UI text
                       StateLine(tag: L("tasks.stRelease"), tone: .wait, text: "首页提速"))  // zh-ok: Chinese UI text
        XCTAssertEqual(TaskState(task, card: parts, now: now).line, CardText.need(parts, task: task), "the same line on 「任务」 as on 首页's card")  // zh-ok: Chinese UI text
        let only = TaskItem.decodeOne(t("x", extra: #","waiting_in_window":true"#))!
        XCTAssertEqual(only.windowNeed, StateLine(tag: L("tasks.stNeed"), tone: .wait))
        XCTAssertEqual(TaskState(only, now: now).line, StateLine(tag: L("tasks.stNeed"), tone: .wait))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual(CardText.need(parts, task: task).words, "需要你 · 回答 2 个问题  图标用哪套？")  // zh-ok: Chinese UI text
            XCTAssertEqual(L("tasks.stPlan"), "需要你 · 看计划")  // zh-ok: Chinese UI text
        }
    }

    /// Home has no block of its own for what has a
    /// new result; those are in “Recent tasks” among the rest, by when each last began to work, ten shown, each “Tasks” blue card.
    /// Once seen it stays where it was, the blue dot gone. What waits or is at
    /// work is up there already, not twice; what is ignored or in an archived project is not listed.
    func testUnseenAreInRecentAndStayWhenSeen() {
        func un(_ id: String, _ min: Int, busy: Bool = false, project: String = "p", extra: String = "") -> String {
            t(id, busy: busy, min: min, project: project, extra: #","unseen":true"# + extra)
        }
        let ask = #"{"id":"c","kind":"question","task_id":"asks","question":"?","options":[],"answer_here":true}"#
        let list = [un("old", 300), un("new", 2), t("mid", min: 30), un("busy", 1, busy: true), un("asks", 1), un("iw", 1, extra: #","waiting_in_window":true"#),
                    un("gone", 1, extra: #","hidden":true"#), un("arch", 1, project: "old"), t("seen", min: 3)]
        let h = HomeModel(state(list, cards: [ask], archived: ["old"]), now: now)
        XCTAssertEqual(h.recent.map(\.id), ["new", "seen", "mid", "old"], "unseen and seen mixed, by when each last began to work")
        XCTAssertEqual(h.tasks.state(h.tasks.task("new")!).dot, .fresh, "「任务」's blue card")  // zh-ok: Chinese UI text
        XCTAssertEqual(HomeModel.recentCap, 10)
        // Seen (the computer clears `unseen`, not when it last began to work): where it was, no longer blue.
        let seen = HomeModel(state(list.map { $0.contains(#""id":"new""#) ? $0.replacingOccurrences(of: #","unseen":true"#, with: "") : $0 }, cards: [ask], archived: ["old"]), now: now)
        XCTAssertEqual(seen.recent.map(\.id), h.recent.map(\.id), "not moved, not gone")
        XCTAssertNotEqual(seen.tasks.state(seen.tasks.task("new")!).dot, .fresh)
        // Ten of them, however many have a new result.
        let many = HomeModel(state((1...14).map { un("u\($0)", $0) }), now: now)
        XCTAssertEqual(many.recent.map(\.id), (1...10).map { "u\($0)" })
    }

    /// On “Tasks” by time, the pinned ones first in a part of their own, then Today, Yesterday, Earlier by when each last began
    /// to work; a part with nothing has no heading; pinned ones are not under the first 30's limit, nor folded.
    func testPinnedFirstThenByDay() {
        let cal = Calendar.current, day = cal.startOfDay(for: now)
        func at(_ d: Date) -> String { #","last_turn_at":"\#(ISO8601DateFormatter().string(from: d))""# }
        let s = state([t("today", extra: at(day.addingTimeInterval(1))), t("justBefore", extra: at(day.addingTimeInterval(-1))),
                       t("yesterday", extra: at(cal.date(byAdding: .day, value: -1, to: day)!)),
                       t("older", extra: at(cal.date(byAdding: .day, value: -1, to: day)!.addingTimeInterval(-1))),
                       t("pin", extra: at(cal.date(byAdding: .day, value: -9, to: day)!) + #","pinned":true"#),
                       t("now", extra: at(now))])
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.rows.map(\.id), ["now", "today", "justBefore", "yesterday", "older", "pin"], "the order itself is not changed")
        let laid = m.laid(m.rows, by: .time, limit: 30)
        XCTAssertEqual(laid.shown.map(\.task.id), ["pin", "now", "today", "justBefore", "yesterday", "older"])
        XCTAssertEqual(laid.shown.map(\.head), [.pinned, .today, nil, .yesterday, nil, .earlier], "midnight is the line; one heading a part")
        XCTAssertEqual(laid.left, 0)
        // Nothing today: no “Today”.
        let quiet = TasksModel(state([t("y", extra: at(day.addingTimeInterval(-60)))]), now: now)
        XCTAssertEqual(quiet.laid(quiet.rows, by: .time, limit: 30).shown.map(\.head), [.yesterday])
        // The limit: every pinned one shows, the rest up to the limit.
        let pins = (1...4).map { t("p\($0)", min: 1000 + $0, extra: #","pinned":true"#) }
        let many = TasksModel(state(pins + (1...5).map { t("n\($0)", min: $0) }), now: now)
        let cut = many.laid(many.rows, by: .time, limit: 3)
        XCTAssertEqual(cut.shown.map(\.task.id), ["p1", "p2", "p3", "p4"], "four pinned, a limit of three: all four")
        XCTAssertEqual(cut.left, 5)
        XCTAssertEqual(many.laid(many.rows, by: .time, limit: 6).shown.map(\.task.id), ["p1", "p2", "p3", "p4", "n1", "n2"])
        XCTAssertEqual(many.laid(many.rows, by: .plain, limit: 3).shown.map(\.head), [nil, nil, nil], "「还差你一步」 and the like: no headings")  // zh-ok: Chinese UI text
        // What runs by itself is folded; pinned, a run keeps a row of its own.
        func run(_ i: Int, _ extra: String = "") -> String {
            t("r\(i)", min: i * 15, window: "closed", extra: extra).replacingOccurrences(of: "\"name\":\"r\(i)\"", with: "\"name\":\"keep alive\"")
        }
        let folded = TasksModel(state((1...4).map { run($0) } + [run(5, #","pinned":true"#)]), now: now)
        XCTAssertEqual(folded.rows.map(\.id), ["r1", "r5"])
        XCTAssertEqual(folded.laid(folded.rows, by: .time, limit: 30).shown.first?.task.id, "r5")
        XCTAssertNil(TasksModel.repeatKey(folded.task("r5")!, waiting: []))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual([TasksModel.Segment.pinned, .today, .yesterday, .earlier].map(\.title), ["置顶", "今天", "昨天", "更早"])  // zh-ok: Chinese UI text
        }
    }

    /// By status — Needs input, Unread, Working, Other, each in the list's own order; a group with nothing is not there;
    /// no pinned group; what runs by itself is among the rest.
    func testByStatus() {
        let ask = #"{"id":"c","kind":"question","task_id":"asks","question":"?","options":[],"answer_here":true}"#
        func run(_ i: Int) -> String {
            t("r\(i)", busy: i == 1, min: 100 + i, window: "open").replacingOccurrences(of: "\"name\":\"r\(i)\"", with: "\"name\":\"keep alive\"")
        }
        let s = state([t("idle", min: 1), t("run", busy: true, min: 2), t("new", min: 3, extra: #","unseen":true"#), t("asks", busy: true, min: 4),
                       t("iw", min: 5, extra: #","waiting_in_window":true,"pinned":true"#), t("quiet", busy: true, min: 6, extra: #","stuck_min":50"#),
                       t("new2", min: 7, extra: #","unseen":true"#)] + (1...3).map(run), cards: [ask])
        let m = TasksModel(s, now: now)
        let laid = m.laid(m.rows, by: .state, limit: 30)
        XCTAssertEqual(laid.shown.map(\.task.id), ["asks", "iw", "new", "new2", "run", "quiet", "idle", "r1"])
        XCTAssertEqual(laid.shown.map(\.head), [.need, nil, .fresh, nil, .run, nil, .rest, nil])
        XCTAssertEqual(m.group(m.task("r1")!), .rest, "what runs by itself, at work or not")
        let none = TasksModel(state([t("idle"), t("run", busy: true)]), now: now)
        XCTAssertEqual(none.laid(none.rows, by: .state, limit: 30).shown.map(\.head), [.run, .rest])
        XCTAssertEqual(m.laid(m.rows, by: .state, limit: 3).left, 5)
        XCTAssertEqual(TasksViewMenu.all, ["list", "projects", "state"])
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual(TasksViewMenu.all.map(TasksViewMenu.name), ["按时间", "按项目", "按状态"])  // zh-ok: Chinese UI text
            XCTAssertEqual([TasksModel.Segment.need, .fresh, .run, .rest].map(\.title), ["需要你", "有新结果", "运行中", "其他"])  // zh-ok: Chinese UI text
        }
    }

    /// “Mark read” and “Pin” show at once, before the computer says so; the computer's word, once it comes
    /// (or never does), stands. (“Mark all read” went with Home's “Unread” block.)
    @MainActor func testSeenAndPinnedShowAtOnce() {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        let un = #","unseen":true"#
        store.show(state([t("a", extra: un), t("b", extra: un), t("c")]))
        store.act(["type": "seenTask", "task_id": "a"])
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [false, true, false])
        store.act(["type": "seenTask", "task_id": "b"])
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [false, false, false])
        // The computer still says unseen for a moment: what was clicked stands.
        store.show(state([t("a", extra: un), t("b", extra: un), t("c", min: 2)]))
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [false, false, false])
        // It caught up; later one of them has a new result again: shown.
        store.show(state([t("a"), t("b"), t("c")]))
        store.show(state([t("a", extra: un), t("b"), t("c")]))
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [true, false, false])
        store.act(["type": "pinTask", "task_id": "c", "pinned": true])
        XCTAssertEqual(store.ui.mini.tasks.map(\.pinned), [false, false, true])
        store.act(["type": "pinTask", "task_id": "c", "pinned": false])
        XCTAssertEqual(store.ui.mini.tasks.map(\.pinned), [false, false, false])
    }

    /// Seen is said by the app, when a task is really put in front of the person
    /// (its conversation open in a window in use, its terminal brought up by a click, handed to their own terminal) —
    /// the computer no longer guesses it. Once, only for one with a new result, shown at once; one merely listed stays blue.
    @MainActor func testSeenIsSaidWhenATaskIsPutInFrontOfThePerson() {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        let un = #","unseen":true"#
        store.show(state([t("a", extra: un), t("b", extra: un), t("c")]))
        XCTAssertFalse(store.markSeen("c"), "no new result: nothing to say")
        XCTAssertFalse(store.markSeen("gone"), "not a task there is")
        XCTAssertTrue(store.markSeen("a"))
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [false, true, false], "at once, before the computer says so")
        XCTAssertFalse(store.markSeen("a"), "said once")
        // Listing them (Home, “Tasks”) marks nothing: “b” keeps its blue dot; on Home both are in “Recent tasks”.
        let home = HomeModel(store.ui, now: now), tasks = TasksModel(store.ui, now: now)
        XCTAssertEqual(Set(home.recent.map(\.id)), ["a", "b", "c"])
        XCTAssertEqual(tasks.state(tasks.task("b")!).dot, .fresh)
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [false, true, false])
        // The computer caught up; left open and unwatched it has a new result again: blue again, and seen again when looked at.
        store.show(state([t("a"), t("b", extra: un), t("c")]))
        store.show(state([t("a", extra: un), t("b", extra: un), t("c")]))
        XCTAssertEqual(store.ui.mini.tasks.map(\.unseen), [true, true, false])
        XCTAssertTrue(store.markSeen("a"))
        // In front of the person: it has a new result, this place draws it, its window is in use — all three.
        XCTAssertTrue(StateStore.looked(unseen: true, showing: true, active: true))
        XCTAssertFalse(StateStore.looked(unseen: false, showing: true, active: true), "nothing new")
        XCTAssertFalse(StateStore.looked(unseen: true, showing: false, active: true), "the window covered, the terminal on another tab")
        XCTAssertFalse(StateStore.looked(unseen: true, showing: true, active: false), "the person is in another app: it goes blue")
    }

    /// A pinned task's card has a small pin left of its time, in every list (the same row everywhere).
    @MainActor func testAPinnedCardShowsItsPin() {
        func width(_ extra: String) -> CGFloat {
            let task = TaskItem.decodeOne(t("a", extra: #","started_at":"2026-11-16T09:00:00.000Z""# + extra))!
            return NSHostingView(rootView: WorkRow(task: task, state: TaskState(task, now: now)) {}.fixedSize()).fittingSize.width
        }
        let plain = width(""), pinned = width(#","pinned":true"#)
        XCTAssertGreaterThan(pinned, plain + 6, "the pin takes its place left of the time")
        XCTAssertLessThan(pinned, plain + 30, "a small one, nothing else")
        XCTAssertEqual(width(#","unseen":true"#), plain, accuracy: 0.5, "a dot or none: the slot is the same, the times stay in line")
    }

    /// The words — a stopped turn is “Stopped”; on a task's row French and Spanish agree with “tâche” and “tarea”, the
    /// lines about a turn in its conversation stay as they were.
    func testTheNamesInSixLanguages() throws {
        func strings(_ lang: String) throws -> [String: String] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: lang, ofType: "lproj")) + "/Localizable.strings"
            return try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
        }
        let zh = try strings("zh-Hans"), en = try strings("en"), fr = try strings("fr"), es = try strings("es")
        XCTAssertEqual(zh["end.stopped %@"], "已停止 · 做了 %@")  // zh-ok: Chinese UI text
        XCTAssertEqual(zh["end.stoppedQuick"], "已停止")  // zh-ok: Chinese UI text
        XCTAssertEqual(en["end.stopped %@"], "Stopped · ran %@")
        XCTAssertEqual(en["tasks.seen"], "Mark read")
        XCTAssertEqual(["tasks.stIdle", "tasks.stStopped", "tasks.windowClosed", "tasks.stFresh", "home.fresh"].map { fr[$0] }, ["Terminée", "Arrêtée", "Fermée", "Non lue", "Non lue"])
        XCTAssertEqual(["tasks.stIdle", "tasks.stStopped", "tasks.windowClosed", "tasks.stFresh", "home.fresh"].map { es[$0] }, ["Completada", "Detenida", "Cerrada", "No leída", "No leída"])
        XCTAssertEqual(["now.turnDone", "now.stopped", "end.stoppedQuick"].map { fr[$0] }, ["Terminé", "Arrêté", "Arrêté"], "about a turn: as before")
        XCTAssertEqual(["now.turnDone", "now.stopped", "end.stoppedQuick"].map { es[$0] }, ["Completado", "Detenido", "Detenido"])
        // A helper's step on the background page is not a task's state: it keeps its own words.
        XCTAssertEqual(zh["bg.nowCmd"], "正在跑一条命令")  // zh-ok: Chinese UI text
        XCTAssertEqual(zh["bg.nowOther"], "在想下一步")  // zh-ok: Chinese UI text
    }

    func testWhatCameOfSaying() {
        let s = state([t("a")], results: #"[{"type":"task.say.result","req_msg_id":"m1","outcome":"window_stopped"}]"#)
        XCTAssertEqual(Said.outcome(of: "m1", in: s), "window_stopped")
        XCTAssertNil(Said.outcome(of: "m2", in: s))
    }
}

/// The ring says done of all — the last step begun is
/// 5/6, not 6/6 — and is never empty: a short start at 0 and with no list.
final class DialArcTests: XCTestCase {
    func testDoneOfAllAndAShortStart() {
        XCTAssertEqual(Dial.arc(nil), Dial.start, "no list")
        XCTAssertEqual(Dial.arc(Dial.At(n: 0, total: 5)), Dial.start, "nothing done yet")
        XCTAssertEqual(Dial.arc(Dial.At(n: 1, total: 40)), Dial.start, "less than the start: the start")
        XCTAssertEqual(Dial.arc(Dial.At(n: 3, total: 6)), 0.5)
        XCTAssertEqual(Dial.arc(Dial.At(n: 6, total: 6)), 1)
        let t = TaskItem.decodeOne(#"{"id":"t","name":"a","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"2026-11-16T10:00:00.000Z","checklist":{"items":[{"id":"1","text":"a","status":"completed"},{"id":"2","text":"b","status":"completed"},{"id":"3","text":"c","status":"completed"},{"id":"4","text":"d","status":"completed"},{"id":"5","text":"e","status":"completed"},{"id":"6","text":"f","status":"in_progress"}],"at":"2026-11-16T10:00:00.000Z"}}"#)!
        XCTAssertEqual(t.checklist?.at, Dial.At(n: 5, total: 6), "the sixth begun is 5/6")
    }

    /// A question put in “Later” is not “Needs input” on “Tasks” (its line says “Later”, a busy one
    /// stays among those at work); one still open is. And every task has a place on Home: one whose card was ignored from
    /// “Later” (in no list) is among “Recent tasks”, and so are the tasks from before CouchShip.
    func testPutOffIsNotNeedYouAndEveryTaskHasAPlace() {
        func card(_ id: String, _ task: String, _ min: Int, _ extra: String = "") -> String {
            let at = ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60)))
            return #"{"id":"\#(id)","kind":"question","task_id":"\#(task)","question":"要不要加测试？","options":[],"since":"\#(at)"\#(extra)}"#  // zh-ok: Chinese UI text
        }
        let iw = #","in_window":{"waits_for":"input","place":"terminal","since":"2026-11-16T10:00:00.000Z","later":true}"#
        let s = state([t("later", busy: true), t("open"), t("both"), t("ign", extra: #","history":true"#), t("win", extra: iw), t("old", extra: #","history":true"#)],
                      cards: [card("c1", "later", 5, #","later":true"#), card("c2", "open", 5), card("c3", "both", 9, #","later":true"#),
                              card("c4", "both", 2), card("c5", "ign", 5, #","later":true,"ignored":true"#)])
        let m = TasksModel(s, now: now)
        func st(_ id: String) -> TaskState { m.state(m.task(id)!) }
        XCTAssertEqual(st("later").line.tag, "稍后处理")  // zh-ok: Chinese UI text
        XCTAssertEqual(st("later").dot, .run, "at work: green, among those at work")
        XCTAssertEqual(m.group(m.task("later")!), .run)
        XCTAssertEqual(st("open").dot, .need)
        XCTAssertEqual(st("both").dot, .need, "one still open: 需要你, though an older one was put off")  // zh-ok: Chinese UI text
        XCTAssertEqual(st("ign").line.tag, "稍后处理")  // zh-ok: Chinese UI text
        XCTAssertEqual(st("ign").dot, .off, "not at work: no dot, not 「有新结果」 (as on the phone)")  // zh-ok: Chinese UI text
        XCTAssertEqual(m.group(m.task("ign")!), .rest)
        XCTAssertEqual(st("win").line.tag, "稍后处理")  // zh-ok: Chinese UI text
        XCTAssertEqual(st("win").now, .inWindow)
        XCTAssertNotEqual(st("win").dot, .need)
        let h = HomeModel(s, now: now)
        XCTAssertTrue(h.recent.contains { $0.id == "ign" }, "ignored from 稍后处理: still somewhere on 首页")  // zh-ok: Chinese UI text
        XCTAssertTrue(h.recent.contains { $0.id == "old" }, "history too: 「最近的任务」")  // zh-ok: Chinese UI text
        XCTAssertFalse(h.recent.contains { ["later", "open", "both", "win"].contains($0.id) }, "listed above, not twice")
    }
}
