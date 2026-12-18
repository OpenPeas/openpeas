// The first-run and devices data (the core's pairing state, `setup`, whose
// field names are camelCase as the Node version had them), and the app's own core: a real install
// starts the core bundled in the app with the official server;
// quitting stops both.

import AppKit
import Foundation

struct Device: Identifiable, Equatable {
    var id: String
    var kind: String
    var label: String
    var status: String
    var access: String?
    var platform: String?
    var lastSeen: Date?
    var joined: Date?
    var checked: Bool
}

struct PairingState: Equatable {
    let raw: JSON
    init(_ raw: JSON) { self.raw = raw }

    var screen: String { raw["screen"].string ?? "checking" }
    var claudeFound: Bool { raw["claude"]["found"].bool ?? false }
    var claudeVersion: String? { raw["claude"]["version"].string }
    var computerName: String { raw["computerName"].string ?? "" }
    /// Our own server and the core still say CouchShip; people see the name it has now. A server of one's own keeps its name.
    var serverName: String {
        let n = raw["server"]["name"].string ?? raw["server"]["url"].string ?? ""
        return ["CouchShip", "CouchShip 官方"].contains(n) ? n.replacingOccurrences(of: "CouchShip", with: "OpenPeas") : n  // zh-ok: old official server name
    }
    var serverURL: String { raw["server"]["url"].string ?? "" }
    var official: Bool { raw["server"]["official"].bool ?? true }
    var codePayload: String? { raw["code"]["payload"].string }
    /// What the QR shows (`https://couchship.com/pair#cs1:…`), the bare code for an older core.
    var codeLink: String? { raw["code"]["link"].string ?? codePayload }
    var codeError: String? { raw["codeError"].string }
    var joinedEmail: String? { raw["joined"]["email"].string }
    var joinedPhone: String { raw["joined"]["phoneLabel"].string ?? "" }
    var accountEmail: String? { raw["accountEmail"].string }
    var requireApproval: Bool { raw["requireApproval"].bool ?? true }
    /// Used on this computer without a phone.
    var phoneLater: Bool { raw["phoneLater"].bool ?? false }
    /// No phone can reach this computer: used without one, or the account's last phone was removed. “No phone yet” and the “Connect” entries show. The same rule as the core's
    /// `State::no_phone`: devices not read yet is not 「no phone」.
    var noPhone: Bool {
        phoneLater || (screen == "home" && phones.isEmpty && devices.contains { $0.id == selfId })
    }
    var offline: Bool { raw["offline"].bool ?? false }
    var disabled: Bool { raw["accountDisabled"].bool ?? false }
    var selfId: String? { raw["selfId"].string }
    var waitingCount: Int { raw["waitingCount"].int ?? 0 }

    func download(_ platform: String) -> String? { raw["server"]["downloads"][platform].string }

    var others: [Device] {
        raw["joined"]["others"].array.map { o in
            Device(id: o["phone_device_id"].string ?? o["id"].string ?? "", kind: "phone",
                   label: o["phone_label"].string ?? o["label"].string ?? "", status: "active", access: nil, platform: nil,
                   lastSeen: ISO.date(o["last_seen_at"].string), joined: nil, checked: o["checked"].bool ?? true)
        }
    }

    var devices: [Device] {
        raw["devices"].array.compactMap { d in
            guard let id = d["id"].string, d["status"].string != "revoked" else { return nil }
            return Device(id: id, kind: d["kind"].string ?? "phone", label: d["label"].string ?? "", status: d["status"].string ?? "",
                          access: d["access"].string, platform: d["platform"].string, lastSeen: ISO.date(d["last_seen_at"].string),
                          joined: ISO.date(d["joined_at"].string ?? d["created_at"].string), checked: false)
        }
    }
    var phones: [Device] { devices.filter { $0.kind == "phone" } }
    var otherPcs: [Device] { devices.filter { $0.kind == "pc" && $0.id != selfId } }
    var pcCount: Int { devices.filter { $0.kind == "pc" }.count }
}

/// APN3: a phone asking to use this computer, with the check digits.
struct AskState: Equatable {
    let raw: JSON
    var present: Bool { !raw.isNull && raw["request_id"].string != nil }
    var id: String { raw["request_id"].string ?? "" }
    var phone: String { raw["phone_label"].string ?? "" }
    var method: String? { raw["login_method"].string ?? raw["method"].string }
    var checkState: String { raw["check"]["state"].string ?? "none" }
    var code: String? { raw["check"]["code"].string }
}

enum PairText {
    /// APD4's line: the account and who scanned, only the parts known; nil when
    /// neither is (the title“Connected”says it all).
    static func connected(email: String?, phone: String) -> (title: String, sub: String?)? {
        let email = email.flatMap { $0.isEmpty ? nil : $0 }
        let phone = phone.isEmpty ? nil : L("apd4.scannedBy %@", phone)
        if let email { return (L("apd4.inAccount %@", email), phone) }
        if let phone { return (phone, nil) }
        return nil
    }

