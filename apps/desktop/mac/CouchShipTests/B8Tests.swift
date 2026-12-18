// “Today”, “Auto-approve”, “Activity”: the three pages' data decoded from the core's `main`, the recap's title, a project's rules and the recent
// commands a rule can be picked from, and who did what in the log.

import XCTest
@testable import CouchShip

private func main(_ json: String) -> JSON {
    UIState.decode(Data(#"{"main":\#(json)}"#.utf8)).main
}

final class B8Tests: XCTestCase {
    func testToday() {
        let m = main(#"""
        {"page":"today","batch":{"batch_id":"b1","day":"2026-11-16","status":"ok",
          "source":{"generated_at":"2026-11-16T07:02:14Z","windows_read":9,"windows_empty":2},
          "suggestions":[{"item_id":"s1","stable_key":"k1","rank":1,"title":"Merge the fix for the slow home page load into main",
            "why":"w","detail":"d","basis":[{"text":"a","verified":true},{"text":"b","verified":false}],"action_kind":"open_task","project_key":"p_1","requires_human":true}],
          "revisit":[{"item_id":"r1","stable_key":"k3","due_day":"2026-11-16","title":"check the funnel","note":"said to look in a week"}]},
         "recap":{"day":"2026-11-14","gap_days":["2026-11-15"],"stats":{"projects":3,"windows":9,"commits":24,"merges":2},"items":[]}}
        """#)
        let t = TodayData(m)
        XCTAssertEqual(t.suggestions.map(\.title), ["Merge the fix for the slow home page load into main"])
        XCTAssertEqual(t.suggestions.first?.why, "w")
        XCTAssertEqual(t.suggestions.first?.basis.map(\.text), ["a", "b"])
        XCTAssertEqual(t.suggestions.first?.requiresHuman, true)
        XCTAssertEqual(t.revisit.first?.note, "said to look in a week")
        XCTAssertEqual(t.windowsRead, 9)
        XCTAssertNil(t.recap, "an older core without `periods`: no block (the app and its core ship together)")
        XCTAssertNil(TodayData(main(#"{"page":"today","batch":null,"recap":null}"#)).status)
    }

    /// The recap's three stretches, four groups of numbers,
    /// each number's list; a count not known for a stretch is 「—」, not 0.
    func testRecapPeriods() {
        let m = main(#"""
        {"page":"today","recap":{"day":"2026-11-30","gap_days":[],"periods":{
          "day":{"from":"2026-11-30","to":"2026-11-30","counting_since":"2026-12-01",
                 "stats":{"done":2,"merges":3,"releases":0,"files":14,"lines_added":420,"lines_removed":80,"commands":0,"claude_min":0,"auto":7,"phone":0,"tokens":96900000,"usd":243.1},
                 "lists":{"done":[{"task_ref":"t1","name":"reconnect resend","project":"relay","at":"2026-11-30T09:00:00Z"}],
                          "files":[{"task_ref":"t1","name":"reconnect resend","project":"relay","files":9,"added":300,"removed":50}],
                          "more":{"auto":37}}},
          "week":{"from":"2026-11-25","to":"2026-12-01","counting_since":"2026-12-01",
                  "stats":{"done":5,"commands":40,"claude_min":95,"tokens":1}},
          "all":{"from":"2026-11-16","to":"2026-12-01","detail_from":"2026-11-20","stats":{"done":9}}}}}
        """#)
        let r = TodayData(m).recap!
        XCTAssertEqual(r.periods.map(\.kind), [.day, .week, .all])
        XCTAssertEqual(r.day, "2026-11-30")
        let day = r.period(.day)!
        XCTAssertEqual(day.stats.merges, 3)
        XCTAssertEqual(day.stats.usd, 243.1)
        XCTAssertEqual(day.lists["done"]?.first?.taskRef, "t1")
        XCTAssertEqual(day.lists["files"]?.first?.added, 300)
        XCTAssertEqual(day.more["auto"], 37)
        // The day before the new counts started: 「—」 for them, the old ones as they are.
        XCTAssertNil(RecapMetric.commands.value(day), "not counted that day: a dash, never 0")
        XCTAssertNil(RecapMetric.claude.value(day))
        XCTAssertNil(RecapMetric.lines.value(day))
        XCTAssertEqual(RecapMetric.merges.value(day), "3")
        XCTAssertEqual(RecapMetric.usd.value(day), "$243.10")
        XCTAssertFalse(RecapMetric.commands.some(day), "nothing to open")
        // Seven days reaching into the new version: counted part of the way, said under the group.
        let week = r.period(.week)!
        XCTAssertEqual(RecapMetric.commands.value(week), "40")
        XCTAssertEqual(RecapMetric.claude.value(week), Fmt.num(1.6, digits: 1), "over an hour: hours with one decimal")
        XCTAssertEqual(RecapMetric.claude.label(week), L(Fmt.numLocale.identifier.hasPrefix("fr") ? "recap.claudeHours.one" : "recap.claudeHours"))
        XCTAssertTrue(week.partly("commands"))
        XCTAssertTrue(week.partly("done"), "done is recounted from the new version too")
        XCTAssertFalse(week.partly("merges"), "merges, releases, usage and money are not")
        XCTAssertNil(week.stats.usd, "not priced: no money")
        XCTAssertEqual(RecapMetric.of(.used).filter { $0 != .usd || week.stats.usd != nil }, [.tokens])
        XCTAssertEqual(r.period(.all)?.detailFrom, "2026-11-20")
        // No `day` (nothing in the last 7 days before today): 7 days and since install only.
        let noDay = TodayData(main(#"{"page":"today","recap":{"periods":{"week":{"from":"2026-11-25","to":"2026-12-01","stats":{}},"all":{"from":"2026-11-16","to":"2026-12-01","stats":{}}}}}"#)).recap!
        XCTAssertNil(noDay.day)
        XCTAssertEqual(noDay.periods.map(\.kind), [.week, .all])
        XCTAssertEqual(RecapMetric.done.value(noDay.period(.week)!), "0", "a 0 stays a 0 where it was counted")
    }

    /// The card goes by the setting and “Being made” from the core;
    /// a skipped batch keeps its reason.
    func testDailyStateAndSkipped() {
        let m = main(#"{"page":"today","daily":{"on":true,"time":"07:30","records":false,"running":true,"today":"2026-11-24"},"batch":{"day":"2026-11-24","status":"skipped","notice":"failed","suggestions":[],"revisit":[]}}"#)
        let d = DailyState(m["daily"])
        XCTAssertTrue(d.on)
        XCTAssertFalse(d.records)
        XCTAssertTrue(d.running)
        XCTAssertEqual(d.today, "2026-11-24")
        let t = TodayData(m)
        XCTAssertEqual(t.status, "skipped")
        XCTAssertEqual(t.notice, "failed")
        XCTAssertEqual(t.day, "2026-11-24")
        let off = DailyState(main(#"{"page":"today"}"#)["daily"])
        XCTAssertFalse(off.on)
        XCTAssertTrue(off.records, "an older core without the field: records assumed kept")
        XCTAssertEqual(off.time, "07:30", "the phones get it at 7:30 by default")
    }

    /// A batch says which days of records it read; older ones don't.
    func testDaysRead() {
        let t = TodayData(main(#"{"page":"today","batch":{"day":"2026-11-26","status":"ok","source":{"read_from":"2026-11-23","read_to":"2026-11-25"},"suggestions":[],"revisit":[]}}"#))
        XCTAssertEqual(t.readFrom, "2026-11-23")
        XCTAssertEqual(t.readTo, "2026-11-25")
        let old = TodayData(main(#"{"page":"today","batch":{"day":"2026-11-26","status":"ok","source":{},"suggestions":[],"revisit":[]}}"#))
        XCTAssertNil(old.readFrom)
        let today = ISO.date("2026-11-16T12:00:00.000Z")!
        XCTAssertEqual(TodayData.recapTitleKey("2026-11-16", today: today), .today)
    }

    func testRecapTitle() {
        let today = ISO.date("2026-11-16T12:00:00.000Z")!
        XCTAssertEqual(TodayData.recapTitleKey("2026-11-15", today: today), .yesterday)
        if case .weekday = TodayData.recapTitleKey("2026-11-13", today: today) {} else { XCTFail() }
        if case .date = TodayData.recapTitleKey("2026-11-01", today: today) {} else { XCTFail() }
    }

    func testAutoRulesAndRecent() {
        let m = main(#"""
        {"page":"auto","auto":{"enabled":true,"today":{"allowed":11,"denied":1},
          "items":[{"id":"a_2","at":"2026-11-16T10:00:00.000Z","verdict":"allow","task_name":"relay","project":"couchship","rule_id":"r_1","rule_label":"npm test","command":"npm test -- x","locked":false},
                   {"id":"a_1","at":"2026-11-16T09:00:00.000Z","verdict":"deny","task_name":"home page","project":"shop-web","rule_id":"base.force_push","rule_label":"Never force push","command":"git push --force","locked":true}],
          "rules":[{"id":"r_1","project_id":"p_a","kind":"allow","pattern":"npm test"}]},
         "projects":[{"id":"p_a","name":"couchship"},{"id":"p_b","name":"shop-web"}],
         "baseline":[{"id":"base.force_push","kind":"deny"},{"id":"base.release","kind":"ask"}],
         "recent":[{"project_id":"p_a","command":"npm test -- y","pattern":"npm test"},{"project_id":"p_a","command":"npx tsc --noEmit","pattern":"npx tsc"},{"project_id":"p_b","command":"pnpm build","pattern":"pnpm build"}]}
        """#)
        let a = AutoData(m)
        XCTAssertTrue(a.enabled)
        XCTAssertEqual(a.allowedToday, 11)
        XCTAssertEqual(a.rules(for: "p_a").map(\.pattern), ["npm test"])
        XCTAssertEqual(a.recent(for: "p_a").map(\.pattern), ["npx tsc"], "a class already a rule is not offered again")
        XCTAssertEqual(a.alwaysAsk.map(\.id), ["base.release"])
        XCTAssertEqual(a.items.last?.locked, true)
        XCTAssertEqual(a.items.first?.ruleId, "r_1")
    }

    func testLogDevices() {
        let m = main(#"{"page":"log","items":[{"at":"2026-11-16T15:12:00.000Z","kind":"say","device":"d_p1","task_id":"t1","task_name":"中转","text":"跑完顺手改 README"},{"at":"2026-11-16T15:00:00.000Z","kind":"answer","device":"pc","text":"allow"}]}"#)  // zh-ok: Chinese UI text
        let l = LogData(m)
        XCTAssertEqual(l.items.map(\.kind), ["say", "answer"])
        XCTAssertEqual(l.deviceName(l.items[0], devices: [Device(id: "d_p1", kind: "phone", label: "小王的 iPhone", status: "active", access: nil, platform: nil, lastSeen: nil, joined: nil, checked: false)]), "小王的 iPhone")  // zh-ok: Chinese UI text
        XCTAssertEqual(l.deviceName(l.items[1], devices: []), L("log.thisPc"))
    }
}
