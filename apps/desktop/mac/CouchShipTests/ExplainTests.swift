// Run-command cards in plain words: the core's `explain` decoded,
// each step turned into its sentence.

import XCTest
@testable import CouchShip

final class ExplainTests: XCTestCase {
    private let json = #"{"id":"c1","kind":"permission","task_id":"t1","since":"2026-11-22T10:00:00.000Z","tool":"bash","title":"Bring main in","command":"git fetch -q upstream && git merge upstream/main","choices":["allow","deny","explain"],"explain":{"impact":"local","steps":[{"k":"git.fetch"},{"k":"git.merge","x":"upstream/main"},{"k":"from.a.newer.core","x":"frob"}],"more":2}}"#

    func testDecodesExplain() throws {
        let c = try XCTUnwrap(Card.decodeOne(json))
        XCTAssertEqual(c.explain?.impact, "local")
        XCTAssertEqual(c.explain?.steps.count, 3)
        XCTAssertEqual(c.explain?.more, 2)
        XCTAssertEqual(c.explain?.steps[1].x, "upstream/main")
    }

    func testStepSentences() throws {
        let c = try XCTUnwrap(Card.decodeOne(json))
        let steps = c.explain!.steps.map(StepText.of)
        XCTAssertFalse(steps[0].hasPrefix("explain.step."), steps[0])
        XCTAssertTrue(steps[1].contains("upstream/main"), steps[1])
        XCTAssertEqual(steps[2], "frob", "a step this app does not know shows its name")
    }

    func testTheButtonHasItsWords() {
        XCTAssertNotEqual(CardText.choice("explain", card: Card.decodeOne(json)!), "explain")
    }

    func testEveryLanguageHasEveryStep() throws {
        for lang in ["zh-Hans", "en", "ja", "ko", "fr", "es"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: lang, ofType: "lproj"), lang)
            let b = try XCTUnwrap(Bundle(path: path))
            for k in ["explain.impact.read", "explain.impact.unknown", "explain.step.git.fetch", "explain.step.git.merge %@", "explain.button", "explain.raw", "explain.stepsHead"] {
                XCTAssertNotEqual(b.localizedString(forKey: k, value: nil, table: nil), k, "\(lang): \(k)")
            }
        }
    }
}
