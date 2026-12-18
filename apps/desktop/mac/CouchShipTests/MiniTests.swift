// the state decoded into the mini window's parts, and what the mini window
// shows from it — at most 3 cards with only one open, the next opening after an answer, the tasks at
// work with the quiet ones on top, the limits' colours and the badge.

import AppKit
import XCTest
@testable import CouchShip

private func state(_ json: String) -> UIState {
    UIState.decode(Data(json.utf8))
}

private let now = ISO.date("2026-11-16T10:20:00.000Z")!

private func card(_ id: String, _ kind: String = "permission", since: String = "2026-11-16T10:00:00.000Z",
                  here: Bool = true, extra: String = "") -> String {
    #"{"id":"\#(id)","kind":"\#(kind)","task_id":"t1","since":"\#(since)","choices":["allow","deny"],"tool":"bash","command":"npm test","answer_here":\#(here)\#(extra)}"#
}

final class UIStateTests: XCTestCase {
    func testDecodesTheCoreSampleAndIgnoresWhatItDoesNotKnow() throws {
        let url = Bundle(for: UIStateTests.self).resourceURL!.appendingPathComponent("state.json")
        let s = UIState.decode(try Data(contentsOf: url))
        XCTAssertEqual(s.badge, 1)
        XCTAssertEqual(s.mini.cards.first?.command, "npm test")
        XCTAssertEqual(s.mini.cards.first?.answerHere, true)
        XCTAssertEqual(s.mini.tasks.first?.project, "couchship")
        XCTAssertEqual(s.mini.computer.relay?.up, true) // the core sample has the relay up
        XCTAssertEqual(s.notify.first?.kind, "cmd")
        // A bad card does not take the others with it; unknown fields are fine.
        let t = state(#"{"badge":2,"new_thing":1,"mini":{"cards":[{"id":5},\#(card("c2"))],"tasks":[]}}"#)
        XCTAssertEqual(t.mini.cards.map(\.id), ["c2"])
        XCTAssertEqual(state("not json").badge, 0)
    }
}

final class MiniModelTests: XCTestCase {
    func testAtMostThreeLatestFirstOnlyTheTopOneOpen() {
        let s = state(#"{"badge":4,"mini":{"cards":[\#(card("new", since: "2026-11-16T10:10:00.000Z")),\#(card("old", since: "2026-11-16T09:00:00.000Z")),\#(card("mid", since: "2026-11-16T09:30:00.000Z")),\#(card("x", since: "2026-11-16T10:15:00.000Z"))]}}"#)
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.items.map(\.id), ["x", "new", "mid"])
        XCTAssertEqual(m.open, "x")
        XCTAssertEqual(m.moreCards, 1)
        // A row picked opens in place; the one open before closes.
        XCTAssertEqual(MiniModel(s, now: now, picked: "mid").open, "mid")
        // The one open before stays, however many came in above it.
        let old = MiniModel(s, now: now, picked: "old")
        XCTAssertEqual(old.open, "old")
        XCTAssertEqual(old.items.map(\.id), ["x", "new", "mid", "old"])
        XCTAssertEqual(old.moreCards, 0)
        // Nor does one shown before leave because others came in above it.
        XCTAssertEqual(MiniModel(s, now: now, seen: ["new", "mid", "old"]).items.map(\.id), ["x", "new", "mid", "old"])
        // Picking one that is not there falls back to the top.
        XCTAssertEqual(MiniModel(s, now: now, picked: "gone").open, "x")
    }

