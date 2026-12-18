// Claude Code's real terminal, attached to the main window: it can be dragged out on its own and snaps back when near; the docking is in TerminalDock.swift.
// Background tasks attach through the official `claude attach`; tasks opened by the desktop app show details on the left; when ones opened by the person hand over to the desktop app, see HandOver.swift.

import AppKit
import SQLite3
import SwiftTerm
import SwiftUI

final class ClaudeTerminalView: LocalProcessTerminalView {
    /// What Claude Code copies comes here as it is, and it also runs `pbcopy`, which comes second and, in a
    /// session whose background service has no language set (started from an app, not from a terminal), reads
    /// the UTF-8 as Mac Roman: "Automatic" became "Ëá™Âä®". Those sessions are put right here.
    override func clipboardCopy(source: TerminalView, content: Data) {
        guard let text = String(data: content, encoding: .utf8) else { return }
        Copied.put(text, on: .general)
    }

    /// Claude Code, when it follows the terminal, asks for the background again once told it changed.
    func wear(dark: Bool) {
        nativeBackgroundColor = Ground.back(dark)
        nativeForegroundColor = Ground.ink(dark)
        colorChanged(source: getTerminal(), idx: nil)
        if getTerminal().colorSchemeUpdates { send(txt: "\u{1B}[?997;\(dark ? 1 : 2)n") }
    }
}

/// The terminals' own two colours.
enum Ground {
    static func back(_ dark: Bool) -> NSColor { dark ? NSColor(srgbRed: 0.12, green: 0.12, blue: 0.13, alpha: 1) : .white }
    static func ink(_ dark: Bool) -> NSColor { dark ? NSColor(white: 0.93, alpha: 1) : NSColor(white: 0.11, alpha: 1) }

    /// Claude Code's `theme` (code.claude.com/docs/en/settings-reference, 2026-12-09) → whether it draws for a
    /// dark background. `auto` follows the terminal, and ours follows CouchShip's look; none set is `dark`;
    /// `custom:<slug>` goes by its file's `base`, `dark` when there is none.
    static func dark(theme: String?, app: Bool, base: (String) -> String? = { _ in nil }) -> Bool {
        guard let theme else { return true }
        if theme == "auto" { return app }
        if theme.hasPrefix("custom:") { return !(base(String(theme.dropFirst(7))) ?? "dark").hasPrefix("light") }
        return !theme.hasPrefix("light")
    }
}

/// Text put on the clipboard, and put back when it is replaced by itself read as Mac Roman.
@MainActor
enum Copied {
    static func garbled(_ text: String) -> String? { String(data: Data(text.utf8), encoding: .macOSRoman) }

    /// Looks for two seconds; anything else copied meanwhile is left alone.
    @discardableResult
    static func put(_ text: String, on pb: NSPasteboard, every: Duration = .milliseconds(50)) -> Task<Void, Never>? {
        pb.clearContents()
        pb.setString(text, forType: .string)
        guard let bad = garbled(text), bad != text else { return nil }
        var seen = pb.changeCount
        return Task { @MainActor in
            for _ in 0..<40 {
                try? await Task.sleep(for: every)
                guard pb.changeCount != seen else { continue }
                seen = pb.changeCount
                // Cleared and not written yet: look again.
                guard let now = pb.string(forType: .string) else { continue }
                if now == bad { pb.clearContents(); pb.setString(text, forType: .string) }
                return
            }
        }
    }
}

/// The terminals themselves: one per background task, started the first time it is shown.
@MainActor @Observable
final class Terminals {
    static let shared = Terminals()
    /// The tests run as the same app: nothing of theirs is kept.
    private static let testing = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    struct Live: Identifiable {
        let id: String        // task id
        let view: ClaudeTerminalView
        let end: Ended
    }
    final class Ended: NSObject, LocalProcessTerminalViewDelegate {
        let task: String
        init(task: String) { self.task = task }
        func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
        func setTerminalTitle(source: LocalProcessTerminalView, title: String) {}
        func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
        func processTerminated(source: TerminalView, exitCode: Int32?) {
            let t = task
            DispatchQueue.main.async { MainActor.assumeIsolated { Terminals.shared.end(t) } }
        }
    }

