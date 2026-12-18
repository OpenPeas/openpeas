// People in a task: every fork of a leading @ follows the phone's examples in apps/mobile/src/screens/task/peopleAt.test.ts;
// what people say and how a task card is woven into the conversation follow peopleCards.test.ts's weave; the card's several looks and the background people.task.view are read in.

import XCTest
@testable import CouchShip

final class TaskPeopleTests: XCTestCase {
    typealias N = PeopleAt.Name
    let LI = N(peer: "a_li", name: "李琴")  // zh-ok: Chinese UI text
    let MING = N(peer: "a_ming", name: "李琴明")  // zh-ok: Chinese UI text
    let WANG = N(peer: "a_wang", name: "王宁")  // zh-ok: Chinese UI text
    var names: [N] { [LI, MING, WANG] }

    private func go(_ d: String, names: [N]? = nil, roster: PeopleAt.Roster = .ready, known: [N]?? = nil,
                    mark: PeopleAt.Mark = .init(), opening: Bool = false, files: Bool = false) -> PeopleAt.Route {
        PeopleAt.route(d, names: names ?? self.names, roster: roster, known: known ?? self.names, mark: mark, opening: opening, files: files)
    }
    private func person(_ n: N, _ t: String) -> PeopleAt.Route { .person(peer: n.peer, name: n.name, text: t) }

