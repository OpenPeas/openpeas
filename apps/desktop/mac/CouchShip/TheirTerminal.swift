// The person's own terminal: a task shows in only one place. One already open in their own terminal is not put again
// on the right; a click jumps to that terminal. For people who normally use a terminal, no terminal goes on the right at all, and a background task opens in their terminal only when clicked.
// Finding "where it is open" uses only the system process table (ps): `claude attach <id>` and a directly started claude show which terminal they are in; ones clicked in from the `claude agents`
// overview keep the process name agents, so which task it is cannot be told, only where the overview is.
// Jumping to a specific tab means asking "Terminal" and iTerm2 themselves (the system asks for permission the first time); other apps can only be brought to the front as a whole.

import AppKit

/// Where a session is open outside CouchShip: its terminal's device and the app that terminal is in.
struct Seat: Equatable, Sendable {
    let tty: String
    /// The `.app` folder.
    let app: String
}

/// What runs on this Mac, read once.
struct Processes: Sendable {
    struct One: Equatable, Sendable {
        let pid: Int32, parent: Int32
        /// `/dev/ttys003`, nil when in no terminal.
        let tty: String?
        let args: String
    }
    let all: [Int32: One]
    private let own: Int32

    init(_ text: String, own: Int32 = getpid()) {
        var m: [Int32: One] = [:]
        for l in text.split(separator: "\n") {
            let p = l.split(separator: " ", maxSplits: 3, omittingEmptySubsequences: true)
            guard p.count == 4, let pid = Int32(p[0]), let parent = Int32(p[1]) else { continue }
            m[pid] = One(pid: pid, parent: parent, tty: p[2].hasPrefix("?") ? nil : "/dev/" + p[2],
                         args: p[3].trimmingCharacters(in: .whitespaces))
        }
        all = m
        self.own = own
    }

    static func now() -> Processes { Processes(Lookup.run("/bin/ps", ["-axo", "pid=,ppid=,tty=,args="], limit: 5).out) }

    /// The terminal a process is in, and its app. None: the Claude desktop app, our own terminals, no app found.
    func seat(_ pid: Int32) -> Seat? {
        guard let x = all[pid], let tty = x.tty else { return nil }
        guard let app = app(pid) else { return tmux(pid) }
        return app == Self.ours ? nil : Seat(tty: tty, app: app)
    }

    private static let ours = "CouchShip"

    /// The outermost `.app` a process runs in, up its parents. Helpers other apps keep in a Library folder
    /// do not count, iTerm2's server does: its terminals go on below it when iTerm2 itself restarts.
    private func app(_ pid: Int32) -> String? {
        var p = pid
        for _ in 0..<20 {
            if p == own { return Self.ours }
            guard p > 1, let x = all[p] else { return nil }
            if x.args.contains("/iTermServer"), let it = all.values.first(where: { $0.args.contains("/iTerm.app/Contents/MacOS/iTerm2") }) {
                return Self.folder(it.args)
            }
            if let f = Self.folder(x.args) { return f.hasSuffix("/CouchShip.app") ? Self.ours : f }
            p = x.parent
        }
        return nil
    }

    static func folder(_ args: String) -> String? {
        guard args.hasPrefix("/"), let r = args.range(of: ".app/") else { return nil }
        let f = String(args[..<r.lowerBound]) + ".app"
        // A path given to some other command is not the app it runs in.
        return f.contains("/Library/") || f.contains(" /") ? nil : f
    }

    /// Inside tmux the programs hang under its server, in no app: the terminal tmux itself shows in.
    private func tmux(_ pid: Int32) -> Seat? {
        func named(_ x: One) -> Bool { x.args.split(separator: " ").first.map { $0 == "tmux" || $0 == "tmux:" || $0.hasSuffix("/tmux") } ?? false }
        var p = pid, inside = false
        for _ in 0..<20 {
            guard p > 1, let x = all[p] else { break }
            if named(x) { inside = true; break }
            p = x.parent
        }
        guard inside else { return nil }
        for x in all.values.sorted(by: { $0.pid > $1.pid }) where named(x) {
            if let tty = x.tty, let a = app(x.pid), a != Self.ours { return Seat(tty: tty, app: a) }
        }
        return nil
    }

    /// The words after `claude`, when that is what runs (`/u/me/.local/bin/claude attach 1a2b3c4d`).
    private static func claude(_ args: String) -> [Substring]? {
        let w = args.split(separator: " ")
        guard let i = w.firstIndex(where: { $0 == "claude" || $0.hasSuffix("/claude") }), i <= 1 else { return nil }
        return Array(w[(i + 1)...])
    }

    /// Where someone has this background session open with `claude attach`, not us.
    func attached(_ session: String) -> Seat? {
        let short = session.prefix(8)
        for x in all.values.sorted(by: { $0.pid > $1.pid }) {
            guard let w = Self.claude(x.args), w.first == "attach", w.count > 1, w[1].count >= 8, w[1].prefix(8) == short else { continue }
            if let s = seat(x.pid) { return s }
        }
        return nil
    }