    static func lastSeen(_ d: Date?, now: Date = .now) -> String {
        guard let d else { return L("dev.neverOnline") }
        let m = Int(now.timeIntervalSince(d) / 60)
        if m < 60 { return L("dev.onlineNow") }
        if m < 60 * 24 { return L("dev.onlineHAgo %lld", m / 60) }
        return L("dev.onlineDAgo %lld", m / 60 / 24)
    }
    static func access(_ a: String?) -> String {
        switch a ?? "none" {
        case "active": L("dev.canUse")
        case "waiting": L("dev.waitingYou")
        default: L("dev.notAllowed")
        }
    }
    static func platform(_ p: String?) -> String {
        switch p {
        case "ios": "iPhone"
        case "android": L("dev.android")
        case "macos": "Mac"
        default: p ?? "—"
        }
    }
    /// The login method inside a sentence: Chinese puts spaces only around Latin words
    /// (“Sign in with Apple”“Sign in with email”), so the word carries its own spaces.
    static func method(_ m: String?) -> String {
        switch m {
        case "apple": L("dev.methodLatin %@", "Apple")
        case "google": L("dev.methodLatin %@", "Google")
        default: L("dev.email")
        }
    }
}

/// Starts the core inside the app when nothing answers on the socket (a real install).
/// When to start the background again after it exited (explain.core2): only after a failure
/// (a non-zero exit or a crash; Quit and Uninstall exit cleanly), never while the app quits, after
/// 1, 2, 4 … up to 60 s; a core that ran a minute or more was working, so the wait starts over.
struct CoreRestart {
    var stopping = false
    private var failures = 0

    mutating func after(status: Int32, crashed: Bool, ranFor: TimeInterval) -> TimeInterval? {
        guard !stopping, crashed || status != 0 else { return nil }
        if ranFor >= 60 { failures = 0 }
        defer { failures += 1 }
        return min(60, pow(2, Double(failures)))
    }
}

enum CoreLauncher {
    static let officialServer = "https://api.couchship.com"
    @MainActor static var restart = CoreRestart()

    /// The app is quitting or uninstalling: the core's exit is expected.
    @MainActor static func stopping() { restart.stopping = true }

    /// The PATH a login shell of the person's own shell gives (nil if it can't be read in 5 s).
    static func loginPath() -> String? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let p = Process()
        // The person's own shell files run here: what they read is theirs, not CouchShip's.
        let (program, args) = Lookup.apart(shell, ["-lc", "printf %s \"$PATH\""])
        p.executableURL = URL(fileURLWithPath: program)
        p.arguments = args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let deadline = Date().addingTimeInterval(5)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { p.terminate(); return nil }
        let s = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        return s.isEmpty ? nil : s
    }

    /// Not in development (COUCHSHIP_DATA_DIR brings its own core) and not as the unit tests' host
    /// app (seen 2026-11-16: a test run started a real-install core).
    static func shouldLaunch(env: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
        // Never from the unit-test host: it is the app, launched without COUCHSHIP_DATA_DIR.
        env["COUCHSHIP_DATA_DIR"] == nil && UserDefaults.standard.string(forKey: "CouchShipDataDir") == nil
            && env["XCTestConfigurationFilePath"] == nil && env["XCTestBundlePath"] == nil
            && env["XCTestSessionIdentifier"] == nil
    }

    static var dataDir: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/CouchShip")
    }

    /// The core's config (crates/core/src/daemon.rs `Config`).
    static func config(dataDir: URL, market: URL, label: String) -> Data {
        let v: [String: Any] = [
            "data_dir": dataDir.path,
            "pairing": ["server": officialServer],
            "label": label,
            "plugin_market": market.path,
        ]
        return (try? JSONSerialization.data(withJSONObject: v, options: [.prettyPrinted, .sortedKeys])) ?? Data()
    }

    /// Writes the config once (a server chosen later is kept by the core's own pairing store) and
    /// starts `Contents/MacOS/couchship-core run --config …`. The core outlives a UI crash; quitting
    /// asks it to stop (`quit`).
    @MainActor static func launch() {
        guard shouldLaunch(), !restart.stopping else { return }
        let fm = FileManager.default
        let dir = dataDir
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let cfg = dir.appendingPathComponent("config.json")
        if !fm.fileExists(atPath: cfg.path) {
            let market = Bundle.main.resourceURL!.appendingPathComponent("plugin")
            // The system's computer name, else“My Mac”in the app's language.
            let label = Host.current().localizedName.flatMap { $0.isEmpty ? nil : $0 } ?? L("pc.myMac")
            try? config(dataDir: dir, market: market, label: label).write(to: cfg)
        }
        let core = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/couchship-core")
        guard fm.isExecutableFile(atPath: core.path) else { return }
        let p = Process()
        p.executableURL = core
        p.arguments = ["run", "--config", cfg.path]
        // An app opened from Finder has only the system PATH; `claude` usually lives in the
        // person's own (~/.local/bin, Homebrew): take the login shell's (`no_claude`).
        var env = ProcessInfo.processInfo.environment
        if let path = loginPath() { env["PATH"] = path }
        p.environment = env
        let log = dir.appendingPathComponent("core.log")
        if !fm.fileExists(atPath: log.path) { fm.createFile(atPath: log.path, contents: nil) }
        if let h = try? FileHandle(forWritingTo: log) {
            h.seekToEndOfFile()
            p.standardOutput = h
            p.standardError = h
        }
        let started = Date()
        p.terminationHandler = { proc in
            let status = proc.terminationStatus
            let crashed = proc.terminationReason == .uncaughtSignal
            Task { @MainActor in
                guard let wait = restart.after(status: status, crashed: crashed, ranFor: Date().timeIntervalSince(started)) else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + wait) { launch() }
            }
        }
        try? p.run()
    }
}
