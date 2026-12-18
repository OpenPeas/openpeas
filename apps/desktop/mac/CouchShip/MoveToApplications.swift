// First open from Downloads or the dmg: offer to move CouchShip into Applications
//. From there automatic updates can replace it, login start points at
// a place that stays, and the bundled core and plugin keep one path. Asked once per place; a
// development build (DerivedData, or COUCHSHIP_DATA_DIR set) is never asked.

import AppKit

@MainActor
enum MoveToApplications {
    static let declinedKey = "couchship.move.declined"

    /// Whether the app at `path` should offer the move.
    nonisolated static func shouldOffer(path: String, env: [String: String] = ProcessInfo.processInfo.environment,
                                        declined: String? = nil) -> Bool {
        if env["COUCHSHIP_DATA_DIR"] != nil || env["XCTestConfigurationFilePath"] != nil { return false }
        if path.contains("/DerivedData/") || path.contains("/Library/Developer/") || path.contains("/Build/Products/") { return false }
        if path.hasPrefix("/Applications/") || path.contains("/Applications/") { return false }
        return declined != path
    }

    /// Asks, and moves and relaunches on yes. True when this run is ending (moved).
    static func offerIfNeeded() -> Bool {
        let here = Bundle.main.bundleURL
        let declined = UserDefaults.standard.string(forKey: declinedKey)
        guard shouldOffer(path: here.path, declined: declined) else { return false }
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = L("move.title")
        alert.informativeText = L("move.body")
        alert.addButton(withTitle: L("move.yes"))
        alert.addButton(withTitle: L("move.no"))
        guard alert.runModal() == .alertFirstButtonReturn else {
            UserDefaults.standard.set(here.path, forKey: declinedKey)
            return false
        }
        let dest = URL(fileURLWithPath: "/Applications").appendingPathComponent(here.lastPathComponent)
        let fm = FileManager.default
        do {
            if fm.fileExists(atPath: dest.path) { try fm.trashItem(at: dest, resultingItemURL: nil) }
            // Copy, not move: from a mounted dmg the original can't be moved.
            try fm.copyItem(at: here, to: dest)
        } catch {
            let a = NSAlert()
            a.messageText = L("move.failed")
            a.informativeText = error.localizedDescription
            a.runModal()
            return false
        }
        // Out of Downloads (a dmg ejects on its own when the person is done).
        if !here.path.hasPrefix("/Volumes/") { try? fm.trashItem(at: here, resultingItemURL: nil) }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: dest, configuration: cfg) { _, _ in
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
        return true
    }
}
