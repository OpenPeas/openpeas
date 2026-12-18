// What the "copy" and "share" buttons under each turn's reply copy, and where they sit. All made-up conversations; the phone runs the same set in
// apps/mobile/src/screens/task/turnReplies.test.ts。

import XCTest
@testable import CouchShip

private let now = ISO.date("2026-12-08T09:30:00.000Z")!
private func iso(_ minAgo: Double) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-minAgo * 60)) }
private func detail(_ json: String) -> Detail { try! JSONDecoder().decode(Detail.self, from: Data(json.utf8)) }

final class CopyShareTests: XCTestCase {
    private let d = detail(#"""
    {"task_id":"t","messages":[
      {"who":"you","via":"phone","text":"the top line on home is too crowded","at":"\#(iso(30))"},
      {"who":"claude","text":"Let me look at **HomeRows.tsx** first.","at":"\#(iso(29))"},
      {"who":"claude","text":"Changed two places:\n\n- removed the amount\n- font one size smaller\n\nSee [notes](https://example.com/a).","at":"\#(iso(25))"},
      {"who":"note","kind":"turn","outcome":"done","at":"\#(iso(25))"},
      {"who":"you","via":"pc","text":"run the tests again","at":"\#(iso(20))"},
      {"who":"claude","text":"Run this:\n\n```bash\nnpm test\n```","at":"\#(iso(18))"},
      {"who":"claude","text":"| File | Result |\n| --- | --- |\n| home.test.ts | passed |","at":"\#(iso(16))"},
      {"who":"you","via":"phone","text":"commit it","at":"\#(iso(10))"},
      {"who":"claude","text":"OK, let me see what changed.","at":"\#(iso(9))"}]}
    """#)

    private func index(_ items: [Timeline.Item], _ prefix: String) -> Int? {
        items.firstIndex { if case .message(let m, _) = $0 { m.who == "claude" && m.text.hasPrefix(prefix) } else { false } }
    }

    /// A turn: what Claude said between two things you said, under its last words; a blank line between them, the words
    /// as they are on the screen (no marks; list dots; code as it is; a table as on the phone).
    func testATurnIsWhatClaudeSaidBetweenTwoOfYours() {
        let items = Timeline.build(d, busy: false, window: "open", running: [])
        let got = Timeline.replies(items, busy: false)
        XCTAssertEqual(got[index(items, "Changed two places")!], "Let me look at HomeRows.tsx first.\n\nChanged two places:\n\n• removed the amount\n• font one size smaller\n\nSee notes.")
        XCTAssertEqual(got[index(items, "| File")!], "Run this:\n\nnpm test\n\nhome.test.ts\nResult  passed")
        XCTAssertEqual(got[index(items, "OK, let me see")!], "OK, let me see what changed.")
        XCTAssertEqual(got.count, 3)
        XCTAssertNil(got[index(items, "Let me look at **")!])
    }

    /// The turn still at work has none, so that half of it is not copied: only what is before the last “turn ended” line
    /// (here the first turn; the second has no such line, so it waits too).
    func testNotWhileItIsStillAtIt() {
        let items = Timeline.build(d, busy: true, window: "open", running: [])
        let got = Timeline.replies(items, busy: true)
        XCTAssertNotNil(got[index(items, "Changed two places")!])
        XCTAssertNil(got[index(items, "| File")!])
        XCTAssertNil(got[index(items, "OK, let me see")!])
        XCTAssertEqual(got.count, 1)
    }

    /// Words put in while it works: the part before them is this turn's too, shown when the whole turn is done; a part
    /// said before this turn began is shown. Words sent from here end a part as yours do.
    func testWordsPutInWhileItWorksWaitForTheTurn() {
        let short = detail(#"""
        {"task_id":"t","messages":[{"who":"you","text":"run the tests","at":"\#(iso(5))"},{"who":"claude","text":"Running the tests","at":"\#(iso(2))"}]}
        """#)
        let l = Outbox.Line(text: "also fix the timeout", at: now, waitFrom: now)
        let items = Timeline.build(short, busy: true, window: "open", running: [], pending: [l])
        XCTAssertTrue(Timeline.replies(items, busy: true).isEmpty)
        XCTAssertTrue(Timeline.replies(items, busy: true, turnStart: now.addingTimeInterval(-4 * 60)).isEmpty)
        XCTAssertEqual(Timeline.replies(items, busy: true, turnStart: now.addingTimeInterval(-60))[index(items, "Running the tests")!], "Running the tests")
        XCTAssertEqual(Timeline.replies(items, busy: false)[index(items, "Running the tests")!], "Running the tests")
    }

    func testCopyTextMatchesThePhone() {
        XCTAssertEqual(MD.copyText("Changed three places:\n\n- the top line on home\n  - removed the amount\n- task card\n\n1. Look at home first\n2. Then the task page\n\n---\n\nAll tested."),
                       "Changed three places:\n\n• the top line on home\n  • removed the amount\n• task card\n1. Look at home first\n2. Then the task page\n\nAll tested.")
        XCTAssertEqual(MD.copyText(""), "")
    }
}
