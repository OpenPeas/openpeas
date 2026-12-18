// What the shell reads from the core's state. The shell only needs a few
// things; the pages read their own parts. Missing or unknown fields never
// fail: the state is the core's, and a newer core may send more ("unknown fields are ignored").

import Foundation

struct CoreState: Equatable, Sendable {
    /// Goes up whenever anything changed; the next long poll asks for a newer one.
    var version: UInt64
    /// Which screen: `mini`, or a pairing screen in pairing mode.
    var screen: String
    /// The menu bar count: cards waiting.
    var badge: Int
    /// The core's own version.
    var coreVersion: String
    /// The mini window's cards and tasks, how many (the shell shows only counts).
    var cards: Int
    var tasks: Int
    /// Banners (`relay_down`, `account_disabled`, …), their kinds.
    var banners: [String]
    /// What the main window shows (`page`).
    var mainPage: String?

    init(_ v: [String: Any]) {
        func int(_ x: Any?) -> Int { (x as? NSNumber)?.intValue ?? 0 }
        version = (v["version"] as? NSNumber)?.uint64Value ?? 0
        screen = v["screen"] as? String ?? "mini"
        badge = int(v["badge"])
        coreVersion = v["core_version"] as? String ?? ""
        let mini = v["mini"] as? [String: Any] ?? [:]
        cards = (mini["cards"] as? [Any])?.count ?? 0
        tasks = (mini["tasks"] as? [Any])?.count ?? 0
        banners = (v["banners"] as? [[String: Any]])?.compactMap { $0["kind"] as? String } ?? []
        mainPage = (v["main"] as? [String: Any])?["page"] as? String
    }

    /// The same from the typed state (the state in parts has no whole dictionary to read).
    init(_ s: UIState) {
        version = s.version
        screen = s.screen
        badge = s.badge
        coreVersion = s.coreVersion
        cards = s.mini.cards.count
        tasks = s.mini.tasks.count
        banners = s.banners.map(\.kind)
        mainPage = s.main["page"].string
    }

    /// The menu bar's number: none at 0, 99+ past 99.
    var badgeText: String? { Self.badgeText(badge) }

    static func badgeText(_ badge: Int) -> String? {
        badge <= 0 ? nil : badge > 99 ? "99+" : String(badge)
    }
}

/// How the shell stands with the core.
enum Link: Equatable, Sendable {
    /// Not heard from yet.
    case starting
    /// The latest state.
    case up(CoreState)
    /// The core is another version ("updating").
    case updating
    /// The core is not there (“Cannot reach the CouchShip service”, not drawn yet).
    case down
}