    func testToThePersonWithMarksFullWidthNewlinesLongestFirst() {
        XCTAssertEqual(go("@李琴 排到哪了"), person(LI, "排到哪了"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴，排到哪了"), person(LI, "排到哪了"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("＠李琴：排到哪了"), person(LI, "排到哪了"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("  @李琴\n第一行\n第二行"), person(LI, "第一行\n第二行"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴明 在吗"), person(MING, "在吗"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 @王宁 你们俩看看"), person(LI, "@王宁 你们俩看看"), "一次只对一个人")  // zh-ok: Chinese UI text
    }

    func testToClaudeAsUsual() {
        for x in ["问问 @李琴 行不行", "@src/app.ts 看看", "@李琴.md 看看这个文件", "@李琴/笔记.md", "@李琴-草稿.txt", "@赵六 在吗", "照李琴说的改", "/compact", ""] {  // zh-ok: Chinese UI text
            XCTAssertEqual(go(x), .claude, x)
        }
        XCTAssertEqual(go("@李琴 在吗", names: [], known: .some([])), .claude)  // zh-ok: Chinese UI text
        for x in ["@src/app.ts 看看", "@赵六 在吗", "问问 @李琴"] { XCTAssertEqual(PeopleAt.readAt(x, names), .none, x) }  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleAt.readAt("@", []), .none, "「人」里一个都没有时 @ 就当普通字")  // zh-ok: Chinese UI text
    }

    func testTheListNarrowsAndAFullNameIsPicked() {
        XCTAssertEqual(PeopleAt.readAt("@", names), .pick(names))
        XCTAssertEqual(PeopleAt.readAt("@李", names), .pick([LI, MING]))  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleAt.readAt("@李琴", names), .to(peer: "a_li", name: "李琴", text: "", list: [MING]))  // zh-ok: Chinese UI text
        let lz = N(peer: "x", name: "Li Qin")
        XCTAssertEqual(PeopleAt.readAt("@li", [lz]), .pick([lz]))
        XCTAssertEqual(PeopleAt.fillAt("@李", "李琴"), "@李琴 ")  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleAt.fillAt("@李琴 写了一半", "李琴"), "@李琴 写了一半", "后面写的不动")  // zh-ok: Chinese UI text
        XCTAssertTrue(PeopleAt.hasAt(" ＠") && !PeopleAt.hasAt("a@b"))
    }

    func testTwoWithTheSameName() {
        let twin = [LI, N(peer: "a_li2", name: "李琴")]  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: twin), .stop(.pick))  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleAt.readAt("@李琴 在吗", twin), .pick(twin))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: twin, mark: .init(picked: "a_li2")), person(twin[1], "在吗"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: twin, mark: .init(picked: "a_wang")), .stop(.pick))  // zh-ok: Chinese UI text
    }

    func testHeldNeverSlipsToClaude() {
        let aim = PeopleAt.Mark(aim: LI)
        let secret = "@李琴 那份报价别给他看"  // zh-ok: Chinese UI text
        for _ in 0..<5 { XCTAssertEqual(go(secret, names: [WANG], mark: .init(aim: LI, held: secret)), .held(.gone, name: "李琴")) }  // zh-ok: Chinese UI text
        XCTAssertEqual(go(secret, names: [], known: .some([WANG]), mark: aim), .held(.gone, name: "李琴"))  // zh-ok: Chinese UI text
        for x in ["@李琴哲 别给他看", "@李 琴 别给他看", "@王宁宁 别给他看", "@随便 别给他看"] {  // zh-ok: Chinese UI text
            XCTAssertEqual(go(x, mark: aim), .held(.unclear, name: "李琴"), x)  // zh-ok: Chinese UI text
        }
        XCTAssertEqual(go(secret, mark: .init(aim: LI, held: secret)), person(LI, "那份报价别给他看"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("李琴 在吗", mark: aim), .claude)  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@src/app.ts 看看", mark: aim), .claude)  // zh-ok: Chinese UI text
    }

    func testLooksMeantForAContact() {
        XCTAssertEqual(go("@李琴 在吗", names: [WANG]), .held(.absent, name: "李琴"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴明天再说", names: [LI], known: .some([LI])), .held(.unclear, name: "李琴"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李 在吗", names: [WANG]), .held(.unclear, name: "李琴"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴哲，a/b 哪个好", names: [WANG]), .held(.unclear, name: "李琴"))  // zh-ok: Chinese UI text
        let sam: [N] = [N(peer: "s", name: "Sam"), N(peer: "z", name: "Li Qin")]
        XCTAssertEqual(go("@sam明天来", names: [], known: .some(sam)), .held(.unclear, name: "Sam"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@LiQin hi", names: [], known: .some(sam)), .held(.unclear, name: "Li Qin"))
        for x in ["@sample 跑一下", "@Sam.json 看看", "@workspace 全看一遍", "@", "@ 李琴 在吗"] {  // zh-ok: Chinese UI text
            XCTAssertEqual(go(x, names: [], known: .some(sam)), .claude, x)
        }
        XCTAssertTrue(PeopleAt.isFile("@李琴/笔记.md") && PeopleAt.isFile("@a.ts，看看") && !PeopleAt.isFile("@李琴.在吗") && !PeopleAt.isFile("@李琴"))  // zh-ok: Chinese UI text
        XCTAssertNil(PeopleAt.contactLike("问问李琴", names))  // zh-ok: Chinese UI text
    }

    func testTheSameNameSomeoneElseNow() {
        let fresh = N(peer: "a_new", name: "李琴")  // zh-ok: Chinese UI text
        let mark = PeopleAt.nextMark(.init(aim: LI), "@李琴 在吗", PeopleAt.readAt("@李琴 在吗", [fresh]))  // zh-ok: Chinese UI text
        XCTAssertEqual(mark, .init(aim: LI))
        XCTAssertEqual(go("@李琴 在吗", names: [fresh], mark: mark), .held(.other, name: "李琴"))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: [fresh], mark: .init(aim: fresh, picked: "a_new")), person(fresh, "在吗"))  // zh-ok: Chinese UI text
    }

    func testTheMarkFollowsTheWords() {
        let draft = "@李琴 那份报价别给他看"  // zh-ok: Chinese UI text
        var mark = PeopleAt.Mark()
        for x in ["@", "@李", "@李琴", "@李琴 ", draft] { mark = PeopleAt.nextMark(mark, x, PeopleAt.readAt(x, names, picked: mark.picked)) }  // zh-ok: Chinese UI text
        XCTAssertEqual(mark, .init(aim: LI))
        XCTAssertEqual(go(draft, names: [], mark: mark), .held(.gone, name: "李琴"))  // zh-ok: Chinese UI text
        XCTAssertEqual(PeopleAt.nextMark(.init(aim: LI, picked: "a_li", held: "x"), "改天再说", .none), .init(), "删掉 @ 就忘了")  // zh-ok: Chinese UI text
        XCTAssertNil(PeopleAt.nextMark(.init(aim: LI), "@李", PeopleAt.readAt("@李", names)).aim, "在重新挑人")  // zh-ok: Chinese UI text
    }

    func testOnlyANameOrHalfPicked() {
        XCTAssertEqual(go("@李琴"), .stop(.empty))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴："), .stop(.empty))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴", files: true), person(LI, ""))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李"), .stop(.pick))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", opening: true), .stop(.opening))  // zh-ok: Chinese UI text
    }

    func testNotReadYetOrReadBadly() {
        XCTAssertEqual(PeopleAt.roster(loaded: true, contacts: 2, ready: true, failed: false, late: false), .ready)
        XCTAssertEqual(PeopleAt.roster(loaded: true, contacts: 0, ready: false, failed: false, late: false), .ready)
        XCTAssertEqual(PeopleAt.roster(loaded: true, contacts: 2, ready: false, failed: true, late: false), .broken)
        XCTAssertEqual(PeopleAt.roster(loaded: false, contacts: 0, ready: false, failed: false, late: false), .wait)
        XCTAssertEqual(go("@李琴 在吗", names: [], roster: .wait, known: .some(nil)), .stop(.wait))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: [], roster: .wait), .stop(.wait))  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@赵六 在吗", names: [], roster: .wait), .claude)  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: [], roster: .broken, known: .some([])), .claude)  // zh-ok: Chinese UI text
        XCTAssertEqual(go("@李琴 在吗", names: [], roster: .broken), .held(.unread, name: "李琴"))  // zh-ok: Chinese UI text
    }

    func testWrongCaseIsStillThem() {
        let qin = N(peer: "a_qin", name: "Qin Li"), sam = N(peer: "a_sam", name: "Sam")
        XCTAssertEqual(go("@qin li how far along is it", names: [qin, sam], known: .some([qin, sam])), person(qin, "how far along is it"))
        XCTAssertEqual(go("@QIN LI, hi", names: [qin, sam], known: .some([qin, sam])), person(qin, "hi"))
        XCTAssertEqual(go("@sample this one", names: [qin, sam], known: .some([qin, sam])), .claude)
        XCTAssertEqual(go("@sam.md look", names: [qin, sam], known: .some([qin, sam])), .claude)
        XCTAssertEqual(go("@sam hi", names: [qin], known: .some([qin, sam])), .held(.absent, name: "Sam"))
        XCTAssertEqual(PeopleAt.fillAt("@qin li hello", "Qin Li"), "@Qin Li hello")
    }

    /// The core's rule, the same lines the plugin and the core test (docs/protocol/samples/people/window/at-lines.json).
    func testTheSharedAtLines() throws {
        let url = LaunchRepo.root.appendingPathComponent("docs/protocol/samples/people/window/at-lines.json")
        guard let data = try? Data(contentsOf: url) else { throw XCTSkip("no at-lines.json") }
        let j = try JSONDecoder().decode(JSON.self, from: data)
        let top = j["names"].array.compactMap(\.string)
        let cases = j["cases"].array
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let names = c["names"].isNull ? top : c["names"].array.compactMap(\.string)
            let line = c["line"].string ?? ""
            let got = PeopleAt.atLine(line, names)
            if let want = c["name"].string {
                XCTAssertEqual(got?.name, want, line)
                XCTAssertEqual(got?.text, c["text"].string ?? "", line)
            } else {
                XCTAssertNil(got, line)
            }
        }
    }

    // ---------------------------------------------------------------- woven into the conversation

    private struct X { var id: String; var at: Double; var card: Bool }
    private func ids(_ w: (before: [Int: [X]], tail: [X])) -> String {
        w.before.keys.sorted().map { k in "\(k):" + w.before[k]!.map(\.id).joined(separator: ",") }.joined(separator: " ") + " | " + w.tail.map(\.id).joined(separator: ",")
    }
    private func weave(_ xs: [X], _ times: [Double], _ you: [Bool]) -> String {
        ids(TaskCards.weave(xs, at: \.at, card: \.card, times: times, you: you))
    }

    func testWeave() {
        let s = { (t: Double) in X(id: "s\(Int(t))", at: t, card: false) }
        let c = { (t: Double) in X(id: "c\(Int(t))", at: t, card: true) }
        let times: [Double] = [10, 20, 30, 40, 50]
        let you = [true, false, false, true, false]
        XCTAssertEqual(weave([s(15), c(15)], times, you), "1:s15 3:c15 | ")
        XCTAssertEqual(weave([c(45)], times, you), " | c45", "Claude 那句「写好了」在卡的上面")  // zh-ok: Chinese UI text
        XCTAssertEqual(weave([s(25), c(15)], times, you), "2:c15,s25 | ", "后说的话不会跑到先有的卡上面")  // zh-ok: Chinese UI text
        XCTAssertEqual(weave([c(60), s(55)], times, you), " | s55,c60")
        XCTAssertEqual(weave([s(5)], [.nan, 20], [true, false]), "1:s5 | ", "时间拿不到的那行不拿来比")  // zh-ok: Chinese UI text
        XCTAssertEqual(weave([s(1)], [], []), " | s1", "对话还没到也先摆出来")  // zh-ok: Chinese UI text
    }

    // ---------------------------------------------------------------- the cards and the core's answer

    func testTheCoresAnswerAndTheCards() {
        let j = UIState.decode(Data(#"""
        {"people":{"_task":{"t1":{"ok":true,
          "here":[{"peer":"a_li","scope":"project"}],
          "out":{"a_wang":1000},
          "talk":[{"id":"m1","who":"me","kind":"text","text":"where is it up to?","at":500,"peer":"a_li","ask_id":"ask_1"}],
          "asks":[{"ask_id":"ask_1","peer":"a_li","role":"sender","state":"delivered","title":"export button","items":4,"done":3,"at":900,"sent_at":100},
                  {"ask_id":"ask_2","peer":"a_li","role":"sender","state":"working","title":"home page image","items":4,"done":1,"at":800,"sent_at":200},
                  {"ask_id":"ask_3","peer":"a_wang","role":"sender","state":"declined","title":"quote","items":2,"at":1500,"sent_at":50},
                  {"ask_id":"ask_4","peer":"a_li","role":"sender","state":"accepted","title":"login page","items":1,"at":700,"sent_at":10}],
          "drafts":[{"draft_id":"dr_1","to":"a_wang","stage":"ready","brief":{"title":"the contacts row","one_line":"add contacts","items":[{},{},{}],"estimate":"half a day","your_choices":[1,2,3]},"updated_ms":1200,"adds_to_window":true}]}}}}
        """#.utf8))
        let v = TaskPeopleView(j.people["_task"]["t1"])
        XCTAssertEqual(v.here, [TaskPerson(peer: "a_li", scope: "project")])
        XCTAssertEqual(v.out["a_wang"], 1000)
        XCTAssertEqual(v.talk.first?.peer, "a_li")
        XCTAssertEqual(TaskCards.matters(v, peer: "a_li").map(\.askId), ["ask_2", "ask_1"], "最近派出的在前，办完的不列")  // zh-ok: Chinese UI text
        let names = ["a_li": "李琴", "a_wang": "王宁"]  // zh-ok: Chinese UI text
        let cards = TaskCards.cards(v, name: { names[$0] ?? "?" }, went: ["ask_4": "done"])
        XCTAssertEqual(cards.map(\.id), ["ask_4", "ask_2", "ask_1", "ask_3", "dr:dr_1"])
        let delivered = cards.first { $0.id == "ask_1" }!
        XCTAssertTrue(delivered.warm && delivered.open)
        XCTAssertEqual(delivered.acts.map(\.act), [.review])
        let working = cards.first { $0.id == "ask_2" }!
        XCTAssertFalse(working.warm || working.open)
        XCTAssertEqual(working.progress?.done, 1)
        let declined = cards.first { $0.id == "ask_3" }!
        XCTAssertTrue(declined.elsewhere, "王宁已经移走了")  // zh-ok: Chinese UI text
        XCTAssertFalse(declined.warm, "移走以后的动静不在这里等我")  // zh-ok: Chinese UI text
        XCTAssertEqual(declined.at, 1000)
        let draft = cards.last!
        XCTAssertEqual(draft.acts.map(\.act), [.edit, .send])
        XCTAssertEqual(draft.small.count, 2, "照你勾的写的；发出去会把他加进来")  // zh-ok: Chinese UI text
        let took = cards.first { $0.id == "ask_4" }!
        XCTAssertTrue(took.acts.isEmpty, "交给 Claude 了")  // zh-ok: Chinese UI text
        let notYet = TaskCards.card(v.asks[3], name: "李琴")  // zh-ok: Chinese UI text
        XCTAssertEqual(notYet.acts.map(\.act), [.goOn])
        XCTAssertEqual(TaskCards.sayLabel(v.talk[0].line, name: "李琴", title: "导出按钮"), L("p.task.people.saidTo %@", "李琴") + " · 导出按钮")  // zh-ok: Chinese UI text
    }

    /// The state's `people` per task reads.
    func testTheTaskListCarriesItsPeople() {
        let j = UIState.decode(Data(#"{"mini":{"tasks":[{"id":"t1","name":"x","project":"shop","people":[{"peer":"a_li","scope":"window"}]},{"id":"t2","name":"y","project":"shop"}]}}"#.utf8))
        XCTAssertEqual(j.mini.tasks.first?.people, [TaskPerson(peer: "a_li", scope: "window")])
        XCTAssertEqual(j.mini.tasks.last?.people, [])
    }
}
