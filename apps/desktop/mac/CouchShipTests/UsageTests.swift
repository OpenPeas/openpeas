// The usage (schema 2): the usage page's data — decoding leniently,
// the headline money (Claude Code's own total when known), "other", today's 24 hours adding up to
// today, the top tasks order, the bars' scale, shares, money and token writing.

import XCTest
@testable import CouchShip

private let week = #"""
{"page":"usage","range":"week","task_id":null,
 "periods":{"day":{"tok":11500000,"usd":8.88,"requests":236},"week":{"tok":60900000,"usd":46.38,"requests":1840},"month":{"tok":214600000,"usd":163.4,"requests":6410}},
 "usage":{"type":"usage","schema":2,"range":"week","task_id":null,"since_install":"2026-11-01","has_data":true,"prices_version":"2026-11-12",
  "quota":{"h5":{"pct_left":62,"reset_at":"2026-11-16T20:56:00Z"},"d7":null},
  "total":{"tok":{"in":380000,"out":1000000,"cr":56000000,"cw":3500000},"usd":46.07,"usd_by_kind":{"in":1.09,"out":15.44,"cr":9.04,"cw":20.5},"usd_no_cache":207.18,"requests":1840,"subagents":0},
  "official_usd":46.38,
  "days":[{"day":"2026-11-15","tok":{"in":1,"out":1,"cr":1,"cw":1},"usd":7.6,"official_usd":null,"requests":200},
          {"day":"2026-11-16","tok":{"in":1,"out":2,"cr":3,"cw":4},"usd":8.8,"official_usd":8.88,"requests":236}],
  "by_model":[{"model":"claude-opus-5-5","label":"Opus 5.5","priced":true,"tok":{"in":1,"out":1,"cr":1,"cw":1},"usd":37.64,"main":true,"subagents":0},
              {"model":"x-new","label":"x-new","priced":false,"tok":{"in":5,"out":0,"cr":0,"cw":0},"usd":null,"main":true,"subagents":0}],
  "by_project":[{"project":"couchship","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":26.1}],
  "by_task":[{"task_id":"t2","name":"Site home page copy","project":"site","branch":"b","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":9.35,"models":["Opus 5.5"],"subagents":0},
             {"task_id":"t1","name":"Relay reconnect resend","project":"couchship","branch":"relay-retry","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":14.39,"models":["Opus 5.5","Haiku 5.5"],"subagents":3}],
  "prices":[{"model":"claude-opus-5-5","label":"Opus 5.5","in":4,"out":20,"cr":0.2,"cw":8}],
  "cost_currency":"USD"}}
