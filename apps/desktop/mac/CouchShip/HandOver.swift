// Syncing to where the user normally works: for people who use the Claude desktop app, new tasks started from CouchShip and the phone are handed to the desktop app
// and stay there. As soon as one is sent the desktop app has it: the first round is handed over at the start (the core then wakes it to continue in the desktop app),
// and when no desktop window can be woken, the first round is handed over after it finishes, as before. The core says what to hand over (`settings.hand_over`); this only does it:
// `claude stop` then `claude --desktop --resume <session>` (it needs a real terminal to run, so the system's script gives it one).
// While handing over, the Claude window jumps to that conversation (there is no official way to avoid it); it also hands over while the user is in the Claude window (it used to wait until they switched away),
// and puts the app that was in front back in front afterwards.

import AppKit
import SwiftUI

/// A task's session, where it is now.
struct Session: Equatable, Sendable {
    /// `resting`: not running, as a desktop session put away; `elsewhere`: any other running one.
    enum Place: Sendable { case terminal, resting, elsewhere }
    let id: String
    let cwd: String
    let pid: Int32?
    let busy: Bool
    let place: Place
    /// Started by CouchShip itself, here or from the phone (the core's book): its terminal may come up
    /// by itself; what runs on a schedule does not.
    var ours = false
    /// Open in a terminal of the person's own (TheirTerminal.swift): not shown here a second time.
    var seat: Seat?
}

@MainActor
final class HandOver {
    static let shared = HandOver()
    static let claudeApp = "com.anthropic.claudefordesktop"
    private var started = false

    struct Item: Equatable { let window: String; let cwd: String }

    static func items(_ settings: JSON) -> [Item] {
        settings["hand_over"].array.compactMap { x in
            guard let w = x["window"].string, let c = x["cwd"].string else { return nil }
            return Item(window: w, cwd: c)
        }
    }

    /// The Claude desktop app is on this Mac: otherwise there is nothing to ask.
    static var hasClaudeApp: Bool { NSWorkspace.shared.urlForApplication(withBundleIdentifier: claudeApp) != nil }

    /// Which one to hand over now. Only while the app runs
    /// (also while it is the one in use), and not the terminal being looked at here.
    static func pick(_ items: [Item], running: Bool, reading: String?) -> Item? {
        guard running else { return nil }
        return items.first { $0.window != reading }
    }

    func start(_ store: StateStore) {
        // Never from the unit tests' host: it is the app, and would move the person's own tasks.
        guard !started, ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
        started = true
        Task { @MainActor in
            while true {
                // Every second: a new task waits for this, the person looking at the app for it.
                try? await Task.sleep(for: .seconds(1))
                await step(store)
            }
        }
    }

    private func step(_ store: StateStore) async {
        let items = Self.items(store.ui.settings)
        guard !items.isEmpty else { return }
        let ws = NSWorkspace.shared
        let front = ws.frontmostApplication
        let reading = NSApp.isActive ? Terminals.shared.shown.flatMap { Terminals.shared.sessions[$0]?.id } : nil
        let running = !NSRunningApplication.runningApplications(withBundleIdentifier: Self.claudeApp).isEmpty
        guard let x = Self.pick(items, running: running, reading: reading) else { return }
        // Told first, and waited for: the session's end that `claude stop` brings is the handover, not a
        // closed window (every new task read “The window is not open” for about a second).
        if let body = try? JSONSerialization.data(withJSONObject: ["type": "handingOver", "window": x.window]) {
            _ = try? await store.client.action(json: body)
        }
        let ok = await Task.detached { () -> Bool in
            guard Lookup.runClaude(["stop", String(x.window.prefix(8))], cwd: x.cwd).code == 0 else { return false }
            let (program, args) = Lookup.apart(Lookup.claude, ["--desktop", "--resume", x.window])
            return Lookup.run("/usr/bin/script", ["-q", "/dev/null", program] + args, cwd: x.cwd, limit: 40).code == 0
        }.value
        store.act(["type": "handedOver", "window": x.window, "ok": ok])
        // The app comes to the front on its own, a moment later.
        for _ in 0..<10 {
            try? await Task.sleep(for: .milliseconds(300))
            guard ws.frontmostApplication?.bundleIdentifier == Self.claudeApp else { continue }
            // `activate()` alone is turned down when we are not the one in front (2026-12-03).
            if front == .current { NSApp.activate(ignoringOtherApps: true) } else if let front, !front.isTerminated, let url = front.bundleURL {
                let c = NSWorkspace.OpenConfiguration()
                c.activates = true
                _ = try? await ws.openApplication(at: url, configuration: c)
            }
            break
        }
        await Terminals.shared.look()
        // The core takes it off the list; not looked at again before it has.
        try? await Task.sleep(for: .seconds(3))
    }
}

/// “Where you use Claude” in Settings › General: told from where the person's windows run (no need for
/// the user to pick), changed here only when that is wrong.
struct PlaceRow: View {
    let store: StateStore
    var body: some View {
        let s = Prefs(store.ui.settings)
        SetRow(title: L("place.title"), note: L(s.home == "desktop" ? "place.desktopNote" : "place.terminalNote")) {
            let now = L(s.home == "desktop" ? "place.desktop" : "place.terminal")
            let auto = s.homePicked ? L("place.auto") : L("place.autoNow %@", now)
            SetMenu(title: L("place.title"), picked: s.homePicked ? now : auto) {
                Picker(L("place.title"), selection: Binding(get: { s.homePicked ? s.home : "" }, set: { store.act($0.isEmpty ? ["type": "setHome"] : ["type": "setHome", "home": $0]) })) {
                    Text(auto).tag("")
                    Text(L("place.desktop")).tag("desktop")
                    Text(L("place.terminal")).tag("terminal")
                }
                .pickerStyle(.inline).labelsHidden()
            }
            .accessibilityIdentifier("home")
        }
    }
}