    /// One that needs its own page opens in the list too, saying what it asks with “Answer”;
    /// the latest is the open one whichever kind it is, and still only one.
    func testCardsWithAPageOfTheirOwnOpenInTheListToo() {
        let s = state(#"{"badge":2,"mini":{"cards":[\#(card("plan", "plan", since: "2026-11-16T09:00:00.000Z", here: false)),\#(card("cmd", since: "2026-11-16T09:30:00.000Z"))]}}"#)
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.items.map(\.id), ["cmd", "plan"])
        XCTAssertEqual(m.open, "cmd", "the latest")
        XCTAssertEqual(m.items.map(\.opens), [true, true])
        let later = state(#"{"badge":2,"mini":{"cards":[\#(card("plan", "plan", since: "2026-11-16T10:00:00.000Z", here: false)),\#(card("cmd", since: "2026-11-16T09:30:00.000Z"))]}}"#)
        XCTAssertEqual(MiniModel(later, now: now).open, "plan", "the plan came last: it is the one open, the command a row")
    }

    func testABeingSentCardStaysOpenAndTheNextOpensWhenItGoes() {
        let sending = card("c1", since: "2026-11-16T10:05:00.000Z", extra: #","sending":"sending","answer":"allow""#)
        let s = state(#"{"badge":1,"mini":{"cards":[\#(sending),\#(card("c2"))]}}"#)
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.open, "c1")
        XCTAssertEqual(m.items.first?.look(open: true), "c1|open|sending")
        let after = state(#"{"badge":1,"mini":{"cards":[\#(card("c2"))]}}"#)
        XCTAssertEqual(MiniModel(after, now: now, picked: "c1").open, "c2")
    }

    func testGoneCardsAreGreyLinesNotOpen() {
        let gone = card("c1", since: "2026-11-16T10:05:00.000Z", extra: #","sending":"phone""#)
        let m = MiniModel(state(#"{"badge":1,"mini":{"cards":[\#(gone),\#(card("c2"))]}}"#), now: now)
        XCTAssertEqual(m.open, "c2")
        XCTAssertEqual(m.items.first?.look(open: false), "c1|phone")
    }

    func testAtWorkTheQuietOnesOnTop() {
        let stuck = #"{"id":"t1","name":"导入表格","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"2026-11-16T09:46:00.000Z","last_command":"pnpm build","stuck_min":34,"turn_since":"2026-11-16T09:40:00.000Z"}"#  // zh-ok: Chinese UI text
        let run = #"{"id":"t2","name":"b","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"2026-11-16T10:19:00.000Z","turn_since":"2026-11-16T10:10:00.000Z"}"#
        let idle = #"{"id":"t3","name":"c","project":"p","stage":"doing","busy":false,"window":"open","tier":"ask","last_activity":"2026-11-16T08:00:00.000Z"}"#
        let s = state(#"{"badge":0,"mini":{"tasks":[\#(stuck),\#(run),\#(idle)],"daily":{"pending":3}}}"#)
        let m = MiniModel(s, now: now)
        XCTAssertEqual(m.running.map(\.id), ["t1", "t2"])
        XCTAssertEqual(m.runningMore, 0)
        XCTAssertEqual(m.suggestions, 3)
        XCTAssertNil(MiniModel(state(#"{"badge":0}"#), now: now).suggestions)
    }

    // Today's suggestions come with the mini window's own data; the
    // main window parked on its usage page does not take them away.
    func testSuggestionsComeWithTheMiniDataWhateverPageTheMainWindowIsOn() {
        let batch = #"{"batch_id":"b1","day":"2026-11-16","status":"ok","suggestions":[{"item_id":"s1","stable_key":"k1","title":"补一次丢包测试","why":"昨天问过","action_kind":"can_run"}],"revisit":[{"item_id":"r1","stable_key":"k2","title":"看第一周数据","note":"上线时说一周后看"}]}"#  // zh-ok: Chinese UI text
        let s = state(#"{"badge":0,"main":{"page":"usage"},"mini":{"daily":{"pending":2,"batch":\#(batch)}}}"#)
        XCTAssertEqual(s.mini.daily?.pending, 2)
        let items = MiniSuggestion.all(TodayData(.obj(["batch": s.mini.daily!.batch])))
        XCTAssertEqual(items.map(\.title), ["补一次丢包测试", "看第一周数据"])  // zh-ok: Chinese UI text
        XCTAssertEqual(items.first?.batchId, "b1")
        // Not here yet: the spinner's case.
        XCTAssertTrue(state(#"{"badge":0,"mini":{"daily":{"pending":2}}}"#).mini.daily!.batch.isNull)
    }

    func testRings() {
        XCTAssertEqual(Ring.level(pct: 38), .ok)
        // As Claude: yellow from 75% used, red from 90%.
        XCTAssertEqual(Ring.level(pct: 26), .ok)
        XCTAssertEqual(Ring.level(pct: 25), .low)
        XCTAssertEqual(Ring.level(pct: 11), .low)
        XCTAssertEqual(Ring.level(pct: 10), .high)
        XCTAssertEqual(Ring.level(pct: 1), .high)
        XCTAssertEqual(Ring.level(pct: 0), .out)
        // The pages show percent used, as Claude Code does: 96% left reads "4% used".
        XCTAssertEqual(Ring.used(96), 4)
        XCTAssertEqual(Ring.used(41), 59)
        XCTAssertEqual(Ring.used(0), 100)
        XCTAssertEqual(Ring.used(120), 0)
    }

    func testCommandLinesAndWaitText() {
        let c = Card.decodeOne(#"{"id":"c","kind":"permission","task_id":"t","since":"2026-11-16T10:08:00.000Z","command":"a\nb\nc\nd\ne\nf\ng","tool":"bash","answer_here":false}"#)!
        XCTAssertEqual(c.commandLines, 7)
        XCTAssertEqual(Wait.minutes(from: c.since, now: now), 12)
    }

    func testBannerPicksTheWorstAndTheCoreBeingAwayComesFirst() {
        let s = state(#"{"banners":[{"kind":"relay_down","since":1763288400000},{"kind":"reopen","count":2}]}"#)
        XCTAssertEqual(Banner.top(s.banners, coreDown: false)?.kind, "relay_down")
        XCTAssertEqual(Banner.top(s.banners, coreDown: true)?.kind, "core_down")
        XCTAssertNil(Banner.top([], coreDown: false))
    }
}

/// The menu bar icon and quitting (the icon kept opening the phone step; quitting
/// from the Dock left only the background running).
final class ShellTests: XCTestCase {
    func testIconOpensTheMiniWindowAfterUsingItWithoutAPhone() {
        // Setup that has to happen in the main window first.
        XCTAssertTrue(Shell.clickOpensMain(screen: "APD0", phoneLater: true))
        XCTAssertTrue(Shell.clickOpensMain(screen: "APD1", phoneLater: true))
        XCTAssertTrue(Shell.clickOpensMain(screen: "checking", phoneLater: false))
        XCTAssertTrue(Shell.clickOpensMain(screen: "APD2", phoneLater: false))
        // “Use on this Mac first”, then “Connect phone” halfway: the mini window still opens.
        XCTAssertFalse(Shell.clickOpensMain(screen: "APD2", phoneLater: true))
        XCTAssertFalse(Shell.clickOpensMain(screen: "APD3", phoneLater: true))
        XCTAssertFalse(Shell.clickOpensMain(screen: "mini", phoneLater: false))
    }

    func testClosingHalfwayThroughConnectingMeansLater() {
        XCTAssertTrue(Shell.closeMeansLater(screen: "APD2", phoneLater: true))
        XCTAssertTrue(Shell.closeMeansLater(screen: "APD3", phoneLater: true))
        XCTAssertFalse(Shell.closeMeansLater(screen: "APD2", phoneLater: false))
        XCTAssertFalse(Shell.closeMeansLater(screen: "mini", phoneLater: true))
    }

    func testOnlyTheDocksQuitIsTurnedIntoClosing() {
        let core = AEEventClass(kCoreEventClass), quit = AEEventID(kAEQuitApplication)
        XCTAssertTrue(Shell.isDockQuit(eventClass: core, eventID: quit, hasReason: false, sender: "com.apple.dock"), "the Dock's 「退出」 closes the window")  // zh-ok: Chinese UI text
        XCTAssertFalse(Shell.isDockQuit(eventClass: core, eventID: quit, hasReason: true, sender: "com.apple.dock"), "logging out or shutting down still quits")
        XCTAssertFalse(Shell.isDockQuit(eventClass: core, eventID: quit, hasReason: false, sender: "com.apple.ScriptEditor.id.osascript"), "a script's quit goes through")
        XCTAssertFalse(Shell.isDockQuit(eventClass: core, eventID: quit, hasReason: false, sender: nil), "unknown sender goes through")
        XCTAssertFalse(Shell.isDockQuit(eventClass: core, eventID: AEEventID(kAEOpenApplication), hasReason: false, sender: "com.apple.dock"))
        XCTAssertFalse(Shell.isDockQuit(nil), "no Apple event (the menu's 「退出 CouchShip」) goes through")  // zh-ok: Chinese UI text
    }
}