    /// The table of background tasks (`claude agents`) a terminal shows, the latest one opened. A task
    /// entered from it is still this process: which one cannot be told.
    var table: Seat? {
        for x in all.values.sorted(by: { $0.pid > $1.pid }) {
            guard let w = Self.claude(x.args), w.first == "agents", !w.contains("--json") else { continue }
            if let s = seat(x.pid) { return s }
        }
        return nil
    }
}

@MainActor
enum TheirTerminal {
    static let terminal = "com.apple.Terminal", iterm = "com.googlecode.iterm2", ghostty = "com.mitchellh.ghostty"

    /// What a click on a task does.
    enum Way: Equatable {
        case front(Seat)
        /// Opens it in a new window of their terminal.
        case open
        case no
    }

    /// `theirs`: the person works in terminals. `fresh`: CouchShip started it and it was in no terminal yet,
    /// so it cannot be the one entered from the table.
    nonisolated static func way(_ s: Session, _ p: Processes, theirs: Bool, fresh: Bool) -> Way {
        if s.place != .terminal { return s.pid.flatMap(p.seat).map(Way.front) ?? .no }
        if let a = p.attached(s.id) { return .front(a) }
        guard theirs else { return .no }
        if !fresh, let t = p.table { return .front(t) }
        return .open
    }

    /// The terminal app seen last with Claude in it: where a task is opened.
    private static let kept = "terminal.app"
    static func saw(_ app: String) {
        guard let id = Bundle(path: app)?.bundleIdentifier, [terminal, iterm, ghostty].contains(id) else { return }
        if UserDefaults.standard.string(forKey: kept) != id { UserDefaults.standard.set(id, forKey: kept) }
    }

    /// That terminal comes to the front, on its own tab where the app can be asked for it.
    static func front(_ s: Seat) async -> Bool {
        let c = NSWorkspace.OpenConfiguration()
        c.activates = true
        guard (try? await NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: s.app), configuration: c)) != nil else { return false }
        guard let script = script(Bundle(path: s.app)?.bundleIdentifier, tty: s.tty) else { return true }
        // Not allowed, or not found: the app is in front all the same. Long: the system may be asking.
        _ = await Task.detached { Lookup.run("/usr/bin/osascript", ["-e", script], limit: 60) }.value
        return true
    }

    static func script(_ app: String?, tty: String) -> String? {
        guard tty.range(of: "^/dev/ttys[0-9]+$", options: .regularExpression) != nil else { return nil }
        switch app {
        case terminal:
            return """
            tell application id "\(terminal)"
              repeat with w in windows
                try
                  repeat with t in tabs of w
                    if tty of t is "\(tty)" then
                      set selected of t to true
                      if miniaturized of w then set miniaturized of w to false
                      set index of w to 1
                      return "ok"
                    end if
                  end repeat
                end try
              end repeat
            end tell
            """
        case iterm:
            return """
            tell application id "\(iterm)"
              repeat with w in windows
                repeat with t in tabs of w
                  repeat with s in sessions of t
                    if tty of s is "\(tty)" then
                      select w
                      tell t to select
                      tell s to select
                      return "ok"
                    end if
                  end repeat
                end repeat
              end repeat
            end tell
            """
        default: return nil
        }
    }

    /// What the new window runs: the official way into a background session; leaving it, the session goes on.
    nonisolated static func command(_ s: Session, claude: String) -> String {
        func q(_ x: String) -> String { "'" + x.replacingOccurrences(of: "'", with: "'\\''") + "'" }
        let short = String(s.id.prefix(8).filter { $0.isASCII && ($0.isLetter || $0.isNumber) })
        return "#!/bin/zsh -l\nrm -f \"$0\"\ncd \(q(s.cwd)) 2>/dev/null || true\nexec \(q(claude)) attach \(short)\n"
    }

    /// A new window of their terminal with it: a `.command` file, which needs no permission.
    static func open(_ s: Session) async -> Bool {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("couchship-\(s.id.prefix(8)).command")
        guard (try? command(s, claude: Lookup.claude).write(to: file, atomically: true, encoding: .utf8)) != nil,
              (try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)) != nil else { return false }
        let ws = NSWorkspace.shared
        // Only one that says it opens such a file; else the Mac's own.
        let can = Set(ws.urlsForApplications(toOpen: file).compactMap { Bundle(url: $0)?.bundleIdentifier })
        let usual = UserDefaults.standard.string(forKey: kept) ?? terminal
        guard let app = ws.urlForApplication(withBundleIdentifier: can.contains(usual) ? usual : terminal) else { return false }
        let c = NSWorkspace.OpenConfiguration()
        c.activates = true
        return (try? await ws.open([file], withApplicationAt: app, configuration: c)) != nil
    }
}
