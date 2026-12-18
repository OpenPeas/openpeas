// These click tests were written against the 2026-11-16 UI. The main window, mini window, Today and settings have been
// rearranged since, so many hard-coded labels and click targets no longer match; update them to the current UI before running.
// An administrator-password dialog appears during the run. UI is now covered by CouchShipTests: LayoutSweepTests draws every variant and measures the text, Follow1204Tests and Optimize*Tests check what is written and how it is laid out.

// What every Launch*UITests file shares — the Debug
// app started against `couchship-fake-core` (the way scripts/shots.py does it), a state written as
// the core sends it (docs/protocol/samples/ui/state.json, scripts/scenarios.py), and the actions the
// app posted read back from the fake core's actions file.
//
// Run only when nobody is using the Mac: XCUITest moves the mouse and brings CouchShip to the front
//. Take /tmp/cs-gui.lock first (scripts/shots.py gui_lock).
//
// Where things are:
// - the fake core: `CS_FAKE_CORE`, else <repo>/target/debug/couchship-fake-core (found from this
//   file's path). Pass environment to the runner with xcodebuild's `TEST_RUNNER_` prefix, for
//   example `TEST_RUNNER_CS_FAKE_CORE=/path/couchship-fake-core`. When the repo is on another
//   volume, macOS may ask about "files on a removable volume" (project.yml, 2026-11-13): copy the
//   fake core to the main disk and point CS_FAKE_CORE at the copy.
// - each test's data dir (socket, state, actions): under `CS_UI_DIR`, else the runner's temporary
//   folder. The runner is sandboxed (it cannot write /tmp), so its own temporary folder is the
//   default; the socket path must stay under 104 bytes.

import AppKit
import XCTest

struct LaunchHarnessError: Error, CustomStringConvertible {
    let description: String
}

enum LaunchPaths {
    /// <repo>: this file is <repo>/apps/desktop/mac/CouchShipUITests/LaunchSupportUITests.swift.
    static let repo: URL = {
        var u = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { u.deleteLastPathComponent() }
        return u
    }()

    static var fakeCore: URL {
        if let p = ProcessInfo.processInfo.environment["CS_FAKE_CORE"], !p.isEmpty { return URL(fileURLWithPath: p) }
        return repo.appendingPathComponent("target/debug/couchship-fake-core")
    }

    static var base: URL {
        if let p = ProcessInfo.processInfo.environment["CS_UI_DIR"], !p.isEmpty { return URL(fileURLWithPath: p) }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }
}

/// The fake core on a private socket, serving `state` until the test changes it.
final class LaunchCore {
    let dir: URL
    private var process = Process()
    var sock: URL { dir.appendingPathComponent("run/ui.sock") }
    var stateURL: URL { dir.appendingPathComponent("state.json") }
    var actionsURL: URL { dir.appendingPathComponent("actions.jsonl") }

    init(state: [String: Any]) throws {
        dir = LaunchPaths.base.appendingPathComponent("ui" + String(UUID().uuidString.prefix(6)))
        do {
            try FileManager.default.createDirectory(at: dir.appendingPathComponent("run"), withIntermediateDirectories: true)
        } catch {
            throw LaunchHarnessError(description: "cannot make \(dir.path) (sandboxed runner? set TEST_RUNNER_CS_UI_DIR): \(error)")
        }
        guard sock.path.utf8.count < 104 else {
            throw LaunchHarnessError(description: "socket path too long for a Unix socket: \(sock.path); set TEST_RUNNER_CS_UI_DIR to a short folder")
        }
        try write(state)
        FileManager.default.createFile(atPath: actionsURL.path, contents: Data())
        guard FileManager.default.isExecutableFile(atPath: LaunchPaths.fakeCore.path) else {
            throw LaunchHarnessError(description: "no fake core at \(LaunchPaths.fakeCore.path): cargo build -p pocketpane-core --bin couchship-fake-core, or set TEST_RUNNER_CS_FAKE_CORE")
        }
        process.executableURL = LaunchPaths.fakeCore
        process.arguments = ["--socket", sock.path, "--state", stateURL.path, "--actions", actionsURL.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        let deadline = Date().addingTimeInterval(10)
        while !FileManager.default.fileExists(atPath: sock.path) && Date() < deadline { usleep(100_000) }
        guard FileManager.default.fileExists(atPath: sock.path) else {
            stop()
            throw LaunchHarnessError(description: "the fake core did not open \(sock.path) in 10 s")
        }
    }

    /// A new state: the fake core sees the file change within 200 ms and the app's long poll returns.
    func write(_ state: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: state, options: [.sortedKeys])
        try data.write(to: stateURL, options: .atomic)
    }

