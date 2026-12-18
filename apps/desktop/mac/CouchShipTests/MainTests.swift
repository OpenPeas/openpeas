// What waits for the person: the latest first, one of them open — the one clicked
// or open before while it is there, after an answer the one below, else above — and the
// search over tasks (name, project, branch, the words first said).

import XCTest
@testable import CouchShip

private let now = ISO.date("2026-11-16T10:20:00.000Z")!

private func card(_ id: String, _ min: Int, here: Bool = true, kind: String = "permission", extra: String = "") -> String {
    let since = ISO8601DateFormatter().string(from: now.addingTimeInterval(TimeInterval(-min * 60)))
    return #"{"id":"\#(id)","kind":"\#(kind)","task_id":"t1","since":"\#(since)","choices":["allow","deny"],"tool":"bash","command":"ls","answer_here":\#(here)\#(extra)}"#
}

private func task(_ id: String, _ name: String, project: String = "p", branch: String? = nil, busy: Bool = false) -> String {
    let b = branch.map { #","branch":"\#($0)""# } ?? ""
    return #"{"id":"\#(id)","name":"\#(name)","project":"\#(project)","stage":"doing","busy":\#(busy),"window":"open","tier":"ask","last_activity":"2026-11-16T10:19:00.000Z"\#(b)}"#
}

private func state(cards: [String], tasks: [String] = []) -> UIState {
    UIState.decode(Data(#"{"badge":\#(cards.count),"mini":{"cards":[\#(cards.joined(separator: ","))],"tasks":[\#(tasks.joined(separator: ","))]}}"#.utf8))
}

final class MainModelTests: XCTestCase {
    private func items(_ cards: String...) -> [Waiting] { DecideModel(state(cards: cards)).items }

    func testLatestFirstAndTheFirstOneIsOpen() {
        let i = items(card("new", 1), card("old", 30), card("mid", 10))
        XCTAssertEqual(i.map(\.id), ["new", "mid", "old"])
        XCTAssertEqual(Waiting.opened(nil, i), "new")
        XCTAssertEqual(Waiting.opened("mid", i), "mid", "the one clicked")
    }

    /// What came in since does not take its place.
    func testTheOneOpenBeforeStaysOpen() {
        XCTAssertEqual(Waiting.opened("a", items(card("newest", 0), card("a", 10), card("b", 20)), rows: ["a", "b"]), "a")
    }

    func testAfterAnAnswerTheOneBelowElseTheOneAbove() {
        let rows = ["c", "b", "a"]
        XCTAssertEqual(Waiting.opened("b", items(card("a", 30), card("c", 10)), rows: rows), "a")
        XCTAssertEqual(Waiting.opened("a", items(card("b", 20), card("c", 10)), rows: rows), "b", "under the last one nothing: the one above")
        XCTAssertEqual(Waiting.opened("b", items(card("a", 30), card("c", 10), card("new", 1)), rows: rows), "a", "not the one that just came in")
        XCTAssertNil(Waiting.opened("a", [], rows: rows))
    }

    /// A plan is read on a page of its own, and still opens in the list as any other (laid open, writing out
    /// what it asks, “View plan”; it used to be a row no one saw). Answered or gone, it is not the one to open.
    func testWhatIsAnsweredOnItsOwnPageOpensInTheListToo() {
        let i = items(card("cmd", 30), card("plan", 20, here: false, kind: "plan"))
        XCTAssertEqual(i.map(\.id), ["plan", "cmd"])
        XCTAssertEqual(Waiting.opened(nil, i), "plan", "the latest, whichever kind it is")
        XCTAssertEqual(Waiting.opened("cmd", i), "cmd", "still only one open")
        XCTAssertEqual(Waiting.opened(nil, items(card("plan", 20, here: false, kind: "plan"))), "plan")
        let plan = Card.decodeOne(card("plan", 20, here: false, kind: "plan"))!
        XCTAssertTrue(plan.goesIn)
        XCTAssertFalse(plan.opensHere, "answered on its own page all the same")
        XCTAssertFalse(Card.decodeOne(card("cmd", 30))!.goesIn, "answered where it is")
        let gone = Card.decodeOne(card("plan", 20, here: false, kind: "plan", extra: #","sending":"phone""#))!
        XCTAssertFalse(gone.goesIn)
        XCTAssertFalse(Waiting.card(gone).opens)
    }

    /// What such a card says when open — the questions one a line, three at most and “N more questions”; a plan its name
    /// and first two steps; a release what it takes along; the button “Answer”, “View plan”, “See what ships”.
    func testWhatACardAnsweredOnItsOwnPageSaysWhenOpen() {
        func one(_ json: String) -> Card { Card.decodeOne(#"{"id":"c","task_id":"t","answer_here":false,"# + json + "}")! }
        let task = TaskItem.decodeOne(#"{"id":"t","name":"图标状态和类型","project":"261105-PocketPane"}"#)!  // zh-ok: Chinese UI text
        let q = { (n: Int) in (1...n).map { #"{"question":"第 \#($0) 题\n怎么定？","options":[]}"# }.joined(separator: ",") }  // zh-ok: Chinese UI text
        let two = one(#""kind":"question","questions":[\#(q(2))]"#)
        XCTAssertEqual(CardText.goLines(two, task: task).rows, ["第 1 题 怎么定？", "第 2 题 怎么定？"], "one line each")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goLines(two, task: task).more, 0)
        let five = one(#""kind":"question","questions":[\#(q(5))]"#)
        XCTAssertEqual(CardText.goLines(five, task: task).rows.count, 3)
        XCTAssertEqual(CardText.goLines(five, task: task).more, 2, "「还有 2 题」")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goButton(five), L("home.goAnswer"))
        let multi = one(#""kind":"question","question":"这次要顺带改哪几处？","multi":true,"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goLines(multi, task: task).rows, ["这次要顺带改哪几处？"])  // zh-ok: Chinese UI text
        let plan = one(#""kind":"plan","title":"扫码配对的实现方案","text":"目标：扫了就连上。\n\n1. 电脑生成一次性配对码\n   五分钟内有效\n2. 手机扫码后交换密钥\n3. 你在电脑上点「允许」""#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goLines(plan, task: task).rows, ["扫码配对的实现方案", "1. 电脑生成一次性配对码", "2. 手机扫码后交换密钥"])  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goButton(plan), L("home.goPlan"))
        XCTAssertEqual(CardText.planSteps(nil), [])
        XCTAssertEqual(CardText.planSteps("没有分步的一段话。"), [])  // zh-ok: Chinese UI text
        let named = TaskItem.decodeOne(#"{"id":"t","name":"扫码配对的实现方案","project":"p"}"#)!  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goLines(plan, task: named).rows.first, "1. 电脑生成一次性配对码", "the plan called as its task: not written twice")  // zh-ok: Chinese UI text
        let release = one(#""kind":"release","project":"shop-web","items":[{"task_id":"a","name":"首页提速"},{"task_id":"b","name":"购物车角标"}]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goLines(release, task: nil).rows, [["首页提速", "购物车角标"].joined(separator: L("merge.sep"))])  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.goButton(release), L("home.goRelease"))
        XCTAssertFalse(release.canPutOff, "no 「稍后」 beside 「去看这次发什么」")  // zh-ok: Chinese UI text
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual([CardText.goButton(five), CardText.goButton(plan), CardText.goButton(release)], ["去回答", "去看计划", "去看这次发什么"])  // zh-ok: Chinese UI text
            XCTAssertEqual(L("home.moreParts %lld", 2), "还有 2 题")  // zh-ok: Chinese UI text
        }
    }

    func testSearchOnlyNameProjectBranch() {
        let s = state(cards: [], tasks: [task("t1", "扫码配对", project: "couchship", branch: "pairing-qr"),  // zh-ok: Chinese UI text
                                       task("t2", "首页加载变慢", project: "shop-web", branch: "perf-home")])  // zh-ok: Chinese UI text
        XCTAssertEqual(Search.find("pair", in: s).map(\.id), ["t1"])
        XCTAssertEqual(Search.find("SHOP", in: s).map(\.id), ["t2"])
        XCTAssertEqual(Search.find("首页", in: s).map(\.id), ["t2"])  // zh-ok: Chinese UI text
        XCTAssertEqual(Search.find("  ", in: s).count, 0)
        XCTAssertEqual(Search.find("对话里的字", in: s).count, 0)  // zh-ok: Chinese UI text
    }

    /// The row is the window title as in the sidebar; what was first said to it can be searched.
    func testTheRowIsTheWindowsTitle() {
        let json = #"{"id":"t1","name":"Relay retry","project":"couchship","branch":"relay-retry","in_copy":true,"stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"2026-11-16T10:19:00.000Z","asked":"中转断线后要能自动重发"}"#  // zh-ok: Chinese UI text
        XCTAssertEqual(TaskItem.decodeOne(json)!.title, "Relay retry", "the window title, as in the Claude sidebar")
        XCTAssertEqual(Search.find("自动重发", in: state(cards: [], tasks: [json])).map(\.id), ["t1"])  // zh-ok: Chinese UI text
    }

    /// The rows did not say which model or how much each one used.
    func testRunningRowSaysTheModelAndWhatItUsed() {
        let t = TaskItem.decodeOne(#"{"id":"t1","name":"a","project":"p","model_label":"Opus 5.5","usage":{"tokens":1240000,"usd":3.4}}"#)!
        XCTAssertEqual(t.modelLabel, "Opus 5.5")
        // “Usage 1.24 million” and “$3.40” apart, so the money can stay whole.
        XCTAssertEqual(t.usageShort, L("task.usageShort %@", Fmt.tokens(1_240_000)))
        XCTAssertEqual(t.usageMoney, "$3.40")
        let unpriced = TaskItem.decodeOne(#"{"id":"t2","name":"a","project":"p","usage":{"tokens":52000}}"#)!
        XCTAssertEqual(unpriced.usageShort, L("task.usageShort %@", Fmt.tokens(52_000)))
        XCTAssertNil(unpriced.usageMoney, "a model not on the price list: only 「用量 {用量}」, no money")  // zh-ok: Chinese UI text
        let none = TaskItem.decodeOne(#"{"id":"t3","name":"a","project":"p"}"#)!
        XCTAssertNil(none.usageShort, "before its first request")
        XCTAssertNil(none.usageMoney)
    }
}
