// “No activity” from the window at work; words sent while it works stay and say how far they got; a file from a phone shown as itself; the command block, the checklist card's head, a list that does not jump; “Tasks” by when each last
// began to work; what a task at work does this moment on its card.

import XCTest
@testable import CouchShip

private let now = ISO.date("2026-12-05T02:00:00.000Z")!
private func iso(_ minAgo: Double) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-minAgo * 60)) }

private func task(_ id: String, busy: Bool = true, window: String = "open", extra: String = "") -> TaskItem {
    TaskItem.decodeOne(#"{"id":"\#(id)","name":"\#(id)","project":"p","stage":"doing","busy":\#(busy),"window":"\#(window)","tier":"auto","last_activity":"\#(iso(1))"\#(extra)}"#)!
}

private func detail(_ json: String) -> Detail { try! JSONDecoder().decode(Detail.self, from: Data(json.utf8)) }

@MainActor
final class TaskActivityTests: XCTestCase {
    // MARK: no response

    /// 1.2, 1.3: counted from the window at work (`quiet_since`), never for one waiting on you; an older computer: its
    /// own `stuck_min`.
    func testQuietCountsFromTheWindowAtWork() {
        XCTAssertEqual(task("a", extra: #","quiet_since":"\#(iso(40))""#).quietMin(now: now), 40, "40 minutes still")
        XCTAssertNil(task("a", extra: #","quiet_since":"\#(iso(10))""#).quietMin(now: now), "10 minutes is not quiet")
        // Another window did something 5 minutes ago, the one at work 40: still 40 (the computer says which).
        XCTAssertEqual(task("a", extra: #","quiet_since":"\#(iso(40))","stuck_min":5"#).quietMin(now: now), 40)
        XCTAssertNil(task("a", busy: false, extra: #","quiet_since":"\#(iso(40))""#).quietMin(now: now), "nothing at work: no red")
        XCTAssertNil(task("a", extra: #","quiet_since":"\#(iso(40))","waiting_in_window":true"#).quietMin(now: now), "waits on you")
        XCTAssertEqual(task("a", extra: #","stuck_min":34"#).quietMin(now: now), 34, "an older computer")
        XCTAssertNil(task("a", extra: #","stuck_min":34,"last_turn_at":"\#(iso(50))""#).quietMin(now: now), "a newer computer without quiet_since: nothing at work is still")
        XCTAssertNil(task("a").quietMin(now: now))

        let quiet = TaskState(task("a", extra: #","quiet_since":"\#(iso(40))""#), now: now)
        XCTAssertEqual(quiet.line, StateLine(tag: L("run.quiet %@", Fmt.waited(40)), tone: .quiet))
        XCTAssertNil(quiet.beat, "quiet: no line of what it does")
        // A card of it waits here: what it waits for, not red.
        let card = Card.decodeOne(#"{"id":"c","kind":"permission","task_id":"a","since":"\#(iso(2))","tool":"bash","command":"ls","title":"列文件"}"#)  // zh-ok: Chinese UI text
        let waits = TaskState(task("a", extra: #","quiet_since":"\#(iso(40))""#), card: card, now: now)
        XCTAssertEqual(waits.now, .waiting)
        XCTAssertNotEqual(waits.line.tone, .quiet)
    }

    // MARK: what a task at work does this moment

    /// “Working · Running a command” or “Working” (they were “Running a command”, “Working out the next step”), no
    /// time, only while it works; nothing listed: not said twice.
    func testWhatItDoesThisMoment() {
        let cmd = TaskState(task("c", extra: #","running":{"command":"npm test","since":"\#(iso(0.5))"}"#), now: now)
        XCTAssertEqual(cmd.beat?.words, L("beat.runNow"))
        XCTAssertTrue(cmd.line.isEmpty, "not 「跑命令」 on the line over it too")  // zh-ok: Chinese UI text
        XCTAssertFalse(L("beat.runNow").contains { $0.isASCII && $0.isNumber }, "no seconds")
        let think = TaskState(task("t"), now: now)
        XCTAssertEqual(think.beat?.words, L("beat.thinkingNow"))
        // The mini window: no line for it, the third line keeps its words. What moves is the grey dot at the top right
        // (the small wheel in front of the words is gone), only while it really works.
        XCTAssertEqual(think.dot, .run)
        XCTAssertEqual(cmd.dot, .run)
        XCTAssertEqual(think.plain, StateLine(tag: L("run.doing"), tone: .run))
        XCTAssertEqual(cmd.plain, StateLine(tag: L("run.cmd"), tone: .run))
        XCTAssertEqual(L("run.doing"), L("beat.thinkingNow"), "one name for it everywhere")
        XCTAssertEqual(L("run.cmd"), L("beat.runNow"))
        // A closed window that is not at work has no line; one at work counts as at work whatever its window
        // (being brought back in the background it is closed and at work).
        for t in [task("idle", busy: false), task("closed", busy: false, window: "closed"),
                  task("iw", extra: #","waiting_in_window":true"#), task("q", extra: #","quiet_since":"\#(iso(45))""#)] {
            XCTAssertNil(TaskState(t, now: now).beat, t.id)
            XCTAssertNotEqual(TaskState(t, now: now).dot, .run, t.id)
        }
        XCTAssertEqual(TaskState(task("q", extra: #","quiet_since":"\#(iso(45))""#), now: now).dot, .still, "no response: the dot stands still")
    }

    /// Cut off by an error: a red “Failed” on top of “Working”, the window gone or not; at work again, not.
    func testOneCutOffByAnErrorStaysOnHome() {
        // `TaskOrder.running` goes by the real time.
        let at = Date()
        func ago(_ min: Double) -> String { ISO8601DateFormatter().string(from: at.addingTimeInterval(-min * 60)) }
        let s = UIState.decode(Data(#"""
        {"mini":{"computer":{},"cards":[],"tasks":[
         {"id":"run","name":"run","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(ago(1))","turn_since":"\#(ago(5))","last_turn_at":"\#(ago(5))"},
         {"id":"cut","name":"cut","project":"p","stage":"doing","busy":false,"window":"closed","tier":"ask","asked":"do it","last_activity":"\#(ago(16))","last_turn_at":"\#(ago(42))","failed_at":"\#(ago(16))"},
         {"id":"old","name":"old","project":"p","stage":"doing","busy":false,"window":"closed","tier":"ask","asked":"do it","last_activity":"\#(ago(1500))","last_turn_at":"\#(ago(1510))","failed_at":"\#(ago(1500))"},
         {"id":"again","name":"again","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(ago(1))","turn_since":"\#(ago(9))","last_turn_at":"\#(ago(9))","failed_at":"\#(ago(16))"}]}}
        """#.utf8))
        XCTAssertEqual(TaskOrder.running(s).map(\.id), ["cut", "run", "again"])
        let st = TaskState(s.mini.tasks[1], now: at)
        XCTAssertEqual(st.dot, .fail)
        XCTAssertEqual(st.line.tag, L("tasks.stFailed"))
        XCTAssertEqual(TaskState(s.mini.tasks[3], now: at).dot, .run)
    }

    // MARK: the order of “Tasks”

    /// by when each last began to work, a turn ended or not; Home's “Working on it” as before.
    func testTheListByWhenEachLastBeganToWork() {
        let s = UIState.decode(Data(#"""
        {"mini":{"computer":{},"cards":[],"tasks":[
         {"id":"old","name":"old","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(iso(1))","turn_since":"\#(iso(2880))","last_turn_at":"\#(iso(2880))"},
         {"id":"talk","name":"chat","project":"p","stage":"doing","busy":false,"window":"open","tier":"ask","last_activity":"\#(iso(2))","last_turn_at":"\#(iso(5))"},
         {"id":"wait","name":"wait","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(iso(60))","turn_since":"\#(iso(70))","last_turn_at":"\#(iso(70))","waiting_in_window":true},
         {"id":"merge","name":"merge","project":"p","stage":"committed","busy":false,"window":"open","tier":"ask","last_activity":"\#(iso(20))","committed_at":"\#(iso(20))","last_turn_at":"\#(iso(30))"},
         {"id":"before","name":"chat 2","project":"p","stage":"doing","busy":false,"window":"open","tier":"ask","last_activity":"\#(iso(3))"}
        ]}}
        """#.utf8))
        let m = TasksModel(s, now: now)
        XCTAssertEqual(m.rows.map(\.id), ["before", "talk", "merge", "wait", "old"],
                       "said to a moment ago on top; one from before the computer said so by its last activity")
        XCTAssertEqual(Search.find("chat", in: s).map(\.id), ["before", "talk"], "the search in the same order")
        XCTAssertEqual(TasksModel(s, now: now, project: "p").rows.map(\.id), m.rows.map(\.id), "inside a project too")
        XCTAssertEqual(HomeModel(s).running.map(\.id), ["old"], "首页's 「在做」: at work, waiting for nobody, as before")  // zh-ok: Chinese UI text
    }

    // MARK: words sent while it works

    /// 2.4: what was sent from a phone stands where it was sent, not where the window took it.
    func testSentFromAPhoneStandsWhereItWasSent() {
        let d = detail(#"""
        {"task_id":"t","messages":[{"who":"claude","text":"look first","at":"\#(iso(10))"},
          {"who":"claude","text":"editing README","at":"\#(iso(8))"},
          {"who":"you","via":"phone","text":"check the intro","at":"\#(iso(6))","sent_at":"\#(iso(9))"}]}
        """#)
        let texts = Timeline.build(d, busy: false, window: "open", running: []).compactMap { if case .message(let m, _) = $0 { m.text } else { nil } }
        XCTAssertEqual(texts, ["look first", "check the intro", "editing README"])
    }

    /// 2.5: words sent from here are in the conversation at once, at their time, until its own copy comes.
    func testWordsSentFromHereStay() {
        var l = Outbox.Line(text: "顺便改超时", at: now.addingTimeInterval(-30), waitFrom: now.addingTimeInterval(-30))  // zh-ok: Chinese UI text
        l.received = true
        let empty = detail(#"{"task_id":"t","messages":[{"who":"claude","text":"在跑测试","at":"\#(iso(2))"}]}"#)  // zh-ok: Chinese UI text
        let items = Timeline.build(empty, busy: true, window: "open", running: [], pending: [l])
        guard case .pending(let p)? = items.last else { return XCTFail("\(items)") }
        XCTAssertEqual(p.text, "顺便改超时")  // zh-ok: Chinese UI text
        // Its own copy came: once, never twice.
        let came = detail(#"{"task_id":"t","messages":[{"who":"claude","text":"在跑测试","at":"\#(iso(2))"},{"who":"you","via":"phone","text":"顺便改超时","at":"\#(iso(0.1))","sent_at":"\#(iso(0.5))"}]}"#)  // zh-ok: Chinese UI text
        let again = Timeline.build(came, busy: true, window: "open", running: [], pending: [l])
        XCTAssertFalse(again.contains { if case .pending = $0 { true } else { false } })
        XCTAssertEqual(again.filter { if case .message(let m, _) = $0 { m.who == "you" } else { false } }.count, 1)
    }

    /// 2.1, 4.1, 4.2: on its way, slow (5 s), not through (30 s or the computer not reached); with the computer while the
    /// window works: no wheel, never red.
    func testHowFarWordsGot() {
        let sent = now.addingTimeInterval(-1)
        var l = Outbox.Line(text: "a", at: sent, waitFrom: sent)
        XCTAssertEqual(Receipt.of(l, outcome: nil, busy: false, now: now), .sending)
        XCTAssertEqual(Receipt.of(l, outcome: nil, busy: false, now: sent.addingTimeInterval(6)), .slow, "slow, not lost")
        l.received = true
        XCTAssertEqual(Receipt.of(l, outcome: nil, busy: true, now: sent.addingTimeInterval(600)), .queued, "the window works: it waits")
        XCTAssertEqual(Receipt.of(l, outcome: nil, busy: false, now: sent.addingTimeInterval(6)), .slow)
        XCTAssertEqual(Receipt.of(l, outcome: nil, busy: false, now: sent.addingTimeInterval(31)), .unsent)
        XCTAssertEqual(Receipt.of(l, outcome: "delivered", busy: false, now: now), .none)
        XCTAssertEqual(Receipt.of(l, outcome: "failed", busy: true, now: now), .unsent)
        // A file: in the inbox while the window works, given to it, could not be given.
        XCTAssertEqual(Receipt.of(l, outcome: "queued", busy: false, now: sent.addingTimeInterval(60)), .queued)
        XCTAssertEqual(Receipt.of(l, outcome: "saved", busy: false, now: now), .none)
        XCTAssertEqual(Receipt.of(l, outcome: "not_handed", busy: false, now: now), .unsent)
        // Waiting in its window (in_window, even put off): not at work, no red, no wheel.
        let later = task("w", extra: #","quiet_since":"\#(iso(50))","in_window":{"waits_for":"permission","place":"background","why":"returned","can_open":true,"can_stop":true,"later":true,"brought_back":false,"can_allow":false}"#)
        XCTAssertNotNil(later.inWindow)
        XCTAssertNil(later.quietMin(now: now))
        XCTAssertEqual(TaskState(later, now: now).now, .inWindow)
        XCTAssertNil(TaskState(later, now: now).beat)
        var broken = Outbox.Line(text: "a", at: sent, waitFrom: sent)
        broken.broken = true
        XCTAssertEqual(Receipt.of(broken, outcome: nil, busy: true, now: now), .unsent, "the computer not reached")
        XCTAssertEqual(L("receipt.pcGot"), "它忙完手头的就看这句")  // zh-ok: Chinese UI text
    }

    // MARK: a file from a phone

    /// 3.5: a file from a phone: the picture, or its name; never the computer's sentence for Claude.
    func testAFileFromAPhoneIsShownAsItself() {
        let d = detail(#"""
        {"task_id":"t","messages":[
          {"who":"you","via":"phone","text":"I sent a file from my phone: .phone-inbox/B6C9.png (image/png, 544 KB). Please take a look at it.","at":"\#(iso(3))","images":[{"id":"img1","name":"B6C9.png"}],"file":{"name":"B6C9.png","mime":"image/png","size":557000}},
          {"who":"you","via":"phone","text":"I sent a file from my phone: .phone-inbox/plan.pdf (application/pdf, 20 KB).","at":"\#(iso(2))","file":{"name":"plan.pdf","mime":"application/pdf"}},
          {"who":"you","via":"phone","text":"what is this about","at":"\#(iso(1))"}]}
        """#)
        XCTAssertEqual(d.messages.map(\.bubbleText), [nil, nil, "what is this about"])
        XCTAssertEqual(d.messages[0].file?.isImage, true)
        XCTAssertEqual(d.messages[0].images.map(\.id), ["img1"])
        XCTAssertEqual(d.messages[1].file, MsgFile(name: "plan.pdf", mime: "application/pdf", size: nil))
        XCTAssertFalse(d.messages[1].file!.isImage)
        // An older computer without `file`: as before.
        XCTAssertNil(Message(who: "you", text: "hi", at: now).file)
    }

    // MARK: the command block, the checklist card, a list that does not jump

    /// 6.1: the command's parts and their colours: the program, its options, what is in quotes, pipes and 「&&」「;」,
    /// paths.
    func testACommandsParts() {
        let t = ShellColor.tokens(#"grep -n "pub fn card_later" -A25 crates/ledger/src/lib.rs | head -40 && echo 'ok'; ls ~/x"#)
            .filter { $0.kind != .space }
        XCTAssertEqual(t.map(\.text), ["grep", "-n", #""pub fn card_later""#, "-A25", "crates/ledger/src/lib.rs", "|", "head", "-40", "&&", "echo", "'ok'", ";", "ls", "~/x"])
        XCTAssertEqual(t.map(\.kind), [.program, .flag, .string, .flag, .path, .op, .program, .flag, .op, .program, .string, .op, .program, .path])
        // After 「sudo」「xargs」 the next word is a program too; an assignment is not one.
        let x = ShellColor.tokens("FOO=1 sudo rm -rf build | xargs ls").filter { $0.kind == .program }.map(\.text)
        XCTAssertEqual(x, ["sudo", "rm", "xargs", "ls"])
        // A loop and 「$( )」 as Claude writes them.
        let loop = ShellColor.tokens(#"for f in $(ls ~/.claude/jobs); do python3 -c "print(1)"; done"#).filter { $0.kind == .program }.map(\.text)
        XCTAssertEqual(loop, ["for", "ls", "do", "python3", "done"])
        // Nothing is lost: the parts make the command again.
        let cmd = "set -e\nfor i in $(seq 1 3); do curl -fsS \"http://a/b\" && break; done 2>&1 > /tmp/x.log"
        XCTAssertEqual(ShellColor.tokens(cmd).map(\.text).joined(), cmd)
        XCTAssertTrue(String(ShellColor.attributed("ls").characters).hasPrefix("$ "))
    }

    /// the checklist card's head says where it is, as Home's card.
    func testTheChecklistCardsHead() {
        func list(_ s: [String]) -> ChecklistInfo {
            ChecklistInfo(items: s.enumerated().map { .init(id: "\($0.offset)", text: "第\($0.offset + 1)步", status: $0.element) }, at: now)  // zh-ok: Chinese UI text
        }
        let going = list(["completed", "completed", "in_progress", "pending"])
        XCTAssertEqual(StepsCard.head(going), L("steps.atN %lld", 3))
        XCTAssertEqual(L("steps.atN %lld", 3), "正在第 3 步")  // zh-ok: Chinese UI text
        XCTAssertEqual(going.at, Dial.At(n: 2, total: 4), "the ring: done of all")
        XCTAssertEqual(StepsCard.head(list(["completed", "completed"])), L("detail.allDone"))
        XCTAssertEqual(StepsCard.head(list(["completed", "pending"])), L("step.done %lld %lld", 1, 2))
        XCTAssertEqual(StepsCard.side, 16, "首页's card: 16 at the sides")  // zh-ok: Chinese UI text
        XCTAssertEqual(StepsCard.gap, 13, "13 between the ring and the words")
    }

    /// 6.5: an item keeps its name as the conversation grows, so nothing above is redrawn; the first one shown stays.
    func testTheConversationDoesNotJump() {
        func msgs(_ n: Int) -> Detail {
            let m = (0..<n).map { #"{"who":"claude","text":"第\#($0)句","at":"\#(iso(Double(200 - $0)))"}"# }.joined(separator: ",")  // zh-ok: Chinese UI text
            let c = #"[{"command":"ls","at":"\#(iso(150.5))"},{"command":"pwd","at":"\#(iso(150.4))"}]"#
            return detail(#"{"task_id":"t","messages":[\#(m)],"commands":\#(c)}"#)
        }
        let a = Timeline.build(msgs(60), busy: true, window: "open", running: [])
        let b = Timeline.build(msgs(61), busy: true, window: "open", running: [])
        let ia = Timeline.ids(a), ib = Timeline.ids(b)
        XCTAssertEqual(Set(ia).count, ia.count, "every name once")
        XCTAssertEqual(Array(ib.prefix(ia.count - 1)), Array(ia.dropFirst()), "one more: the rest keep their names (the oldest left the sixty)")
        // While the page is open the first one stays: nothing moves up.
        let first = msgs(60).messages.first!.when
        let kept = Timeline.build(msgs(61), busy: true, window: "open", running: [], from: first)
        XCTAssertEqual(Timeline.ids(kept).prefix(ia.count), ia.prefix(ia.count))
    }

    /// 6.6: the message box and a new task's say nothing in them; old words gone from the tables.
    func testTheBoxesSayNothing() {
        for k in ["composer.placeholder", "composer.placeholderBusy", "new.placeholder"] { XCTAssertEqual(L(k), k, k) }
        XCTAssertEqual(L("composer.label"), "写给它的话")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("new.label"), "写给它的话")  // zh-ok: Chinese UI text
    }

    /// “Routine auto” said as it now is.
    func testRoutineAutoSaysWhatItAsks() {
        XCTAssertEqual(L("tier.autoSmall"), "只在删东西、传到网上、发布新版本、碰密码钥匙这类事时问你，其余它自己做")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("tier.details"), "细节")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("tier.alsoHead"), "这些也会来问你")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("receipt.queued"), "它忙完手头的就看这句")  // zh-ok: Chinese UI text
        // Every kind the core's rules name (crates/ledger rules.rs `base.*`) has its words on “Auto-approve”.
        for id in ["checks", "clean", "cloud", "delete_built", "delete_file", "edit", "external", "fetch", "force_push", "git_alias", "git_read",
                   "install_locked", "network", "permissions", "push", "read", "read_only", "release", "reset_hard", "routine", "sensitive",
                   "settings", "tool", "web", "write_git", "write_outside"] {
            XCTAssertNotEqual(L("auto.base." + id), "auto.base." + id, id)
        }
        XCTAssertEqual(L("auto.base.routine"), "不在一定来问你的单子上")  // zh-ok: Chinese UI text
    }
}