    /// The core stops and a new one comes up on the same socket, state and actions files (a core
    /// restart as the app sees it).
    func restart() throws {
        stop()
        try? FileManager.default.removeItem(at: sock)
        process = Process()
        process.executableURL = LaunchPaths.fakeCore
        process.arguments = ["--socket", sock.path, "--state", stateURL.path, "--actions", actionsURL.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        let deadline = Date().addingTimeInterval(10)
        while !FileManager.default.fileExists(atPath: sock.path) && Date() < deadline { usleep(100_000) }
        guard FileManager.default.fileExists(atPath: sock.path) else {
            throw LaunchHarnessError(description: "the fake core did not come back on \(sock.path) in 10 s")
        }
    }

    /// The core goes away (the app shows "CouchShip core is not running").
    func stop() {
        if process.isRunning {
            process.terminate()
            process.waitUntilExit()
        }
    }

    /// Every action the app posted so far, oldest first.
    func actions() -> [[String: Any]] {
        guard let text = try? String(contentsOf: actionsURL, encoding: .utf8) else { return [] }
        return text.split(separator: "\n").compactMap {
            (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any]
        }
    }

    /// Waits for an action the app posted that matches, at most `timeout` seconds.
    func waitAction(timeout: TimeInterval = 5, _ match: ([String: Any]) -> Bool) -> [String: Any]? {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if let a = actions().last(where: match) { return a }
            usleep(150_000)
        } while Date() < deadline
        return nil
    }

    func waitAction(type: String, timeout: TimeInterval = 5, _ fields: [String: String] = [:]) -> [String: Any]? {
        waitAction(timeout: timeout) { a in
            guard a["type"] as? String == type else { return false }
            return fields.allSatisfy { k, v in "\(a[k] ?? "")" == v }
        }
    }

    deinit {
        stop()
        try? FileManager.default.removeItem(at: dir)
    }
}

