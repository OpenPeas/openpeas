// The cases of the phone's `early.test.ts`: words just sent
// from this Mac draw “Working” from the press until the task takes them up; sent while it was at work, as before; a turn
// that began and is over ends it; not through, stopped or queued, nothing. And a task at work counts as at work even shown
// put away (the dot, the line and “Working” say the same).

import XCTest
@testable import CouchShip

private let t0 = ISO.date("2026-12-07T15:00:00.000Z")!
private func iso(_ s: Double) -> String { ISO8601DateFormatter().string(from: t0.addingTimeInterval(s)) }

private func task(busy: Bool, window: String = "open") -> TaskItem {
    let json = #"{"id":"t1","name":"n","project":"p","stage":"doing","busy":\#(busy),"window":"\#(window)","tier":"ask","last_activity":"\#(iso(0))"}"#
    return try! JSONDecoder().decode(TaskItem.self, from: Data(json.utf8))
}

private func detail(_ extra: String = "") -> Detail {
    try! JSONDecoder().decode(Detail.self, from: Data(#"{"task_id":"t1","commands":[],"running":[]\#(extra)}"#.utf8))
}

private func line(received: Bool = true, broken: Bool = false) -> Outbox.Line {
    Outbox.Line(msgId: received ? "m1" : nil, text: "看看", at: t0, received: received, broken: broken, waitFrom: t0)  // zh-ok: Chinese UI text
}

@MainActor
final class EarlyRunTests: XCTestCase {
    private let sent = Outbox.Sent(at: t0, opening: false)

    func testDrawnFromThePressAndGreyAfterTwentySeconds() {
        let e = EarlyRun.of(sent: sent, line: line(received: false), outcome: nil, task: task(busy: false), detail: detail(), now: t0.addingTimeInterval(1))
        XCTAssertEqual(e?.from, t0)
        XCTAssertEqual(e?.step, "send")
        XCTAssertNil(e?.stuck(t0.addingTimeInterval(19)))
        XCTAssertEqual(e?.stuck(t0.addingTimeInterval(20)), "early.send")
        // Taken by the computer, the window put away: waking it.
        let wake = EarlyRun.of(sent: sent, line: line(), outcome: nil, task: task(busy: false, window: "collapsed"), detail: detail(), now: t0)
        XCTAssertEqual(wake?.step, "wake")
        // At work now: its own line, the time still from the press.
        let run = EarlyRun.of(sent: sent, line: line(), outcome: "delivered", task: task(busy: true), detail: detail(#","turn_started_at":"\#(iso(2))""#), now: t0.addingTimeInterval(5))
        XCTAssertEqual(run, EarlyRun(from: t0, step: nil))
    }

    func testSentWhileAtWorkIsAsBefore() {
        // What waits says so under the words (“It’ll read this once it finishes what it’s on · Send now”); nothing drawn ahead.
        let busySent = Outbox.Sent(at: t0, opening: false, busy: true)
        XCTAssertNil(EarlyRun.of(sent: busySent, line: line(), outcome: nil, task: task(busy: true), detail: detail(), now: t0.addingTimeInterval(1)))
        XCTAssertNil(EarlyRun.of(sent: sent, line: line(), outcome: "queued", task: task(busy: true), detail: detail(), now: t0.addingTimeInterval(1)))
    }

    func testATurnThatBeganAndIsOverEndsIt() {
        // The window took them, began, and went down with no end written: not 10 minutes of grey.
        let d = detail(#","turn_started_at":"\#(iso(2))""#)
        XCTAssertNil(EarlyRun.of(sent: sent, line: nil, outcome: nil, task: task(busy: false), detail: d, now: t0.addingTimeInterval(9)))
        // Claude said something since, or a turn ended since: done too.
        let said = detail(#","messages":[{"who":"claude","text":"好","at":"\#(iso(3))"}]"#)  // zh-ok: Chinese UI text
        XCTAssertNil(EarlyRun.of(sent: sent, line: nil, outcome: nil, task: task(busy: false), detail: said, now: t0.addingTimeInterval(9)))
        XCTAssertNil(EarlyRun.of(sent: sent, line: nil, outcome: nil, task: task(busy: false), detail: detail(#","turn_done_at":"\#(iso(4))""#), now: t0.addingTimeInterval(9)))
        // An older turn does not count.
        XCTAssertNotNil(EarlyRun.of(sent: sent, line: nil, outcome: nil, task: task(busy: false), detail: detail(#","turn_started_at":"\#(iso(-60))""#), now: t0.addingTimeInterval(9)))
    }

    func testNotThroughStoppedOrTooLongIsNothing() {
        for o in ["failed", "not_handed", "window_stopped", "window_closed", "stopped"] {
            XCTAssertNil(EarlyRun.of(sent: sent, line: line(), outcome: o, task: task(busy: false), detail: detail(), now: t0.addingTimeInterval(1)), o)
        }
        XCTAssertNil(EarlyRun.of(sent: sent, line: line(broken: true), outcome: nil, task: task(busy: false), detail: detail(), now: t0.addingTimeInterval(1)))
        XCTAssertNil(EarlyRun.of(sent: sent, line: nil, outcome: nil, task: task(busy: false), detail: detail(), now: t0.addingTimeInterval(EarlyRun.maxAge + 1)))
        XCTAssertNil(EarlyRun.of(sent: nil, line: nil, outcome: nil, task: task(busy: false), detail: detail(), now: t0))
    }

    func testStoppedWhileWokenIsGreyNotAnError() {
        XCTAssertEqual(Receipt.of(line(), outcome: "stopped", busy: false, now: t0.addingTimeInterval(1)), .stopped)
    }

    func testAtWorkShownPutAwayIsAtWork() {
        for w in ["collapsed", "closed"] {
            let t = task(busy: true, window: w)
            XCTAssertEqual(TaskState.dotOf(t, asked: false, now: t0), .run, w)
            XCTAssertTrue(TaskOrder.isRunning(t, asking: [], archived: []), w)
            XCTAssertNotEqual(TaskState(t, now: t0).now, .closed, w)
            XCTAssertEqual(TaskState.dotOf(task(busy: false, window: w), asked: false, now: t0), .off, w)
        }
    }
}
