// The main window — the rail, the search, the keyboard, opening on "Needs your decision", rejecting a plan with a
// reason, the "···" menu, the banner's explain screen, the app menu, settings switches.

import AppKit
import XCTest

final class LaunchMainUITests: LaunchUITestCase {
    /// scenarios.py m_wait(): a merge card, a plan (selected with -CouchShipSelect p1), a command;
    /// the right side shows the plan's task.
    private func waitState() -> [String: Any] {
        var s = LaunchState.busy()
        s["main"] = LaunchState.detail("t3")
        return s
    }

    private func openMain(_ s: [String: Any], _ extra: [String] = []) throws {
        try start(s, ["-CouchShipOpenMain"] + extra)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the main window opened")
    }

    private var search: XCUIElement {
        app.textFields.matching(NSPredicate(format: "placeholderValue == %@ OR label == %@", "搜索任务、项目、分支", "搜索任务、项目、分支")).firstMatch // zh-ok: Chinese UI label
    }

    // every rail item opens its own page — no page falls back to "Needs your decision".
    func testL_MAC_066_146_EveryRailItemOpensItsPage() throws {
        try openMain(LaunchState.quiet())
        XCTAssertTrue(element("现在没有要你决定的").waitForExistence(timeout: 5), "opens on Needs your decision") // zh-ok: Chinese UI label
        let pages: [(String, String)] = [("今日", "开启每日建议"), ("任务", "按项目"), ("用量", "Claude 额度"), // zh-ok: Chinese UI label
                                         ("自动放行", "每一次自动放行和自动拒绝 · 保留 30 天"), ("操作记录", "还没有操作记录"), ("设置", "通用")] // zh-ok: Chinese UI label
        for (rail, marker) in pages {
            button(rail).click()
            XCTAssertTrue(element(marker).waitForExistence(timeout: 5), "\(rail) shows its page (\(marker))")
            XCTAssertFalse(element("现在没有要你决定的").exists, "\(rail) is not Needs your decision") // zh-ok: Chinese UI label
        }
        button("等你决定").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("现在没有要你决定的").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
    }

    // every opening of the main window lands on "Needs your decision", not the page seen last.
    func testL_MAC_086_ReopeningLandsOnDecide() throws {
        try openMain(LaunchState.quiet())
        button("操作记录").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("还没有操作记录").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        mainWindow.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(waitGone(mainWindow))
        statusItem.rightClick()
        app.menuItems["打开主窗口"].click() // zh-ok: Chinese UI label
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(element("现在没有要你决定的").waitForExistence(timeout: 5), "back on Needs your decision") // zh-ok: Chinese UI label
    }

    // opening the main window does not put the cursor in the search field; ⌘F does.
    func testL_MAC_106_150_SearchFieldOnlyTakesFocusOnCommandF() throws {
        try openMain(waitState())
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertTrue(NSPredicate(format: "hasKeyboardFocus == false").evaluate(with: search), "no focus on opening")
        mainWindow.typeKey("f", modifierFlags: .command)
        let focused = expectation(for: NSPredicate(format: "hasKeyboardFocus == true"), evaluatedWith: search)
        wait(for: [focused], timeout: 3)
    }