/// States shaped like scripts/scenarios.py (times relative to now).
enum LaunchState {
    static func iso(minAgo: Double = 0, at: Date? = nil) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: at ?? Date().addingTimeInterval(-minAgo * 60))
    }

    static func task(_ i: Int, _ name: String, _ project: String, busy: Bool = true, quiet: Double = 1,
                     cmd: String? = nil, stuck: Int? = nil, branch: String? = nil, extra: [String: Any] = [:]) -> [String: Any] {
        var t: [String: Any] = ["id": "t\(i)", "name": name, "project": project, "stage": "doing", "busy": busy, "window": "open",
                                "tier": "ask", "last_activity": iso(minAgo: quiet), "needs_reopen": false, "windows": ["w\(i)"]]
        if let branch { t["branch"] = branch }
        if let cmd { t["last_command"] = cmd }
        if let stuck { t["stuck_min"] = stuck }
        t.merge(extra) { _, b in b }
        return t
    }

    static func runCard(_ id: String, task: String, title: String, cmd: String, ago: Double, here: Bool = true) -> [String: Any] {
        ["id": id, "kind": "permission", "task_id": task, "since": iso(minAgo: ago), "choices": ["allow", "deny"],
         "tool": "bash", "command": cmd, "title": title, "answer_here": here]
    }

    static func mergeCard(ago: Double = 25) -> [String: Any] {
        ["id": "m1", "kind": "merge", "task_id": "t2", "since": iso(minAgo: ago + 1), "choices": ["merge"], "branch": "perf-home",
         "main_branch": "main", "commits": 3, "files": 5, "committed_at": iso(minAgo: ago), "say": "Merge perf-home into main",
         "answer_here": true]
    }

    static func planCard(ago: Double = 20) -> [String: Any] {
        ["id": "p1", "kind": "plan", "task_id": "t3", "since": iso(minAgo: ago), "choices": ["approve", "reject"],
         "title": "QR pairing implementation plan", "text": "1. Generate the pairing code\n2. Check the 6 digits", "answer_here": false]
    }

    static func computer(h5: Int? = 38, d7: Int? = 80, tokens: Int = 3_200_000, up: Bool = true) -> [String: Any] {
        var q: [String: Any] = [:]
        if let h5 { q["h5"] = ["pct": h5, "reset_at": iso(minAgo: -120)] as [String: Any] } else { q["h5"] = NSNull() }
        if let d7 { q["d7"] = ["pct": d7, "reset_at": iso(minAgo: -3 * 24 * 60)] as [String: Any] } else { q["d7"] = NSNull() }
        return ["label": "Test Mac", "quota": q, "today_tokens": tokens,
                "relay": ["up": up, "since": up ? 0 : Int((Date().timeIntervalSince1970 - 40 * 60) * 1000)]]
    }

    static var tasks: [[String: Any]] {
        [task(1, "Reconnect after drop", "relay"), task(2, "Investigate slow home page", "shop-web", busy: false, branch: "perf-home"),
         task(3, "QR pairing", "pocketpane", busy: false), task(4, "Import spreadsheet", "shop-web", quiet: 34, cmd: "pnpm build", stuck: 34),
         task(5, "Localization", "pocketpane")]
    }

    static func base(cards: [[String: Any]], tasks: [[String: Any]] = tasks, computer comp: [String: Any]? = nil,
                     daily: Int? = 3, banners: [[String: Any]] = [], settings: [String: Any] = [:],
                     screen: String = "mini", main: Any = NSNull(), notify: [[String: Any]] = []) -> [String: Any] {
        var set: [String: Any] = ["keep_awake": true, "presence_quiet": true, "quota_alert": true, "notifications": true,
                                  "daily": false, "daily_time": "11:30", "retention_days": 30, "launch_at_login": false]
        set.merge(settings) { _, b in b }
        return ["version": 1, "screen": screen, "core_version": "0.0.0", "setup": NSNull(), "main": main, "ask": NSNull(),
                "settings": set,
                "mini": ["cards": cards, "tasks": tasks, "computer": comp ?? computer(),
                         "daily": daily.map { ["pending": $0] as Any } ?? NSNull(), "projects": []],
                "banners": banners, "notify": notify, "results": [],
                "badge": cards.filter { $0["sending"] == nil }.count]
    }

    /// scenarios.py busy(): a merge card, a plan (main window only), three commands.
    static func busy() -> [String: Any] {
        base(cards: [mergeCard(), planCard(),
                     runCard("r1", task: "t1", title: "Simulate 30% packet loss and run the drop test", cmd: "node scripts/chaos.mjs --drop 0.3", ago: 12),
                     runCard("r2", task: "t5", title: "Run the tests", cmd: "pnpm test", ago: 3),
                     runCard("r3", task: "t5", title: "Install dependencies", cmd: "pnpm install", ago: 1)])
    }

    static func quiet() -> [String: Any] { base(cards: [], tasks: [task(1, "Reconnect after drop", "relay")], daily: nil) }

    /// The right-hand task detail as the core sends it with the main window on a task.
    static func detail(_ taskId: String) -> [String: Any] {
        ["page": "task", "task_id": taskId,
         "detail": ["task_id": taskId, "started_at": iso(minAgo: 40), "earlier": 12,
                    "commands": [["command": "git diff --stat", "at": iso(minAgo: 9)], ["command": "pnpm test src/pairing", "at": iso(minAgo: 6)]],
                    "messages": [["who": "claude", "text": "The plan is written; waiting for your approval.", "at": iso(minAgo: 18)],
                                 ["who": "you", "via": "phone", "text": "The check number needs 6 digits", "at": iso(minAgo: 15)]]]]
    }

    /// The pairing screens' state (scenarios.py setup_state), for the first run.
    static func setup(_ screen: String) -> [String: Any] {
        var s = base(cards: [], tasks: [], daily: nil, screen: screen)
        s["setup"] = ["version": 3, "screen": screen, "claude": ["found": true, "version": "2.1.325"],
                      "computerName": "Test Mac",
                      "server": ["url": "https://api.couchship.com", "name": "CouchShip Official", "official": true,
                                 "loginMethods": ["apple", "google", "email"], "reachable": true] as [String: Any],
                      "selfId": "d_pc_1", "accountEmail": "wang@example.com", "requireApproval": true, "waitingCount": 0,
                      "devices": [["id": "d_pc_1", "kind": "pc", "label": "Test Mac", "status": "active", "last_seen_at": iso()]],
                      "offline": false, "accountDisabled": false] as [String: Any]
        return s
    }
}

