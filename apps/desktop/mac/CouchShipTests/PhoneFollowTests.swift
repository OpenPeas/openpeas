// What the Mac now does as the phone does.
// When something was and never for how long it waited; a project without the date in front; the thing to decide as its
// own title, the long question in two, the answer Claude recommends; Claude's words set as they are meant (the cases of
// `md.test.ts` and `home.test.ts`, so that both say the same); a list that stays where it is looked at; a merge the
// window took. Pictures of what no scenario can hold (`CS_LAYOUT_DIR`, as for the sweep).

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

private func wake() {
    var v: CFTypeRef?
    _ = AXUIElementCopyAttributeValue(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute as CFString, &v)
}

final class WhenTests: XCTestCase {
    /// 1.1: today, yesterday, earlier, not known.
    func testWhenATaskWasStarted() {
        let cal = Calendar.current, day = cal.startOfDay(for: .now)
        let today = cal.date(byAdding: .minute, value: 1, to: day)!, yesterday = cal.date(byAdding: .hour, value: -3, to: day)!
        XCTAssertEqual(Fmt.started(today), L("time.started %@", low(Fmt.dayTime(today))))
        XCTAssertEqual(Fmt.started(yesterday), L("time.started %@", low(Fmt.dayTime(yesterday))))
        let earlier = cal.date(byAdding: .day, value: -9, to: day)!
        XCTAssertNil(Fmt.started(nil))
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            let c = cal.dateComponents([.month, .day], from: earlier)
            XCTAssertEqual(Fmt.started(earlier), "\(c.month!) 月 \(c.day!) 日开始", "the day alone, not 「12/1」")  // zh-ok: Chinese UI text
            XCTAssertTrue(Fmt.started(today)!.hasPrefix("今天") && Fmt.started(today)!.hasSuffix(" 开始"))  // zh-ok: Chinese UI text
            XCTAssertTrue(Fmt.started(yesterday)!.hasPrefix("昨天"))  // zh-ok: Chinese UI text
        } else {
            // No space between two Japanese characters in a date such as “Started Nov 25” written in Japanese.
            let bare = { (s: String?) in s?.replacingOccurrences(of: " ", with: "") }
            XCTAssertEqual(bare(Fmt.started(earlier)), bare(L("time.started %@", Fmt.date.string(from: earlier))), "the day alone")
        }
    }
    /// At a card's top right, today only the time, then “Yesterday”, “The day before”, the date;
    /// no “Started”, no time from yesterday on. A language without a word for the day before yesterday (English: “-” in
    /// the table) writes the date. Sentences elsewhere keep `Fmt.started`.
    func testTheTimeAtACardsTopRight() throws {
        let cal = Calendar.current
        let now = cal.date(bySettingHour: 15, minute: 0, second: 0, of: Date())!, day = cal.startOfDay(for: now)
        let back = { (n: Int, h: Int) in cal.date(byAdding: .hour, value: h, to: cal.date(byAdding: .day, value: -n, to: day)!)! }
        XCTAssertEqual(Fmt.corner(back(0, 14), now: now), Fmt.time.string(from: back(0, 14)), "today: the time alone")
        XCTAssertEqual(Fmt.corner(day, now: now), Fmt.time.string(from: day), "from midnight on it is today")
        XCTAssertEqual(Fmt.corner(day.addingTimeInterval(-1), now: now), L("day.yesterday"), "a second before midnight: yesterday, no time")
        XCTAssertEqual(Fmt.corner(back(1, 9), now: now), L("day.yesterday"))
        XCTAssertEqual(Fmt.corner(back(2, 9), now: now, dayBefore: "前天"), "前天")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.corner(back(2, 9), now: now, dayBefore: "-"), Fmt.date.string(from: back(2, 9)), "no word for it: the date")
        XCTAssertEqual(Fmt.corner(back(3, 9), now: now, dayBefore: "前天"), Fmt.date.string(from: back(3, 9)), "earlier: the date")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.corner(back(40, 9), now: now), Fmt.date.string(from: back(40, 9)))
        XCTAssertNil(Fmt.corner(nil, now: now))
        for d in [back(0, 14), back(1, 9), back(2, 9), back(9, 9)] {
            let s = try XCTUnwrap(Fmt.corner(d, now: now))
            XCTAssertFalse(s.contains(L("time.started %@", "").trimmingCharacters(in: .whitespaces)), "no 「开始」: \(s)")  // zh-ok: Chinese UI text
        }
        // The six languages: English alone has no word and falls back to the date.
        for (lang, word) in [("zh-Hans", "前天"), ("en", "-"), ("ja", "一昨日"), ("ko", "그저께"), ("fr", "Avant-hier"), ("es", "Anteayer")] {  // zh-ok: Chinese UI text
            let path = try XCTUnwrap(Bundle.main.path(forResource: lang, ofType: "lproj")) + "/Localizable.strings"
            let all = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
            XCTAssertEqual(all["day.dayBefore"], word, lang)
        }
        if Bundle.main.preferredLocalizations.first == "zh-Hans" {
            XCTAssertEqual(Fmt.corner(back(1, 9), now: now), "昨天")  // zh-ok: Chinese UI text
            XCTAssertEqual(Fmt.corner(back(2, 9), now: now), "前天")  // zh-ok: Chinese UI text
            let c = cal.dateComponents([.month, .day], from: back(9, 9))
            XCTAssertEqual(Fmt.corner(back(9, 9), now: now), "\(c.month!) 月 \(c.day!) 日")  // zh-ok: Chinese UI text
        }
    }

    /// Beside a button, the languages that put the word first leave it out (the phone's `bareWhen`).
    func testTheTimeBesideAButton() {
        XCTAssertEqual(Fmt.bare("Started yesterday 20:39", max: 16, lead: "Started "), "Yesterday 20:39")
        XCTAssertEqual(Fmt.bare("Started Dec 1", max: 16, lead: "Started "), "Started Dec 1", "it fits")
        XCTAssertEqual(Fmt.bare("Started yesterday 20:39", max: 40, lead: "Started "), "Started yesterday 20:39")
        XCTAssertEqual(Fmt.bare("昨天下午 10:39 开始", max: 4, lead: " 开始"), "昨天下午 10:39 开始", "short as it is")  // zh-ok: Chinese UI text
    }

    /// A time or a month that ends in a dot ends the sentence too; a command keeps its own two dots.
    func testOneDotAtTheEndOfASentence() {
        XCTAssertEqual(oneStop("Detenida a las 7:20\u{202f}p.m.. Envía un mensaje"), "Detenida a las 7:20\u{202f}p.m. Envía un mensaje")
        XCTAssertEqual(oneStop("Depuis le 28 nov.. Cet ordinateur"), "Depuis le 28 nov. Cet ordinateur")
        XCTAssertEqual(oneStop("git diff main.. --stat"), "git diff main.. --stat")
        XCTAssertEqual(oneStop("Exportar..."), "Exportar...")
    }

    /// The day as everywhere else in the app, also in the recap and on the usage page: never by the Mac's region.
    func testEveryDateIsWrittenTheSameWay() {
        let d = UsageModel.day("2026-11-28")!
        XCTAssertEqual(Recap.date("2026-11-28"), Fmt.date.string(from: d))
        XCTAssertEqual(UsageText.version("2026-11-28"), Fmt.date.string(from: d))
        XCTAssertEqual(TodayData.recapTitleKey("2026-11-01", today: d), .date(Fmt.date.string(from: UsageModel.day("2026-11-01")!)))
        XCTAssertEqual(UsageText.slash.string(from: d), ["fr", "es"].contains(Fmt.numLocale.language.languageCode?.identifier) ? "28/11" : "11/28")
    }

    /// Where 「Today」 does not come first it has no capital.
    private func low(_ w: String) -> String { L("time.started %@", "~").hasPrefix("~") ? w : w.prefix(1).lowercased() + w.dropFirst() }

    func testAProjectWithoutTheDateInFront() {
        XCTAssertEqual(Fmt.project("261105-PocketPane"), "PocketPane")
        XCTAssertEqual(Fmt.project("shop-api"), "shop-api")
        XCTAssertEqual(Fmt.project("20261105"), "20261105", "a name that is only numbers stays")
        XCTAssertEqual(Fmt.project(nil), "")
        XCTAssertNil(ItemHeadText.projectLine("261105-shop", title: "shop"), "the same as the name: written once")
        XCTAssertEqual(Fmt.flat("权限 · 运行命令"), "权限  运行命令")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.sentences(["只能去窗口里答。", nil, "它开在终端里。"]), "只能去窗口里答。它开在终端里。")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.sentences(["Answer it there.", "It’s in a terminal."]), "Answer it there. It’s in a terminal.")
        XCTAssertEqual(Fmt.noOrphan("确认续费少到账积分的会员都补上了"), "确认续费少到账积分的会员都补\u{2060}上\u{2060}了")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.noOrphan("补上了"), "补上了")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.noOrphan("连着的电脑和设置都还在。"), "连着的电脑和设置都\u{2060}还\u{2060}在\u{2060}。")  // zh-ok: Chinese UI text
        XCTAssertEqual(Fmt.noOrphan("把任务卡和终端那批改动合进 CouchShip"), "把任务卡和终端那批改动合进 CouchShip")  // zh-ok: Chinese UI text
    }

    /// 1.2, 6: none of those words is left in any list.
    func testTheWordsThatPressAreGone() throws {
        let zh = try XCTUnwrap(Bundle.main.path(forResource: "zh-Hans", ofType: "lproj")) + "/Localizable.strings"
        let all = try XCTUnwrap(NSDictionary(contentsOfFile: zh) as? [String: String])
        // How long the server can't be reached is said; “no longer waiting” is something else.
        for (k, v) in all where k != "explain.sinceAt %@ %@" && k != "inWindow.notWaiting" {
            for w in ["等了", "已经 %", "这一轮 %", "停着 %", "在窗口里等你"] { XCTAssertFalse(v.contains(w), "\(k): \(v)") }  // zh-ok: Chinese UI text
        }
    }
}

