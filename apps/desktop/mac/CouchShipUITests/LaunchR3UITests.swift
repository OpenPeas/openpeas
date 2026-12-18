// What only the running app can show: "Clear all" touches nothing but the work records, the settings shown
// again after the core restarts, "Update automatically from now on?" only once pairing is done, and every button on every page
// and in the mini window has a name VoiceOver can read. Take /tmp/cs-gui.lock to run.

import AppKit
import XCTest

final class LaunchR3UITests: LaunchUITestCase {
    private func openMain(_ s: [String: Any], _ extra: [String] = [], defaults: [String] = []) throws {
        try start(s, ["-CouchShipOpenMain"] + extra, defaults: defaults)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the main window opened")
    }

    /// Actions that change something (everything the app posts except reading pages and `notified`).
    private static let changing: Set<String> = [
        "setDaily", "disconnect", "answerCard", "verify", "setHotkey", "prepareUpdate", "decide", "uninstall", "stop",
        "setRetentionDays", "setRequireApproval", "setQuotaAlert", "setPresenceQuiet", "setNotifications",
        "setLaunchAtLogin", "setKeepAwake", "say", "renameDevice", "removeDevice", "recheckClaude", "quit",
        "exportDiagnostics", "dailyAction", "clearWorkRecords", "autoSwitch", "autoRuleRemove", "allowPhone", "addProject",
    ]

    private func changes(after n: Int) -> [String] {
        core.actions().dropFirst(n).compactMap { $0["type"] as? String }.filter { Self.changing.contains($0) }
    }

    /// Settings not at their defaults, one phone and this computer paired.
    private func setState() -> [String: Any] {
        var s = LaunchState.base(cards: [], tasks: [LaunchState.task(1, "Reconnect after drop", "relay")], daily: nil,
                                 settings: ["notifications": false, "daily": true, "daily_time": "08:05", "retention_days": 7])
        var setup = LaunchState.setup("APD4")["setup"] as! [String: Any]
        setup["devices"] = [["id": "d_pc_1", "kind": "pc", "label": "Test Mac", "status": "active", "last_seen_at": LaunchState.iso()],
                            ["id": "d_p1", "kind": "phone", "label": "iPhone 15 Pro", "status": "active", "last_seen_at": LaunchState.iso()]]
        s["setup"] = setup
        return s
    }

    private func settingsLinesAreThere(_ why: String) {
        XCTAssertTrue(element("开着 · 每天 08:05").waitForExistence(timeout: 5), "daily suggestions \(why)") // zh-ok: Chinese UI label
        XCTAssertTrue(element("保留 7 天").exists, "retention days \(why)") // zh-ok: Chinese UI label
        XCTAssertTrue(element("关着").exists, "notifications \(why)") // zh-ok: Chinese UI label
        XCTAssertTrue(element("1 台电脑 · 1 台手机").exists, "pairing \(why)") // zh-ok: Chinese UI label
    }

    // MARK: Clear all

    // "Clear all"→"Clear" posts clearWorkRecords and nothing else that changes something (no
    // settings, no device, no rule, no stop); the settings, pairing lines stay as they were. That the
    // core keeps running tasks, cards, usage and the auto log is checked in the core's tests.
    func testL_MAC_272_ClearChangesNothingButTheWorkRecords() throws {
        try openMain(setState(), ["-CouchShipPage", "settings", "-CouchShipSettings", "records"])
        settingsLinesAreThere("before")
        let n = core.actions().count
        button("清除…").click() // zh-ok: Chinese UI label
        XCTAssertTrue(element("清除全部对话记录？").waitForExistence(timeout: 3)) // zh-ok: Chinese UI label
        button("清除").click() // zh-ok: Chinese UI label
        XCTAssertNotNil(core.waitAction(type: "clearWorkRecords"))
        usleep(1_500_000)
        XCTAssertEqual(changes(after: n), ["clearWorkRecords"], "only the work records are cleared")
        XCTAssertTrue(waitGone(element("清除全部对话记录？"))) // zh-ok: Chinese UI label
        settingsLinesAreThere("after clearing")
    }

