// Model-level checks: the switch read when the core does not say, the usage tasks' order on a tie, devices'
// online words, shortcuts other apps may use, today's “can't help” and “not verified”.

import XCTest
@testable import CouchShip

private func page(_ s: String) -> JSON { (try? UIState.decoder.decode(JSON.self, from: Data(s.utf8))) ?? .null }

final class LaunchReviewModelTests: XCTestCase {
    // the core sends no `requireApproval` (or something odd) → the Mac shows it on.
    func testL_MAC_466_SwitchMissingCountsAsOn() {
        XCTAssertTrue(PairingState(JSON.parse(#"{"screen":"mini"}"#)).requireApproval)
        XCTAssertTrue(PairingState(JSON.parse(#"{"requireApproval":"no"}"#)).requireApproval)
        XCTAssertTrue(PairingState(JSON.parse(#"{"requireApproval":null}"#)).requireApproval)
        XCTAssertFalse(PairingState(JSON.parse(#"{"requireApproval":false}"#)).requireApproval)
    }

    // everything together by money, the same money by tokens.
    func testL_MAC_490_AllTasksByMoneyThenTokens() throws {
        let json = #"""
        {"page":"usage","range":"week","usage":{"schema":2,"range":"week","has_data":true,"since_install":"2026-11-01",
         "total":{"tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":3,"requests":3},"days":[],
         "by_task":[{"task_id":"a","name":"A","project":"p","tok":{"in":10,"out":0,"cr":0,"cw":0},"usd":1.0,"models":[],"subagents":0},
                    {"task_id":"b","name":"B","project":"p","tok":{"in":90,"out":0,"cr":0,"cw":0},"usd":1.0,"models":[],"subagents":0},
                    {"task_id":"c","name":"C","project":"p","tok":{"in":5,"out":0,"cr":0,"cw":0},"usd":2.0,"models":[],"subagents":0},
                    {"task_id":"d","name":"D","project":"p","tok":{"in":500,"out":0,"cr":0,"cw":0},"usd":null,"models":[],"subagents":0}]}}
        """#
        let u = try XCTUnwrap(UsagePageData(page(json))).report
        XCTAssertEqual(u.topTasks.map(\.taskId), ["c", "b", "a", "d"], "money first, then tokens; no price last")
    }

    // devices list — “Online just now” / “N hours ago” / “N days ago” / “Never online”; “Needs your OK” / “Not allowed”.
    func testL_MAC_518_DeviceOnlineAndAllowedWords() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(PairText.lastSeen(nil, now: now), L("dev.neverOnline"))
        XCTAssertEqual(PairText.lastSeen(now.addingTimeInterval(-59 * 60), now: now), L("dev.onlineNow"))
        XCTAssertEqual(PairText.lastSeen(now.addingTimeInterval(-60 * 60), now: now), L("dev.onlineHAgo %lld", 1))
        XCTAssertEqual(PairText.lastSeen(now.addingTimeInterval(-25 * 3600), now: now), L("dev.onlineDAgo %lld", 1))
        XCTAssertEqual(PairText.access("active"), L("dev.canUse"))
        XCTAssertEqual(PairText.access("waiting"), L("dev.waitingYou"))
        XCTAssertEqual(PairText.access("denied"), L("dev.notAllowed"))
        XCTAssertEqual(PairText.access(nil), L("dev.notAllowed"), "unknown counts as not allowed")
    }

    // a combination another app may use is not flagged (only the system's).
    func testL_MAC_505_OtherAppsCombosAreNotFlagged() throws {
        for t in ["ctrl+opt+cmd+k", "cmd+shift+space", "opt+space", "ctrl+opt+p"] {
            XCTAssertFalse(try XCTUnwrap(Hotkey(text: t)).systemTaken, t)
        }
        XCTAssertTrue(try XCTUnwrap(Hotkey(text: "cmd+shift+4")).systemTaken)
    }

    // a suggestion Claude cannot help with keeps its kind (no “Start” on it). No `why` written
    // means no line under the title (the yellow “not verified” tag is gone).
    func testL_MAC_492_CannotHelpAndNotChecked() {
        let m = page(#"""
        {"main":{"page":"today","batch":{"batch_id":"b1","day":"2026-11-16","status":"ok","source":{"windows_read":1,"windows_empty":0},
          "suggestions":[{"item_id":"s1","stable_key":"k1","title":"look at the report","action_kind":"cannot_help","basis":[{"text":"x","verified":false},{"text":"y","verified":true}]},
                         {"item_id":"s2","stable_key":"k2","title":"fix it","basis":[]}],"revisit":[]},"recap":null}}
        """#)["main"]
        let t = TodayData(m)
        XCTAssertEqual(t.suggestions.map(\.actionKind), ["cannot_help", "start"], "no kind written counts as 开始做")  // zh-ok: Chinese UI text
        XCTAssertNil(t.suggestions.first?.why)
        XCTAssertEqual(t.suggestions.first?.requiresHuman, false)
    }
}
