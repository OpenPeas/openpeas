// The state in parts: `GET /v1/state?parts=1&since=&boot=` answers with
// only what changed since the version the Mac has — top-level keys as they are, the mini window's
// parts as `mini_cards`, `mini_computer`, `mini_daily`, `mini_projects`, its tasks as
// `mini_tasks: { put, order? }` — or the whole state marked `full` (the first time, or a core of
// another process). Decoding only the parts that came, off the main thread, replaces decoding the
// whole state (about 500 KB, three passes, on the main thread) on every change.

import Foundation

struct StateDelta: Decodable, Sendable {
    var version: UInt64 = 0
    var boot: UInt64?
    var full = false
    var screen: String?
    var badge: Int?
    var coreVersion: String?
    var banners: [Banner]?
    var notify: [Notify]?
    var settings: JSON?
    var main: JSON?
    var mainTyped: UIState.MainTyped?
    var setup: JSON?
    var ask: JSON?
    var results: JSON?
    var profile: JSON?
    var clone: JSON?
    var people: JSON?
    var cards: [Card]?
    var computer: Computer?
    /// `mini_daily` came (it may be null: no batch today).
    var dailyCame = false
    var daily: Daily?
    var projects: [ProjectInfo]?
    var tasksPut: [TaskItem] = []
    var tasksOrder: [String]?
    var tasksCame = false

    enum CodingKeys: String, CodingKey {
        case version, boot, full, screen, badge, banners, notify, settings, main, setup, ask, results, profile, clone, people
        case mini, coreVersion = "core_version", cards = "mini_cards", computer = "mini_computer"
        case daily = "mini_daily", projects = "mini_projects", tasks = "mini_tasks"
    }
    private struct Tasks: Decodable {
        var put: Lossy<TaskItem>?
        var order: [String]?
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        version = (try? c.decode(UInt64.self, forKey: .version)) ?? 0
        boot = try? c.decode(UInt64.self, forKey: .boot)
        // The whole state with `mini` in one piece is whole too: a core that answers without parts (the
        // screenshots' fake core) would otherwise lose the mini window's cards, tasks and computer.
        full = ((try? c.decode(Bool.self, forKey: .full)) ?? false) || c.contains(.mini)
        if full { return }
        screen = try? c.decode(String.self, forKey: .screen)
        badge = try? c.decode(Int.self, forKey: .badge)
        coreVersion = try? c.decode(String.self, forKey: .coreVersion)
        if c.contains(.banners) { banners = (try? c.decode(Lossy<Banner>.self, forKey: .banners).items) ?? [] }
        if c.contains(.notify) { notify = (try? c.decode(Lossy<Notify>.self, forKey: .notify).items) ?? [] }
        if c.contains(.settings) { settings = (try? c.decode(JSON.self, forKey: .settings)) ?? .null }
        if c.contains(.main) {
            main = (try? c.decode(JSON.self, forKey: .main)) ?? .null
            mainTyped = try? c.decode(UIState.MainTyped.self, forKey: .main)
        }
        if c.contains(.setup) { setup = (try? c.decode(JSON.self, forKey: .setup)) ?? .null }
        if c.contains(.ask) { ask = (try? c.decode(JSON.self, forKey: .ask)) ?? .null }
        if c.contains(.results) { results = (try? c.decode(JSON.self, forKey: .results)) ?? .null }
        if c.contains(.profile) { profile = (try? c.decode(JSON.self, forKey: .profile)) ?? .null }
        if c.contains(.clone) { clone = (try? c.decode(JSON.self, forKey: .clone)) ?? .null }
        if c.contains(.people) { people = (try? c.decode(JSON.self, forKey: .people)) ?? .null }
        if c.contains(.cards) { cards = (try? c.decode(Lossy<Card>.self, forKey: .cards).items) ?? [] }
        if c.contains(.computer) { computer = (try? c.decode(Computer.self, forKey: .computer)) ?? Computer() }
        if c.contains(.daily) {
            dailyCame = true
            daily = try? c.decode(Daily.self, forKey: .daily)
        }
        if c.contains(.projects) { projects = (try? c.decode(Lossy<ProjectInfo>.self, forKey: .projects).items) ?? [] }
        if c.contains(.tasks), let t = try? c.decode(Tasks.self, forKey: .tasks) {
            tasksCame = true
            tasksPut = t.put?.items ?? []
            tasksOrder = t.order
        }
    }

    /// `old` with the parts that came laid over it.
    func applied(to old: UIState) -> UIState {
        var s = old
        s.version = version
        if let screen { s.screen = screen }
        if let badge { s.badge = badge }
        if let coreVersion { s.coreVersion = coreVersion }
        if let banners { s.banners = banners }
        if let notify { s.notify = notify }
        if let settings { s.settings = settings }
        if let main { s.takeMain(main, typed: mainTyped) }
        if let setup { s.setup = setup }
        if let ask { s.ask = ask }
        if let results { s.results = results }
        if let profile { s.profile = profile }
        if let clone { s.clone = clone }
        if let people { s.people = people }
        if let cards { s.mini.cards = cards }
        if let computer { s.mini.computer = computer }
        if dailyCame { s.mini.daily = daily }
        if let projects { s.mini.projects = Mini.sortedProjects(projects) }
        if tasksCame { s.mini.tasks = Self.tasks(old.mini.tasks, put: tasksPut, order: tasksOrder) }
        return s
    }

    /// The tasks with the changed ones put in; in `order` when it came (a task gone is left out).
    static func tasks(_ old: [TaskItem], put: [TaskItem], order: [String]?) -> [TaskItem] {
        var byId: [String: TaskItem] = [:]
        for t in old { byId[t.id] = t }
        for t in put { byId[t.id] = t }
        if let order { return order.compactMap { byId[$0] } }
        var out = old.map { byId[$0.id] ?? $0 }
        let had = Set(old.map(\.id))
        out.append(contentsOf: put.filter { !had.contains($0.id) })
        return out
    }

    /// What came, decoded (off the main thread) and laid over `old`: the new state, and the
    /// core's process when it said (`boot`).
    static func take(_ data: Data, over old: UIState) -> (UIState, UInt64?)? {
        guard let d = try? UIState.decoder.decode(StateDelta.self, from: data) else { return nil }
        if d.full { return (UIState.decode(data), d.boot) }
        return (d.applied(to: old), d.boot)
    }
}
