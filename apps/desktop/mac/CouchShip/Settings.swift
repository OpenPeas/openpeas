// Settings data and the bits the app does itself: the
// core's `settings` read for the pages; the global hotkey (Carbon RegisterEventHotKey, no
// Accessibility permission needed); launch at login (SMAppService); uninstall's six rows.

import AppKit
import Carbon.HIToolbox
import ServiceManagement

extension JSON {
    static func parse(_ text: String) -> JSON {
        (try? UIState.decoder.decode(JSON.self, from: Data(text.utf8))) ?? .null
    }
}

/// The settings as the core keeps them.
struct Prefs {
    enum Plugin: Equatable { case ok, old, unknown }
    let raw: JSON
    init(_ raw: JSON) { self.raw = raw }

    var notifications: Bool { raw["notifications"].bool ?? true }
    var daily: Bool { raw["daily"].bool ?? false }
    var dailyTime: String { raw["daily_time"].string ?? "07:30" }
    var retentionDays: Int { raw["retention_days"].int ?? 30 }
    var pinned: Bool { raw["pinned"].bool ?? false }
    var launchAtLogin: Bool { raw["launch_at_login"].bool ?? false }
    var hotkey: String? { raw["hotkey"].string }
    var keepAwake: Bool { raw["keep_awake"].bool ?? true }
    /// The system would not keep the Mac awake.
    var keepAwakeRefused: Bool { raw["keep_awake_refused"].bool ?? false }
    /// "Off" (0) and the days the conversation history may be kept (Conversation history, formerly "Work log").
    static let retentionChoices = [0, 7, 30, 90]
    /// The settings list's summary for Conversation history.
    static func recordsSummary(_ days: Int) -> String { days == 0 ? L("set.recordsOff") : L("set.keepDays %lld", days) }
    /// Where the person uses Claude, `desktop` or `terminal`, as the core sees it; `homePicked` when
    /// they set it themselves.
    var home: String { raw["home"].string ?? "terminal" }
    var homePicked: Bool { raw["home_picked"].bool ?? false }
    var presenceQuiet: Bool { raw["presence_quiet"].bool ?? true }
    var coreVersion: String { raw["about"]["core_version"].string ?? "" }
    var claudeVersion: String? { raw["about"]["claude_version"].string }
    var pluginVersion: String? { raw["about"]["plugin_version"].string }
    var pluginState: Plugin { Self.plugin(window: pluginVersion, bundled: raw["about"]["plugin_bundled"].string) }
    var uninstall: JSON { raw["uninstall"] }

    /// The plugin the windows run against the one in the app: older means a window needs reopening.
    static func plugin(window: String?, bundled: String?) -> Plugin {
        guard let w = window else { return .unknown }
        guard let b = bundled else { return .ok }
        return w.compare(b, options: .numeric) == .orderedAscending ? .old : .ok
    }
}

/// A global shortcut, stored as text (`cmd+shift+k`).
struct Hotkey: Equatable {
    let keyCode: UInt32
    let modifiers: UInt32
    let key: String

    private static let keys: [String: Int] = {
        var m: [String: Int] = ["space": kVK_Space, "tab": kVK_Tab, "return": kVK_Return, "escape": kVK_Escape]
        let letters: [(String, Int)] = [("a", kVK_ANSI_A), ("b", kVK_ANSI_B), ("c", kVK_ANSI_C), ("d", kVK_ANSI_D), ("e", kVK_ANSI_E),
            ("f", kVK_ANSI_F), ("g", kVK_ANSI_G), ("h", kVK_ANSI_H), ("i", kVK_ANSI_I), ("j", kVK_ANSI_J), ("k", kVK_ANSI_K),
            ("l", kVK_ANSI_L), ("m", kVK_ANSI_M), ("n", kVK_ANSI_N), ("o", kVK_ANSI_O), ("p", kVK_ANSI_P), ("q", kVK_ANSI_Q),
            ("r", kVK_ANSI_R), ("s", kVK_ANSI_S), ("t", kVK_ANSI_T), ("u", kVK_ANSI_U), ("v", kVK_ANSI_V), ("w", kVK_ANSI_W),
            ("x", kVK_ANSI_X), ("y", kVK_ANSI_Y), ("z", kVK_ANSI_Z), ("0", kVK_ANSI_0), ("1", kVK_ANSI_1), ("2", kVK_ANSI_2),
            ("3", kVK_ANSI_3), ("4", kVK_ANSI_4), ("5", kVK_ANSI_5), ("6", kVK_ANSI_6), ("7", kVK_ANSI_7), ("8", kVK_ANSI_8), ("9", kVK_ANSI_9)]
        for (k, v) in letters { m[k] = v }
        return m
    }()
    private static let mods: [(String, Int, String)] = [("cmd", cmdKey, "⌘"), ("shift", shiftKey, "⇧"), ("opt", optionKey, "⌥"), ("ctrl", controlKey, "⌃")]