/// One app, one fake core per test; both stopped at the end.
class LaunchUITestCase: XCTestCase {
    var core: LaunchCore!
    var app: XCUIApplication!

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    override func tearDown() {
        app?.terminate()
        core?.stop()
        app = nil
        core = nil
        super.tearDown()
    }

    /// Starts the fake core with `state` and the app on it, in Chinese, light.
    @discardableResult
    func start(_ state: [String: Any], _ args: [String] = [], defaults: [String] = []) throws -> XCUIApplication {
        core = try LaunchCore(state: state)
        let a = XCUIApplication()
        a.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN", "-CouchShipAppearance", "light"] + defaults + args
        a.launchEnvironment = ["COUCHSHIP_DATA_DIR": core.dir.path]
        a.launch()
        app = a
        return a
    }

    // MARK: finding things

    var statusItem: XCUIElement { app.descendants(matching: .statusItem).firstMatch }
    var mini: XCUIElement { app.popovers.firstMatch }
    var mainWindow: XCUIElement { app.windows["main"] }

    /// Any element whose label is `text` (static texts and buttons alike).
    func element(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR title == %@ OR value == %@", text, text, text)).firstMatch
    }

    /// Any element whose label contains `text`.
    func element(containing text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR title CONTAINS %@", text, text)).firstMatch
    }

    func button(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ OR title == %@", label, label)).firstMatch
    }

    /// A SwiftUI Toggle with a hidden label: a switch or a checkbox depending on the macOS version.
    func toggle(_ label: String) -> XCUIElement {
        let sw = app.switches[label]
        return sw.exists ? sw : app.checkBoxes[label]
    }

    func waitGone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let p = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter.wait(for: [p], timeout: timeout) == .completed
    }

    func openMini() {
        XCTAssertTrue(statusItem.waitForExistence(timeout: 10), "the menu bar icon is there")
        statusItem.click()
        XCTAssertTrue(mini.waitForExistence(timeout: 5), "the mini window opened")
    }

    func openMainWindow(_ args: [String] = []) {
        XCTAssertTrue(mainWindow.waitForExistence(timeout: 10), "the main window opened")
    }

    /// The app's activation policy as the Dock sees it (regular = icon in the Dock).
    var dockPolicy: NSApplication.ActivationPolicy? {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.couchship.mac").first?.activationPolicy
    }

    func waitDock(_ want: NSApplication.ActivationPolicy, timeout: TimeInterval = 5) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if dockPolicy == want { return true }
            usleep(150_000)
        } while Date() < deadline
        return false
    }
}
