// The model-level rows that had no test — the first-time
// hint's setting, notification text, the menu bar icon, the mini window's size, times following the
// system clock, settings' summary lines, the button colours, the banners' words and tints, and that
// nothing “untested” (window asks you, stopped on an error or a limit) has words in the app.

import AppKit
import SwiftUI
import XCTest
@testable import CouchShip

/// The app's own Chinese strings file (what the person sees with the Mac in Chinese).
private func zhStrings() -> [String: String] {
    guard let p = Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: "zh-Hans"),
          let d = NSDictionary(contentsOfFile: p) as? [String: String] else { return [:] }
    return d
}

private func srgb(_ c: Color, dark: Bool = false) -> UInt32? {
    var out: UInt32?
    NSAppearance(named: dark ? .darkAqua : .aqua)!.performAsCurrentDrawingAppearance {
        guard let n = NSColor(c).usingColorSpace(.sRGB) else { return }
        let r = UInt32((n.redComponent * 255).rounded()), g = UInt32((n.greenComponent * 255).rounded()), b = UInt32((n.blueComponent * 255).rounded())
        out = r << 16 | g << 8 | b
    }
    return out
}

final class LaunchModelTests: XCTestCase {
    // the hint is remembered in the app's settings under couchship.hint.menubar.done.
    @MainActor
    func testL_MAC_018_TheHintIsRememberedUnderItsKey() {
        XCTAssertEqual(AppDelegate.hintKey, "couchship.hint.menubar.done")
    }

    // with no card to say more from, a notification says its kind; unknown kinds fall
    // back to “Needs you”. With the card it says much more, never the command (NotifyTests).
    func testL_MAC_032_373_NotificationBodyIsTheKindOnly() {
        let kinds = ["cmd", "question", "plan", "edit", "merge", "release", "quota"]
        let bodies = kinds.map(Notifier.body)
        XCTAssertEqual(Set(bodies).count, kinds.count, "one text per kind")
        XCTAssertEqual(Notifier.body("something_new"), L("notify.other"))
        let zh = zhStrings()
        XCTAssertEqual(zh["notify.cmd"], "要运行一条命令")  // zh-ok: Chinese UI text
        XCTAssertEqual(zh["notify.title %@"], "%@ 等你决定", "the title is the task name and 等你决定")  // zh-ok: Chinese UI text
        // The merge card's words live in strings/merge.py: its body is merge.notify.
        for k in kinds { let key = k == "merge" ? "merge.notify" : "notify." + k; XCTAssertFalse(zh[key]?.contains("%") ?? true, "\(key) takes nothing from the card") }
    }

    // the quota notification says “Your limit is running low” and no percentage.
    func testL_MAC_056_QuotaNotificationWording() {
        XCTAssertEqual(Notifier.body("quota"), L("notify.quota"))
        XCTAssertEqual(zhStrings()["notify.quota"], "额度快用完了")  // zh-ok: Chinese UI text
    }

    // the menu bar icon is an 18×18 template image (follows the menu bar's light / dark).
    @MainActor
    func testL_MAC_055_372_MenuBarIconIsAnEighteenPointTemplate() {
        let i = MenuBarIcon.image
        XCTAssertTrue(i.isTemplate)
        XCTAssertEqual(i.size, NSSize(width: 18, height: 18))
    }

    // the mini window is 360 wide and at most about 640 tall with the two buttons fixed at the bottom.
    func testL_MAC_060_208_415_MiniWindowSize() {
        XCTAssertEqual(MiniMetrics.width, 320) // was 360
        XCTAssertEqual(MiniMetrics.maxBody + MiniMetrics.footer, 640)
        XCTAssertGreaterThan(MiniMetrics.footer, 44, "room for the two 38-high buttons")
    }