    init?(text: String) {
        let parts = text.lowercased().split(separator: "+").map(String.init)
        guard let last = parts.last, let code = Self.keys[last], parts.count >= 2 else { return nil }
        var m = 0
        for p in parts.dropLast() {
            guard let x = Self.mods.first(where: { $0.0 == p || (p == "alt" && $0.0 == "opt") }) else { return nil }
            m |= x.1
        }
        keyCode = UInt32(code)
        modifiers = UInt32(m)
        key = last
    }

    /// From a key press while recording.
    init?(event: NSEvent) {
        guard let name = Self.keys.first(where: { $0.value == Int(event.keyCode) })?.key else { return nil }
        var parts: [String] = []
        let f = event.modifierFlags
        if f.contains(.command) { parts.append("cmd") }
        if f.contains(.shift) { parts.append("shift") }
        if f.contains(.option) { parts.append("opt") }
        if f.contains(.control) { parts.append("ctrl") }
        self.init(text: (parts + [name]).joined(separator: "+"))
    }

    var text: String {
        (Self.mods.filter { modifiers & UInt32($0.1) != 0 }.map(\.0) + [key]).joined(separator: "+")
    }

    /// As the Mac writes shortcuts: ⌃⌥⇧⌘ then the key.
    var display: String {
        let order = ["ctrl", "opt", "shift", "cmd"]
        let syms = order.compactMap { n in Self.mods.first { $0.0 == n && modifiers & UInt32($0.1) != 0 }?.2 }
        let k = key == "space" ? L("key.space") : key == "tab" ? "⇥" : key == "return" ? "↩" : key == "escape" ? "⎋" : key.uppercased()
        return syms.joined() + k
    }

    /// Combinations the system itself uses (DSetHotkey): refused. Others' apps can't be checked.
    /// Compared by key and modifiers, not by spelling: `text` writes modifiers in its own order
    /// (cmd, shift, opt, ctrl), so a list entry like "ctrl+cmd+q" never matched as text.
    var systemTaken: Bool {
        Self.taken.contains { $0.keyCode == keyCode && $0.modifiers == modifiers }
    }
    private static let taken: [Hotkey] = [
        "cmd+space", "ctrl+space", "cmd+opt+space", "cmd+tab", "cmd+shift+tab", "cmd+q", "cmd+w", "cmd+h", "cmd+m",
        "cmd+shift+3", "cmd+shift+4", "cmd+shift+5", "cmd+opt+escape", "ctrl+cmd+q", "cmd+shift+q",
    ].compactMap { Hotkey(text: $0) }
}

/// The registered global shortcut; pressing it runs `action` (the same as clicking the menu bar icon).
@MainActor
final class HotkeyCenter {
    static let shared = HotkeyCenter()
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?
    var action: () -> Void = {}

    func set(_ key: Hotkey?) {
        if let ref { UnregisterEventHotKey(ref) }
        ref = nil
        guard let key else { return }
        if handler == nil {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
                Task { @MainActor in HotkeyCenter.shared.action() }
                return noErr
            }, 1, &spec, nil, &handler)
        }
        let id = EventHotKeyID(signature: OSType(0x4353_4850), id: 1)   // 'CSHP'
        RegisterEventHotKey(key.keyCode, key.modifiers, id, GetApplicationEventTarget(), 0, &ref)
    }
}

