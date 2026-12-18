// What waits for the person, in both windows: the latest first, one of them
// open (the one clicked or open before, else the first that can be), after an answer the one below; and the
// search over this computer's tasks — name, project and branch, never the conversation (“Search”).

import Foundation
import Observation
import SwiftUI

/// Bumped when the main window's pages should ask the core for their data again: the core keeps
/// one page of main window data, and the mini window asking for today's suggestions replaces it.
/// Whether the main window and the mini window can be seen: what is
/// hidden (closed, covered, minimized, on another desktop) stops its 30-second refreshes.
@MainActor
@Observable
final class Seen {
    static let shared = Seen()
    var main = true
    var mini = true
    /// Every 30 s while seen; while hidden, once a day (it is worked out again when it shows).
    static func every30(_ seen: Bool) -> PeriodicTimelineSchedule {
        .periodic(from: .now, by: seen ? 30 : 86_400)
    }
}

@MainActor
@Observable
final class MainRefresh {
    static let shared = MainRefresh()
    var tick = 0
}

/// One thing that waits for the person: a card answered here, or a task waiting in its window's own dialog.
enum Waiting: Identifiable, Equatable {
    /// `person`: a contact's matter, draft or request.
    case card(Card), window(TaskItem), person(PersonCard)
    /// A card's id, 「win:」 + a task's: what the lists scroll to.
    var id: String {
        switch self {
        case .card(let c): c.id
        case .window(let t): "win:" + t.id
        case .person(let p): p.id
        }
    }
    var taskId: String {
        switch self {
        case .card(let c): c.taskId
        case .window(let t): t.id
        case .person: ""
        }
    }
    /// Still waiting (a card answered a moment ago stays for its tick or its line).
    var waits: Bool {
        switch self {
        case .card(let c): c.isOpen
        case .window, .person: true
        }
    }
    /// Opens where it is in the list. Cards that must be opened to answer are spread out in the list too (what is asked, “Answer”),
    /// so they count as well (they used to be folded into one line).
    var opens: Bool {
        switch self {
        case .card(let c): c.opensHere || c.goesIn
        case .window, .person: true
        }
    }
    var since: Date {
        switch self {
        case .card(let c): c.since ?? .distantPast
        case .window(let t): t.inWindow?.since ?? .distantPast
        case .person(let p): Date(timeIntervalSince1970: p.since / 1000)
        }
    }
    static func latestFirst(_ a: [Waiting]) -> [Waiting] { a.sorted { ($0.since, $0.id) > ($1.since, $1.id) } }

    /// Which one is open (the phone's `openedOf`): the one clicked or open before while it is there, so that what just
    /// came in does not take its place; gone, the one that was below it, else above (`rows`: how they stood); else the
    /// first that can be.
    static func opened(_ id: String?, _ items: [Waiting], rows: [String] = []) -> String? {
        let can = items.filter(\.opens).map(\.id)
        guard let id, !can.contains(id) else { return id ?? can.first }
        guard let i = rows.firstIndex(of: id) else { return can.first }
        return rows[(i + 1)...].first(where: can.contains) ?? rows[..<i].last(where: can.contains) ?? can.first
    }
    /// How it is drawn, for the list it is in (`StillList`).
    func look(open: Bool) -> String {
        guard case .card(let c) = self else { return id + (open ? "|open" : "") }
        return id + (open ? "|open" : "") + (c.sending.map { "|" + $0.rawValue } ?? "")
    }
}

/// Words written halfway, by task and by card, kept until they are sent. In memory only.
@MainActor
final class Drafts {
    static let shared = Drafts()
    /// The message box of a task.
    var task: [String: String] = [:]
    /// The pictures and files beside those words.
    var files: [String: [URL]] = [:]
    /// A card's own answer (`own`) or why a plan goes back (`reject`).
    var card: [String: (text: String, mode: String)] = [:]
    /// Ticked so far on a question that takes several, or on several questions.
    var parts: [String: PartsAnswer] = [:]
    /// “Tell Claude” under a suggestion, by its key.
    var tell: [String: String] = [:]
}

struct DecideModel {
    /// The cards and the tasks waiting in their windows, the latest first.
    let items: [Waiting]
    let tasks: [String: TaskItem]

    init(_ s: UIState) {
        items = Waiting.latestFirst(Self.waiting(s).map(Waiting.card) + Self.inWindow(s).map(Waiting.window) + s.personCards().cards.map(Waiting.person))
        tasks = Dictionary(s.mini.tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    static func sorted(_ s: UIState) -> [Card] {
        s.mini.cards.sorted { ($0.since ?? .distantPast, $0.id) > ($1.since ?? .distantPast, $1.id) }
    }

    /// What waits for an answer: “Done” is not in it, it has its own list.
    static func waiting(_ s: UIState) -> [Card] { sorted(s).filter(\.waitsOnYou) }

    /// Tasks waiting on you in their window's own dialog with no card of theirs here: among the cards by time (2026-12-03), answered only in the window. Put off
    /// (“Leave it for now”, 2026-11-25) ones are left out.
    static func inWindow(_ s: UIState) -> [TaskItem] {
        s.mini.tasks.filter { t in
            let waits = t.inWindow.map { !$0.later } ?? t.waitingInWindow
            return waits && !s.mini.cards.contains { $0.taskId == t.id && $0.kind != "merge" }
        }
        .sorted { ($0.inWindow?.since ?? .distantPast, $0.id) > ($1.inWindow?.since ?? .distantPast, $1.id) }
    }

    /// “Later”: what the person put off, cards and windows, the latest first; those
    /// ignored from it left out.
    static func later(_ s: UIState) -> [Waiting] {
        let cards = s.mini.cards.filter { $0.later && !$0.ignored && $0.isOpen && $0.kind != "merge" && !$0.blankAsk }
        let windows = s.mini.tasks.filter { t in
            t.inWindow?.later == true && t.inWindow?.ignored != true && !s.mini.cards.contains { $0.taskId == t.id && $0.kind != "merge" }
        }
        return Waiting.latestFirst(cards.map(Waiting.card) + windows.map(Waiting.window) + s.personCards().later.map(Waiting.person))
    }

    /// The tasks that wait for the person, put off or not: not listed a second time among those at work or done
    /// (one thing appears only once).
    static func asking(_ s: UIState) -> Set<String> {
        Set(s.mini.cards.filter { $0.kind != "merge" }.map(\.taskId)).union(s.mini.tasks.filter { $0.inWindow != nil || $0.waitingInWindow }.map(\.id))
    }

    /// What a task's own page asks: what waits for an answer before the merge card, also while it is on its way.
    static func of(_ task: String, _ s: UIState) -> Card? {
        let mine = sorted(s).filter { $0.taskId == task && ($0.isOpen || $0.answeredHere) }
        return mine.first { $0.kind != "merge" } ?? mine.first
    }

    /// The same as drawn on the task's own page: “Claude is asking” with no button is no card there (the words typed still
    /// answer it, `of`), and a question that asks nothing is none anywhere.
    static func shown(_ task: String, _ s: UIState) -> Card? {
        of(task, s).flatMap { $0.askedInTalk || $0.blankAsk ? nil : $0 }
    }
}

enum Search {
    static func find(_ q: String, in s: UIState) -> [TaskItem] {
        let q = q.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return [] }
        // In “Task”'s order.
        return s.mini.tasks.filter { t in
            [t.name, t.asked ?? "", t.project, t.branch ?? ""].contains { $0.localizedCaseInsensitiveContains(q) }
        }.sorted(by: TaskOrder.list)
    }
}