"""#

private func main(_ s: String) -> JSON { (try? UIState.decoder.decode(JSON.self, from: Data(s.utf8))) ?? .null }

final class UsageTests: XCTestCase {
    func testDecodesTheReportAndPeriods() throws {
        let p = try XCTUnwrap(UsagePageData(main(week)))
        let u = p.report
        XCTAssertEqual(u.range, "week")
        XCTAssertTrue(u.hasData)
        XCTAssertEqual(u.total.tokens, 60_880_000)
        XCTAssertEqual(u.headlineUsd, 46.38, "Claude Code's own total when known")
        XCTAssertEqual(u.other ?? 0, 0.31, accuracy: 1e-9)
        XCTAssertEqual(u.days.last?.shownUsd, 8.88)
        XCTAssertEqual(u.days.first?.shownUsd, 7.6, "ours when Claude Code's is missing")
        XCTAssertEqual(u.quota.h5?.pct, 62)
        XCTAssertNil(u.quota.d7)
        XCTAssertEqual(p.periods["month"]?.usd, 163.4)
        XCTAssertEqual(p.periods["day"]?.requests, 236)
        XCTAssertEqual(u.sinceInstall.map { Calendar.current.component(.day, from: $0) }, 1)
    }

    func testTopTasksOrderAndShares() throws {
        let u = try XCTUnwrap(UsagePageData(main(week))).report
        XCTAssertEqual(u.topTasks.map(\.taskId), ["t1", "t2"], "highest money first")
        XCTAssertEqual(u.byModel?.first?.share(of: u.total.usd ?? 0), Fmt.percent(82))
        XCTAssertNil(u.byModel?.last?.share(of: u.total.usd ?? 0), "unpriced: no share")
        XCTAssertEqual(UsageModel.share(0.2, of: 46.07), "<1%")
    }

    func testTodayHoursAddUpAndBars() throws {
        var hours: [String] = []
        for h in 0..<24 { hours.append(#"{"hour":\#(h),"tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":\#(h == 15 ? 2.5 : 0.25),"official_usd":null,"requests":1}"#) }
        let day = #"{"page":"usage","range":"day","usage":{"schema":2,"range":"day","has_data":true,"since_install":"2026-11-01","total":{"tok":{"in":24,"out":0,"cr":0,"cw":0},"usd":8.25,"requests":24},"days":[{"day":"2026-11-16","tok":{"in":24,"out":0,"cr":0,"cw":0},"usd":8.25,"requests":24}],"hours":[\#(hours.joined(separator: ","))],"hour_now":16}}"#
        let u = try XCTUnwrap(UsagePageData(main(day))).report
        XCTAssertEqual(u.hours.count, 24)
        XCTAssertEqual(u.hours.reduce(0) { $0 + $1.shownUsd }, u.days[0].shownUsd, accuracy: 1e-9)
        XCTAssertEqual(u.hourNow, 16)
        XCTAssertEqual(UsageModel.barScale([1, 4, 2]), 4)
        XCTAssertEqual(UsageModel.barScale([0, 0]), 1, "never divide by zero")
    }

    func testWriting() {
        XCTAssertEqual(UsageModel.money(8.884), "$8.88")
        XCTAssertEqual(UsageModel.money(nil), "—")
        XCTAssertEqual(UsageModel.money(2943.07), "$2,943.07")
        // For a glance: from a hundred on without the cents (the phone's `glanceUsd`).
        XCTAssertEqual([8.88, 99.99, 99.999, 674.52, 12345].map { UsageModel.glance($0) }, ["$8.88", "$99.99", "$100", "$675", "$12,345"])
        // Usage in Chinese is written in ten-thousands and hundred-millions (the same writing as everywhere else), K and M in English.
        XCTAssertEqual(UsageModel.tokens(12_100_000), Fmt.tokens(12_100_000))
        XCTAssertEqual(UsageModel.tokens(380_000), Fmt.tokens(380_000))
        // From 10^9 on (the phone's `tokens`; 2026-12-04: a week of over seven billion read 「7390.0M」).
        switch Fmt.numLocale.language.languageCode?.identifier {
        case "en": XCTAssertEqual([12_000_000, 140_000_000, 999_600, 7_390_000_000, 52_300].map(Fmt.tokens), ["12M", "140M", "1M", "7.4B", "52K"])
        case "fr": XCTAssertEqual(Fmt.tokens(7_390_000_000), "7,4\u{00a0}Md")
        case "zh": XCTAssertEqual([52_000, 51_200_000, 7_390_000_000].map(Fmt.tokens), ["5.2 万", "5120 万", "73.9 亿"])  // zh-ok: Chinese UI text
        case "es": XCTAssertEqual([2_240_000_000, 73_900_000_000].map(Fmt.tokens), ["2240M", "73.900M"])
        default: break
        }
        XCTAssertEqual(UsageModel.tokens(812), "812")
        XCTAssertEqual(UsageModel.count(1840), Fmt.num(1840))
    }

    func testOtherPagesAndOldFormatDoNotDecode() {
        XCTAssertNil(UsagePageData(main(#"{"page":"task"}"#)))
        let old = UsagePageData(main(#"{"page":"usage","usage":{"schema":1,"tokens":5}}"#))
        XCTAssertEqual(old?.report.hasData, false)
        XCTAssertEqual(old?.loaded, false)
    }

    /// 2026-11-25: `openMain` alone sends the page's name without numbers; that is "not here yet"
    /// (the page asks again and shows nothing meanwhile), not “No usage yet”.
    func testPageNameAloneIsNotLoaded() throws {
        let bare = try XCTUnwrap(UsagePageData(main(#"{"page":"usage","task_id":null}"#)))
        XCTAssertFalse(bare.loaded)
        XCTAssertTrue(try XCTUnwrap(UsagePageData(main(week))).loaded)
    }

    /// Each row says as many days as were recorded, and a row
    /// that would repeat the one above is left out; a picked row that is left out falls back.
    func testRangesFollowTheDaysRecorded() {
        let cal = Calendar.current
        let now = cal.date(from: DateComponents(year: 2026, month: 11, day: 25, hour: 10))!
        let ago = { (n: Int) in cal.date(byAdding: .day, value: -n, to: now)! }
        XCTAssertEqual(UsageText.recorded(ago(0), now: now), 1, "installed today")
        XCTAssertEqual(UsageText.recorded(ago(4), now: now), 5, "both ends count")
        XCTAssertEqual(UsageText.recorded(nil, now: now), .max, "unknown install counts as full")
        XCTAssertFalse(UsageText.shows("week", recorded: 1))
        XCTAssertTrue(UsageText.shows("week", recorded: 2))
        // “Last 2 weeks” and “Last 30 days” once full, “Since install” when longer than both.
        XCTAssertFalse(UsageText.shows("month", recorded: 7))
        XCTAssertFalse(UsageText.shows("month", recorded: 29))
        XCTAssertTrue(UsageText.shows("month", recorded: 30))
        XCTAssertFalse(UsageText.shows("fortnight", recorded: 13))
        XCTAssertTrue(UsageText.shows("fortnight", recorded: 14))
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: 5) }, ["day", "week"])
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: 13) }, ["day", "week", "all"])
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: 14) }, ["day", "week", "fortnight"])
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: 20) }, ["day", "week", "fortnight", "all"])
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: 45) }, ["day", "week", "fortnight", "month", "all"])
        XCTAssertEqual(UsageText.ranges.filter { UsageText.shows($0, recorded: .max) }, ["day", "week", "fortnight", "month"], "unknown install: no 装上以来")  // zh-ok: Chinese UI text
        XCTAssertEqual(UsageText.rangeName("all"), L("usage.sinceInstallShort"))
        XCTAssertEqual(UsageText.rangeName("fortnight"), L("usage.fortnight"))
        XCTAssertEqual(UsageText.visible("month", recorded: 5), "week")
        XCTAssertEqual(UsageText.visible("month", recorded: 1), "day")
        XCTAssertEqual(UsageText.visible("week", recorded: 30), "week")
        XCTAssertEqual(UsageText.rangeName("week", recorded: 5), L("usage.lastN %lld", 5))
        XCTAssertEqual(UsageText.rangeName("week", recorded: 18), L("usage.week"))
        XCTAssertEqual(UsageText.rangeName("month", recorded: 18), L("usage.lastN %lld", 18))
        XCTAssertEqual(UsageText.rangeName("month", recorded: 30), L("usage.month"))
        XCTAssertEqual(UsageText.tasksTitle("month", recorded: 18), L("usage.tasksN %lld", 18))
    }

    /// Past its reset time with nothing newer: from 0, with no time (2026-12-04; the phone's `quotaNow`).
    func testALimitPastItsResetCountsFromNothing() {
        let reset = Date(timeIntervalSince1970: 1_800_000_000)
        let used = Quota(pct: 0, resetAt: reset)
        XCTAssertEqual(used.at(reset.addingTimeInterval(-60)), used, "not yet")
        XCTAssertEqual(used.at(reset), Quota(pct: 100, resetAt: nil))
        XCTAssertEqual(Quotas(h5: used, d7: nil).at(reset.addingTimeInterval(60)), Quotas(h5: Quota(pct: 100, resetAt: nil), d7: nil))
    }

    // ---- the other kinds of limits Claude Code reports

    /// The same table as the core's `u19` (crates/core/tests/usage.rs) and the phone's modelName.test.ts.
    func testAModelsNameIsWrittenFromItsId() {
        for (id, name) in [
            ("claude-fable-5-3", "Fable 5.3"), ("claude-fable-6", "Fable 6"), ("claude-mythos-10-1", "Mythos 10.1"),
            ("claude-fable-5-3[1m]", "Fable 5.3"), ("claude-fable-5-3-20270115", "Fable 5.3"), ("claude-fable-5-3-20270115[1m]", "Fable 5.3"),
            ("anthropic.claude-fable-5-3", "Fable 5.3"), ("us.anthropic.claude-fable-5-3-20270115-v1:0", "Fable 5.3"),
            ("claude-3-5-sonnet-20241022", "Sonnet 3.5"), ("claude-nova", "Nova"), ("claude-big-bird-2", "Big Bird 2"),
            ("gpt-9", "gpt-9"), ("my-gateway/model.x", "my-gateway/model.x"), ("claude-", "claude-"), ("claude-5-5", "claude-5-5"),
            ("claude-fable_5", "claude-fable_5"), ("", ""),
        ] {
            XCTAssertEqual(ModelName.of(id), name, id)
        }
        XCTAssertEqual(ModelName.label("Fable 5.2", model: "claude-fable-5-2"), "Fable 5.2", "the core's name first")
        XCTAssertEqual(ModelName.label(nil, model: "claude-fable-5-3"), "Fable 5.3")
        XCTAssertEqual(ModelName.label("", model: "claude-fable-5-3"), "Fable 5.3")
        XCTAssertNil(ModelName.label(nil, model: nil))
    }

    /// `quota.more`: the other kinds Claude Code reports, read leniently, shown until their reset time passes.
    func testOtherKindsOfLimitAreReadAndNamed() throws {
        let json = #"{"h5":{"pct":46,"reset_at":"2026-12-07T11:30:00.000Z"},"d7":null,"more":[{"kind":"seven_day_fable","pct":5,"reset_at":"2026-12-12T02:00:00.000Z"},{"kind":"spend_limit","pct":188},{"kind":"spend_limit","pct":1},{"pct":3},{"kind":"monthly_credits","pct":40}]}"#
        let q = try UIState.decoder.decode(Quotas.self, from: Data(json.utf8))
        XCTAssertEqual(q.h5?.pct, 46)
        let more = try XCTUnwrap(q.more)
        XCTAssertEqual(more.map(\.kind), ["seven_day_fable", "spend_limit", "monthly_credits"], "one without a name is left out alone; a name twice counts once")
        XCTAssertEqual(more.map(\.pct), [5, 100, 40], "held to 0…100")
        XCTAssertNotNil(more[0].resetAt)
        XCTAssertNil(more[1].resetAt)
        XCTAssertEqual(more[0].name, L("quota.d7Of %@", "Fable"))
        XCTAssertEqual(more[1].name, L("quota.spend"))
        XCTAssertEqual(more[2].name, L("quota.other %@", "monthly credits"))
        XCTAssertEqual(QuotaMore(kind: "five_hour_big_models", pct: 1, resetAt: nil).name, L("quota.h5Of %@", "Big Models"))
        XCTAssertEqual(QuotaMore(kind: "seven_day_", pct: 1, resetAt: nil).name, L("quota.other %@", "seven day"))
        // Past its reset time: left out; no reset time: stays.
        let reset = try XCTUnwrap(more[0].resetAt)
        XCTAssertEqual(QuotaMore.rows(more, now: reset.addingTimeInterval(-60)).map(\.kind), ["seven_day_fable", "spend_limit", "monthly_credits"])
        XCTAssertEqual(QuotaMore.rows(more, now: reset).map(\.kind), ["spend_limit", "monthly_credits"])
        XCTAssertEqual(QuotaMore.rows(nil, now: reset), [])
        XCTAssertEqual(QuotaMore.rows((0..<20).map { QuotaMore(kind: "k\($0)", pct: 1, resetAt: nil) }, now: reset).count, 8)
        // An older core sends none; the two limits read as before and `at` keeps the rest.
        let old = try UIState.decoder.decode(Quotas.self, from: Data(#"{"h5":{"pct":46,"reset_at":"2026-12-07T11:30:00.000Z"},"d7":null}"#.utf8))
        XCTAssertNil(old.more)
        XCTAssertEqual(q.at(reset).more, q.more)
    }

    /// `unpriced_tok`: usage of a model the price list has not got is said, never shown as $0.
    func testUsageThePriceListCannotPriceIsSaid() throws {
        let j = #"""
        {"page":"usage","range":"week","task_id":null,"periods":{},
         "usage":{"type":"usage","schema":2,"range":"week","task_id":null,"since_install":"2026-11-01","has_data":true,
          "total":{"tok":{"in":1000131,"out":0,"cr":0,"cw":0},"usd":4.0,"unpriced_tok":131,"requests":4,"subagents":0},
          "official_usd":null,
          "days":[{"day":"2026-11-15","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":1.0,"official_usd":1.5,"requests":1,"unpriced_tok":31},
                  {"day":"2026-11-16","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":3.0,"official_usd":null,"requests":3,"unpriced_tok":100}],
          "by_model":[{"model":"claude-opus-5-5","label":"Opus 5.5","priced":true,"tok":{"in":1000000,"out":0,"cr":0,"cw":0},"usd":4.0,"main":true,"subagents":0},
                      {"model":"claude-fable-9-9","priced":false,"tok":{"in":131,"out":0,"cr":0,"cw":0},"usd":null,"unpriced_tok":131,"main":true,"subagents":0}],
          "by_project":[{"project":"p","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":4.0,"unpriced_tok":131}],
          "by_task":[{"task_id":"t1","name":"a","project":"p","tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":4.0,"unpriced_tok":127,"models":["Opus 5.5","Fable 9.9"],"subagents":0},
                     {"task_id":"t2","name":"b","project":"p","tok":{"in":4,"out":0,"cr":0,"cw":0},"usd":null,"unpriced_tok":4,"models":["Fable 9.9"],"subagents":0}],
          "prices":[],"cost_currency":"USD"}}
        """#
        let u = try XCTUnwrap(UsagePageData(main(j))).report
        XCTAssertEqual(u.total.unpricedTok, 131)
        XCTAssertEqual(u.byModel?.last?.label, "Fable 9.9", "no label from the core: written from the id")
        XCTAssertEqual(u.byTask.map(\.unpricedTok), [127, 4])
        XCTAssertEqual(u.byProject.first?.unpricedTok, 131)
        // The day shown at Claude Code's own figure has it all; only the day shown at ours leaves usage out.
        XCTAssertEqual(u.uncountedTok, 100)
        XCTAssertEqual(u.uncountedNote, L("usage.unpricedPart %@", Fmt.tokens(100)))
        XCTAssertEqual(UsageReport.unpricedNote(usd: 4.0, unpricedTok: 127), L("usage.unpricedPart %@", Fmt.tokens(127)))
        XCTAssertEqual(UsageReport.unpricedNote(usd: nil, unpricedTok: 4), L("usage.unpricedAll"))
        XCTAssertNil(UsageReport.unpricedNote(usd: 4.0, unpricedTok: 0))
        // The fixture at the top has none.
        XCTAssertEqual(try XCTUnwrap(UsagePageData(main(week))).report.uncountedTok, 0)
        XCTAssertNil(try XCTUnwrap(UsagePageData(main(week))).report.uncountedNote)
    }
}
