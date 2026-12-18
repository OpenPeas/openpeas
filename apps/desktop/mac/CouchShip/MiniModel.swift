// What the mini window shows from the state: no decisions of its own beyond
// laying out what the core gave — which cards fit (3), which one is open, which tasks are at work.

import Foundation

enum StatusDot: Equatable { case green, yellow, red, gray }

struct MiniModel {
    /// At most 3 cards, the latest first, all of them after “All”, and
    /// every task waiting in its window.
    let items: [Waiting]
    /// Cards waiting beyond those shown: “All” only when there are some.
    let moreCards: Int
    /// “Later”: put off by the person, counted nowhere.
    let later: [Waiting]
    /// The one open (the main window's rule, `Waiting.opened`); none while a suggestion is: one solid orange button.
    let open: String?
    /// “Working on it”: the tasks at work that wait for nobody, the quiet ones
    /// on top; at most 5 unless opened in place.
    let running: [TaskItem]
    /// How many more than the 5 shown: “{M} more”.
    let runningMore: Int
    /// Today's suggestions not handled; nil when not on or not run today.
    let suggestions: Int?
    /// A new phone asking to use this computer: clicking it opens the main window with
    /// Allow / Do not allow.
    let ask: AskState?
    let computer: Computer
    let tasksById: [String: TaskItem]

    /// `seen`: shown since it was opened; `other`: something else is open, a suggestion.
    init(_ s: UIState, now: Date, picked: String? = nil, seen: Set<String> = [], other: Bool = false, allCards showAll: Bool = false, allRunning: Bool = false) {
        let a = AskState(raw: s.ask)
        ask = a.present ? a : nil
        let sorted = DecideModel.waiting(s)
        // What was looked at stays in the list, however many came in above it.
        let shown = showAll ? sorted : sorted.enumerated().filter { $0.offset < 3 || $0.element.id == picked || seen.contains($0.element.id) }.map(\.element)
        moreCards = showAll ? max(0, sorted.count - 3) : sorted.count - shown.count
        later = DecideModel.later(s)
        // A contact's matters and requests too; what people say never comes here.
        items = Waiting.latestFirst(shown.map(Waiting.card) + DecideModel.inWindow(s).map(Waiting.window) + s.personCards(now: now).cards.map(Waiting.person))
        open = other ? nil : Waiting.opened(picked, items)
        let all = TaskOrder.running(s)
        running = allRunning ? all : Array(all.prefix(MiniModel.runningCap))
        runningMore = max(0, all.count - MiniModel.runningCap)
        suggestions = s.mini.daily?.pending
        computer = s.mini.computer
        tasksById = Dictionary(s.mini.tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    /// “Working on it” shows 5, “Today’s suggestions” 3, the rest after “{M} more”.
    static let runningCap = 5
    static let suggestionCap = 3
}

enum Ring {
    enum Level: Equatable { case ok, low, high, out }
    /// As Claude shows it: yellow from 75% used, red from 90%, used up red
    /// with “Used up”. `pct` is what is left. The phone's quotaLevel is the same.
    static func level(pct: Int) -> Level { pct <= 0 ? .out : pct <= 10 ? .high : pct <= 25 ? .low : .ok }
    /// What the pages show: percent used, as Claude Code shows it; the core
    /// sends percent left.
    static func used(_ pctLeft: Int) -> Int { 100 - max(0, min(100, pctLeft)) }
}

enum Wait {
    static func minutes(from d: Date?, now: Date) -> Int {
        guard let d else { return 0 }
        return max(0, Int(now.timeIntervalSince(d) / 60))
    }
}

extension Banner {
    /// The one banner shown: the core's list is worst first; the core not answering at all (seen
    /// only by the UI) is worse than any of them.
    static func top(_ list: [Banner], coreDown: Bool) -> Banner? {
        if coreDown { return Banner(kind: "core_down") }
        return list.first
    }
}
