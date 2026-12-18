// What only the running app can show: "Allow" while the 6 digits are not out or do
// not match, a failed update (feed unreachable) and the fail card's buttons, the "CouchShip needs updating"
// page and its mini banner, explain screens closing with Esc and a click outside, hiding the mini
// window, ⇧Return in the composer, a message not delivered in 5 seconds and "Send again", daily suggestions off,
// the stopped uninstall's buttons, the usage task's 14 / 15 day bars. Take /tmp/cs-gui.lock to run.

import AppKit
import XCTest

final class LaunchR2UITests: LaunchUITestCase {
    /// An update feed nothing answers on: Sparkle's check fails like a dropped network.
    private static let deadFeed = ["-CouchShipFeedURL", "http://127.0.0.1:9/appcast.xml"]

    private func openMain(_ s: [String: Any], _ extra: [String] = [], defaults: [String] = []) throws {
        try start(s, ["-CouchShipOpenMain"] + extra, defaults: defaults)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the main window opened")
    }

    /// No action of `type` posted within `seconds`.
    private func noAction(_ type: String, within seconds: TimeInterval = 2) -> Bool {
        core.waitAction(type: type, timeout: seconds) == nil
    }

    private func decide(allow: Bool) -> [String: Any]? {
        core.waitAction { $0["type"] as? String == "decide" && ($0["allow"] as? Bool) == allow }
    }

    // MARK: APN3

    /// A new phone asking, with the 6-digit check in `check`.
    private func ask(_ check: String) -> [String: Any] {
        var s = LaunchState.quiet()
        s["setup"] = LaunchState.setup("APD4")["setup"]
        s["ask"] = ["request_id": "r1", "origin": "phone_join", "phone_device_id": "d_p5", "phone_label": "iPhone 15 Pro",
                    "login_method": "apple", "check": ["state": check]] as [String: Any]
        return s
    }

    private func allowCannotBeClicked(_ check: String, words: String) throws {
        try openMain(ask(check))
        XCTAssertTrue(element(containing: "iPhone 15 Pro").waitForExistence(timeout: 5), "the APN3 card")
        XCTAssertTrue(element(words).exists, "what the card says while \(check)")
        let allow = button("允许") // zh-ok: Chinese UI label
        XCTAssertTrue(allow.exists)
        XCTAssertFalse(allow.isEnabled, "\"Allow\" is grey while \(check)")
        allow.click()
        XCTAssertNil(decide(allow: true), "no allow while \(check)")
        let deny = button("不允许") // zh-ok: Chinese UI label
        XCTAssertTrue(deny.isEnabled)
        deny.click()
        XCTAssertNotNil(decide(allow: false), "\"Don't allow\" still works")
    }

    // The digits are not out yet → "Allow" can't be clicked and posts nothing.
    func testL_MAC_364_AllowCannotBeClickedWhileWaiting() throws {
        try allowCannotBeClicked("waiting", words: "数字还没出来。在那台手机上打开 CouchShip，数字就会出来。") // zh-ok: Chinese UI label
    }

    // the check went wrong (mismatch) → "Allow" can't be clicked; the card says to say no.
    func testL_MAC_363_AllowCannotBeClickedOnMismatch() throws {
        try allowCannotBeClicked("mismatch", words: "这次核对出错了，点「不允许」") // zh-ok: Chinese UI label
    }

    // MARK: Update failed

