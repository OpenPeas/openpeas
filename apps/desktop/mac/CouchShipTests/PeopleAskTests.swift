// Asking someone to take on a task, taking one on, and reviewing the result, on the Mac: how one task and one draft read and every line written, following the phone examples in
// apps/mobile/src/people/ask/view.test.ts, screens/home/askCards.test.ts and screens/ask/reviewModel.test.ts
// (Wed 2026-12-09 10:00, the contact LI, the task "export button on iPad"). The core gives folded facts (crates/core/src/people/desk_ask.rs);
// they are built here in the same shape. Chinese only.

import XCTest
@testable import CouchShip

final class PeopleAskTests: XCTestCase {
    private let ME = "a_me", LI = "a_li"
    /// 2026-12-09 is a Wednesday, 10:00 here.
    private func at(_ h: Int, _ m: Int = 0, day: Int = 9) -> Double {
        var c = DateComponents()
        (c.year, c.month, c.day, c.hour, c.minute) = (2026, 12, day, h, m)
        return Calendar.current.date(from: c)!.timeIntervalSince1970 * 1000
    }
    private var now: Double { at(10) }
    private var t: AskText { AskText(now: now, nameOf: { [LI] in $0 == LI ? "李琴" : "我" }) }  // zh-ok: Chinese UI text
    private func iso(_ ms: Double) -> String {
        let f = ISO8601DateFormatter()
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }
    private func j(_ x: Any) -> JSON {
        let d = try! JSONSerialization.data(withJSONObject: x)
        return try! JSONDecoder().decode(JSON.self, from: d)
    }
    private var fields: [String: Any] {
        ["title": "iPad 上的导出按钮", "one_line": "修好并带日期", "want": "按钮露出来", "careful": "别动 iPhone", "estimate": "半天",  // zh-ok: Chinese UI text
         "due_at": iso(at(18, day: 11)), "decider": "sender", "project_hint": "261105-小账本", "fixed": ["文件名不改"], "your_choices": ["带日期"]]  // zh-ok: Chinese UI text
    }
    private let items: [[String: Any]] = [["item_id": "it_1", "text": "按钮看得到", "level": "must"], ["item_id": "it_2", "text": "旧数据留 30 天", "level": "nice"]]  // zh-ok: Chinese UI text

    /// One matter as `people.ask` / `people.cards` give it.
    private func matter(_ state: String, mine: Bool = true, page: [String: Any] = [:], local: [String: Any] = [:], told: [String: Any] = [:],
                        take: [String: Any]? = nil, folded: [String: Any] = [:], events: [[String: Any]] = [], steps: [[String: Any]] = []) -> AskMatter {
        var f: [String: Any] = ["state": state, "version": 1, "items": items, "fields": fields, "item_states": [String: Any](), "pending_decisions": [String](),
                                "delivered_by_clone": false, "taker_seen_ok": false, "versions": [["n": 1, "event_id": "m_brief", "from_account": mine ? ME : LI, "by": "clone",
                                                                                                      "at_ms": at(9), "changes": [], "changed_fields": [], "fields": fields, "items": items]],
                                "steps": steps]
        for (k, v) in folded { f[k] = v }
        var p: [String: Any] = ["questions": [], "state_since": at(9)]
        for (k, v) in page { p[k] = v }
        var x: [String: Any] = ["ask_id": "ask_1", "peer": LI, "role": mine ? "sender" : "taker", "sender": mine ? ME : LI, "taker": mine ? LI : ME,
                                "folded": f, "local": local, "told": told, "page": p, "last_event_ms": at(9, 30), "events": events]
        if let take { x["take"] = take }
        return AskMatter(j(x))
    }

    // ---- days (view.test.ts, due date)

