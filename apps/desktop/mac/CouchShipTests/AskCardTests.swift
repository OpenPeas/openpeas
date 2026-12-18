// The cases of the phone's `barCard.test.ts`: “Claude is asking” with
// no button to click is no card on the task's own page (Home has it as before); a question that asks nothing is shown
// nowhere, so that no card is ever only its kind's two words.

import XCTest
@testable import CouchShip

final class AskCardTests: XCTestCase {
    private func card(_ json: String) -> Card { Card.decodeOne(#"{"id":"c","task_id":"t","kind":"question","# + json + "}")! }
    private let yes = #""options":[{"id":"o1","label":"好，一起改"},{"id":"o2","label":"先不改"}]"#  // zh-ok: Chinese UI text

    func testAskedWithNoButtonIsNoCardInTheTalk() {
        let c = card(#""closing":true,"question":"要不要把这三处一起改掉？","options":[]"#)  // zh-ok: Chinese UI text
        XCTAssertTrue(c.askedInTalk)
        XCTAssertFalse(c.blankAsk)
        XCTAssertTrue(c.waitsOnYou, "首页「需要你」里照旧有这件")  // zh-ok: Chinese UI text
    }

    func testAskedWithButtonsIsACardAsBefore() {
        XCTAssertFalse(card(#""closing":true,"question":"要不要一起改？","# + yes).askedInTalk)  // zh-ok: Chinese UI text
        XCTAssertFalse(card(#""closing":true,"question":"存吗？","options":[{"id":"o1","label":"","app":"commit"}]"#).askedInTalk)  // zh-ok: Chinese UI text
        // A question asked in the middle of a turn is not “Claude is asking”.
        XCTAssertFalse(card(#""question":"用哪个库？","options":[]"#).askedInTalk)  // zh-ok: Chinese UI text
    }

    func testAQuestionThatAsksNothingIsShownNowhere() {
        for json in [#""closing":true,"question":"","options":[]"#, #""closing":true,"question":"  \n ","options":[]"#, #""question":"","options":[]"#] {
            let c = card(json)
            XCTAssertTrue(c.blankAsk, json)
            XCTAssertFalse(c.waitsOnYou, json)
        }
        XCTAssertFalse(card(#""closing":true,"question":"","# + yes).blankAsk, "buttons to click: something to answer")
        XCTAssertFalse(card(#""question":"","options":[],"questions":[{"question":"选哪个？","options":[]},{"question":"几点？","options":[]}]"#).blankAsk)  // zh-ok: Chinese UI text
    }
}
