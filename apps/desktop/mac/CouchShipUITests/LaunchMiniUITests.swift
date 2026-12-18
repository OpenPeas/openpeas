// The menu bar icon and the mini window — opening and
// closing, where every row and button goes, the keyboard, the right-click menu, the first-time hint,
// the core being away.

import AppKit
import XCTest

final class LaunchMiniUITests: LaunchUITestCase {
    // a click on the icon opens the mini window right under it, 360 wide; a click on
    // the icon again, a click elsewhere, Esc close it.
    func testL_MAC_060_176_IconOpensUnderItAndClosesOnIconEscAndElsewhere() throws {
        try start(LaunchState.busy())
        openMini()
        let icon = statusItem.frame, pop = mini.frame
        XCTAssertEqual(pop.width, 360, accuracy: 2, "360 wide")
        XCTAssertLessThanOrEqual(abs(pop.midX - icon.midX), pop.width / 2, "under the icon")
        statusItem.click()
        XCTAssertTrue(waitGone(mini), "the icon again closes it")
        openMini()
        app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(mini), "Esc closes it")
        openMini()
        // A click outside CouchShip: the Finder's desktop.
        XCUIApplication(bundleIdentifier: "com.apple.finder").activate()
        XCTAssertTrue(waitGone(mini), "a click elsewhere closes it")
    }

    // while the mini window is open the icon is drawn pressed.
    func testL_MAC_210_IconIsPressedWhileOpen() throws {
        try start(LaunchState.busy())
        openMini()
        XCTAssertTrue(statusItem.isSelected || "\(statusItem.value ?? "")" == "1", "the icon looks pressed")
    }

    // Nothing waiting → only the icon; cards waiting → the count beside it.
    func testL_MAC_231_IconAloneWhenNothingCountBesideWhenSomething() throws {
        try start(LaunchState.quiet())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        XCTAssertEqual(statusItem.label, "CouchShip", "nothing waiting: the icon only")
        try core.write(LaunchState.busy())
        let counted = expectation(for: NSPredicate(format: "label CONTAINS %@", "5"), evaluatedWith: statusItem)
        wait(for: [counted], timeout: 5)
    }

    // a new card while the mini window is closed only changes the count (and sends
    // a notification); the mini window does not open by itself and no main window appears.
    func testL_MAC_179_226_NewCardOnlyChangesTheCount() throws {
        try start(LaunchState.quiet())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        try core.write(LaunchState.busy())
        let counted = expectation(for: NSPredicate(format: "label CONTAINS %@", "5"), evaluatedWith: statusItem)
        wait(for: [counted], timeout: 5)
        sleep(2)
        XCTAssertFalse(mini.exists, "the mini window does not pop up")
        XCTAssertFalse(mainWindow.exists, "nor the main window")
        // The core is told the notification was sent (`notify`).
    }

    // notifications off → none sent, but the core still hears "notified".
    func testL_MAC_035_NotificationsOffStillTellsTheCore() throws {
        var s = LaunchState.busy()
        s["settings"] = ["notifications": false]
        s["notify"] = [["id": "n1", "kind": "cmd", "task_name": "Localization", "card_id": "r2"]]
        try start(s)
        XCTAssertNotNil(core.waitAction(type: "notified", ["id": "n1"]), "marked as shown although off")
    }

    // answering the last card keeps the mini window open, with the white "Nothing to decide right now".
    func testL_MAC_212_LastAnswerKeepsMiniOpenWithTheEmptyCard() throws {
        let one = LaunchState.base(cards: [LaunchState.runCard("r2", task: "t5", title: "Run the tests", cmd: "pnpm test", ago: 3)])
        try start(one)
        openMini()
        button("允许").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "answerCard", ["card_id": "r2", "choice": "allow"]))
        try core.write(LaunchState.base(cards: []))
        XCTAssertTrue(element("现在没有要你决定的").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertTrue(mini.exists, "the mini window stays open")
    }

    // a card to answer in the main window (a plan): its row opens the main window on
    // that task, and the mini window closes.
    func testL_MAC_217_084_MainOnlyRowOpensItsTaskInTheMainWindow() throws {
        try start(LaunchState.busy())
        openMini()
        element(containing: "在主窗口看全文再答").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "task", "task_id": "t3"]))
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(mini))
    }

    // the quiet task's row opens its task detail in the main window.
    func testL_MAC_218_QuietTaskRowOpensItsDetail() throws {
        try start(LaunchState.busy())
        openMini()
        element(containing: "34 分钟没有动静").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "task", "task_id": "t4"]))
        XCTAssertTrue(waitGone(mini))
    }

    // "See all ›" opens "Needs your decision".
    func testL_MAC_219_ViewAllOpensDecide() throws {
        try start(LaunchState.busy())
        openMini()
        button("查看全部 ›").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "decide"]))
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(mini))
    }

    // "Running" is a section of its own, always open; a running task's card
    // opens that task in the main window.
    func testL_MAC_220_RunningRowOpensTasks() throws {
        try start(LaunchState.busy())
        openMini()
        XCTAssertTrue(element("在跑").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        element("Reconnect after drop").click()
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "task"]))
        XCTAssertTrue(waitGone(mini))
    }

    // "Today's suggestions" is open from the start. They come with the
    // mini window's own data (`mini.daily.batch`), so it no longer takes the main window's page.
    func testL_MAC_221_SuggestionsRowOpensToday() throws {
        try start(LaunchState.busy())
        openMini()
        XCTAssertTrue(element("今天的建议").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        XCTAssertNil(core.waitAction(type: "requestToday", timeout: 2), "the main window's page is left alone")
    }

    // "Open main window" opens the main window on "Needs your decision", the Dock icon shows,
    // the mini window closes; closing the main window takes the Dock icon away again.
    func testL_MAC_222_180_061_OpenMainShowsTheDockIconAndClosingHidesIt() throws {
        try start(LaunchState.busy())
        XCTAssertTrue(waitDock(.accessory), "no Dock icon before the main window")
        openMini()
        button("打开主窗口").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "decide"]))
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(waitGone(mini), "not on top of the main window")
        XCTAssertTrue(waitDock(.regular), "the Dock icon while the main window is open")
        mainWindow.typeKey("w", modifierFlags: .command)
        XCTAssertTrue(waitGone(mainWindow))
        XCTAssertTrue(waitDock(.accessory), "gone again when it closes")
    }

    // "+ New task" opens the main window's new task.
    func testL_MAC_223_NewTaskButtonOpensNewTask() throws {
        try start(LaunchState.busy())
        openMini()
        button("新任务").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "new"]))
        XCTAssertTrue(waitGone(mini))
    }

    // the whole status card opens "Usage".
    func testL_MAC_191_StatusCardOpensUsage() throws {
        try start(LaunchState.busy())
        openMini()
        element("手机能连到这台电脑").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "usage"]))
        XCTAssertTrue(waitGone(mini))
    }

    // the trouble banner opens that kind's explain screen in the main window.
    func testL_MAC_224_BannerOpensItsExplainScreen() throws {
        var s = LaunchState.busy()
        s["banners"] = [["kind": "no_claude"]]
        try start(s)
        openMini()
        element("找不到 Claude Code 了").click() // zh-ok: Chinese UI label
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 5))
        XCTAssertTrue(element("重新找一次").waitForExistence(timeout: 5), "the no_claude explain screen") // zh-ok: Chinese UI label
    }

    // right-click on the icon: Open main window, New task, Settings…, Quit CouchShip.
    func testL_MAC_228_424_RightClickMenu() throws {
        try start(LaunchState.busy())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        statusItem.rightClick()
        for t in ["打开主窗口", "新任务", "设置…", "退出 CouchShip"] { // zh-ok: Chinese UI label
            XCTAssertTrue(app.menuItems[t].waitForExistence(timeout: 3), t)
        }
        XCTAssertFalse(mini.exists, "right-click does not open the mini window")
        app.menuItems["设置…"].click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "settings"]))
    }

    // mini keyboard — ↓ opens the next answerable card, ⌘O main window, ⌘N new task,
    // ⌘F the main window's search, Esc closes.
    func testL_MAC_229_MiniKeyboard() throws {
        try start(LaunchState.busy())
        openMini()
        XCTAssertTrue(element("node scripts/chaos.mjs --drop 0.3").waitForExistence(timeout: 3), "the top answerable card is open")
        mini.typeKey(XCUIKeyboardKey.downArrow.rawValue, modifierFlags: [])
        XCTAssertTrue(element("pnpm test").waitForExistence(timeout: 3), "↓ opens the next one")
        mini.typeKey("o", modifierFlags: .command)
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "decide"]))
        openMini()
        mini.typeKey("n", modifierFlags: .command)
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "new"]))
        openMini()
        mini.typeKey("f", modifierFlags: .command)
        XCTAssertNotNil(core.waitAction(type: "openMain", ["page": "search"]))
        openMini()
        mini.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        XCTAssertTrue(waitGone(mini))
    }

    // right after pairing (a pairing screen, then mini) the mini window opens by
    // itself once, with the hint on top; "Got it" hides it; the next pairing does not show it again.
    func testL_MAC_017_018_419_HintOnlyOnceAfterPairing() throws {
        try start(LaunchState.setup("APD4"), defaults: ["-couchship.hint.menubar.done", "NO"])
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        try core.write(LaunchState.busy())
        XCTAssertTrue(mini.waitForExistence(timeout: 8), "opens by itself once after pairing")
        let hint = element("以后点菜单栏这个图标就能打开") // zh-ok: Chinese UI label
        XCTAssertTrue(hint.exists, "with the hint")
        XCTAssertLessThan(hint.frame.minY, element("等你决定").frame.minY, "the hint on top") // zh-ok: Chinese UI label
        button("知道了").click() // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(hint))
        app.terminate()
        // Again, with the setting saved: no hint, no mini window by itself.
        let again = XCUIApplication()
        again.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        again.launchEnvironment = ["COUCHSHIP_DATA_DIR": core.dir.path]
        try core.write(LaunchState.setup("APD4"))
        again.launch()
        app = again
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        try core.write(LaunchState.busy())
        sleep(3)
        XCTAssertFalse(mini.exists, "only once")
    }

    // the core away → the mini window has only the banner and the two buttons.
    func testL_MAC_186_CoreAwayOnlyBannerAndButtons() throws {
        try start(LaunchState.busy())
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        core.stop()
        sleep(4)
        openMini()
        XCTAssertTrue(element("CouchShip 后台没在运行").waitForExistence(timeout: 8)) // zh-ok: Chinese UI label
        XCTAssertTrue(button("打开主窗口").exists) // zh-ok: Chinese UI label
        XCTAssertTrue(button("新任务").exists) // zh-ok: Chinese UI label
        XCTAssertFalse(element("手机能连到这台电脑").exists, "no status card") // zh-ok: Chinese UI label
        XCTAssertFalse(element(containing: "点一下展开再答").exists, "no cards") // zh-ok: Chinese UI label
    }

    // only the 7-day limit known → the 5-hour ring reads "5 hours · —".
    func testL_MAC_190_NoFiveHourLimitShowsADash() throws {
        let s = LaunchState.base(cards: [], computer: LaunchState.computer(h5: nil, d7: 80))
        try start(s)
        openMini()
        XCTAssertTrue(element(containing: "5 小时 · —").waitForExistence(timeout: 5)) // zh-ok: Chinese UI label
        XCTAssertTrue(element(containing: "7 天 · 80%").exists) // zh-ok: Chinese UI label
    }

    // Hovering "+ New task" shows "New task ⌘N".
    func testL_MAC_098_NewTaskHoverHintInTheMini() throws {
        try start(LaunchState.busy())
        openMini()
        button("新任务").hover() // zh-ok: Chinese UI label
        XCTAssertTrue(app.descendants(matching: .helpTag)["新任务 ⌘N"].waitForExistence(timeout: 4) || element("新任务 ⌘N").exists) // zh-ok: Chinese UI label
    }

    // trouble does not mark the menu bar icon (the banner in the mini window says it).
    func testL_MAC_418_NoTroubleMarkOnTheIcon() throws {
        var s = LaunchState.quiet()
        s["banners"] = [["kind": "no_claude"]]
        try start(s)
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10))
        XCTAssertEqual(statusItem.label, "CouchShip", "only the icon")
        XCTAssertEqual(statusItem.title, "", "nothing beside it")
    }
}
