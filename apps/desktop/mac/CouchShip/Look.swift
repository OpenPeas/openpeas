// Dark or light (General › Display): it follows the Mac unless the person picks one, the same three as on the phone (Follow system / Light / Dark).
// The pick is kept on this Mac and takes effect at once: NSApp.appearance changes every window of ours (the main
// window, Settings, the terminal dock), and the menu bar mini window, which otherwise takes the menu bar's look, is told
// through `changed`. The menu bar icon itself stays the system's.

import AppKit

enum AppLook: String, CaseIterable {
    case system, light, dark

    static let key = "CouchShipLook"
    /// Posted after a pick, for whoever has to set its own appearance (the popover).
    static let changed = Notification.Name("CouchShipLookChanged")

    /// The one picked here; Follow system when none is.
    static var picked: AppLook { AppLook(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .system }

    var name: String {
        switch self {
        case .system: L("set.lookSystem")
        case .light: L("set.lookLight")
        case .dark: L("set.lookDark")
        }
    }

    /// nil follows the Mac.
    var appearance: NSAppearance? {
        switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }

    @MainActor static func pick(_ l: AppLook) {
        if l == .system { UserDefaults.standard.removeObject(forKey: key) } else { UserDefaults.standard.set(l.rawValue, forKey: key) }
        apply(l)
    }

    /// At launch and on every pick: the whole app at once, no reopening.
    @MainActor static func apply(_ l: AppLook = picked) {
        NSApp.appearance = l.appearance
        NotificationCenter.default.post(name: changed, object: nil)
    }
}