    func testDueAndHeadLines() {
        let d = { (day: Int) in self.t.dueLabel(.str(self.iso(self.at(18, day: day)))) }
        XCTAssertEqual([d(9), d(10), d(11), d(13), d(14), d(20), d(21)], ["今天要", "明天要", "周五要", "周日要", "下周一要", "下周日要", "12月21日要"])  // zh-ok: Chinese UI text
        // Saturday: Sunday is “Tomorrow”, Monday the week after.
        var c = DateComponents()
        (c.year, c.month, c.day, c.hour) = (2026, 12, 12, 10)
        let sat = AskText(now: Calendar.current.date(from: c)!.timeIntervalSince1970 * 1000, nameOf: { _ in "李琴" })  // zh-ok: Chinese UI text
        XCTAssertEqual([13, 14, 18, 20, 21].map { sat.dueLabel(.str(self.iso(self.at(9, day: $0)))) }, ["明天要", "下周一要", "下周五要", "下周日要", "12月21日要"])  // zh-ok: Chinese UI text
        XCTAssertEqual(sat.dueLabel(.str(iso(at(9, day: 10)))), "12月10日要", "past due: the day as it was")  // zh-ok: Chinese UI text
        XCTAssertNil(t.dueLabel(.null))
        XCTAssertEqual(t.headLine(estimate: .str("半天"), due: .str(iso(at(18, day: 11))), name: "李琴", how: "sent"), "你托付给李琴 · 估半天 · 周五要")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.headLine(estimate: .null, due: .null, name: "李琴", how: "draft"), "托付给李琴 · 没说期限")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.headLine(estimate: .str("半天"), due: .str(iso(at(18, day: 11))), name: "李琴", how: "taken"), "李琴托付给你 · 估半天 · 周五要")  // zh-ok: Chinese UI text
        XCTAssertEqual(AskDay.parse("2026-12-11").map { AskDay.weekday($0) }, 4, "a date alone is that day here")
        XCTAssertEqual(AskText.short("261105-小账本"), "小账本")  // zh-ok: Chinese UI text
    }

    // ---- the box over a conversation (view.test.ts, top box)

    func testDraftRows() {
        func d(_ x: [String: Any]) -> AskDraft {
            var b: [String: Any] = ["draft_id": "dr_1", "to": LI, "stage": "looking", "turn": 1, "said": "按钮没了，修一下", "project_name": "261105-小账本", "updated_ms": now]  // zh-ok: Chinese UI text
            for (k, v) in x { b[k] = v }
            return AskDraft(j(b))
        }
        let r = t.draftRow(d([:]))!
        XCTAssertEqual([r.line1, r.title, r.line3], ["小账本 · 托付给李琴", "按钮没了，修一下", "你的分身在看"])  // zh-ok: Chinese UI text
        XCTAssertTrue(r.spinning)
        XCTAssertFalse(r.urgent)
        let q: [String: Any] = ["question_id": "q", "text": "?", "options": []]
        let a = t.draftRow(d(["stage": "asking", "questions": [q, q, q]]))!
        XCTAssertEqual([a.line3, a.button], ["有 3 个问题等你定", "去答"])  // zh-ok: Chinese UI text
        XCTAssertEqual(t.draftRow(d(["stage": "writing"]))!.line3, "你的分身在写")  // zh-ok: Chinese UI text
        let ready = t.draftRow(d(["stage": "ready", "brief": fields.merging(["items": items]) { a, _ in a }]))!
        XCTAssertEqual([ready.line3, ready.button, ready.title], ["写好了，等你发", "去看", "iPad 上的导出按钮"])  // zh-ok: Chinese UI text
        XCTAssertTrue(ready.urgent)
        let bad = t.draftRow(d(["trouble": ["outcome": "failed"]]))!
        XCTAssertEqual(bad.line3, "没读成，点一下重试")  // zh-ok: Chinese UI text
        XCTAssertFalse(bad.urgent || bad.spinning)
        XCTAssertEqual(t.draftRow(d(["trouble": ["outcome": "quota", "resets_at": iso(at(21))]]))!.line3, "额度用完了，21:00 恢复，到时接着读")  // zh-ok: Chinese UI text
        XCTAssertNil(t.draftRow(d(["stage": "sent"])))
        XCTAssertNil(t.draftRow(d(["revise_of": ["ask_id": "ask_1", "version": 1]])), "a 改要求 draft goes on its matter's row")  // zh-ok: Chinese UI text
    }

    func testRowsOfOnesIAsked() {
        let sent = t.askRow(matter("sent"))!
        XCTAssertEqual([sent.line1, sent.title, sent.line3], ["小账本 · 你托付给李琴", "iPad 上的导出按钮", "送到了，等李琴看"])  // zh-ok: Chinese UI text
        XCTAssertFalse(sent.urgent)
        var off = t
        off.unreachable = { _ in true }
        XCTAssertEqual(off.askRow(matter("sent"))!.line3, "李琴现在收不到你的消息")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.askRow(matter("clarifying"))!.line3, "李琴的分身在问")  // zh-ok: Chinese UI text
        let work = t.askRow(matter("working", folded: ["item_states": ["it_1": "done"]]))!
        XCTAssertEqual([work.line1, work.line3], ["小账本 · 周五要", "李琴在做"])  // zh-ok: Chinese UI text
        XCTAssertEqual(work.progress?.done, 1)
        XCTAssertEqual(work.progress?.total, 2)
        let no = t.askRow(matter("declined", page: ["decline": ["reason": "排满了", "at_ms": at(9, 5), "event_id": "m_d"]]))!  // zh-ok: Chinese UI text
        XCTAssertEqual([no.line3, no.button], ["李琴没接受", "去看"])  // zh-ok: Chinese UI text
        XCTAssertTrue(no.urgent)
        XCTAssertNil(t.askRow(matter("declined", local: ["known": now])), "「知道了」 puts it away")  // zh-ok: Chinese UI text
        XCTAssertNil(t.askRow(matter("declined", local: ["replaced_by": ["ask_id": "ask_2", "peer": "a_x"]])), "handed to someone else")
        let got = t.askRow(matter("delivered", page: ["deliver": ["body": ["items": []], "at_ms": at(9, 40), "event_id": "m_dl"]]))!
        XCTAssertEqual([got.line3, got.button], ["李琴交付了，等你验收", "去验收"])  // zh-ok: Chinese UI text
        let byClone = t.askRow(matter("delivered", folded: ["delivered_by_clone": true]))!
        XCTAssertEqual(byClone.line3, "李琴的分身交的，李琴还没看。")  // zh-ok: Chinese UI text
        XCTAssertFalse(byClone.urgent, "their clone delivered, they did not look: not waiting for me")
        let q: [String: Any] = ["question_id": "q1", "who": "taker", "by": "clone", "text": "带日期吗", "at_ms": at(9, 20), "event_id": "m_q", "escalated": ["at_ms": at(9, 21), "who": "sender"]]  // zh-ok: Chinese UI text
        let asked = t.askRow(matter("working", page: ["questions": [q]]))!
        XCTAssertEqual([asked.line3, asked.button], ["李琴的分身问了 1 句", "去回话"])  // zh-ok: Chinese UI text
        XCTAssertNil(t.askRow(matter("accepted")))
        XCTAssertNil(t.askRow(matter("cancelled")))
        let stuck = t.askRow(matter("working", page: ["progress": ["doing": "stuck", "text": "卡住了", "at_ms": at(9, 50)]]))!  // zh-ok: Chinese UI text
        XCTAssertEqual(stuck.line3, "李琴那边卡住了")  // zh-ok: Chinese UI text
    }

    /// The box: drafts and matters, waiting for me first.
    func testTheBoxOrder() {
        var people: [String: Any] = ["status": "ready", "contacts": [["id": LI, "name": "李琴", "tier": "me", "notify": "all", "reach": "ok", "unread": 0, "rev": 1]]]  // zh-ok: Chinese UI text
        let a1 = ["ask_id": "ask_1", "peer": LI, "role": "sender", "folded": ["state": "sent", "items": items, "fields": fields], "last_event_ms": at(9, 50)] as [String: Any]
        let a2 = ["ask_id": "ask_2", "peer": LI, "role": "sender", "folded": ["state": "declined", "items": items, "fields": ["title": "B"]], "last_event_ms": at(8)] as [String: Any]
        people["cards"] = ["asks": [a1, a2], "drafts": [["draft_id": "dr_1", "to": LI, "stage": "looking", "said": "x", "updated_ms": at(9, 55)]]]
        let book = AskBook(j(people))
        let rows = t.rows(book, peer: LI, tier: "me")
        XCTAssertEqual(rows.map(\.id), ["ask_2", "dr_1", "ask_1"])
    }

    // ---- a matter opened

    func testTopBlocks() {
        XCTAssertEqual(t.topOf(matter("sent")), .init(warm: false, title: "送到了，等李琴看", body: ["李琴接受了就开工。"]))  // zh-ok: Chinese UI text
        let no = t.topOf(matter("declined", page: ["decline": ["reason": "排满了", "at_ms": at(9, 5), "event_id": "m_d"]]))!  // zh-ok: Chinese UI text
        XCTAssertEqual(no, .init(warm: true, title: "李琴没接受这件事", body: ["李琴说：「排满了」"]))  // zh-ok: Chinese UI text
        XCTAssertEqual(t.topOf(matter("declined"))!.body, ["李琴没说原因。"])  // zh-ok: Chinese UI text
        XCTAssertEqual(t.topOf(matter("cancelled")), .init(warm: false, title: "你取消了这件事", body: ["李琴那边会看到你取消了。"]))  // zh-ok: Chinese UI text
        // At work it says so too, with the ring beside it.
        let w = t.topOf(matter("working"))!
        XCTAssertEqual(w.title, "李琴在做")  // zh-ok: Chinese UI text
        XCTAssertEqual(w.ring, .init(done: 0, total: 2))
        XCTAssertEqual(w.body, ["做到了 0 条，还有 2 条"])  // zh-ok: Chinese UI text
        XCTAssertEqual(t.itemsHead(matter("working")), "2 条", "the ring says how far; the head only counts")  // zh-ok: Chinese UI text
        let swapped = t.topOf(matter("sent", local: ["swapped_from": ["ask_id": "ask_0", "peer": "a_wang"]]))!
        XCTAssertEqual(swapped.body.last, "先托付过我这一段，李琴那边看不到。")  // zh-ok: Chinese UI text
    }

    func testChecklistAfterDelivery() {
        let deliver: [String: Any] = ["body": ["items": [["item_id": "it_1", "result": "done"], ["item_id": "it_2", "result": "done", "how_verified": "没验"]]],  // zh-ok: Chinese UI text
                                      "at_ms": at(9, 40), "event_id": "m_dl"]
        let check: [String: Any] = ["delivery_event_id": "m_dl", "items": [["item_id": "it_1", "verdict": "ok"], ["item_id": "it_2", "verdict": "doubt", "note": "iPad 上没试"]]]  // zh-ok: Chinese UI text
        let m = matter("delivered", page: ["deliver": deliver], told: ["check": check])
        let rows = t.itemRows(m)
        // Not known before it is done.
        XCTAssertEqual(rows.map(\.mark), ["ask", "done"])
        XCTAssertEqual(rows[0].note, "还不知道行不行：iPad 上没试")  // zh-ok: Chinese UI text
        XCTAssertTrue(rows[0].nice)
        XCTAssertEqual(t.itemsHead(m), "做到 1/2")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.checkLine(m), "你的分身逐条对过了：1 条做到了，1 条还不知道。")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.itemsHead(matter("sent")), "2 条")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.itemRows(matter("sent")).map(\.mark), ["num", "num"])
        // An old check (another delivery) does not count.
        let old = matter("delivered", page: ["deliver": deliver], told: ["check": check.merging(["delivery_event_id": "m_old"]) { _, b in b }])
        XCTAssertNil(t.checkLine(old))
        XCTAssertNil(AskText.saidHow(.str("没验")))  // zh-ok: Chinese UI text
        XCTAssertEqual(AskText.saidHow(.str("只在 iPhone 上验过")), "只在 iPhone 上验过")  // zh-ok: Chinese UI text
    }

    func testReviewButtons() {
        let deliver: [String: Any] = ["body": ["items": [["item_id": "it_1", "result": "done"], ["item_id": "it_2", "result": "done"]]], "at_ms": at(9, 40), "event_id": "m_dl"]
        let allOk = matter("delivered", page: ["deliver": deliver], told: ["check": ["delivery_event_id": "m_dl", "items": [["item_id": "it_1", "verdict": "ok"], ["item_id": "it_2", "verdict": "ok"]]]])
        XCTAssertEqual(ReviewView.of(allOk).bottom, "two", "all done: 退回 and 收下 only")  // zh-ok: Chinese UI text
        XCTAssertEqual(ReviewView.summary(ok: 2, missing: 0, doubt: 0), "2 条都做到了。")  // zh-ok: Chinese UI text
        let doubt = matter("delivered", page: ["deliver": deliver], told: ["check": ["delivery_event_id": "m_dl", "items": [["item_id": "it_1", "verdict": "ok"], ["item_id": "it_2", "verdict": "doubt", "note": "没试"]]]])  // zh-ok: Chinese UI text
        let r = ReviewView.of(doubt)
        XCTAssertEqual([r.bottom, "\(r.ok)", "\(r.doubt)"], ["four", "1", "1"])
        XCTAssertEqual(ReviewView.summary(ok: 3, missing: 0, doubt: 1), "3 条做到了，1 条还不知道。")  // zh-ok: Chinese UI text
        // ask to check again: what my clone found not clear; send back: the ticked lines with my words, the others as checked.
        let ev = ReviewView.items(doubt, outcome: "needs_evidence")
        XCTAssertEqual(ev.compactMap { $0["verdict"] as? String }, ["ok", "need_proof"])
        let back = ReviewView.items(doubt, outcome: "reject", picked: ["it_1"], said: " 还是旧的 ")  // zh-ok: Chinese UI text
        XCTAssertEqual(back.first?["verdict"] as? String, "not_done")
        XCTAssertEqual(back.first?["note"] as? String, "还是旧的")  // zh-ok: Chinese UI text
        let part = ReviewView.items(doubt, outcome: "accept_partial")
        XCTAssertEqual(part.compactMap { $0["verdict"] as? String }, ["ok", "moved"])
        // Something left for me to decide comes first.
        let left = matter("delivered", page: ["deliver": deliver.merging(["body": ["items": [], "decisions": [["decision_id": "d1", "text": "按钮放哪", "chose": "右上", "options": ["左上"], "by": "clone"]]]]) { _, b in b }],  // zh-ok: Chinese UI text
                          folded: ["pending_decisions": ["d1"]])
        let l = ReviewView.of(left)
        XCTAssertEqual(l.bottom, "decideFirst")
        XCTAssertEqual(l.decisions.first?.options, ["右上", "左上"])  // zh-ok: Chinese UI text
        XCTAssertTrue(l.decisions.first?.byClone == true)
        XCTAssertEqual(ReviewView.of(matter("accepted")).bottom, "after")
    }

    func testTheWholeBrief() {
        let m = matter("sent")
        let f = t.fullView(brief: m.fields, items: m.items, name: "李琴", how: "sent")  // zh-ok: Chinese UI text
        XCTAssertEqual(f.sections.map(\.title), ["谁托付给谁", "要什么", "最要小心", "怎样算完", "已定不改", "你定的"])  // zh-ok: Chinese UI text
        XCTAssertEqual(f.sections[0].lines[0].text, "你托付给李琴 · 估半天 · 周五要 · 你拍板")  // zh-ok: Chinese UI text
        XCTAssertNil(f.banner)
        let text = t.fullText(title: m.title, project: "小账本", f)  // zh-ok: Chinese UI text
        XCTAssertTrue(text.hasPrefix("iPad 上的导出按钮\n小账本\n\n【谁托付给谁】"))  // zh-ok: Chinese UI text
        XCTAssertTrue(text.contains("2. 旧数据留 30 天（不强求）"))  // zh-ok: Chinese UI text
        XCTAssertTrue(text.contains("【已定不改】\n- 文件名不改"))  // zh-ok: Chinese UI text
    }

    func testTheLog() {
        let steps: [[String: Any]] = [["event_id": "m_brief", "at_ms": at(9), "type": "ask.brief", "who": "sender", "by": "clone", "skipped": false],
                                      ["event_id": "m_a", "at_ms": at(9, 10), "type": "ask.accept", "who": "taker", "skipped": false],
                                      ["event_id": "m_x", "at_ms": at(9, 11), "type": "ask.accept", "who": "sender", "skipped": true],
                                      ["event_id": "m_d", "at_ms": at(9, 40), "type": "ask.deliver", "who": "taker", "skipped": false]]
        let events: [[String: Any]] = [["id": "m_d", "at": at(9, 40), "from": LI, "body": ["type": "ask.deliver", "summary": "按钮挪回右上"]]]  // zh-ok: Chinese UI text
        let rows = t.logRows(matter("delivered", events: events, steps: steps))
        XCTAssertEqual(rows.map(\.text), ["你发给了李琴，第 1 版", "李琴接受了，开工", "李琴交付了"])  // zh-ok: Chinese UI text
        XCTAssertEqual(rows.last?.sub, "按钮挪回右上")  // zh-ok: Chinese UI text
        XCTAssertEqual(t.byDays(rows).map(\.title), ["今天"])  // zh-ok: Chinese UI text
        XCTAssertEqual(t.sinceLine(matter("working", page: ["accept": ["at_ms": at(9, 10)]])), "今天 09:10 开工的")  // zh-ok: Chinese UI text
        XCTAssertEqual(AskText.costLine(matter("working", told: ["cost": ["cost_usd": 0.4213]])), "这件事你这边的分身花了 $0.42（折合 API 费用）")  // zh-ok: Chinese UI text
        XCTAssertNil(AskText.costLine(matter("working")))
    }

    // ---- asked of me

    func testTheTakersPage() {
        let new = TakeView.of(matter("sent", mine: false), t, tier: "me")
        XCTAssertEqual(new.top?.title, "李琴托付给你一件事")  // zh-ok: Chinese UI text
        XCTAssertEqual(new.buttons.map { $0.map(\.label) }, [["讨论需求", "接受"], ["忽略", "拒绝"]])  // zh-ok: Chinese UI text
        XCTAssertEqual(new.buttons.flatMap { $0 }.filter(\.primary).map(\.id), ["accept"], "one solid orange")
        XCTAssertEqual(new.openIn, "261105-小账本")  // zh-ok: Chinese UI text
        let differ = TakeView.of(matter("sent", mine: false, take: ["step": "discuss", "mismatches": [["theirs": "放右上", "mine": "右上被占了"]],  // zh-ok: Chinese UI text
                                                                    "words": ["about": "discuss", "text": "右上被占了，放左上行吗？"]]), t, tier: "me")  // zh-ok: Chinese UI text
        XCTAssertEqual(differ.top?.title, "你的分身读过了，有 1 处对不上")  // zh-ok: Chinese UI text
        XCTAssertEqual(differ.words, "右上被占了，放左上行吗？")  // zh-ok: Chinese UI text
        XCTAssertEqual(differ.buttons.map { $0.map(\.id) }, [["send_words"], ["accept_direct", "decline"]])
        let fit = TakeView.of(matter("sent", mine: false, take: ["step": "discuss"]), t, tier: "me")
        XCTAssertEqual(fit.top?.title, "你的分身读过了，都对得上")  // zh-ok: Chinese UI text
        let done = TakeView.of(matter("working", mine: false, take: ["step": "wait_deliver", "checks": [["item_id": "it_1", "verdict": "ok"], ["item_id": "it_2", "verdict": "ok"]],
                                                                     "delivery": ["delivery_id": "dl_1", "summary": "按钮挪回右上了"]]), t, tier: "me")  // zh-ok: Chinese UI text
        XCTAssertEqual(done.top?.title, "做完了，等你交付")  // zh-ok: Chinese UI text
        XCTAssertEqual(done.top?.body, ["按钮挪回右上了", "你的分身对过：2 条都做到了。你点了才交给李琴。"])  // zh-ok: Chinese UI text
        XCTAssertEqual(done.buttons.map { $0.map(\.label) }, [["还要改", "交付给李琴"]])  // zh-ok: Chinese UI text
        let row = t.takeRow(matter("sent", mine: false), tier: "me")!
        XCTAssertEqual([row.line1, row.line3, row.button], ["小账本 · 李琴托付给你 · 周五要", "等你接受", "去看"])  // zh-ok: Chinese UI text
        XCTAssertNil(t.takeRow(matter("sent", mine: false, local: ["ignored": true]), tier: "me"), "ignored: off the box")
        XCTAssertEqual(t.takeRow(matter("working", mine: false, take: ["step": "working"]), tier: "me")?.urgent, false)
    }

    // ---- home page (askCards.test.ts)

    func testHomeCards() {
        let take = PersonCards.card(matter("sent", mine: false), t, tier: "me")!
        XCTAssertEqual([take.kind, take.need, take.gray, take.head, take.go], ["accept", "需要你 · 接受", "李琴托付给你，周五要", "修好并带日期", "去看"])  // zh-ok: Chinese UI text
        XCTAssertEqual(take.lines, ["估半天 · 周五要 · 怎样算完 2 条"])  // zh-ok: Chinese UI text
        XCTAssertNil(PersonCards.card(matter("sent", mine: false, take: ["step": "reading"]), t, tier: "receive"), "my clone is still reading: not mine yet")
        XCTAssertNil(PersonCards.card(matter("sent"), t, tier: "me"), "sent by me, waiting for them")
        let deliver: [String: Any] = ["body": ["items": []], "at_ms": at(9, 40), "event_id": "m_dl"]
        let review = PersonCards.card(matter("delivered", page: ["deliver": deliver]), t, tier: "me")!
        XCTAssertEqual([review.kind, review.need, review.gray, review.go], ["review", "需要你 · 验收", "交付了，你的分身在对", "去验收"])  // zh-ok: Chinese UI text
        XCTAssertEqual(review.round, "deliver:m_dl")
        let no = PersonCards.card(matter("declined", page: ["decline": ["at_ms": at(9, 5), "event_id": "m_d"]]), t, tier: "me")!
        XCTAssertEqual([no.kind, no.gray, no.head], ["declined", "李琴没接受", "李琴没接受这件事。"])  // zh-ok: Chinese UI text
        XCTAssertEqual(no.lines, ["李琴没说原因"])  // zh-ok: Chinese UI text
        let pick = PersonCards.card(matter("working", mine: false, take: ["step": "wait_project"]), t, tier: "me")!
        XCTAssertEqual([pick.kind, pick.go], ["pickProject", "去选"])  // zh-ok: Chinese UI text
        let d = AskDraft(j(["draft_id": "dr_1", "to": LI, "stage": "asking", "said": "x", "questions": [["question_id": "q", "text": "放哪？", "options": []]], "updated_ms": now]))  // zh-ok: Chinese UI text
        let q = PersonCards.card(d, t)!
        XCTAssertEqual([q.kind, q.need, q.gray], ["questions", "需要你 · 回答 1 个问题", "写之前先问你"])  // zh-ok: Chinese UI text
        XCTAssertEqual(q.list, ["放哪？"])  // zh-ok: Chinese UI text
        let r = PersonCards.card(PeopleRequest(j(["id": "r1", "account": "a_z", "email": "zhou@example.com", "name": "周七", "via": "email", "at": now])))  // zh-ok: Chinese UI text
        XCTAssertEqual([r.kind, r.title, r.need, r.gray], ["contact", "周七想加你为联系人", "需要你 · 同意", "zhou@example.com"])  // zh-ok: Chinese UI text
    }

    /// The home page's number counts a contact's cards; one put off (this round) does not.
    func testCountedAndPutOff() {
        UserDefaults.standard.removeObject(forKey: PersonLater.key)
        defer { UserDefaults.standard.removeObject(forKey: PersonLater.key) }
        let s = UIState.decode(Data(#"""
        {"badge":1,"people":{"status":"ready","contacts":[{"id":"a_li","name":"\#u{674E}\#u{7434}","tier":"me","notify":"all","reach":"ok","unread":0,"rev":1}],
         "requests":[{"id":"r1","account":"a_z","email":"zhou@example.com","at":1}],
         "cards":{"asks":[{"ask_id":"ask_1","peer":"a_li","role":"taker","folded":{"state":"sent","items":[],"fields":{"title":"x"}},"page":{"state_since":2}}],"drafts":[]}}}
        """#.utf8))
        XCTAssertEqual(s.personCards().cards.map(\.kind), ["accept", "contact"])
        XCTAssertEqual(s.decideCount, 3)
        XCTAssertEqual(DecideModel(s).items.count, 2)
        PersonLater.put(s.personCards().cards[0], true)
        XCTAssertEqual(s.decideCount, 2, "put off: not counted")
        XCTAssertEqual(DecideModel.later(s).map(\.id), ["ask:accept:ask_1"])
    }

    // ---- the phone's reviewModel / incomingView examples

    private func delivered(_ verdicts: [String: String]) -> AskMatter {
        let deliver: [String: Any] = ["body": ["items": [["item_id": "it_1", "result": "done"], ["item_id": "it_2", "result": "done"]]], "at_ms": at(10), "event_id": "m_dl"]
        let check: [String: Any] = ["delivery_event_id": "m_dl", "items": verdicts.map { ["item_id": $0.key, "verdict": $0.value] }]
        return matter("delivered", page: ["deliver": deliver], told: ["check": check])
    }

    func testReviewPutsWhatIsWrongFirst() {
        let rows = t.itemRows(delivered(["it_1": "ok", "it_2": "missing"]))
        XCTAssertEqual(rows.map(\.id), ["it_2", "it_1"], "not done first, done last")
        XCTAssertEqual(rows.map(\.n), [2, 1], "each keeps its number")
    }

    func testTakingAsksOnceMoreUnlessAllDone() {
        XCTAssertNil(ReviewView.of(delivered(["it_1": "ok", "it_2": "ok"])).takeAsk(), "all done: taken at once")
        XCTAssertEqual(ReviewView.of(delivered(["it_1": "ok", "it_2": "missing"])).takeAsk()?.title, "还有 1 条没做到，也一起收下？")  // zh-ok: Chinese UI text
        XCTAssertEqual(ReviewView.of(delivered(["it_1": "doubt", "it_2": "missing"])).takeAsk()?.title, "还有 1 条没做到，1 条不知道行不行，也一起收下？")  // zh-ok: Chinese UI text
        let unchecked = matter("delivered", page: ["deliver": ["body": ["items": []], "at_ms": at(10), "event_id": "m_dl"]])
        XCTAssertEqual(ReviewView.of(unchecked).takeAsk()?.title, "你的分身还没对过，直接收下？")  // zh-ok: Chinese UI text
        XCTAssertTrue(ReviewView.checking(unchecked, cloneUp: true), "nothing checked yet: my clone is at it, no buttons")
        XCTAssertFalse(ReviewView.checking(unchecked, cloneUp: false))
        XCTAssertEqual(t.topOf(delivered(["it_1": "ok", "it_2": "missing"]))?.ring, .init(done: 1, total: 2))
    }

    func testSecretInWhatIHandOverIsRedAndAsked() {
        let take: [String: Any] = ["step": "wait_deliver", "checks": [["item_id": "it_1", "verdict": "ok"], ["item_id": "it_2", "verdict": "ok"]],
                                   "delivery": ["delivery_id": "dl_1", "summary": "写好了"], "held": "looks_like_secret",  // zh-ok: Chinese UI text
                                   "held_at": [["where": "item", "item_id": "it_2"], ["where": "file", "name": "a.env"]]]
        let v = TakeView.of(matter("working", mine: false, take: take), t, tier: "receive")
        XCTAssertTrue(v.secret)
        XCTAssertEqual(v.top?.red, true)
        XCTAssertEqual(v.top?.title, "交的东西里有像密码的内容")  // zh-ok: Chinese UI text
        XCTAssertEqual(v.top?.body.first, "拦下的是：「旧数据留 30 天」、文件 a.env")  // zh-ok: Chinese UI text
        XCTAssertEqual(TakeView.heldWord("clone_may_not_send", name: "李琴"), "你关了分身替你交，要你点了才交。")  // zh-ok: Chinese UI text
        XCTAssertNil(TakeView.heldWord("person_delivers", name: "李琴"), "「我自己来」 says itself")  // zh-ok: Chinese UI text
    }

    func testTakenAtWorkSaysSoWithTheRing() {
        let m = matter("working", mine: false, take: ["step": "working"], folded: ["item_states": ["it_1": "done"]])
        let v = TakeView.of(m, t, tier: "receive")
        XCTAssertEqual(v.top?.title, "你的分身在做")  // zh-ok: Chinese UI text
        XCTAssertEqual(v.top?.ring, .init(done: 1, total: 2))
        XCTAssertEqual(t.itemsHead(m), "做到 1/2")  // zh-ok: Chinese UI text
    }

    // ---- which project it opens in (the bottom never saw what the middle picked)

    func testTheButtonFollowsWhatIsPicked() {
        let pick = TakePick()
        // My clone's guesses: the first counts till I pick another.
        let offered = ["261105-小账本", "OpenPeas"]  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startLabel(offered: offered), "在 小账本 开工")  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startIn(offered: offered)?.args["project"] as? String, "261105-小账本")  // zh-ok: Chinese UI text
        // Picked in the middle: the bottom says it and starts there, the second one.
        pick.choose(project: "OpenPeas")
        XCTAssertEqual(pick.startLabel(offered: offered), "在 OpenPeas 开工")  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startIn(offered: offered)?.args["what"] as? String, "start_in")
        XCTAssertEqual(pick.startIn(offered: offered)?.args["project"] as? String, "OpenPeas")
        XCTAssertEqual(pick.project(offered: offered), "OpenPeas")
        pick.clear()
        XCTAssertEqual(pick.project(offered: offered), "261105-小账本")  // zh-ok: Chinese UI text
    }

    func testNoGuessesWaitsForAPickThenStarts() {
        let pick = TakePick()
        // What the phone showed: nothing offered, the start button grey with nothing in it.
        XCTAssertNil(pick.startIn(offered: []))
        XCTAssertEqual(pick.startLabel(offered: []), "先选一个项目")  // zh-ok: Chinese UI text
        pick.choose(project: "小账本")  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startLabel(offered: []), "在 小账本 开工")  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startIn(offered: [])?.args["project"] as? String, "小账本")  // zh-ok: Chinese UI text
    }

    func testAFolderChosenStartsThere() {
        let pick = TakePick()
        pick.choose(path: "/tmp/work/code/新的")  // zh-ok: Chinese UI text
        XCTAssertEqual(pick.startLabel(offered: ["小账本"]), "在 新的 开工", "a folder's own name, whole")  // zh-ok: Chinese UI text
        let a = pick.startIn(offered: ["小账本"])?.args  // zh-ok: Chinese UI text
        XCTAssertEqual(a?["what"] as? String, "start_in")
        XCTAssertEqual(a?["path"] as? String, "/tmp/work/code/新的")  // zh-ok: Chinese UI text
        XCTAssertNil(a?["project"])
        XCTAssertNil(pick.project(offered: ["小账本"]), "no project is ticked with a folder picked")  // zh-ok: Chinese UI text
        pick.choose(project: "小账本")  // zh-ok: Chinese UI text
        XCTAssertNil(pick.path)
        XCTAssertEqual(pick.startIn(offered: [])?.args["project"] as? String, "小账本")  // zh-ok: Chinese UI text
    }

    // ---- not started, by why

    func testWhyItDidNotStartIsSaid() {
        func v(_ take: [String: Any]) -> TakeView {
            var x = take
            x["step"] = "start_failed"
            return TakeView.of(matter("working", mine: false, take: x), t, tier: "receive")
        }
        let trust = v(["error": "not_trusted", "error_path": "/tmp/work/code/别人的"])  // zh-ok: Chinese UI text
        XCTAssertEqual(trust.top?.title, "没开工：「别人的」还没在 Claude Code 里点过信任")  // zh-ok: Chinese UI text
        XCTAssertEqual(trust.buttons.flatMap { $0 }.map(\.id), ["open_terminal", "retry"])
        XCTAssertEqual(trust.buttons.flatMap { $0 }.map(\.label), ["在终端里打开它", "再试一次"])  // zh-ok: Chinese UI text
        XCTAssertEqual(trust.failPath, "/tmp/work/code/别人的")  // zh-ok: Chinese UI text
        XCTAssertEqual(v(["error": "not_trusted"]).buttons.flatMap { $0 }.map(\.id), ["retry"], "no folder known: nothing to open")
        let access = v(["error": "no_access", "error_path": "/tmp/work/Documents/a"])
        XCTAssertEqual(access.top?.title, "没开工：系统不让 OpenPeas 打开「a」")  // zh-ok: Chinese UI text
        XCTAssertTrue(access.top?.body.first?.contains("隐私与安全性") ?? false)  // zh-ok: Chinese UI text
        XCTAssertEqual(access.buttons.flatMap { $0 }.map(\.id), ["open_privacy", "retry"])
        for (e, title) in [("cant_write", "没开工：「a」里写不进东西"), ("gone", "没开工：找不到「a」了"), ("no_answer", "没开工：Claude Code 一直没回应"),  // zh-ok: Chinese UI text
                           ("other", "没开工：电脑上没开起来"), ("something_new", "没开工：电脑上没开起来")] {  // zh-ok: Chinese UI text
            let x = v(["error": e, "error_path": "/x/a"])
            XCTAssertEqual(x.top?.title, title, e)
            XCTAssertEqual(x.buttons.flatMap { $0 }.map(\.id), ["retry"], e)
            XCTAssertFalse(x.top?.body.first?.isEmpty ?? true, e)
        }
        XCTAssertEqual(v([:]).top?.title, "没开工：电脑上没开起来", "no error from an older core")  // zh-ok: Chinese UI text
    }

    /// Pictures and files attached to a handover: what is taken, how big, how many; the first that is not is said.
    func testFilesOfAMatterPicked() throws {
        let d = FileManager.default.temporaryDirectory.appendingPathComponent("ask-pick-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: d) }
        func make(_ n: String, _ size: Int = 5) throws -> URL {
            let u = d.appendingPathComponent(n)
            try Data(count: size).write(to: u)
            return u
        }
        var files: [URL] = []
        let ok = try [make("a.PNG"), make("b.pdf", AskPick.biggest), make("c.docx"), make("d.xlsx")]
        XCTAssertNil(AskPick.add(ok + [ok[0]], to: &files))
        XCTAssertEqual(files, ok)
        XCTAssertEqual(try AskPick.add([make("run.sh"), make("e.csv")], to: &files), PT("ask.file_type", ["name": "run.sh"]))
        XCTAssertEqual(files.count, 5)
        XCTAssertEqual(try AskPick.add([make("big.pdf", AskPick.biggest + 1)], to: &files), PT("ask.file_big", ["name": "big.pdf"]))
        XCTAssertEqual(try AskPick.add([make("none.pdf", 0)], to: &files), PT("ask.file_empty", ["name": "none.pdf"]))
        XCTAssertEqual(AskPick.add([d], to: &files), PT("ask.file_type", ["name": d.lastPathComponent]))
        XCTAssertEqual(try AskPick.add((0..<5).map { try make("\($0).png") }, to: &files), PT("ask.file_many"))
        XCTAssertEqual(files.count, AskPick.most)
    }

    // The task window shown to the other side (sample docs/protocol/samples/people/ask.log.json)
    func testAskWindowLinesAndRow() {
        let cmd = AskWinLine(j(["n": 4, "v": 2, "at": "2026-12-10T14:18:40.874Z", "who": "cmd", "command": "npm test",
                                "output": "ok\n••••••", "cut": true, "masked": 1]))!
        XCTAssertEqual(cmd.n, 4); XCTAssertEqual(cmd.v, 2); XCTAssertTrue(cmd.isStep); XCTAssertTrue(cmd.cut); XCTAssertEqual(cmd.masked, 1)
        XCTAssertEqual(cmd.step?.kind, .run); XCTAssertNotNil(cmd.date)
        let edit = AskWinLine(j(["n": 2, "v": 1, "at": "2026-12-10T14:18:09.551Z", "who": "step", "kind": "edit", "file": "src/a.ts"]))!
        XCTAssertEqual(edit.step?.file, "src/a.ts")
        XCTAssertEqual(Timeline.summary([cmd.step!, edit.step!]), "跑了 1 条命令、改了 1 个文件")  // zh-ok: Chinese UI text
        XCTAssertNil(AskWinLine(j(["v": 1, "who": "you"])), "没有编号的不认")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("askwin.rowTheirs %@", "李琴"), "看李琴的任务窗口")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("askwin.maskedMine %lld %@", 2, "李琴"), "有 2 行像密码，没给李琴看")  // zh-ok: Chinese UI text
        // This line appears only after the other side accepts and starts work
        var m = AskMatter(j(["ask_id": "ask_1", "peer": LI, "role": "sender", "folded": ["state": "clarifying"]]))
        XCTAssertFalse(AskWindowPage.shows(m))
        m.state = "working"
        XCTAssertTrue(AskWindowPage.shows(m))
        let done = AskMatter(j(["ask_id": "ask_1", "peer": LI, "role": "sender", "folded": ["state": "accepted"], "window": ["count": 3, "last_at": "2026-12-10T14:18:40.874Z"]]))
        XCTAssertTrue(AskWindowPage.shows(done))
    }
}
