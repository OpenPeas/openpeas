// The system notification in full: it says which task of which project, what
// it waits for, the question with its answers or a command's steps in plain words, what to do and
// what happens if nobody does; the mini window's buttons are on it. Never the command itself.

import XCTest
@testable import CouchShip

private let task = TaskItem.decodeOne(#"{"id":"t1","name":"merge beautiful-zhukovsky branch","project":"PocketPane","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"2026-11-25T10:00:00.000Z"}"#)!
private let note = Notify(id: "c1", kind: "question", taskName: "merge beautiful-zhukovsky branch", cardId: "c1")

private func card(_ json: String) -> Card { Card.decodeOne(json)! }

final class NotifyTests: XCTestCase {
    func testQuestionSaysTheQuestionAndItsAnswersAndCarriesThemAsButtons() {
        let c = card(#"{"id":"c1","kind":"question","task_id":"t1","question":"Merge it into main now?","options":[{"id":"o1","label":"Merge now"},{"id":"o2","label":"Wait"}],"answer_here":true}"#)
        let t = Notifier.text(note, card: c, task: task)
        XCTAssertEqual(t.title, "merge beautiful-zhukovsky branch · PocketPane", "which task of which project")
        let dated = TaskItem.decodeOne(#"{"id":"t1","name":"a","project":"261105-PocketPane"}"#)!
        XCTAssertEqual(CardText.from(dated), "a · PocketPane", "a folder's name without the date in front")
        XCTAssertEqual(t.subtitle, L("notify.question"))
        XCTAssertTrue(t.body.contains("Merge it into main now?"), t.body)
        XCTAssertTrue(t.body.contains("Merge now") && t.body.contains("Wait"), t.body)
        XCTAssertTrue(t.body.hasSuffix(L("notify.howHere")), "what to do and what if not")
        XCTAssertEqual(t.actions.map(\.id), ["answer:o1", "answer:o2"])
        XCTAssertEqual(t.actions.map(\.title), ["Merge now", "Wait"])
    }

    func testSeveralPicksOrOwnWordsAreAnsweredInTheMiniWindow() {
        let multi = card(#"{"id":"c1","kind":"question","task_id":"t1","question":"Which?","multi":true,"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}],"answer_here":true}"#)
        XCTAssertTrue(Notifier.text(note, card: multi, task: task).actions.isEmpty)
        let many = card(#"{"id":"c1","kind":"question","task_id":"t1","question":"Which?","options":[\#((1...7).map { #"{"id":"o\#($0)","label":"L\#($0)"}"# }.joined(separator: ","))],"answer_here":true}"#)
        XCTAssertTrue(Notifier.text(note, card: many, task: task).actions.isEmpty, "more than \(Notifier.maxOptions)")
    }

    func testCommandIsItsStepsNeverTheCommand() {
        let c = card(#"{"id":"c1","kind":"permission","task_id":"t1","tool":"bash","command":"git fetch -q origin && rm -rf build","choices":["allow","deny","explain"],"answer_here":true,"explain":{"impact":"delete","steps":[{"k":"git.fetch"},{"k":"deleteBuilt","x":"build"}]}}"#)
        let t = Notifier.text(note, card: c, task: task)
        XCTAssertEqual(t.subtitle, L("notify.sub.run"))
        XCTAssertFalse(t.body.contains("git fetch") || t.body.contains("rm -rf"), "never the command: \(t.body)")
        XCTAssertTrue(t.body.contains(L("explain.impact.delete")), t.body)
        XCTAssertTrue(t.body.contains(L("explain.step.git.fetch")), t.body)
        XCTAssertEqual(t.actions.map(\.id), ["answer:allow", "answer:deny", "answer:explain"])
        XCTAssertEqual(t.actions.first?.destructive, true, "allowing a delete is the red one")
    }

    func testCommandNotRecognisedHasNoAllow() {
        let c = card(#"{"id":"c1","kind":"permission","task_id":"t1","tool":"bash","command":"frob --x","choices":["allow","deny","explain"],"answer_here":true,"explain":{"impact":"unknown","steps":[]}}"#)
        let t = Notifier.text(note, card: c, task: task)
        XCTAssertTrue(t.body.contains(L("notify.unknownCmd")))
        XCTAssertEqual(t.actions.map(\.id), ["answer:deny", "answer:explain"], "allowing it needs the command, on the card")
    }

    func testEditNamesTheFileButNotTheChange() {
        let c = card(#"{"id":"c1","kind":"permission","task_id":"t1","tool":"Edit","file":"/a/b/README.md","add":3,"del":1,"diff":[{"op":"add","text":"secret line"}],"choices":["allow","deny"],"answer_here":true}"#)
        let t = Notifier.text(note, card: c, task: task)
        XCTAssertEqual(t.subtitle, L("notify.sub.edit %@", "README.md"))
        XCTAssertFalse(t.body.contains("secret line"))
        XCTAssertEqual(t.actions.map(\.id), ["answer:allow", "answer:deny"])
    }

    func testPlanAndLongOnesOpenTheMainWindow() {
        let plan = card(#"{"id":"c1","kind":"plan","task_id":"t1","title":"Split the settings page","choices":["approve","reject"],"answer_here":false}"#)
        let t = Notifier.text(note, card: plan, task: task)
        XCTAssertEqual(t.subtitle, L("notify.sub.plan"))
        XCTAssertTrue(t.body.contains("Split the settings page"))
        XCTAssertTrue(t.body.hasSuffix(L("notify.howMain")))
        XCTAssertTrue(t.actions.isEmpty)
    }

    func testNoCardFallsBackToTheKind() {
        let t = Notifier.text(Notify(id: "q", kind: "quota", taskName: "", cardId: "q"), card: nil, task: nil)
        XCTAssertEqual(t.body, L("notify.quota"))
        XCTAssertTrue(t.actions.isEmpty)
    }
}
