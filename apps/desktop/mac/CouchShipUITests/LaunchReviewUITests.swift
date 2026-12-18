// What only the running app can show: closing the main window keeps CouchShip running, the app menu only with
// the main window, cancelling uninstall and the save box, the icon before pairing, the explain
// screen's "Find it again", "I've checked it", today's buttons and states, the app reopened on the same core,
// the model chip only with a models list, odd search words, the new task's small things. Take /tmp/cs-gui.lock to run.

import AppKit
import XCTest

final class LaunchReviewUITests: LaunchUITestCase {
    private func openMain(_ s: [String: Any], _ extra: [String] = []) throws {
        try start(s, ["-CouchShipOpenMain"] + extra)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the main window opened")
    }

    /// No action of `type` posted within `seconds`.
    private func noAction(_ type: String, within seconds: TimeInterval = 2) -> Bool {
        core.waitAction(type: type, timeout: seconds) == nil
    }

    private static let day: String = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }()

    /// "Today" as the core sends it (scenarios_b8.py): `n` suggestions, the first Claude cannot help
    /// with and not checked; a recap with an empty day in between.
    private func today(_ n: Int, gap: [String] = []) -> [String: Any] {
        var sugg: [[String: Any]] = []
        for i in 1...n {
            sugg.append(["item_id": "s\(i)", "stable_key": "k\(i)", "rank": i, "title": "Suggestion \(i) today",
                         "basis": [["text": "Basis \(i)", "verified": i != 1]], "action_kind": i == 1 ? "cannot_help" : "start",
                         "project_key": "p_1"])
        }
        let batch: [String: Any] = ["batch_id": "b1", "day": Self.day, "status": "ok",
                                    "source": ["generated_at": LaunchState.iso(minAgo: 200), "windows_read": 9, "windows_empty": 2],
                                    "suggestions": sugg, "revisit": []]
        let recap: [String: Any] = ["day": "2026-11-13", "gap_days": gap,
                                    "stats": ["projects": 3, "windows": 9, "commits": 24, "merges": 2], "items": []]
        var s = LaunchState.base(cards: [], daily: n)
        s["main"] = ["page": "today", "batch": batch, "recap": recap]
        return s
    }

    // closing the main window only hides it — CouchShip keeps running, the icon is there,
    // the mini window still opens and nothing asked the core to stop.
    func testL_MAC_471_ClosingTheMainWindowKeepsItRunning() throws {
        try openMain(LaunchState.busy())
        mainWindow.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(waitGone(mainWindow), "the main window closed")
        XCTAssertNotEqual(app.state, .notRunning)
        XCTAssertTrue(noAction("quit"), "closing the window is not quitting")
        openMini()
        XCTAssertTrue(element(containing: "Simulate 30% packet loss").waitForExistence(timeout: 5), "the cards still come from the core")
    }

    // the app menu only while the main window is open.
    func testL_MAC_481_AppMenuOnlyWithTheMainWindow() throws {
        try start(LaunchState.quiet())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        XCTAssertTrue(waitDock(.accessory), "no menu bar of its own before the main window")
        statusItem.rightClick()
        app.menuItems["打开主窗口"].click() // zh-ok: Chinese UI label
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(waitDock(.regular))
        XCTAssertTrue(app.menuBars.menuBarItems["窗口"].waitForExistence(timeout: 5), "the app menu is there") // zh-ok: Chinese UI label
        mainWindow.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(waitDock(.accessory), "closing the main window takes the app menu away")
    }

    // "Cancel" before uninstalling starts changes nothing.
    func testL_MAC_483_UninstallCancelChangesNothing() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "uninstall"])
        let cancel = button("取消") // zh-ok: Chinese UI label
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.click()
        XCTAssertTrue(noAction("uninstall"))
        XCTAssertTrue(element("登录时打开").waitForExistence(timeout: 3), "back on General") // zh-ok: Chinese UI label
    }

    // Cancelling the save box neither writes nor complains.
    func testL_MAC_484_ExportCancelledSaysNothing() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "about"])
        button("导出…").click() // zh-ok: Chinese UI label
        let save = app.sheets.firstMatch.exists ? app.sheets.firstMatch : app.dialogs.firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5), "the system save box")
        save.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(save))
        XCTAssertTrue(noAction("exportDiagnostics"))
        XCTAssertFalse(element("没存成，换个位置再试").exists) // zh-ok: Chinese UI label
        XCTAssertFalse(element(containing: "已存好：").exists) // zh-ok: Chinese UI label
    }

    // not paired yet, the icon (and the shortcut, same handler) opens the main window,
    // not the mini window.
    func testL_MAC_485_IconBeforePairingOpensTheMainWindow() throws {
        try start(LaunchState.setup("APD3"))
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the pairing screens open by themselves")
        mainWindow.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(waitGone(mainWindow))
        statusItem.click()
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5), "the main window, with the pairing screen")
        XCTAssertFalse(mini.exists, "no mini window before pairing")
    }

    // "Find it again" asks the core to look for claude again and closes the card.
    func testL_MAC_478_LookAgainAsksTheCore() throws {
        var s = LaunchState.busy()
        s["banners"] = [["kind": "no_claude"]]
        try openMain(s, ["-CouchShipExplain", "no_claude"])
        let again = button("重新找一次") // zh-ok: Chinese UI label
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        XCTAssertTrue(button("怎么装 Claude Code").exists) // zh-ok: Chinese UI label
        again.click()
        XCTAssertNotNil(core.waitAction(type: "recheckClaude"))
        XCTAssertTrue(waitGone(again), "the card closes")
    }

    // a released task waiting to be checked has "I've checked it"; it posts verify for that task.
    func testL_MAC_487_ICheckedItPostsVerify() throws {
        let tasks = [LaunchState.task(1, "Cart count badge", "shop-web", busy: false, quiet: 60 * 24, extra: ["stage": "released"]),
                     LaunchState.task(2, "Reconnect after drop", "relay")]
        try openMain(LaunchState.base(cards: [], tasks: tasks), ["-CouchShipPage", "tasks"])
        XCTAssertTrue(element("已发版，还没人验过").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        button("我验过了").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "verify", ["task_id": "t1"]))
    }

    // "Ignore" and "Don't mention again" post ignore / never for that suggestion.
    func testL_MAC_491_IgnoreAndNeverPostTheirActions() throws {
        try openMain(today(3), ["-CouchShipPage", "today"])
        let second = element("Suggestion 2 today")
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        second.click()
        button("别再提").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "dailyAction", ["action": "never", "item_id": "s2"]))
        app.buttons.matching(NSPredicate(format: "label == %@", "忽略")).element(boundBy: 0).click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction { $0["type"] as? String == "dailyAction" && $0["action"] as? String == "ignore" })
    }

    // the one Claude cannot help with has no "Start"; a basis not checked has the yellow
    // "Not verified: …" tag.
    func testL_MAC_492_CannotHelpHasNoStartAndNotCheckedIsTagged() throws {
        try openMain(today(1), ["-CouchShipPage", "today"])
        XCTAssertTrue(element("Suggestion 1 today").waitForExistence(timeout: 5))
        XCTAssertTrue(element("没核实：Basis 1").exists) // zh-ok: Chinese UI label
        XCTAssertFalse(button("开始做").exists, "no Start for something Claude can't help with") // zh-ok: Chinese UI label
        XCTAssertTrue(button("忽略").exists) // zh-ok: Chinese UI label
    }

    // at most 10, 3 shown; "Show more" shows up to 10, "Collapse" back to 3.
    func testL_MAC_493_ThreeThenTenMoreAndLess() throws {
        try openMain(today(12), ["-CouchShipPage", "today"])
        XCTAssertTrue(element("Suggestion 3 today").waitForExistence(timeout: 5))
        XCTAssertFalse(element("Suggestion 4 today").exists)
        button("展开更多").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("Suggestion 10 today").waitForExistence(timeout: 3))
        XCTAssertFalse(element("Suggestion 11 today").exists, "never more than 10")
        button("收起").click() // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(element("Suggestion 4 today")))
    }

    // an empty day in between gets one line under "What you did that day".
    func testL_MAC_494_GapDaysLine() throws {
        try openMain(today(1, gap: ["2026-11-14", "2026-11-15"]), ["-CouchShipPage", "today"])
        XCTAssertTrue(element("2026-11-14、2026-11-15 没有记录").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
    }

    // Daily suggestions off →"Turn on daily suggestions" turns the setting on.
    func testL_MAC_436_TurnOnDailyFromToday() throws {
        var s = LaunchState.base(cards: [], daily: nil)
        s["main"] = ["page": "today", "batch": NSNull(), "recap": NSNull()]
        try openMain(s, ["-CouchShipPage", "today"])
        let on = button("开启每日建议") // zh-ok: Chinese UI label
        XCTAssertTrue(on.waitForExistence(timeout: 5))
        on.click()
        XCTAssertNotNil(core.waitAction(type: "setDaily", ["on": "1"]) ?? core.waitAction(type: "setDaily", ["on": "true"]))
    }

    // the app quits and opens again on the same core: everything comes back from the
    // core's state.
    func testL_MAC_496_ReopenedAppShowsTheSameState() throws {
        try start(LaunchState.busy())
        openMini()
        XCTAssertTrue(element(containing: "Simulate 30% packet loss").waitForExistence(timeout: 5))
        app.terminate()
        XCTAssertNotNil(core.actions(), "the core stays")
        let again = XCUIApplication()
        again.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN", "-CouchShipAppearance", "light"]
        again.launchEnvironment = ["COUCHSHIP_DATA_DIR": core.dir.path]
        again.launch()
        app = again
        openMini()
        XCTAssertTrue(element(containing: "Simulate 30% packet loss").waitForExistence(timeout: 5), "the same cards")
        XCTAssertTrue(element(containing: "Run the tests").exists)
    }

    // no models from the computer → no model picker at the writing box's bottom right (it
    // shows "Default model" on the new task page); with a list, it is there.
    func testL_MAC_497_ModelChipOnlyWithAModelsList() throws {
        var s = LaunchState.base(cards: [])
        var mini = s["mini"] as! [String: Any]
        mini["projects"] = [["id": "p_1", "name": "couchship", "path": "/tmp/me/code/couchship", "git": true, "exists": true,
                             "last_used": LaunchState.iso(minAgo: 1)]]
        s["mini"] = mini
        try openMain(s, ["-CouchShipPage", "new"])
        XCTAssertTrue(element("couchship").waitForExistence(timeout: 5))
        XCTAssertFalse(element(containing: "模型").exists, "no models list, no picker") // zh-ok: Chinese UI label
        var comp = LaunchState.computer()
        comp["models"] = [["id": "sonnet", "model": "claude-sonnet-5-5", "label": "Sonnet 5.5", "price_ratio": 1, "default_effort": "medium"]]
        mini["computer"] = comp
        s["mini"] = mini
        try core.write(s)
        XCTAssertTrue(element(containing: "模型").waitForExistence(timeout: 5), "with a list, the picker") // zh-ok: Chinese UI label
    }

    // odd or very long search words neither crash nor get cut into something else:
    // "Nothing found for …".
    func testL_MAC_506_SearchWithOddTextDoesNotBreak() throws {
        try openMain(LaunchState.busy())
        mainWindow.typeKey("f", modifierFlags: .command)
        let odd = "%@ %lld \\n 「」<>' \"" + String(repeating: "long", count: 120) // zh-ok: Chinese UI label
        app.typeText(odd)
        XCTAssertTrue(element(containing: "没有找到「%@ %lld").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertNotEqual(app.state, .notRunning)
    }

    // no "Cancel"; going to another page keeps the words; Return sends.
    func testL_MAC_514_WordsStayAndReturnSends() throws {
        var s = LaunchState.base(cards: [])
        var mini = s["mini"] as! [String: Any]
        mini["projects"] = [["id": "p_1", "name": "couchship", "path": "/tmp/me/code/couchship", "git": true, "exists": true,
                             "last_used": LaunchState.iso(minAgo: 1)]]
        s["mini"] = mini
        try openMain(s, ["-CouchShipPage", "new"])
        XCTAssertTrue(button("发出去").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertFalse(button("取消").exists) // zh-ok: Chinese UI label
        app.typeText("Run the tests")
        button("任务").click() // zh-ok: Chinese UI label
        mainWindow.typeKey("n", modifierFlags: .command)
        XCTAssertTrue(button("发出去").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertEqual(app.textViews["composer"].firstMatch.value as? String, "Run the tests", "the words are still there")
        mainWindow.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        XCTAssertNotNil(core.waitAction(type: "newTask"), "Return sends")
    }
}