    private(set) var live: [Live] = []
    /// One strip of tabs: the block is group 0, each window dragged out another (as Chrome's windows).
    struct Group: Identifiable, Equatable {
        let id: Int
        var tabs: [String]
        var shown: String?
    }
    private(set) var groups = [Group(id: 0, tabs: UserDefaults.standard.stringArray(forKey: "dock.tabs") ?? [], shown: nil)]
    @ObservationIgnored private var next = 1
    /// The tab picked last, in whichever window: the left lights its task.
    private(set) var shown: String?
    /// Tabs closed by hand: back when their task is picked on the left. Kept between runs, or an
    /// update would open the right side again for a tab closed on purpose (2026-12-03).
    private(set) var hidden = Set(UserDefaults.standard.stringArray(forKey: "dock.closed") ?? []) {
        didSet { if !Self.testing { UserDefaults.standard.set(hidden.filter { !looked || sessions[$0] != nil }.sorted(), forKey: "dock.closed") } }
    }
    /// Task id → its session and where that is now; the background ones are the terminals here.
    private(set) var sessions: [String: Session] = [:]
    /// Just started or moved here: its terminal is about to come, nothing is opened for it meanwhile.
    private(set) var expected: String?
    /// A tab picked: the left follows (AppDelegate).
    @ObservationIgnored var picked: (String) -> Void = { _ in }
    private var polling = false
    /// What the terminals are drawn on now.
    private(set) var dark = false
    @ObservationIgnored private var looks: NSKeyValueObservation?
    @ObservationIgnored private var themeAt: Date?