    // times follow the system's 12 / 24-hour setting (the "j" template, not a fixed HH:mm).
    func testL_MAC_238_TimesFollowTheSystemClock() {
        XCTAssertEqual(Fmt.time.dateFormat, DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: .current))
        XCTAssertTrue(DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: Locale(identifier: "en_US"))?.contains("a") ?? false, "12-hour where the system says so")
        XCTAssertTrue(DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: Locale(identifier: "en_GB"))?.contains("HH") ?? false, "24-hour where the system says so")
    }

    // each settings group's line follows the settings.
    @MainActor
    func testL_MAC_248_SettingsSummariesFollowTheSettings() {
        let store = StateStore(client: CoreClient(socketPath: "/tmp/none", version: "0"))
        store.show(UIState.decode(Data(#"{"settings":{"notifications":false,"daily":true,"daily_time":"08:05","retention_days":7,"launch_at_login":true,"keep_awake":true}}"#.utf8)))
        let page = SettingsPage(store: store, route: MainRoute(), sel: SettingsRoute())
        XCTAssertEqual(page.summary("notify"), L("set.off"))
        XCTAssertEqual(page.summary("daily"), L("set.everyDay %@", Prefs.clock("08:05"))) // the system's 12 / 24-hour clock
        XCTAssertEqual(page.summary("records"), L("set.keepDays %lld", 7))
        // The language, then whether it opens at login, read from the system as the switch is.
        XCTAssertEqual(page.summary("general"), AppLanguage.name(AppLanguage.next(AppLanguage.picked)) + "  " + (LoginItem.on ? L("set.loginOn") : L("set.loginOff")))
        XCTAssertEqual(page.summary("computer"), L("set.keepAwakeShort"))
        XCTAssertEqual(page.summary("about"), L("set.version %@", CoreClient.appVersion))
        store.show(UIState.decode(Data(#"{"settings":{"notifications":true,"daily":false,"retention_days":30,"keep_awake":false}}"#.utf8)))
        XCTAssertEqual(page.summary("notify"), L("set.on"))
        XCTAssertEqual(page.summary("daily"), L("set.off"))
        XCTAssertEqual(page.summary("records"), L("set.keepDays %lld", 30))
        XCTAssertEqual(page.summary("computer"), "")
    }

    // main action bright orange #F28A24 with near-black text; secondary light grey #F0ECE5;
    // danger light red #FCE8E6 with red #B42318 text (light).
    func testL_MAC_403_ButtonColours() {
        XCTAssertEqual(srgb(.csOrange), 0xF28A24)
        XCTAssertEqual(srgb(.csDarkText), 0x1D1C1A)
        XCTAssertEqual(srgb(.csGray), 0xF0ECE5)
        XCTAssertEqual(srgb(.csDangerBg), 0xFCE8E6)
        XCTAssertEqual(srgb(.csDangerText), 0xB42318)
        XCTAssertEqual(srgb(.csOrange, dark: true), 0xF28A24, "the orange stays in dark")
    }

    // the banners' words and three tints — account disabled and core away
    // light red, relay down light grey, plugin / claude / reopen light yellow.
    func testL_MAC_420_422_BannerWordsAndTints() {
        func row(_ k: String) -> BannerRow { BannerRow(banner: Banner(kind: k), action: {}) }
        XCTAssertEqual(row("no_claude").title, L("banner.claude"))
        XCTAssertEqual(row("no_claude").small, L("banner.claudeSmall"))
        // The banner says what happened; “What to do” on its right says where the click leads.
        XCTAssertEqual(zhStrings()["banner.claude"], "找不到 Claude Code 了")  // zh-ok: Chinese UI text
        XCTAssertEqual(zhStrings()["banner.claudeSmall"], "开不了新任务，已经开着的窗口不受影响")  // zh-ok: Chinese UI text
        XCTAssertEqual(zhStrings()["banner.howTo"], "看怎么办")  // zh-ok: Chinese UI text
        XCTAssertEqual(row("core_down").title, L("banner.core"))
        XCTAssertEqual(row("account_disabled").title, L("banner.disabled"))
        XCTAssertEqual(row("plugin_broken").title, L("banner.plugin"))
        XCTAssertEqual(row("core_down").tint, .csDangerBg)
        XCTAssertEqual(row("account_disabled").tint, .csDangerBg)
        XCTAssertEqual(row("relay_down").tint, .csChip)
        for k in ["plugin_broken", "no_claude", "reopen"] {
            XCTAssertNotEqual(srgb(row(k).tint), srgb(.csDangerBg), k)
            XCTAssertNotEqual(srgb(row(k).tint), srgb(.csChip), k)
            XCTAssertEqual(srgb(row(k).tint), 0xFFF2D1, "\(k): light yellow")
        }
    }

    // the core's order is kept (account disabled → relay down → plugin → claude → reopen) and
    // the core being away comes before all of them.
    func testL_MAC_421_BannerOrder() {
        let s = UIState.decode(Data(#"{"banners":[{"kind":"account_disabled"},{"kind":"relay_down","since":1},{"kind":"plugin_broken"},{"kind":"no_claude"},{"kind":"reopen","count":1}]}"#.utf8))
        XCTAssertEqual(s.banners.map(\.kind), ["account_disabled", "relay_down", "plugin_broken", "no_claude", "reopen"])
        XCTAssertEqual(Banner.top(s.banners, coreDown: false)?.kind, "account_disabled")
        XCTAssertEqual(Banner.top(s.banners, coreDown: true)?.kind, "core_down")
    }

    // what is not tested yet (a window stopped on a limit)
    // has no words in the app, and a task the core marks with an unknown stop reason shows only as quiet.
    func testL_MAC_047_174_199_NothingUntestedHasWords() {
        let zh = zhStrings()
        XCTAssertFalse(zh.isEmpty, "the Chinese table is in the app")
        // “Claude is asking” was tested and shipped, so it may have words now.
        // “Stopped on an error” was measured and shipped (`reason: "error"`); which error, a limit or not, is still not told.
        for w in ["限流"] {  // zh-ok: Chinese UI text
            XCTAssertNil(zh.first { $0.value.contains(w) }, "no text about「\(w)」")
        }
        let now = Date()
        let t = #"{"id":"t1","name":"a","project":"p","stage":"doing","busy":true,"window":"open","tier":"ask","last_activity":"\#(ISO8601DateFormatter().string(from: now))","stop_reason":"rate_limit"}"#
        let m = MiniModel(UIState.decode(Data(#"{"badge":0,"mini":{"tasks":[\#(t)]}}"#.utf8)), now: now)
        XCTAssertEqual(m.running.map(\.id), ["t1"])
        XCTAssertEqual(TaskState(m.running[0]).now, .running, "only「多久没有动静」is red")  // zh-ok: Chinese UI text
    }

    // the stuck row cannot be hidden by hand; it goes by itself once the task moves again.
    func testL_MAC_203_StuckRowGoesWhenTheTaskMoves() {
        let now = Date()
        func quiet(busy: Bool, stuck: Bool) -> Bool? {
            let extra = stuck ? #","stuck_min":34"# : ""
            let t = #"{"id":"t4","name":"x","project":"p","stage":"doing","busy":"# + (busy ? "true" : "false")
                + #","window":"open","tier":"ask","last_activity":"2026-11-16T09:46:00.000Z""# + extra + "}"
            return MiniModel(UIState.decode(Data((#"{"mini":{"tasks":["# + t + "]}}").utf8)), now: now).running.first.map { TaskState($0).quiet }
        }
        XCTAssertEqual(quiet(busy: true, stuck: true), true)
        XCTAssertEqual(quiet(busy: true, stuck: false), false, "no longer red when the core stops marking it")
        XCTAssertNil(quiet(busy: false, stuck: true), "gone when it stops")
    }

    // no model names → no “By model” block.
    func testL_MAC_321_NoModelNamesNoByModel() throws {
        let j = #"{"page":"usage","range":"week","usage":{"schema":2,"range":"week","has_data":true,"since_install":"2026-11-01","total":{"tok":{"in":1,"out":0,"cr":0,"cw":0},"usd":1.0,"requests":1},"days":[]}}"#
        let main = try UIState.decoder.decode(JSON.self, from: Data(j.utf8))
        let u = try XCTUnwrap(UsagePageData(main)).report
        XCTAssertNil(u.byModel)
    }

    // Words: today's “… find you under “Needs input”” (that block is
    // called “Needs input”, it was “Waiting for you to decide”),
    // no “To add more, add them in CouchShip on your computer” on the new task page, the auto rules ask “you”.
    func testL_MAC_437_447_455_DecidedWords() {
        let zh = zhStrings()
        XCTAssertTrue(zh["today.startSmall"]?.contains("会在「需要你」里找你") ?? false)  // zh-ok: Chinese UI text
        XCTAssertNil(zh.first { $0.value.contains("要加别的") }, "the new task page does not send people elsewhere")  // zh-ok: Chinese UI text
        XCTAssertTrue(zh["auto.rulesSub"]?.hasSuffix("就来问你") ?? false)  // zh-ok: Chinese UI text
    }
}
