// Own words on a single question, work
// records off, the refused keep-awake line, the connected line with parts missing, and the
// model-change note in the conversation.

import XCTest
@testable import CouchShip

final class RoundTwoTests: XCTestCase {
    func testWorkRecordsCanBeOffAndKeepAwakeRefusalIsRead() {
        let s = UIState.decode(Data(#"{"settings":{"retention_days":0,"keep_awake":true,"keep_awake_refused":true}}"#.utf8))
        let p = Prefs(s.settings)
        XCTAssertEqual(p.retentionDays, 0)
        XCTAssertTrue(Prefs.retentionChoices.contains(0), "「不记」 is one of the choices")  // zh-ok: Chinese UI text
        XCTAssertEqual(Prefs.recordsSummary(0), L("set.recordsOff"))
        XCTAssertEqual(Prefs.recordsSummary(30), L("set.keepDays %lld", 30))
        XCTAssertTrue(p.keepAwakeRefused)
        XCTAssertFalse(Prefs(.null).keepAwakeRefused)
    }

    func testConnectedSaysOnlyWhatIsKnown() {
        XCTAssertNil(PairText.connected(email: nil, phone: ""), "neither: the title alone")
        XCTAssertNil(PairText.connected(email: "", phone: ""))
        let phoneOnly = PairText.connected(email: nil, phone: "iPhone 15")
        XCTAssertEqual(phoneOnly?.title, L("apd4.scannedBy %@", "iPhone 15"))
        XCTAssertNil(phoneOnly?.sub)
        let emailOnly = PairText.connected(email: "a@b.c", phone: "")
        XCTAssertEqual(emailOnly?.title, L("apd4.inAccount %@", "a@b.c"))
        XCTAssertNil(emailOnly?.sub, "no「是  刚扫的码」")  // zh-ok: Chinese UI text
    }

    func testOwnWordsGoAsText() throws {
        XCTAssertEqual(CardText.ownWords("  Zebra \n"), "text:Zebra")
        let card = try JSONDecoder().decode(Card.self, from: Data(#"""
        {"id":"q1","kind":"question","question":"Which?","options":[{"id":"o1","label":"Red"},{"id":"o2","label":"Blue"}],"since":"2026-11-16T10:00:00Z"}
        """#.utf8))
        XCTAssertEqual(CardText.choice("text:Zebra", card: card), "Zebra")
        XCTAssertEqual(CardText.choice("o1,o2", card: card), "Red, Blue")
        XCTAssertEqual(CardText.choice("o2", card: card), "Blue")
    }

    func testModelNoteIsALineAndUnknownWhoIsHidden() throws {
        let ms = try JSONDecoder().decode([Message].self, from: Data(#"""
        [{"who":"you","via":"phone","text":"hi","at":"2026-11-16T10:00:00Z"},
         {"who":"note","kind":"model","outcome":"applied","model_label":"Opus 5.5","effort":"high","at":"2026-11-16T10:01:00Z"},
         {"who":"note","kind":"model","outcome":"failed","model_label":"Fable 5.2","prev_label":"Opus 5.5","prev_effort":"high","at":"2026-11-16T10:02:00Z"},
         {"who":"robot","text":"?","at":"2026-11-16T10:03:00Z"}]
        """#.utf8))
        XCTAssertEqual(ms[0].shape, .bubble)
        guard case .note(let line, let failed) = ms[1].shape else { return XCTFail("\(ms[1].shape)") }
        XCTAssertFalse(failed)
        XCTAssertTrue(line.contains("Opus 5.5") && line.contains(L("model.e_high")), line)
        guard case .note(let bad, let red) = ms[2].shape else { return XCTFail("\(ms[2].shape)") }
        XCTAssertTrue(red)
        XCTAssertTrue(bad.contains("Fable 5.2") && bad.contains(L("note.modelNotOnPc")), bad)
        XCTAssertEqual(ms[3].shape, .hidden, "a who the app does not know is not shown")
    }
}
