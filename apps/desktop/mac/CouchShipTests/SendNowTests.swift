// Words you send while a task is busy: they stay where they were sent, with a faint line below, “It’ll read this once it finishes what it’s on”,
// and only the last sentence carries “Send now”; words sent from a phone or this Mac that are already in the conversation no longer say they are queued.
// All made up.

import XCTest
@testable import CouchShip

private let t0 = ISO.date("2026-12-09T09:30:00.000Z")!
private func iso(_ s: Double) -> String { ISO8601DateFormatter().string(from: t0.addingTimeInterval(s)) }
private func detail(_ json: String) -> Detail { try! JSONDecoder().decode(Detail.self, from: Data(json.utf8)) }

@MainActor
final class SendNowTests: XCTestCase {
    private func line(_ s: Double, file: String? = nil, run: String? = nil) -> Outbox.Line {
        Outbox.Line(msgId: "m\(Int(s))", text: file == nil ? "话 \(s)" : "", files: file.map { [URL(fileURLWithPath: "/tmp/\($0)")] } ?? [], at: t0.addingTimeInterval(s), received: true, waitFrom: t0.addingTimeInterval(s), run: run)  // zh-ok: Chinese UI text
    }

    /// Several sent one after another: only the last sentence carries “Send now”; a file or a command never does.
    func testOnlyTheLastSentence() {
        let a = line(1), b = line(2), f = line(3, file: "a.png"), c = line(4, run: "ls")
        XCTAssertEqual(SendNow.line([a, b]), b.id)
        XCTAssertEqual(SendNow.line([a, b, f, c]), b.id)
        XCTAssertNil(SendNow.line([f]))
        XCTAssertNil(SendNow.line([]))
    }

    /// Words that wait say so under them; once in, the line goes.
    func testWaitingWords() {
        XCTAssertEqual(Receipt.of(line(1), outcome: "queued", busy: true, now: t0.addingTimeInterval(2)), .queued)
        XCTAssertEqual(Receipt.of(line(1), outcome: nil, busy: true, now: t0.addingTimeInterval(2)), .queued)
        XCTAssertEqual(Receipt.of(line(1), outcome: "delivered", busy: true, now: t0.addingTimeInterval(2)), .none, "in: the line goes")
        XCTAssertEqual(L("receipt.pcGot"), "它忙完手头的就看这句")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("receipt.sendNow"), "马上发")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("receipt.sendNowAsked"), "已让它停下手头的，这就看这句")  // zh-ok: Chinese UI text
        XCTAssertEqual(L("receipt.pcGotAway"), "窗口回来就看这句")  // zh-ok: Chinese UI text
    }

    /// Unsent words stand where they were sent: what Claude said later comes under them.
    func testUnsentWordsStandWhereSent() {
        let d = detail(#"{"task_id":"t1","commands":[],"running":[],"messages":[{"who":"claude","text":"先","at":"\#(iso(0))"},{"who":"claude","text":"后","at":"\#(iso(10))"}]}"#)  // zh-ok: Chinese UI text
        let items = Timeline.build(d, busy: true, window: "open", running: [], pending: [line(5)])
        let order: [String] = items.compactMap {
            switch $0 {
            case .message(let m, _): m.text
            case .pending(let l): l.text
            default: nil
            }
        }
        XCTAssertEqual(order, ["先", "话 5.0", "后"])  // zh-ok: Chinese UI text
    }

    /// Words from a phone or this Mac are in the conversation once the window took them: never “queued”. Typed in the
    /// window itself while it works: the grey line.
    func testWordsFromThePhoneOrThisMacAreIn() {
        func lastQueued(_ via: String) -> Bool {
            let d = detail(#"{"task_id":"t1","commands":[],"running":[],"turn_started_at":"\#(iso(0))","messages":[{"who":"claude","text":"在做","at":"\#(iso(1))"},{"who":"you","via":"\#(via)","text":"再看看","at":"\#(iso(20))"}]}"#)  // zh-ok: Chinese UI text
            return Timeline.build(d, busy: true, window: "open", running: []).contains { if case .message(_, true) = $0 { true } else { false } }
        }
        XCTAssertFalse(lastQueued("phone"))
        XCTAssertTrue(lastQueued("pc"))
        XCTAssertEqual(L("receipt.queued"), "它忙完手头的就看这句")  // zh-ok: Chinese UI text
    }
}