final class AskTextTests: XCTestCase {
    private func card(_ json: String) -> Card { Card.decodeOne(#"{"id":"c","task_id":"t","# + json + "}")! }
    private let task = TaskItem.decodeOne(#"{"id":"t","name":"订单导出","project":"261012-shop"}"#)!  // zh-ok: Chinese UI text

    /// `home.test.ts`, the same cases.
    func testALongQuestionInTwo() {
        func split(_ s: String) -> [String?] { let x = CardText.split(s); return [x.head, x.rest] }
        XCTAssertEqual(split("账号与安全这几页过了吗？"), ["账号与安全这几页过了吗？", nil])  // zh-ok: Chinese UI text
        XCTAssertEqual(split("App 的「邀请好友」页要不要放现金返现？网站上已经是「分享赚现金」：别人用你的链接注册，第一笔付款的 20% 归你。"),  // zh-ok: Chinese UI text
                       ["App 的「邀请好友」页要不要放现金返现？", "网站上已经是「分享赚现金」：别人用你的链接注册，第一笔付款的 20% 归你。"])  // zh-ok: Chinese UI text
        XCTAssertEqual(split("Should version 1.2 ship today? The release notes are ready and all of the checks have passed."),
                       ["Should version 1.2 ship today?", "The release notes are ready and all of the checks have passed."])
        let one = "一句没有标点的很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的话"  // zh-ok: Chinese UI text
        XCTAssertEqual(split(one), [one, nil])
    }

    func testTheAnswerClaudeRecommends() {
        func rec(_ s: String) -> [String] { let x = CardText.recommended(s); return [x.label, "\(x.rec)"] }
        XCTAssertEqual(rec("三个平台都放"), ["三个平台都放", "false"])  // zh-ok: Chinese UI text
        XCTAssertEqual(rec("iPhone 不放 (Recommended)"), ["iPhone 不放", "true"])  // zh-ok: Chinese UI text
        XCTAssertEqual(rec("先这样（推荐）"), ["先这样", "true"])  // zh-ok: Chinese UI text
        let o = { (l: String) in QuestionOption(id: l, label: l) }
        XCTAssertEqual(CardText.lead([o("a"), o("b（推荐）"), o("c")]), 1)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.lead([o("a"), o("b")]), 0, "none marked: the first")
    }

    /// The thing to decide is said as itself, not “Run a command:” in front of it; what it does is the small label.
    /// On a card the order is project → the window's title (boldest) → what it needs of you
    /// in amber and the thing itself after it; no “Question” and “Plan approval” tags any more, the task's name never twice.
    func testTheTitleIsTheThingItself() {
        let run = card(#""kind":"permission","tool":"bash","title":"跑一遍测试","command":"npm test","explain":{"impact":"local","steps":[]}"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.title(run, task: task), "跑一遍测试")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.impact(run), "local")
        XCTAssertEqual(CardText.need(run, task: task), StateLine(tag: L("wait.allow"), tone: .wait, text: "跑一遍测试"))  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.head(run, task: task).title, "订单导出", "the window's title is the boldest line")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.head(run, task: task).need, CardText.need(run, task: task))
        // The task not known: the thing itself is the title, and is not said again under it.
        XCTAssertEqual(CardText.head(run, task: nil).title, "跑一遍测试")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.head(run, task: nil).need, StateLine(tag: L("wait.allow"), tone: .wait))
        XCTAssertEqual(CardText.impact(card(#""kind":"permission","tool":"bash","command":"frob""#)), "unknown", "not read: looked at first")
        XCTAssertEqual(CardText.impact(card(#""kind":"permission","tool":"bash","command":"a","explain":{"impact":"newer","steps":[]}"#)), "unknown")
        let web = card(#""kind":"permission","tool":"web_fetch","url":"https://www.apple.com/a/b?c=d""#)
        XCTAssertEqual(CardText.title(web, task: task), L("card.readSite %@", "apple.com"))
        XCTAssertEqual(CardText.impact(web), "read")
        XCTAssertEqual(CardText.title(card(#""kind":"permission","tool":"web_fetch","url":"not a url""#), task: task), L("card.readWeb"))
        XCTAssertEqual(CardText.title(card(#""kind":"permission","tool":"mcp__github__create_pull_request","params":"{}""#), task: task),
                       L("card.useTool %@", "github: create pull request"))
        let q = card(#""kind":"question","question":"用哪种？","options":[]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.need(q, task: task), StateLine(tag: L("status.waiting"), tone: .wait, text: "用哪种？"))  // zh-ok: Chinese UI text
        XCTAssertNil(CardText.impact(q))
        let many = card(#""kind":"question","questions":[{"question":"一？","options":[]},{"question":"二？","options":[]}]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.need(many, task: task), StateLine(tag: L("tasks.stAnswerN %lld", 2), tone: .wait, text: "一？"),  // zh-ok: Chinese UI text
                       "how many it asks and the first of them, not the task's name a second time")
        XCTAssertEqual(CardText.head(many, task: task).title, "订单导出")  // zh-ok: Chinese UI text
        XCTAssertEqual(CardText.type(many), Fmt.flat(L("type.questionParts %lld", 2)), "in its conversation the kind is still said")
        let edit = card(#""kind":"permission","tool":"edit","file":"src/a.ts","add":60,"del":4"#)
        XCTAssertEqual(CardText.need(edit, task: task),
                       StateLine(tag: L("wait.allow"), tone: .wait, text: L("card.editFile %@", "a.ts").split(whereSeparator: \.isWhitespace).joined(separator: " ")))
        for c in [run, q, many, edit] {
            let h = CardText.head(c, task: task)
            XCTAssertFalse(h.need.words.contains("订单导出"), "the task's name is the title, not in the line too")  // zh-ok: Chinese UI text
            for tag in [L("type.question"), L("type.plan")] { XCTAssertFalse(h.need.words.contains(tag), "no kind tag: \(h.need.words)") }
        }
    }

    /// “Save these changes”, and where it is saved beside it.
    func testSavingSaysWhere() {
        let c = card(#""kind":"question","closing":true,"question":"存吗？","options":[{"id":"o1","label":"Record these changes","app":"commit"}]"#)  // zh-ok: Chinese UI text
        XCTAssertEqual(c.options?.first?.label, L("closing.app.commit"))
        XCTAssertTrue(c.saves)
        XCTAssertFalse(card(#""kind":"question","closing":true,"question":"a","options":[{"id":"o1","label":"b"}]"#).saves)
        if Bundle.main.preferredLocalizations.first == "zh-Hans" { XCTAssertEqual(L("closing.app.commit"), "存好这些改动") }  // zh-ok: Chinese UI text
    }

    /// One question that takes several answers goes the same way as several questions at once.
    func testSeveralAnswersAreSentTogether() {
        let c = card(#""kind":"question","question":"哪几处？","multi":true,"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]"#)  // zh-ok: Chinese UI text
        var p = PartsAnswer()
        XCTAssertNil(c.choice(p))
        p.pick(0, "b", multi: true)
        p.pick(0, "a", multi: true)
        XCTAssertEqual(c.choice(p), "a,b")
        p.toggleWriting(0)
        p.words[0] = " 都要 "  // zh-ok: Chinese UI text
        XCTAssertEqual(c.choice(p), "text:都要")  // zh-ok: Chinese UI text
    }
}

/// The phone's `ui/md.test.ts`, case by case.
final class MarkdownTests: XCTestCase {
    private typealias S = MD.Span
    private func words(_ b: MD.Block) -> String {
        switch b {
        case .p(let s), .h(_, let s), .li(_, _, let s), .quote(let s): s.map(\.text).joined()
        case .code(let t, _): t
        default: ""
        }
    }
    private func kind(_ b: MD.Block) -> String {
        switch b { case .p: "p"; case .h: "h"; case .li: "li"; case .quote: "quote"; case .code: "code"; case .table: "table"; case .hr: "hr" }
    }

    func testInline() {
        XCTAssertEqual(MD.inline("**Mac**：新窗口 [记下清单](#local_839885a0-f516) 已经开始了。"),  // zh-ok: Chinese UI text
                       [S(text: "Mac", bold: true), S(text: "：新窗口 "), S(text: "记下清单"), S(text: " 已经开始了。")])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.inline("看 [说明](https://couchship.com/a_(b)) 和 `npm test`"),  // zh-ok: Chinese UI text
                       [S(text: "看 "), S(text: "说明", href: "https://couchship.com/a_(b)"), S(text: " 和 "), S(text: "npm test", code: true)])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.inline("*斜* 和 2 * 3 * 4，a_b_c 不动"), [S(text: "斜", italic: true), S(text: " 和 2 * 3 * 4，a_b_c 不动")])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.inline("`**不是粗**`"), [S(text: "**不是粗**", code: true)])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.inline("**带 `码` 的粗**"), [S(text: "带 ", bold: true), S(text: "码", bold: true, code: true), S(text: " 的粗", bold: true)])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.inline("没关上的 **粗"), [S(text: "没关上的 **粗")], "still being typed: as it is")  // zh-ok: Chinese UI text
    }

    func testBlocks() {
        let b = MD.parse("结论先说。\n第二行。\n\n## 做了什么\n- 一\n  接着一\n  - 里面的\n2. 二\n- [x] 勾掉的\n\n> 引用\n> 两行\n\n```bash\nnpm test\n  缩进留着\n```\n---\n完")  // zh-ok: Chinese UI text
        XCTAssertEqual(b.map(kind), ["p", "h", "li", "li", "li", "li", "quote", "code", "hr", "p"])
        XCTAssertEqual(words(b[0]), "结论先说。\n第二行。")  // zh-ok: Chinese UI text
        XCTAssertEqual(words(b[2]), "一\n接着一")  // zh-ok: Chinese UI text
        let marks = b[2...4].map { x -> String in if case .li(let d, let m, _) = x { "\(d)\(m)" } else { "" } }
        XCTAssertEqual(marks, ["0•", "1•", "02."])
        XCTAssertEqual(words(b[5]), "勾掉的")  // zh-ok: Chinese UI text
        XCTAssertEqual(words(b[7]), "npm test\n  缩进留着")  // zh-ok: Chinese UI text
    }

    func testTables() {
        guard case .table(_, let rows)? = MD.parse("| 页 | 现在 |\n|---|:--:|\n| **首页** | a `x|y` |\n| 今日 | b |\n\n后面").first else { return XCTFail("a table") }  // zh-ok: Chinese UI text
        XCTAssertEqual(rows.map { $0.map { $0.map(\.text).joined() } }, [["首页", "a x|y"], ["今日", "b"]])  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.parse("```\n还在打"), [.code("还在打")], "not closed yet: nothing lost")  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.parse("a | b 不是表格").map(kind), ["p"])  // zh-ok: Chinese UI text
    }

    /// What is copied is what is read: no marks, no addresses.
    func testWhatIsShownHasNoMarks() {
        let t = "**首页**不卡了，看 [说明](https://a.b/c)：\n\n- `Feed` 只画看得见的\n1. 先滑\n\n## 怎么试"  // zh-ok: Chinese UI text
        let set = ProseView.set(MD.parse(t), size: 15, color: .black).string
        for x in ["**", "`", "#", "https", "]("] { XCTAssertFalse(set.contains(x), "\(x) in \(set)") }
        XCTAssertTrue(set.contains("首页不卡了，看 说明："))  // zh-ok: Chinese UI text
        XCTAssertEqual(MD.plain(t), "首页不卡了，看 说明：\n• Feed 只画看得见的\n1. 先滑\n怎么试")  // zh-ok: Chinese UI text
    }

    /// The text view is as high as its words at that width: nothing cut, nothing left over.
    @MainActor func testItsHeightIsItsWords() {
        let v = ProseView.make()
        v.show(MD.parse(String(repeating: "列表只画看得见的那几行，图片先出小图再换大图。", count: 6) + "\n\n- 一\n- 二"), size: 15, color: .csText)  // zh-ok: Chinese UI text
        let wide = v.fits(500), narrow = v.fits(250)
        XCTAssertEqual(wide.width, 500)
        XCTAssertGreaterThan(narrow.height, wide.height + 40)
        v.frame = NSRect(origin: .zero, size: narrow)
        v.layoutManager?.ensureLayout(for: v.textContainer!)
        XCTAssertEqual(v.layoutManager!.usedRect(for: v.textContainer!).height, narrow.height, accuracy: 1.5)
    }
}

/// What is looked at stays where it is.
@MainActor
final class StillListTests: XCTestCase {
    @Observable final class Rows { var ids = (0..<30).map { "r\($0)" }; var tall: Set<String> = [] }
    private struct Page: View {
        let rows: Rows
        let list: StillList
        var body: some View {
            ScrollView {
                VStack(spacing: 8) {
                    ForEach(rows.ids, id: \.self) { id in Text(id).frame(width: 260, height: rows.tall.contains(id) ? 200 : 60).stillRow(id).transition(Motion.appear) }
                }
                .stillList(list, looks: rows.ids.map { rows.tall.contains($0) ? $0 + "|open" : $0 })
            }
        }
    }
    private var window: NSWindow!
    private let rows = Rows(), list = StillList()

    override func setUp() async throws {
        let host = NSHostingView(rootView: Page(rows: rows, list: list).frame(width: 300, height: 400))
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 400), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        settle()
    }
    override func tearDown() async throws { window.contentView = nil }

    private func settle(_ s: TimeInterval = 0.5) {
        let end = Date().addingTimeInterval(s)
        while Date() < end { window.contentView?.layoutSubtreeIfNeeded(); RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
    }
    private func scroll(to y: CGFloat) throws {
        let s = try XCTUnwrap(list.scroll, "the list knows its scroll view")
        s.contentView.scroll(to: NSPoint(x: 0, y: y))
        s.reflectScrolledClipView(s.contentView)
        settle(0.2)
    }
    /// Where a row stands in the view: 68 points each, unless it is open.
    private func seen(_ id: String) -> CGFloat {
        let i = rows.ids.firstIndex(of: id)!
        return rows.ids[..<i].reduce(0) { $0 + (rows.tall.contains($1) ? 208 : 68) } - list.offset
    }

    func testFurtherDownNothingInSightMoves() throws {
        try scroll(to: 700)
        let was = seen("r12")
        rows.ids.insert("new", at: 0)
        settle()
        XCTAssertEqual(seen("r12"), was, accuracy: 1, "one more above")
        rows.ids.removeAll { $0 == "new" || $0 == "r1" }
        settle()
        XCTAssertEqual(seen("r12"), was, accuracy: 1, "one less above")
        rows.tall = ["r2"]
        settle()
        XCTAssertEqual(seen("r12"), was, accuracy: 1, "one above it opened")
        // What changes under it, or in sight, scrolls nothing.
        let y = list.offset
        rows.ids.insert("late", at: 20)
        settle()
        XCTAssertEqual(list.offset, y, accuracy: 1)
    }

    func testAtTheTopWhatComesInShows() {
        rows.ids.insert("new", at: 0)
        settle()
        XCTAssertEqual(list.offset, 0, accuracy: 1)
        XCTAssertEqual(list.motion(rows.ids), Motion.move)
    }

    /// Further up it changes at once, in sight it makes way smoothly.
    func testWhatIsSeenMakesWaySmoothly() throws {
        try scroll(to: 700)
        XCTAssertNil(list.motion(["new"] + rows.ids))
        var x = rows.ids
        x.insert("new", at: 13)
        XCTAssertEqual(list.motion(x), Motion.move)
    }

    /// With the pointer on a button, the list waits until it is off it.
    func testTheButtonUnderThePointerStays() {
        let hold = Hold()
        var held = Held(), was = UIState(), now = UIState()
        was.badge = 1
        now.badge = 2
        hold.over(true)
        held.take(was, hold)
        XCTAssertEqual(held.state(now, hold).badge, 1)
        hold.over(false)
        held.take(now, hold)
        XCTAssertEqual(held.state(now, hold).badge, 2)
    }
}

/// “Merge” on a row: on its way, taken by the window, not taken.
@MainActor
final class MergeOnARowTests: XCTestCase {
    static func state(_ sending: String?, busy: Bool = false, stage: String = "committed", card: Bool = true) -> UIState {
        let s = sending.map { #","sending":"\#($0)","answer":"merge""# } ?? ""
        let c = card ? #"{"id":"m1","kind":"merge","task_id":"t1","choices":["merge"],"main_branch":"main","subjects":["列表只画看得见的那几行","图片先出小图"],"answer_here":true\#(s)}"# : ""  // zh-ok: Chinese UI text
        return UIState.decode(Data(#"{"mini":{"cards":[\#(c)],"tasks":[{"id":"t1","name":"首页加载变慢排查","project":"shop-web","stage":"\#(stage)","busy":\#(busy),"window":"open","tier":"ask","last_activity":"\#(ISO8601DateFormatter().string(from: .now))","started_at":"\#(ISO8601DateFormatter().string(from: .now.addingTimeInterval(-60)))","main_branch":"main"}]}}"#.utf8))  // zh-ok: Chinese UI text
    }

    func testTheButtonWaitsWhileItsWindowIsAtIt() {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        let task = { store.ui.mini.tasks[0] }
        store.show(Self.state(nil))
        XCTAssertFalse(store.mergeTaken(task()))
        store.show(Self.state("sending"))
        XCTAssertFalse(store.mergeTaken(task()), "not there yet")
        // The core drops the card once the window has the words.
        store.show(Self.state(nil, busy: false, card: false))
        XCTAssertTrue(store.mergeTaken(task()), "for a moment before it moves")
        store.show(Self.state(nil, busy: true, card: false))
        XCTAssertTrue(store.mergeTaken(task()))
        store.show(Self.state(nil, stage: "merged", card: false))
        XCTAssertFalse(store.mergeTaken(task()))
    }

    func testNotTakenIsNotTaken() {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(Self.state("sending"))
        store.show(Self.state("unsent"))
        XCTAssertFalse(store.mergeTaken(store.ui.mini.tasks[0]))
    }
}

/// A question that went back to its window, answered from here as any other.
@MainActor
final class WindowQuestionTests: XCTestCase {
    private let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))

    private func state(_ iw: String? = nil, can: Bool = true, later: Bool = false, cards: String = "", results: String = "") -> UIState {
        let q = #"{"id":"q1","kind":"question","task_id":"t1","question":"导入时遇到重复的 SKU，怎么处理？","options":[{"id":"a","label":"跳过重复的"},{"id":"b","label":"用新的覆盖"}]}"#  // zh-ok: Chinese UI text
        let w = #","waiting_in_window":\#(!later),"in_window":{"waits_for":"input","place":"terminal","why":"returned","can_open":false,"can_stop":false,"since":"2026-12-04T08:00:00.000Z","card":\#(iw ?? q)\#(can ? #","can_answer":true"# : #","no_answer":"no_plugin""#)\#(later ? #","later":true"# : "")}"#
        let t = #"{"id":"t1","name":"导入表格","project":"shop-web","stage":"doing","busy":true,"window":"open"\#(iw == "" ? "" : w)}"#  // zh-ok: Chinese UI text
        return UIState.decode(Data(#"{"mini":{"cards":[\#(cards)],"tasks":[\#(t)]},"results":[\#(results)]}"#.utf8))
    }
    private var card: Card? { store.ui.mini.cards.first }
    private func result(_ outcome: String) -> String { #"{"type":"task.window.result","req_msg_id":"m1","action":"answer","outcome":"\#(outcome)","message":"The window is gone."}"# }
    private func answer(_ choice: String = "b") {
        store.act(["type": "answerCard", "card_id": "q1", "choice": choice])
        store.windowAnswer("q1", msg: "m1")
    }

    func testItIsACardAsAnyOther() {
        store.show(state())
        XCTAssertEqual(card?.answerHere, true)
        XCTAssertEqual(DecideModel(store.ui).items.map(\.id), ["q1"], "not a second time as waiting in its window")
        XCTAssertEqual(DecideModel.of("t1", store.ui)?.id, "q1", "the last card of its conversation")
        XCTAssertTrue(TaskOrder.running(store.ui).isEmpty)
        // Put off there, put off here.
        store.show(state(later: true))
        XCTAssertEqual(DecideModel.later(store.ui).map(\.id), ["q1"])
        // Not from here: it waits in its window.
        store.show(state(can: false))
        XCTAssertNil(card)
        XCTAssertEqual(DecideModel(store.ui).items.map(\.id), ["win:t1"])
        // A card of the same task is asked first.
        store.show(state(cards: #"{"id":"c1","kind":"permission","task_id":"t1","command":"ls","choices":["allow"],"answer_here":true}"#))
        XCTAssertEqual(store.ui.mini.cards.map(\.id), ["c1"])
    }

    /// Where it can be answered in the list, the core's own rule (`answer_here`).
    func testLongOnesOpenInFull() {
        func short(_ json: String) -> Bool { Card.decodeOne(#"{"id":"c","task_id":"t","# + json + "}")!.isShort }
        XCTAssertTrue(short(#""kind":"permission","tool":"bash","command":"a\nb","choices":["allow","deny"]"#))
        XCTAssertFalse(short(#""kind":"permission","tool":"bash","command":"a\nb\nc\nd\ne\nf\ng","choices":["allow","deny"]"#))
        XCTAssertFalse(short(#""kind":"plan","choices":["approve","reject"]"#))
        XCTAssertFalse(short(#""kind":"question","multi":true,"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]"#))
        XCTAssertFalse(short(#""kind":"question","options":[{"id":"a","label":"A"}]"#))
    }

    func testTheWindowTookIt() {
        store.show(state())
        answer()
        XCTAssertEqual(card?.sending, .sending)
        XCTAssertEqual(card?.answer, "b")
        // The core drops the question once the window has the answer; how it went comes after.
        store.show(state(""))
        XCTAssertEqual(card?.sending, .sending, "still there while it is on its way")
        store.show(state("", results: result("applied")))
        XCTAssertEqual(card?.sending, .delivered)
    }

    func testNotTakenItCanBePressedAgain() {
        store.show(state())
        answer()
        store.show(state("", results: result("failed")))
        XCTAssertEqual(card?.sending, .unsent)
        // The question is back: the same card, its buttons there again.
        store.show(state(results: result("failed")))
        XCTAssertEqual(store.ui.mini.cards.count, 1)
        XCTAssertEqual(card?.sending, .unsent)
        store.act(["type": "answerCard", "card_id": "q1", "choice": "a"])
        XCTAssertEqual(card?.sending, .sending)
        XCTAssertEqual(card?.answer, "a")
    }

    func testAnsweredInTheWindowMeanwhile() {
        store.show(state())
        answer()
        store.show(state("", results: result("not_waiting")))
        XCTAssertEqual(card?.sending, .pc)
        XCTAssertTrue(card?.isGone == true)
    }

    /// The core not there: said at once, nothing lost.
    func testNoCore() async throws {
        store.show(state())
        store.act(["type": "answerCard", "card_id": "q1", "choice": "b"])
        for _ in 0..<40 where card?.sending != .unsent { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(card?.sending, .unsent)
    }
}

final class SuggestionGoTests: XCTestCase {
    /// “Open” where it is about a task there is, “Done” where Claude can't help, else “Start”.
    func testWhatTheButtonDoes() {
        let t = TodayData(UIState.decode(Data(#"{"main":{"batch":{"batch_id":"b","suggestions":[{"item_id":"1","stable_key":"k1","title":"a","action_kind":"look_only","task_id":"t1"},{"item_id":"2","stable_key":"k2","title":"b","action_kind":"look_only","task_id":"gone"},{"item_id":"3","stable_key":"k3","title":"c","action_kind":"cannot_help"},{"item_id":"4","stable_key":"k4","title":"d","action_kind":"can_run","task_id":"t1"}]}}}"#.utf8)).main)
        let s = UIState.decode(Data(#"{"mini":{"tasks":[{"id":"t1","name":"a","project":"p"}]}}"#.utf8))
        let go = t.suggestions.map { SuggestionGo($0, in: s, start: {}, open: { _ in }, done: {}).short }
        XCTAssertEqual(go, [L("btn.open"), L("btn.start"), L("today.done"), L("btn.start")])
    }
}

/// What the scenarios cannot hold: the five labels beside each other, a merge on its way, the message box as it grows.
@MainActor
final class PhonePictures: XCTestCase {
    private var dir: String? { ProcessInfo.processInfo.environment["CS_LAYOUT_DIR"] }

    private func draw(_ name: String, _ size: CGSize, mini: Bool = false, _ v: some View) throws {
        guard let dir else { return }
        for dark in [false, true] {
            let host = NSHostingView(rootView: v.environment(\.miniType, mini).padding(10).frame(width: size.width, height: size.height, alignment: .top).background(Color.csPage).foregroundStyle(Color.csText))
            let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            w.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            w.contentView = host
            for _ in 0..<6 { host.layoutSubtreeIfNeeded(); RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let url = URL(fileURLWithPath: "\(dir)/\(Bundle.main.preferredLocalizations.first ?? "?")/f1204-x-\(name)\(dark ? "-dark" : "").png")
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try rep.representation(using: .png, properties: [:])?.write(to: url)
            w.contentView = nil
        }
    }

    func testTheFiveLabels() throws {
        let task = TaskItem.decodeOne(#"{"id":"t","name":"订单导出 CSV","project":"shop-web","started_at":"\#(ISO8601DateFormatter().string(from: .now))"}"#)!  // zh-ok: Chinese UI text
        func card(_ impact: String, _ title: String, _ cmd: String) -> Card {
            Card.decodeOne(#"{"id":"\#(impact)","kind":"permission","task_id":"t","tool":"bash","title":"\#(title)","command":"\#(cmd)","choices":["allow","deny","explain"],"answer_here":true,"explain":{"impact":"\#(impact)","steps":[{"k":"git.diff"}]}}"#)!
        }
        let all = [card("read", "看看改了什么", "git diff --stat && git status --short"), card("local", "装依赖", "npm ci"), card("remote", "推到服务器", "git push origin main"),  // zh-ok: Chinese UI text
                   card("delete", "删掉旧的打包结果", "rm -rf dist build/tmp"), card("unknown", "批量改数据", "python3 tools/migrate.py --all")]  // zh-ok: Chinese UI text
        let open = VStack(spacing: 8) { ForEach(all) { OpenCard(card: $0, task: task, answer: { _, _ in }, putOff: {}) } }
        let rows = VStack(spacing: 8) { ForEach(all) { CardRow(card: $0, task: task) {} } }
        try draw("labels", CGSize(width: 540, height: 1060), open)
        try draw("labels-mini", CGSize(width: 320, height: 1120), mini: true, open)
        try draw("label-rows", CGSize(width: 540, height: 480), rows)
        try draw("label-rows-mini", CGSize(width: 320, height: 430), mini: true, rows)
    }

    func testAMergeOnItsWay() throws {
        func row(_ states: UIState...) -> some View {
            let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
            states.forEach(store.show)
            let t = store.ui.mini.tasks[0]
            return HalfwayRow(task: t, kind: .merge, store: store, merge: store.ui.mini.cards.first { $0.kind == "merge" && $0.isOpen || $0.sending == .sending || $0.sending == .unsent }, cost: false, hide: {}) {}
        }
        let s = MergeOnARowTests.state
        try draw("merge", CGSize(width: 540, height: 400), VStack(spacing: 8) {
            row(s(nil, false, "committed", true))
            row(s("sending", false, "committed", true))
            row(s("sending", false, "committed", true), s(nil, true, "committed", false))
            row(s("unsent", false, "committed", true))
        })
    }

    /// One line high, growing as more is written, then scrolling.
    func testTheMessageBoxGrows() throws {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        let models = #""computer":{"models":[{"id":"opus","model":"claude-opus-5-5","label":"Opus 5.5"},{"id":"sonnet","model":"claude-sonnet-5-5","label":"Sonnet 5.5"}]}"#
        store.show(UIState.decode(Data(#"{"mini":{\#(models),"tasks":[{"id":"idle","name":"a","project":"p","stage":"doing","busy":false,"window":"open","model":"claude-opus-5-5","model_label":"Opus 5.5","effort":"high"},{"id":"busy","name":"a","project":"p","stage":"doing","busy":true,"window":"open","model":"claude-opus-5-5","model_label":"Opus 5.5","effort":"high"}]}}"#.utf8)))
        let five = (1...5).map { "第 \($0) 行：断线以后消息要按顺序补发" }.joined(separator: "\n"), twenty = (1...20).map { "第 \($0) 行" }.joined(separator: "\n")  // zh-ok: Chinese UI text
        defer { Drafts.shared.task = [:] }
        for (n, id, text, h) in [("empty", "idle", "", 120), ("busy", "busy", "", 120), ("one", "idle", "顺便把超时从 30 秒改成 60 秒", 120), ("five", "idle", five, 230), ("twenty", "busy", twenty, 340)] as [(String, String, String, CGFloat)] {  // zh-ok: Chinese UI text
            Drafts.shared.task = text.isEmpty ? [:] : [id: text]
            try draw("box-\(n)", CGSize(width: 540, height: h), Composer(store: store, taskId: id).padding(10).background(Color.csCard).id(n))
        }
    }
}

/// What the system's wheels cost while they turn (our own once took a fifth of a processor). They only
/// turn in a window that is on screen, so by hand: `TEST_RUNNER_CS_WHEELS=1 xcodebuild … -only-testing:…/WheelCostTests`
/// shows an all but transparent one in the corner for a few seconds and prints the processor's share.
@MainActor
final class WheelCostTests: XCTestCase {
    private func share(_ v: some View, _ name: String) async throws -> Double {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 240, height: 60), styleMask: [.borderless], backing: .buffered, defer: false)
        w.alphaValue = 0.03
        w.ignoresMouseEvents = true
        w.level = .floating
        w.contentView = NSHostingView(rootView: v.frame(width: 240, height: 60))
        w.orderFrontRegardless()
        defer { w.orderOut(nil); w.contentView = nil }
        try await Task.sleep(for: .seconds(2))
        func cpu() -> Double {
            var r = rusage()
            getrusage(RUSAGE_SELF, &r)
            return Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1e6
        }
        let c = cpu(), t = Date()
        try await Task.sleep(for: .seconds(6))
        let s = (cpu() - c) / Date().timeIntervalSince(t) * 100
        print("wheels: \(name): \(String(format: "%.2f", s))% of one processor, on screen: \(w.occlusionState.contains(.visible))")
        return s
    }

    func testTurning() async throws {
        guard ProcessInfo.processInfo.environment["CS_WHEELS"] != nil else { throw XCTSkip("by hand") }
        let none = try await share(Text("等着"), "none")  // zh-ok: Chinese UI text
        let eight = try await share(HStack { ForEach(0..<8, id: \.self) { _ in Spinner() } }, "8 of the system's")
        XCTAssertLessThan(eight - none, 5)
    }
}