    // the update check cannot reach the feed (network down) → "Update failed" with a line saying the
    // current version keeps working; closing it, the app goes on as before.
    func testL_MAC_526_UpdateCheckWithTheNetworkDownShowsTheFailCard() throws {
        try openMain(LaunchState.busy(), ["-CouchShipCheckUpdate"], defaults: Self.deadFeed)
        XCTAssertTrue(element("更新没成功").waitForExistence(timeout: 20), "the fail card") // zh-ok: Chinese UI label
        XCTAssertTrue(element(containing: "照常能用").exists) // zh-ok: Chinese UI label
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(element("更新没成功"))) // zh-ok: Chinese UI label
        XCTAssertTrue(element("等你决定").exists, "the app goes on as before") // zh-ok: Chinese UI label
        XCTAssertNotEqual(app.state, .notRunning)
        XCTAssertTrue(noAction("prepareUpdate", within: 1), "nothing was installed")
    }

    // The fail card's "Export diagnostics" goes through the save box and posts the path;
    // "Try again" can be pressed and the app stays up.
    func testL_MAC_057_FailCardExportAndTryAgain() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipUpdate", "fail"], defaults: Self.deadFeed)
        XCTAssertTrue(element("更新没成功").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        button("导出问题报告").click() // zh-ok: Chinese UI label
        let save = app.sheets.firstMatch.exists ? app.sheets.firstMatch : app.dialogs.firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5), "the system save box")
        save.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        XCTAssertNotNil(core.waitAction { $0["type"] as? String == "exportDiagnostics" && ($0["path"] as? String)?.hasSuffix(".json") == true })
        XCTAssertTrue(button("再试一次").waitForExistence(timeout: 3), "the fail card stays after the export") // zh-ok: Chinese UI label
        // "Try again" only calls update.onCheck(), which does not move the phase off .failed
        // (Updater.swift check()), so the card on screen cannot tell a new check from none. What it
        // checks again is read from the code (onCheck → check());
        // here only that the button can be pressed and the app stays up with the fail card.
        XCTAssertTrue(button("再试一次").isEnabled && button("再试一次").isHittable, "\"Try again\" can be pressed") // zh-ok: Chinese UI label
        button("再试一次").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("更新没成功").waitForExistence(timeout: 20), "the fail card is still there (no new check is visible)") // zh-ok: Chinese UI label
        XCTAssertNotEqual(app.state, .notRunning)
    }

    // MARK: CouchShip needs updating

    private func minVersion() -> [String: Any] {
        var s = LaunchState.busy()
        s["banners"] = [["kind": "min_version", "min": "9.9.0"]]
        return s
    }

    // the whole window is "CouchShip needs updating", nothing else; "Update now" goes through the automatic
    // update — with the feed dead, the fail card shows over the page (the page has no
    // update card, so neither "New version" nor this one can show).
    func testL_MAC_058_MinVersionPageGoUpdateRunsTheUpdate() throws {
        try openMain(minVersion(), [], defaults: Self.deadFeed)
        XCTAssertTrue(element("要更新 CouchShip").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertTrue(element(containing: "最低要 9.9.0").exists) // zh-ok: Chinese UI label
        XCTAssertFalse(element("等你决定").exists, "no other page while the server wants a newer app") // zh-ok: Chinese UI label
        button("去更新").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("更新没成功").waitForExistence(timeout: 20), "\"Update now\" shows what came of the update") // zh-ok: Chinese UI label
    }

    // the mini window shows the "CouchShip needs updating" banner on top with "Now … , at least … needed".
    func testL_MAC_528_MiniShowsTheMinVersionBanner() throws {
        try start(minVersion())
        openMini()
        XCTAssertTrue(mini.descendants(matching: .any)["要更新 CouchShip"].waitForExistence(timeout: 5) // zh-ok: Chinese UI label
                      || element("要更新 CouchShip").exists) // zh-ok: Chinese UI label
        XCTAssertTrue(element(containing: "最低要 9.9.0").exists) // zh-ok: Chinese UI label
    }

    // MARK: explain screen

    // an explain screen closes with Esc and with a click outside the card, back on the page.
    func testL_MAC_430_ExplainClosesWithEscAndAClickOutside() throws {
        var s = LaunchState.busy()
        s["banners"] = [["kind": "no_claude"]]
        try openMain(s, ["-CouchShipExplain", "no_claude"])
        let again = button("重新找一次") // zh-ok: Chinese UI label
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(again), "Esc closes it")
        XCTAssertTrue(noAction("recheckClaude", within: 1))
        element("找不到 Claude Code 了").click() // zh-ok: Chinese UI label
        XCTAssertTrue(again.waitForExistence(timeout: 5), "the banner opens it again")
        mainWindow.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.96)).click()
        XCTAssertTrue(waitGone(again), "a click outside the card closes it")
        XCTAssertTrue(element("等你决定").exists, "back where it was") // zh-ok: Chinese UI label
    }

    // MARK: Mini window

    // hiding the mini window only hides it: no quit, the app runs, the next card shows
    // when it is opened again.
    func testL_MAC_471_HidingTheMiniKeepsItRunning() throws {
        try start(LaunchState.quiet())
        openMini()
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        if mini.exists { statusItem.click() }
        XCTAssertTrue(waitGone(mini), "the mini window is hidden")
        XCTAssertTrue(noAction("quit"))
        XCTAssertNotEqual(app.state, .notRunning)
        XCTAssertTrue(statusItem.exists, "the menu bar icon stays")
        try core.write(LaunchState.base(cards: [LaunchState.runCard("r9", task: "t1", title: "Command that arrived later", cmd: "pnpm test", ago: 0)],
                                        tasks: [LaunchState.task(1, "Reconnect after drop", "relay")], daily: nil))
        openMini()
        XCTAssertTrue(element(containing: "Command that arrived later").waitForExistence(timeout: 8), "the card came while it was hidden")
    }

    // MARK: Task detail composer

    private func taskDetail() throws -> XCUIElement {
        var s = LaunchState.busy()
        s["main"] = LaunchState.detail("t1")
        try openMain(s, ["-CouchShipPage", "task", "-CouchShipTask", "t1"])
        let box = app.textViews["composer"]
        XCTAssertTrue(box.waitForExistence(timeout: 5), "the composer")
        box.click()
        return box
    }

    // In the composer Return sends, ⇧Return is a new line.
    func testL_MAC_153_ShiftReturnIsANewLine() throws {
        let box = try taskDetail()
        box.typeText("First line")
        box.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: .shift)
        box.typeText("Second line")
        XCTAssertTrue(noAction("say", within: 1.5), "⇧Return sends nothing")
        box.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        XCTAssertNotNil(core.waitAction(type: "say", ["task_id": "t1", "text": "First line\nSecond line"]))
    }

    // What was said has no result after 5 seconds → "Not delivered", "Send again";
    // "Send again" says the same words again.
    func testL_MAC_330_333_NotDeliveredInFiveSecondsAndSayAgain() throws {
        let box = try taskDetail()
        box.typeText("Run the drop test")
        box.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        XCTAssertNotNil(core.waitAction(type: "say", ["task_id": "t1", "text": "Run the drop test"]))
        XCTAssertTrue(element("正在发…").waitForExistence(timeout: 3), "sending first") // zh-ok: Chinese UI label
        XCTAssertTrue(element("没送到").waitForExistence(timeout: 9), "no result in 5 seconds: not delivered") // zh-ok: Chinese UI label
        let again = button("再发一次") // zh-ok: Chinese UI label
        XCTAssertTrue(again.exists)
        again.click()
        let deadline = Date().addingTimeInterval(5)
        var n = 0
        repeat {
            n = core.actions().filter { $0["type"] as? String == "say" && $0["text"] as? String == "Run the drop test" }.count
            if n >= 2 { break }
            usleep(150_000)
        } while Date() < deadline
        XCTAssertEqual(n, 2, "\"Send again\" said it once more")
    }

    // MARK: Settings

    // daily suggestions off → no "Time" row and no "Change time"; switching it on posts setDaily on.
    func testL_MAC_265_DailyOffHasNoTimeRow() throws {
        try openMain(LaunchState.base(cards: [], tasks: [LaunchState.task(1, "Reconnect after drop", "relay")], daily: nil, settings: ["daily": false]),
                     ["-CouchShipPage", "settings", "-CouchShipSettings", "daily"])
        let sw = toggle("每日建议") // zh-ok: Chinese UI label
        XCTAssertTrue(sw.waitForExistence(timeout: 5))
        XCTAssertFalse(element("时间").exists, "no time row while off") // zh-ok: Chinese UI label
        XCTAssertFalse(button("改时间").exists) // zh-ok: Chinese UI label
        sw.click()
        XCTAssertNotNil(core.waitAction { $0["type"] as? String == "setDaily" && ($0["on"] as? Bool) == true })
    }

    /// Uninstall4 (scenarios_settings.py uninstall4): plugin, hook, settings done; the account step
    /// could not reach the server; data and login not done.
    private func stoppedUninstall() throws {
        let un: [String: Any] = ["state": "stopped",
                                 "steps": [["step": "plugin", "ok": true], ["step": "hook", "ok": true], ["step": "settings", "ok": true],
                                           ["step": "account", "ok": false, "error": "server"]]]
        try openMain(LaunchState.base(cards: [], tasks: [], daily: nil, settings: ["uninstall": un]),
                     ["-CouchShipPage", "settings", "-CouchShipSettings", "uninstall"])
        XCTAssertTrue(element("卸到一半停下了").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertTrue(element("没做成：连不上服务器").exists, "the failed step says why") // zh-ok: Chinese UI label
        XCTAssertTrue(element("没做").exists, "the steps after it are not done") // zh-ok: Chinese UI label
        XCTAssertFalse(element("卸干净了").exists, "it does not pretend to be clean") // zh-ok: Chinese UI label
    }

    // "Try again" starts the uninstall again.
    func testL_MAC_283_StoppedUninstallTryAgain() throws {
        try stoppedUninstall()
        button("再试一次").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "uninstall"))
    }

    // "Quit first" ends the app without starting the uninstall again.
    func testL_MAC_283_StoppedUninstallQuitFirst() throws {
        try stoppedUninstall()
        button("先退出").click() // zh-ok: Chinese UI label
        let ended = expectation(for: NSPredicate(format: "state == %d", XCUIApplication.State.notRunning.rawValue), evaluatedWith: app)
        wait(for: [ended], timeout: 5)
        XCTAssertTrue(noAction("uninstall", within: 0.5))
    }

    // MARK: Usage · one task

    private static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static let slash: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "M/d"
        return f
    }()

    /// The usage page on one task that ran `n` days, the first day $1.23, the others $2.00.
    private func usageTask(days n: Int) -> [String: Any] {
        let tok: [String: Any] = ["in": 1000, "out": 2000, "cr": 50000, "cw": 3000]
        var days: [[String: Any]] = []
        for i in 0..<n {
            let d = Calendar.current.date(byAdding: .day, value: -(n - 1 - i), to: Date())!
            days.append(["day": Self.dayFormat.string(from: d), "tok": tok, "usd": i == 0 ? 1.23 : 2.0, "requests": 10])
        }
        let total = 1.23 + 2.0 * Double(n - 1)
        let usage: [String: Any] = ["type": "usage", "schema": 2, "range": "month", "task_id": "t1", "has_data": true,
                                    "since_install": Self.dayFormat.string(from: Calendar.current.date(byAdding: .day, value: -40, to: Date())!),
                                    "total": ["tok": tok, "usd": total, "requests": 10 * n, "subagents": 0], "days": days,
                                    "by_task": [["task_id": "t1", "name": "Reconnect after drop", "project": "relay", "branch": "relay-retry",
                                                 "tok": tok, "usd": total, "models": ["Opus 5.5"], "subagents": 0]],
                                    "by_model": [], "by_project": [], "prices": [], "cost_currency": "USD"]
        var s = LaunchState.quiet()
        s["main"] = ["page": "usage", "range": "month", "task_id": "t1", "usage": usage] as [String: Any]
        return s
    }

    private func firstDay(_ n: Int) -> Date { Calendar.current.date(byAdding: .day, value: -(n - 1), to: Date())! }

    // 14 days → each bar has its money on top and the weekday under it (no dates).
    func testL_MAC_312_FourteenDaysAreWeekdays() throws {
        try openMain(usageTask(days: 14), ["-CouchShipPage", "usage", "-CouchShipUsageTask", "t1"])
        XCTAssertTrue(element("每天").waitForExistence(timeout: 5) || element(containing: "每天").exists) // zh-ok: Chinese UI label
        XCTAssertTrue(element("$1.23").exists, "money on top of each bar up to 14 days")
        XCTAssertFalse(element(Self.slash.string(from: firstDay(14))).exists, "no M/d dates up to 14 days")
    }

    // 15 days (more than 14) → the dates (M/d) under the bars, no money on top.
    func testL_MAC_312_FifteenDaysWriteTheDates() throws {
        try openMain(usageTask(days: 15), ["-CouchShipPage", "usage", "-CouchShipUsageTask", "t1"])
        XCTAssertTrue(element(Self.slash.string(from: firstDay(15))).waitForExistence(timeout: 5), "more than 14 days: the dates")
        XCTAssertFalse(element("$1.23").exists, "no money on top of the bars")
    }
}