    /// Every terminal in the colours Claude Code draws for, those open too.
    private func dress() {
        themeAt = Lookup.themeChanged
        let d = Lookup.darkTheme(app: NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
        guard d != dark else { return }
        dark = d
        for l in live { l.view.wear(dark: d) }
    }

    /// The person works in terminals of their own: none are shown here, one that mirrors
    /// theirs is of no use.
    private(set) var theirs = false
    @ObservationIgnored var homeIsTerminal: () -> Bool = { false }
    /// Started by CouchShip, and seen in a terminal of theirs since.
    @ObservationIgnored private var seen: Set<String> = []
    @ObservationIgnored private var going: [String: Date] = [:]

    /// It has its terminal here: in the background, and not open in one of the person's own.
    func has(_ task: String) -> Bool { sessions[task].map { $0.place == .terminal && $0.seat == nil } == true && !theirs }
    /// A click on it goes to the person's own terminal.
    func away(_ task: String) -> Bool { sessions[task].map { $0.seat != nil || (theirs && $0.place == .terminal) } ?? false }

    /// A click on a running task: to its terminal when it is in one of the person's own, else `here`.
    func go(_ task: String, else here: @escaping () -> Void) {
        if Self.testing { return here() }
        Task { @MainActor in
            // Not looked at while the main window is closed (the mini window); those who use the desktop app do not wait for it.
            if homeIsTerminal(), !looked || TerminalDock.shared.main?.isVisible != true { await look() }
            guard away(task), let s = sessions[task] else { return here() }
            // A second click while the first one is still opening it.
            if let at = going[task], at.timeIntervalSinceNow > -4 { return }
            going[task] = .now
            let theirs = theirs, fresh = s.ours && !seen.contains(s.id)
            let way = await Task.detached { TheirTerminal.way(s, Processes.now(), theirs: theirs, fresh: fresh) }.value
            let ok = switch way {
            case .front(let seat): await TheirTerminal.front(seat)
            case .open: await TheirTerminal.open(s)
            case .no: false
            }
            // Sent to their own terminal: this click counts as looking
            if ok { seen.insert(s.id); TerminalDock.shared.store?.markSeen(task) } else { going[task] = nil; here() }
        }
    }
    func group(_ g: Int) -> Group? { groups.first { $0.id == g } }
    func tabs(_ g: Int) -> [String] { group(g)?.tabs.filter(has) ?? [] }
    func home(_ task: String) -> Int? { groups.first { $0.tabs.contains(task) }?.id }

    /// Every tab open, the windows dragged out included: the number at "Terminal".
    var count: Int { groups.reduce(0) { $0 + $1.tabs.filter(has).count } }
    /// Running in the background with no tab open here (closed by hand).
    var unopened: [String] {
        sessions.keys.filter { has($0) && home($0) == nil }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
    /// What runs was read at least once: before that no tab does not mean none.
    private(set) var looked = false
    /// The next terminal shown leaves the keyboard where it is (shown for something that just came in).
    @ObservationIgnored var quiet: Bool { Date.now < quietUntil }
    @ObservationIgnored private var quietUntil = Date.distantPast
    /// What shows in the next moment came by itself: what is being written on the left goes on there.
    func quietly() { quietUntil = .now + 1 }

    /// The order as dragged is kept between runs; everything starts in the block again.
    private func keep() {
        if Self.testing { return }
        UserDefaults.standard.set(groups.flatMap(\.tabs), forKey: "dock.tabs")
        UserDefaults.standard.set(Date.now, forKey: "dock.tabsAt")
    }

    /// Tasks that went leave their strips, new ones join the block's at its end.
    private func sync() {
        for i in groups.indices { groups[i].tabs.removeAll { !has($0) } }
        let new = sessions.keys.filter { has($0) && home($0) == nil && !hidden.contains($0) }
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        if !new.isEmpty, expected == nil { quietly() }
        groups[0].tabs += new
        keep()
        settle()
    }

    /// Every strip shows one of its tabs.
    private func settle() {
        for i in groups.indices {
            let tabs = groups[i].tabs.filter(has)
            if let s = groups[i].shown, tabs.contains(s) { continue }
            groups[i].shown = tabs.first
            if let s = groups[i].shown { connect(s) }
        }
    }

    /// Off its strip: the tab to its right is shown, else the one to its left.
    private func take(_ task: String) {
        for i in groups.indices {
            guard let at = groups[i].tabs.firstIndex(of: task) else { continue }
            groups[i].tabs.remove(at: at)
            if groups[i].shown == task {
                groups[i].shown = groups[i].tabs.isEmpty ? nil : groups[i].tabs[min(at, groups[i].tabs.count - 1)]
                if let s = groups[i].shown { connect(s) }
            }
        }
    }

    /// `task` becomes tab number `at` of that strip, and the one shown there.
    func move(_ task: String, to g: Int, at: Int) {
        take(task)
        guard let i = groups.firstIndex(where: { $0.id == g }) else { return }
        groups[i].tabs.insert(task, at: min(max(at, 0), groups[i].tabs.count))
        groups[i].shown = task
        keep()
    }

    /// `task` alone on a strip of its own.
    func split(_ task: String) -> Int {
        take(task)
        let g = next
        next += 1
        groups.append(Group(id: g, tabs: [task], shown: task))
        keep()
        return g
    }

    /// All of a strip's tabs go to another (the block's), after those there.
    func merge(_ g: Int, into k: Int = 0) {
        guard g != 0, g != k, let x = group(g), group(k) != nil else { return }
        groups.removeAll { $0.id == g }
        guard let i = groups.firstIndex(where: { $0.id == k }) else { return }
        groups[i].tabs += x.tabs
        groups[i].shown = x.shown ?? groups[i].shown
        keep()
    }

    func drop(_ g: Int) { if g != 0 { groups.removeAll { $0.id == g } } }

    /// Pictures and tests: these sessions, these tabs open; nothing is started.
    func pose(_ s: [String: Session], tabs: [String], theirs: Bool = false) {
        sessions = s
        self.theirs = theirs
        groups = [Group(id: 0, tabs: tabs, shown: nil)]
    }

    func terminal(_ task: String?) -> ClaudeTerminalView? { live.first { $0.id == task }?.view }

    func start() {
        // Never from the unit tests' host: it is the app, and would join the person's own sessions.
        guard !polling, ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
        polling = true
        // ⌘V with a picture on the clipboard sends Ctrl+V, which is how Claude Code takes pictures in a
        // terminal (the component pastes only text).
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            let cmdV = e.modifierFlags.intersection([.command, .shift, .option, .control]) == .command
                && e.charactersIgnoringModifiers == "v"
            let pb = NSPasteboard.general
            guard cmdV, let t = e.window?.firstResponder as? ClaudeTerminalView, pb.string(forType: .string) == nil,
                  pb.canReadObject(forClasses: [NSImage.self]) else { return e }
            t.send([0x16])
            return nil
        }
        dress()
        // The Mac turned dark or light, or another look picked in CouchShip's settings.
        looks = NSApp.observe(\.effectiveAppearance) { _, _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { Terminals.shared.dress() } }
        }
        Task { @MainActor in
            while true {
                // Another theme picked in Claude Code (`/theme`).
                if Lookup.themeChanged != themeAt { dress() }
                // Only while the window is open: nobody looks at the tabs otherwise.
                if TerminalDock.shared.main?.isVisible == true { await look() }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    /// What runs where, now.
    func look() async {
        guard let next = await Task.detached(operation: { Lookup.sessions() }).value else { return }
        defer { TerminalDock.shared.fit() }
        if !looked { looked = true }
        let home = homeIsTerminal()
        guard next != sessions || home != theirs else { return }
        let here = Set(sessions.keys.filter(has))
        sessions = next
        theirs = home
        for s in next.values { if let a = s.seat { seen.insert(s.id); TheirTerminal.saw(a.app) } }
        guard here != Set(sessions.keys.filter(has)) else { return }
        // Gone and back since (moved to the desktop and back here): its old terminal is of no use.
        for t in here where !has(t) { end(t) }
        sync()
        TerminalDock.shared.sweep()
    }

    /// Opens a task's terminal as soon as there is one; after a while without, its detail opens on the left.
    func expect(_ task: String) {
        expected = task
        hidden.remove(task)
        Task { @MainActor in
            for _ in 0..<24 where expected == task {
                // Put away by hand, the terminals stay away: the number goes up.
                if has(task) { if TerminalDock.shared.putAway { show(task) } else { TerminalDock.shared.open(task) }; break }
                try? await Task.sleep(for: .milliseconds(500))
                await look()
            }
            if expected == task { expected = nil }
        }
    }

    /// Shows a task's terminal, in whichever strip its tab is; a closed one comes back last in the block.
    func show(_ task: String) {
        guard has(task) else { return }
        hidden.remove(task)
        if home(task) == nil { groups[0].tabs.append(task); keep() }
        connect(task)
        if let i = groups.firstIndex(where: { $0.tabs.contains(task) }) { groups[i].shown = task }
        shown = task
    }

    func connect(_ task: String) {
        guard has(task), let session = sessions[task]?.id, !live.contains(where: { $0.id == task }) else { return }
        let v = ClaudeTerminalView(frame: NSRect(x: 0, y: 0, width: 620, height: 560))
        v.font = .monospacedSystemFont(ofSize: 12.5, weight: .regular)
        dress()
        v.wear(dark: dark)
        let end = Ended(task: task)
        v.processDelegate = end
        let (program, args) = Lookup.apart(Lookup.claude, ["attach", String(session.prefix(8))])
        v.startProcess(executable: program, args: args, environment: Lookup.env.map { $0.key + "=" + $0.value }, execName: nil)
        live.append(Live(id: task, view: v, end: end))
    }

    /// Closing a tab only detaches: the session goes on in the background.
    func hide(_ task: String) {
        hidden.insert(task)
        take(task)
        keep()
        end(task)
    }

    /// The terminal went away (detached inside it, or the session stopped): its tab offers to connect again.
    func end(_ task: String) {
        guard let i = live.firstIndex(where: { $0.id == task }) else { return }
        let t = live.remove(at: i)
        t.view.processDelegate = nil
        t.view.terminate()
        t.view.removeFromSuperview()
    }
}

/// What the terminals ask for themselves: what Claude Code runs now, and which task that is.
enum Lookup {
    private static let home = NSHomeDirectory()
    /// Where Claude Code is put: its own installer's place first, then the older one, Homebrew and npm.
    private static let places = ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin"]
    /// Looked for each time: it may be installed after CouchShip started.
    static var claude: String {
        places.map { $0 + "/claude" }.first { FileManager.default.isExecutableFile(atPath: $0) } ?? places[0] + "/claude"
    }

    private static func word(_ key: String, in file: String) -> String? {
        FileManager.default.contents(atPath: home + file)
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?[key] as? String
    }
    /// Whether Claude Code draws for a dark background. Where an older version kept `theme` counts when the
    /// settings have none, as in Claude Code.
    static func darkTheme(app: Bool) -> Bool {
        Ground.dark(theme: word("theme", in: "/.claude/settings.json") ?? word("theme", in: "/.claude.json"), app: app) {
            $0.contains("/") ? nil : word("base", in: "/.claude/themes/\($0).json")
        }
    }
    static var themeChanged: Date? {
        try? FileManager.default.attributesOfItem(atPath: home + "/.claude/settings.json")[.modificationDate] as? Date
    }

    static let env = ["HOME": NSHomeDirectory(), "USER": NSUserName(), "LOGNAME": NSUserName(), "SHELL": "/bin/zsh",
                      "PATH": (places + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":"),
                      "LANG": "en_US.UTF-8", "TERM": "xterm-256color", "COLORTERM": "truecolor", "TMPDIR": NSTemporaryDirectory()]

    /// Started through `couchship-apart` (Apart/main.c), a program answers for itself: when Claude Code reads the
    /// person's Photos or Documents, macOS asks in Claude Code's name, not CouchShip's. Without it, as it is.
    static func apart(_ path: String, _ args: [String], helper: String? = helper) -> (path: String, args: [String]) {
        helper.map { ($0, [path] + args) } ?? (path, args)
    }
    static let helper: String? = {
        let h = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/couchship-apart").path
        return FileManager.default.isExecutableFile(atPath: h) ? h : nil
    }()
    /// Claude Code, run to its end.
    static func runClaude(_ args: [String], cwd: String? = nil) -> (code: Int32, out: String) {
        let (program, all) = apart(claude, args)
        return run(program, all, cwd: cwd)
    }

    /// Runs one command to its end, stopped after `limit` seconds; what it printed, both ways.
    static func run(_ path: String, _ args: [String], cwd: String? = nil, limit: Double = 20) -> (code: Int32, out: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.environment = env
        if let cwd, FileManager.default.fileExists(atPath: cwd) { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
        let out = Pipe()
        p.standardOutput = out
        p.standardError = out
        p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return (-1, "") }
        let stop = DispatchWorkItem { p.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + limit, execute: stop)
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        stop.cancel()
        return (p.terminationStatus, String(decoding: data, as: UTF8.self))
    }

    /// The last words a command printed, without the terminal's colours.
    static func plain(_ s: String) -> String {
        s.replacingOccurrences(of: "\u{1B}\\[[0-9;?]*[A-Za-z]", with: "", options: .regularExpression)
            .split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.suffix(2).joined(separator: " ")
    }

    private static func agents() -> [[String: Any]]? {
        let r = runClaude(["agents", "--json"])
        return try? JSONSerialization.jsonObject(with: Data(r.out.utf8)) as? [[String: Any]]
    }

    /// Task id → its session, from the core's own book (read only) and what Claude says runs now. A task
    /// with several sessions: the one running here, else the one last heard of. nil when it could not be
    /// read this time: what was known stays.
    static func sessions() -> [String: Session]? {
        // Since 2026-12-04 the core keeps the windows and their folders a row each (store.rs `ROWS`); the
        // part itself says only "rows". Read from where they are, the old whole part as before
        // (no tab came for any task started from a phone).
        guard let list = agents(),
              let ws = (part("ledger")?["windows"] as? [[String: Any]]) ?? rows("ledger/windows").map({ $0.compactMap { $0.1 as? [String: Any] } })
        else { return nil }
        let dirs = (part("dirs") as [String: Any]?) ?? rows("dirs").map { Dictionary($0.map { ($0.0, $0.1) }, uniquingKeysWith: { a, _ in a }) } ?? [:]
        let running = Processes.now()
        var live: [String: [String: Any]] = [:]
        for a in list { if let id = a["sessionId"] as? String { live[id] = a } }
        let ours = Set((part("desktop") as? [String: Any])?["ours"] as? [String] ?? [])
        var m: [String: (rank: Int, at: Double, s: Session)] = [:]
        for w in ws {
            guard let id = w["id"] as? String, let t = w["task_id"] as? String else { continue }
            let a = live[id]
            let at = (w["last_activity"] as? NSNumber)?.doubleValue ?? 0
            let pid = (a?["pid"] as? NSNumber)?.int32Value
            let back = a?["kind"] as? String == "background"
            let place: Session.Place = a == nil ? .resting : back ? .terminal : .elsewhere
            guard let cwd = a?["cwd"] as? String ?? dirs[id] as? String else { continue }
            // Not running: the desktop app puts a window away when it is left alone, its conversation is still there.
            let rank = back ? 3 : a != nil ? 2 : w["state"] as? String == "open" ? 1 : 0
            if let x = m[t], (x.rank, x.at) >= (rank, at) { continue }
            m[t] = (rank, at, Session(id: id, cwd: cwd, pid: pid, busy: a?["status"] as? String == "busy", place: place,
                                         ours: ours.contains(id), seat: back ? running.attached(id) : pid.flatMap(running.seat)))
        }
        return m.mapValues(\.s)
    }

    /// The rows of a part kept a row each (`rows` table: part, id, at, json): `(id, item)` in their order.
    /// nil when it could not be read.
    private static func rows(_ name: String) -> [(String, Any)]? {
        let path = CoreLauncher.dataDir.appendingPathComponent("core.sqlite").path
        var db: OpaquePointer?
        guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { sqlite3_close(db); return nil }
        defer { sqlite3_close(db) }
        sqlite3_busy_timeout(db, 1500)
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT id, json FROM rows WHERE part=?1 ORDER BY at", -1, &st, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(st) }
        sqlite3_bind_text(st, 1, name, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        var out: [(String, Any)] = []
        while sqlite3_step(st) == SQLITE_ROW {
            guard let i = sqlite3_column_text(st, 0), let j = sqlite3_column_text(st, 1),
                  let v = try? JSONSerialization.jsonObject(with: Data(String(cString: j).utf8), options: .fragmentsAllowed) else { continue }
            out.append((String(cString: i), v))
        }
        return out
    }

    private static func part(_ name: String) -> [String: Any]? {
        let path = CoreLauncher.dataDir.appendingPathComponent("core.sqlite").path
        var db: OpaquePointer?
        guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { sqlite3_close(db); return nil }
        defer { sqlite3_close(db) }
        sqlite3_busy_timeout(db, 1500)
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT json FROM parts WHERE name='\(name)'", -1, &st, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(st) }
        guard sqlite3_step(st) == SQLITE_ROW, let c = sqlite3_column_text(st, 0) else { return nil }
        return try? JSONSerialization.jsonObject(with: Data(String(cString: c).utf8)) as? [String: Any]
    }
}

/// Holds whichever terminal is shown; the terminals themselves live in `Terminals`.
struct TerminalBox: NSViewRepresentable {
    let view: ClaudeTerminalView
    /// Whether this is the place the terminal is in now: the one it just left is still drawn once
    /// more and must not take it back (2026-12-02: blank after being dragged out).
    let stamp: Int
    let mine: () -> Bool
    /// A file dropped on the terminal puts its path in, as in Terminal.
    final class Box: NSView {
        override init(frame: NSRect) { super.init(frame: frame); clipsToBounds = true; registerForDraggedTypes([.fileURL]) }
        required init?(coder: NSCoder) { fatalError() }
        override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
        override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
            guard let t = subviews.first as? ClaudeTerminalView,
                  let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self]) as? [URL], !urls.isEmpty else { return false }
            t.send(txt: urls.map { $0.path.replacingOccurrences(of: " ", with: "\\ ") }.joined(separator: " ") + " ")
            return true
        }
        override func layout() {
            super.layout()
            // While things move the text keeps its lines, held at the top left; laid out once after.
            for v in subviews where v.frame != bounds {
                if TerminalDock.shared.frozen, v.frame.width > 50 {
                    v.setFrameOrigin(NSPoint(x: 0, y: bounds.height - v.frame.height))
                } else {
                    v.frame = bounds
                }
            }
        }
    }
    func makeNSView(context: Context) -> Box { let b = Box(); if mine() { put(b) }; return b }
    func updateNSView(_ b: Box, context: Context) { if mine(), b.subviews.first !== view { put(b) } }
    private func put(_ b: Box) {
        b.subviews.forEach { $0.removeFromSuperview() }
        view.removeFromSuperview()
        if b.bounds.width > 50, !TerminalDock.shared.frozen { view.frame = b.bounds }
        b.addSubview(view)
        b.needsLayout = true
        view.needsDisplay = true
        if !Terminals.shared.quiet { DispatchQueue.main.async { view.window?.makeFirstResponder(view) } }
    }
}