    // MARK: Core restart

    // after the core restarts, the settings show as the core sends them again (the app comes
    // back from "CouchShip core is not running" by itself, without posting any setting). Whether the core
    // itself remembers them over a real restart has no test yet (CORE).
    func testL_MAC_292_SettingsShowAgainAfterTheCoreRestarts() throws {
        try openMain(setState(), ["-CouchShipPage", "settings"])
        settingsLinesAreThere("before the restart")
        let n = core.actions().count
        try core.restart()
        settingsLinesAreThere("after the restart")
        XCTAssertEqual(changes(after: n), [], "the app does not write its own copy of the settings back")
    }

    // MARK: First auto-update question

    // "Update automatically from now on?" is not asked while still pairing; once pairing is done (a pairing
    // screen, then the mini window) the main window comes up with it.
    func testL_MAC_021_AskedAboutUpdatesOnlyOncePairingIsDone() throws {
        let fresh = ["-couchship.update.asked", "NO", "-couchship.hint.menubar.done", "NO"]
        try start(LaunchState.setup("APD4"), [], defaults: fresh)
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "pairing screens in the main window")
        XCTAssertFalse(element("以后自动更新吗？").waitForExistence(timeout: 3), "not while pairing") // zh-ok: Chinese UI label
        var done = LaunchState.quiet()
        done["setup"] = LaunchState.setup("APD4")["setup"]
        try core.write(done)
        XCTAssertTrue(element("以后自动更新吗？").waitForExistence(timeout: 10), "asked once pairing is done") // zh-ok: Chinese UI label
        XCTAssertTrue(mainWindow.exists, "in the main window")
        button("先不用").click() // zh-ok: Chinese UI label
        XCTAssertTrue(waitGone(element("以后自动更新吗？"))) // zh-ok: Chinese UI label
        // "ask once" is the stored flag (ReleaseTests › testAskOnceOnly):
        // the argument domain used here to start fresh would override it, so it is not checked again here.
    }

    // MARK: Every button has a name

    /// A label that is an SF Symbol's name ("plus", "xmark.circle.fill"), not words.
    private func symbolName(_ s: String) -> Bool {
        s.range(of: "^[a-z0-9]+(\\.[a-z0-9]+)*$", options: .regularExpression) != nil
    }

    private func everyButtonHasAName(in root: XCUIElement, _ where_: String) {
        let buttons = root.buttons.allElementsBoundByIndex
        XCTAssertFalse(buttons.isEmpty, "\(where_) has buttons")
        for b in buttons where b.exists && b.isHittable {
            let name = (b.label.isEmpty ? b.title : b.label).trimmingCharacters(in: .whitespaces)
            XCTAssertFalse(name.isEmpty, "\(where_): a button without a name at \(b.frame)")
            XCTAssertFalse(symbolName(name), "\(where_): a symbol name read out: \(name)")
        }
    }

    // every page of the main window (not only Needs your decision) and the mini window.
    func testL_MAC_408_EveryButtonOnEveryPageHasAName() throws {
        let pages: [(String, [String])] = [("decide", []), ("today", []), ("tasks", []), ("task", ["-CouchShipTask", "t1"]),
                                           ("new", []), ("usage", []), ("auto", []), ("auto", ["-CouchShipAutoView", "records"]),
                                           ("log", []), ("phone", [])]
            + ["general", "notify", "computer", "daily", "records", "about"].map { ("settings", ["-CouchShipSettings", $0]) }
        for (page, extra) in pages {
            var s = LaunchState.busy()
            if page == "task" { s["main"] = LaunchState.detail("t1") }
            try openMain(s, ["-CouchShipPage", page] + extra)
            usleep(800_000)
            everyButtonHasAName(in: mainWindow, "main \(page) \(extra.joined(separator: " "))")
            app.terminate()
            core.stop()
        }
        try start(LaunchState.busy())
        openMini()
        everyButtonHasAName(in: mini, "mini")
    }
}