    // search finds any task (not only the waiting ones); a result opens that task.
    func testL_MAC_103_151_SearchFindsAnyTaskAndOpensIt() throws {
        try openMain(waitState())
        mainWindow.typeKey("f", modifierFlags: .command)
        search.typeText("Localization")
        XCTAssertTrue(element("找到 1 件").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        element(containing: "Localization").click()
        XCTAssertNotNil(core.waitAction(type: "requestDetail", ["task_id": "t5"]), "the task's detail is asked for")
    }

    // "×" or Esc clears the search and goes back to the page.
    func testL_MAC_152_ClearOrEscLeavesSearch() throws {
        try openMain(waitState())
        mainWindow.typeKey("f", modifierFlags: .command)
        search.typeText("relay")
        XCTAssertTrue(element(containing: "找到").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        button("清除搜索").click() // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(element(containing: "找到"))) // zh-ok: Chinese UI label
        XCTAssertTrue(element("等你决定").exists) // zh-ok: Chinese UI label
        mainWindow.typeKey("f", modifierFlags: .command)
        search.typeText("relay")
        XCTAssertTrue(element(containing: "找到").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        search.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(element(containing: "找到"))) // zh-ok: Chinese UI label
    }

    // ↑↓ change the selected card (the right side follows); a click on a row
    // selects it; allow / deny / approve have no shortcut.
    func testL_MAC_068_153_137_ArrowsAndClicksSelectNoShortcutAnswers() throws {
        try openMain(waitState(), ["-CouchShipSelect", "m1"])
        mainWindow.typeKey(XCUIKeyboardKey.downArrow.rawValue, modifierFlags: [])
        XCTAssertTrue(element("打回，写原因").waitForExistence(timeout: 3), "↓ selects the plan: its decision bar is on the right") // zh-ok: Chinese UI label
        mainWindow.typeKey(XCUIKeyboardKey.upArrow.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(element("打回，写原因")), "↑ back to the merge card") // zh-ok: Chinese UI label
        // Return, space, ⌘Return, ⌘A: none answers anything.
        for (k, m) in [(XCUIKeyboardKey.return.rawValue, XCUIElement.KeyModifierFlags()), (" ", []), (XCUIKeyboardKey.return.rawValue, .command)] {
            mainWindow.typeKey(k, modifierFlags: m)
        }
        sleep(1)
        XCTAssertNil(core.actions().first { $0["type"] as? String == "answerCard" }, "no answer from the keyboard")
        element(containing: "在主窗口看全文再答").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("打回，写原因").waitForExistence(timeout: 3), "a click on the plan's row selects it") // zh-ok: Chinese UI label
    }

    // the rail's "+" says "New task ⌘N" on hover; ⌘N and a click open the new task.
    func testL_MAC_098_147_PlusHoverAndCommandN() throws {
        try openMain(LaunchState.quiet())
        let plus = button("新任务") // zh-ok: Chinese UI label
        plus.hover()
        XCTAssertTrue(app.descendants(matching: .helpTag)["新任务 ⌘N"].waitForExistence(timeout: 4) || element("新任务 ⌘N").exists, "the hover hint") // zh-ok: Chinese UI label
        mainWindow.typeKey("n", modifierFlags: .command)
        XCTAssertTrue(element("在哪个项目做").waitForExistence(timeout: 5), "⌘N: the new task page") // zh-ok: Chinese UI label
        button("等你决定").click() // zh-ok: Chinese UI label
        plus.click()
        XCTAssertTrue(element("在哪个项目做").waitForExistence(timeout: 5), "＋: the new task page") // zh-ok: Chinese UI label
    }

    // the status card opens "Usage".
    func testL_MAC_149_StatusCardOpensUsage() throws {
        try openMain(waitState())
        element("手机能连到这台电脑").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("Claude 额度").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
    }

    // rejecting a plan needs a reason — "Send" grey while empty; Return sends, ⇧Return a
    // new line, Esc takes the box back.
    func testL_MAC_140_RejectNeedsAReasonReturnShiftReturnEsc() throws {
        try openMain(waitState(), ["-CouchShipSelect", "p1"])
        button("打回，写原因").click() // zh-ok: Chinese UI label
        let send = button("发出去") // zh-ok: Chinese UI label
        XCTAssertTrue(send.waitForExistence(timeout: 3))
        XCTAssertFalse(send.isEnabled, "grey with nothing written")
        let box = app.textViews.firstMatch
        box.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(send), "Esc takes the box back")
        button("打回，写原因").click() // zh-ok: Chinese UI label
        app.textViews.firstMatch.typeText("Step 2")
        app.textViews.firstMatch.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: .shift)
        XCTAssertTrue(send.exists, "⇧Return is a new line, not a send")
        app.textViews.firstMatch.typeText("Change to 6 digits")
        XCTAssertTrue(send.isEnabled)
        app.textViews.firstMatch.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        let a = core.waitAction(type: "answerCard", ["card_id": "p1", "choice": "reject"])
        XCTAssertNotNil(a)
        XCTAssertEqual(a?["reason"] as? String, "Step 2\nChange to 6 digits")
    }

    // "···" has only Compact memory, sent to the window as /compact.
    func testL_MAC_045_MoreHasOnlyCompact() throws {
        var s = LaunchState.busy()
        s["main"] = LaunchState.detail("t1")
        try openMain(s, ["-CouchShipPage", "task", "-CouchShipTask", "t1"])
        button("更多").click() // zh-ok: Chinese UI label
        XCTAssertTrue(app.menuItems["压缩记忆"].waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        XCTAssertEqual(app.menus.firstMatch.menuItems.count, 1, "only this one in the first version")
        app.menuItems["压缩记忆"].click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "say", ["task_id": "t1", "text": "/compact"]))
    }

    // the banner on "Needs your decision" has "What's this ›", opens the explain screen over the
    // page, which closes back to where it was; other pages have no banner.
    func testL_MAC_429_430_093_439_BannerExplainOverTheDecidePageOnly() throws {
        var s = waitState()
        s["banners"] = [["kind": "plugin_broken", "count": 1]]
        try openMain(s)
        let banner = element("这个版本的 Claude Code 要配新版 CouchShip") // zh-ok: Chinese UI label
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        banner.click()
        XCTAssertTrue(element("装上新版 CouchShip 就好，插件随应用一起更新。").waitForExistence(timeout: 5), "the plugin explain screen") // zh-ok: Chinese UI label
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        if element("装上新版 CouchShip 就好，插件随应用一起更新。").exists { button("知道了").click() } // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(element("装上新版 CouchShip 就好，插件随应用一起更新。"))) // zh-ok: Chinese UI label
        XCTAssertTrue(element("等你决定").exists, "back where it was") // zh-ok: Chinese UI label
        button("操作记录").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("还没有操作记录").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertFalse(banner.exists, "the banner only on Needs your decision")
    }

    // settings from the app menu (⌘,), the rail and the icon's menu, on "General";
    // the app menu has CouchShip, Edit, Window, Help with Check for Updates… and Export Diagnostics….
    func testL_MAC_246_053_434_SettingsEverywhereAndTheAppMenu() throws {
        try openMain(LaunchState.quiet())
        mainWindow.typeKey(",", modifierFlags: .command)
        XCTAssertTrue(element("开机登录后 CouchShip 自己在菜单栏待着").waitForExistence(timeout: 5), "⌘, lands on General") // zh-ok: Chinese UI label
        for m in ["编辑", "窗口", "帮助"] { XCTAssertTrue(app.menuBars.menuBarItems[m].exists, m) } // zh-ok: Chinese UI label
        app.menuBars.menuBarItems["帮助"].click() // zh-ok: Chinese UI label
        XCTAssertTrue(app.menuItems["导出问题报告…"].waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        XCTAssertTrue(app.menuItems["CouchShip 帮助"].exists) // zh-ok: Chinese UI label
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        app.menuBars.menuBarItems["CouchShip"].click()
        XCTAssertTrue(app.menuItems["检查更新…"].waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        app.menuBars.menuBarItems["窗口"].click() // zh-ok: Chinese UI label
        XCTAssertTrue(app.menuItems.matching(NSPredicate(format: "title CONTAINS %@", "新任务")).firstMatch.exists, "Window › New task ⌘N") // zh-ok: Chinese UI label
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
    }

    // Settings switches post their actions to the core.
    func testL_MAC_262_264_SwitchesPostTheirActions() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "notify"])
        let presence = toggle("人在电脑前时手机不推送") // zh-ok: Chinese UI label
        XCTAssertTrue(presence.waitForExistence(timeout: 5))
        presence.click()
        XCTAssertNotNil(core.waitAction(type: "setPresenceQuiet", ["on": "0"]))
        toggle("通知").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "setNotifications", ["on": "0"]))
        button("睡眠").click() // zh-ok: Chinese UI label
        let awake = toggle("有任务在跑时不让电脑睡着") // zh-ok: Chinese UI label
        XCTAssertTrue(awake.waitForExistence(timeout: 5))
        awake.click()
        XCTAssertNotNil(core.waitAction(type: "setKeepAwake", ["on": "0"]))
    }

    // "Record one"→"Press the key combination…" and the button says "Cancel"; Esc cancels.
    func testL_MAC_256_RecordAHotkeyAndEscCancels() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "general"])
        button("录一个").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("按下组合键…").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        XCTAssertTrue(button("取消").exists) // zh-ok: Chinese UI label
        mainWindow.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(element("按下组合键…"))) // zh-ok: Chinese UI label
        XCTAssertTrue(button("录一个").exists) // zh-ok: Chinese UI label
        XCTAssertNil(core.actions().first { $0["type"] as? String == "setHotkey" }, "nothing saved")
    }

    // a combination the system uses is refused in red.
    func testL_MAC_258_SystemCombinationIsRefused() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "general"])
        button("录一个").click() // zh-ok: Chinese UI label
        mainWindow.typeKey(XCUIKeyboardKey.tab.rawValue, modifierFlags: .command)
        XCTAssertTrue(element("这个组合系统在用，换一个").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        XCTAssertNil(core.actions().first { $0["type"] as? String == "setHotkey" })
    }

    // "Clear all" asks first; "Don't clear" does nothing, "Clear" clears.
    func testL_MAC_271_ClearRecordsAsksFirst() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "records"])
        button("清除…").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("清除全部对话记录？").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        button("不清除了").click() // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(element("清除全部对话记录？"))) // zh-ok: Chinese UI label
        XCTAssertNil(core.actions().first { ($0["type"] as? String ?? "").lowercased().contains("clear") })
        button("清除…").click() // zh-ok: Chinese UI label
        button("清除").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction { ($0["type"] as? String ?? "").lowercased().contains("clear") })
    }

    // each settings group's line follows the settings.
    func testL_MAC_248_GroupLinesFollowTheSettings() throws {
        let s = LaunchState.base(cards: [], tasks: [], daily: nil,
                                 settings: ["notifications": false, "daily": true, "daily_time": "08:05", "retention_days": 7])
        try openMain(s, ["-CouchShipPage", "settings"])
        XCTAssertTrue(element("开着 · 每天 08:05").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertTrue(element("保留 7 天").exists) // zh-ok: Chinese UI label
        XCTAssertTrue(element("关着").exists, "notifications off") // zh-ok: Chinese UI label
        try core.write(LaunchState.base(cards: [], tasks: [], daily: nil, settings: ["retention_days": 30]))
        XCTAssertTrue(element("保留 30 天").waitForExistence(timeout: 5), "follows the core") // zh-ok: Chinese UI label
    }

    private let howBody = "Claude Code 每发一次请求，CouchShip 记下这次用了多少 token" // zh-ok: Chinese UI label

    // In usage, ⌘[ goes back up one level (from "How the converted price is worked out" to the range).
    func testL_MAC_316_083_CommandBracketGoesBackInUsage() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "usage", "-CouchShipUsageHow"])
        XCTAssertTrue(element(containing: howBody).waitForExistence(timeout: 5))
        mainWindow.typeKey("[", modifierFlags: .command)
        XCTAssertTrue(waitGone(element(containing: howBody)), "⌘[ back to the range")
    }

    // usage opens on "Last 7 days" the first time, and on the range picked last time after
    // going to another page and back.
    func testL_MAC_294_UsageRemembersTheRange() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "usage"])
        XCTAssertNotNil(core.waitAction(type: "requestUsage", ["range": "week"]), "Last 7 days the first time")
        element("今天").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "requestUsage", ["range": "day"]))
        button("操作记录").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("还没有操作记录").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        let before = core.actions().count
        button("用量").click() // zh-ok: Chinese UI label
        let back = core.waitAction(timeout: 5) { a in a["type"] as? String == "requestUsage" } 
        XCTAssertNotNil(back)
        let after = core.actions().dropFirst(before).last { $0["type"] as? String == "requestUsage" }
        XCTAssertEqual(after?["range"] as? String, "day", "back on the range picked last")
    }

    // "How the converted price is worked out ›" puts the explanation on the right.
    func testL_MAC_299_HowPricesAreWorkedOut() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "usage"])
        let how = element(containing: "折合 API 费用怎么算的") // zh-ok: Chinese UI label
        XCTAssertTrue(how.waitForExistence(timeout: 5))
        how.click()
        XCTAssertTrue(element(containing: howBody).waitForExistence(timeout: 5))
    }

    // "Quit CouchShip" tells the core to quit, then the app ends.
    func testL_MAC_062_QuitStopsTheCoreAndTheApp() throws {
        try start(LaunchState.quiet())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        statusItem.rightClick()
        app.menuItems["退出 CouchShip"].click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "quit"))
        let ended = expectation(for: NSPredicate(format: "state == %d", XCUIApplication.State.notRunning.rawValue), evaluatedWith: app)
        wait(for: [ended], timeout: 5)
    }

    // every button in the main window has a name VoiceOver can read (not empty, not
    // the symbol's name such as "plus").
    func testL_MAC_009_408_EveryButtonHasAName() throws {
        try openMain(waitState())
        XCTAssertTrue(element("等你决定").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        let buttons = mainWindow.buttons.allElementsBoundByIndex
        XCTAssertFalse(buttons.isEmpty)
        for b in buttons where b.isHittable {
            let name = b.label.isEmpty ? b.title : b.label
            XCTAssertFalse(name.trimmingCharacters(in: .whitespaces).isEmpty, "a button without a name at \(b.frame)")
            XCTAssertFalse(["plus", "ellipsis", "xmark.circle.fill", "magnifyingglass"].contains(name), "a symbol name read out: \(name)")
        }
    }

    // a new phone asking (APN3) brings the main window up first, with the white card
    // and the 6 digits.
    func testL_MAC_020_464_NewPhoneAskBringsTheMainWindowWithTheCard() throws {
        try start(LaunchState.quiet())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        XCTAssertFalse(mainWindow.exists)
        var s = LaunchState.setup("APD4")
        s["screen"] = "mini"
        s["mini"] = (LaunchState.quiet()["mini"] as Any)
        s["ask"] = ["request_id": "r1", "origin": "phone_join", "phone_device_id": "d_p5", "phone_label": "iPhone 15 Pro",
                    "login_method": "apple", "check": ["state": "ready", "code": "482 913"]] as [String: Any]
        try core.write(s)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 8), "the main window comes up by itself")
        XCTAssertTrue(element(containing: "482 913").waitForExistence(timeout: 5), "the card with the 6 digits")
        XCTAssertTrue(element(containing: "iPhone 15 Pro").exists)
    }

    // the "Keep for how long" buttons send the days to the core (which drops older records, CORE le9).
    func testL_MAC_270_RetentionButtonsSendTheDays() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "records"])
        let seven = button("7 天") // zh-ok: Chinese UI label
        XCTAssertTrue(seven.waitForExistence(timeout: 5))
        seven.click()
        XCTAssertNotNil(core.waitAction(type: "setRetentionDays", ["days": "7"]))
    }

    // Export diagnostics goes through the system save box; saved →"Saved: {file name}".
    func testL_MAC_277_ExportDiagnosticsThroughTheSaveBox() throws {
        try openMain(LaunchState.quiet(), ["-CouchShipPage", "settings", "-CouchShipSettings", "about"])
        button("导出…").click() // zh-ok: Chinese UI label
        let save = app.sheets.firstMatch.exists ? app.sheets.firstMatch : app.dialogs.firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5), "the system save box")
        save.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        XCTAssertTrue(element(containing: "已存好：").waitForExistence(timeout: 8)) // zh-ok: Chinese UI label
    }

    // the first-run window is 1280×820 with one card in the middle.
    func testL_MAC_462_FirstRunWindowSize() throws {
        try start(LaunchState.setup("APD1"))
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "opens by itself before pairing")
        XCTAssertEqual(mainWindow.frame.width, 1280, accuracy: 2)
        XCTAssertEqual(mainWindow.frame.height, 820, accuracy: 30, "820 content plus the title bar")
    }
}