/// Launch at login ("General"): the app itself, registered with the system.
enum LoginItem {
    private static let doneKey = "couchship.login.auto"
    /// On by itself, once: when the first steps are over, or after an
    /// update where it never was. Turned off after that, here or in System Settings, it stays off.
    enum Auto { case no, done, turnOn }
    static func auto(done: Bool, status: SMAppService.Status, screen: String, path: String, test: Bool) -> Auto {
        if done || test || screen.isEmpty || screen == "checking" || screen.hasPrefix("APD") { return .no }
        // A development build, or one not put away yet, would start from the wrong place at login.
        guard path.hasPrefix("/Applications/") || path.hasPrefix(NSHomeDirectory() + "/Applications/") else { return .no }
        // Turned off in System Settings, or already on: that is an answer too.
        return status == .enabled || status == .requiresApproval ? .done : .turnOn
    }
    private static let testing = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil || ProcessInfo.processInfo.environment["COUCHSHIP_DATA_DIR"] != nil
    @MainActor static func turnOnOnce(_ store: StateStore, screen: String) {
        switch auto(done: UserDefaults.standard.bool(forKey: doneKey), status: SMAppService.mainApp.status, screen: screen, path: Bundle.main.bundlePath, test: testing) {
        case .no: return
        case .done: UserDefaults.standard.set(true, forKey: doneKey)
        case .turnOn:
            UserDefaults.standard.set(true, forKey: doneKey)
            _ = set(true)
            store.act(["type": "setLaunchAtLogin", "on": on])
        }
    }
    /// Switched by hand: never touched by itself again.
    static func chosen() { UserDefaults.standard.set(true, forKey: doneKey) }
    static var on: Bool { SMAppService.mainApp.status == .enabled }
    /// Returns an error to show, or nil. A test drawing the last uninstall screen would take the
    /// installed app out of the login items (it did, 2026-12-03): nothing is touched there.
    static func set(_ on: Bool) -> String? {
        if testing { return nil }
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}

/// One row of the uninstall screens.
struct UninstallRow: Identifiable, Equatable {
    enum State: Equatable { case waiting, running, ok, failed(String), notDone }
    let id: String
    let state: State

    static let order = ["plugin", "hook", "settings", "account", "data", "login"]

    /// The core's steps (`settings.uninstall`) plus the app's own last one, the login item.
    static func rows(_ u: JSON, login: State? = nil) -> [UninstallRow] {
        let done = Dictionary(u["steps"].array.compactMap { s -> (String, JSON)? in s["step"].string.map { ($0, s) } }, uniquingKeysWith: { a, _ in a })
        let st = u["state"].string
        var out: [UninstallRow] = []
        var stopped = false
        var runningGiven = false
        for id in order {
            let state: State
            if id == "login" && st == "done" {
                state = login ?? .running
            } else if let s = done[id] {
                if s["ok"].bool == true { state = .ok } else { state = .failed(s["error"].string ?? ""); stopped = true }
            } else if stopped || st == "stopped" {
                state = .notDone
            } else if st == "running" && !runningGiven {
                state = .running
                runningGiven = true
            } else {
                state = .waiting
            }
            if case .failed = state { stopped = true }
            out.append(UninstallRow(id: id, state: state))
        }
        return out
    }

    /// The core's three Claude Code steps (the link, the setting it added, the restored settings
    /// file) read as one thing to a person: shown as one row, `claude`.
    static let claudeSteps: Set<String> = ["plugin", "hook", "settings"]

    static func display(_ rows: [UninstallRow]) -> [UninstallRow] {
        let parts = rows.filter { claudeSteps.contains($0.id) }.map(\.state)
        guard !parts.isEmpty else { return rows }
        let state: State
        if let f = parts.first(where: { if case .failed = $0 { true } else { false } }) {
            state = f
        } else if parts.contains(.running) {
            state = .running
        } else if parts.allSatisfy({ $0 == .ok }) {
            state = .ok
        } else if parts.contains(.notDone) {
            state = .notDone
        } else if parts.contains(.ok) {
            state = .running   // part of it done, the rest next
        } else {
            state = .waiting
        }
        return [UninstallRow(id: "claude", state: state)] + rows.filter { !claudeSteps.contains($0.id) }
    }

    /// The small line under a row: what it means for the person.
    static func sub(_ id: String) -> String? {
        switch id {
        case "claude": L("un.sub.claude")
        case "account": L("un.sub.account")
        case "data": L("un.sub.data")
        default: nil
        }
    }
}
