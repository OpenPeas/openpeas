// The app's own language (General › Language): it follows the Mac
// unless the person picks one. The pick is this app's own AppleLanguages, the same setting as
// System Settings › General › Language & Region › Applications, so either side shows the other's
// change; it takes effect the next time the app opens (“Reopen now” reopens only the window side,
// the background keeps running).

import AppKit

enum AppLanguage {
    /// The six, in the menu's order, each named in its own language (the same in every language).
    static let all: [(code: String, name: String)] = [
        ("en", "English"), ("zh-Hans", "简体中文"), ("ja", "日本語"), ("ko", "한국어"), ("fr", "Français"), ("es", "Español"),  // zh-ok: language endonyms
    ]
    static var codes: [String] { all.map(\.code) }

    static func name(_ code: String) -> String { all.first { $0.code == code }?.name ?? "English" }

    /// One of the six for a language tag (`zh-Hans-CN`, `fr-CA`, …); English when none fits.
    static func match(_ prefs: [String]) -> String {
        Bundle.preferredLocalizations(from: codes, forPreferences: prefs).first ?? "en"
    }

    private static var domain: String { Bundle.main.bundleIdentifier ?? "com.couchship.mac" }

    /// The one picked here or in System Settings; nil while following the Mac.
    static var picked: String? {
        guard let list = UserDefaults.standard.persistentDomain(forName: domain)?["AppleLanguages"] as? [String],
              let first = list.first else { return nil }
        return match([first])
    }

    /// What the Mac itself gives, matched against the six.
    static var system: String {
        let list = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)?["AppleLanguages"] as? [String]
        return match(list ?? Locale.preferredLanguages)
    }

    /// What the next launch will show.
    static func next(_ picked: String?) -> String { picked ?? system }

    /// What the next launch would have shown when the settings were first looked at: the
    /// “Reopen now” line appears only once a change makes the next launch differ.
    static let atLaunch = next(picked)

    /// nil follows the Mac again.
    static func pick(_ code: String?) {
        if let code {
            UserDefaults.standard.set([code], forKey: "AppleLanguages")
        } else {
            UserDefaults.standard.removeObject(forKey: "AppleLanguages")
        }
    }

    /// Opens a new copy on Settings › General, then this one goes (the background is left running, as
    /// when the window side crashes; the new copy connects to it).
    @MainActor static func relaunch() {
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.createsNewApplicationInstance = true
        cfg.arguments = ["-CouchShipOpenMain", "-CouchShipPage", "settings", "-CouchShipSettings", "general"]
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: cfg) { _, _ in
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
}
