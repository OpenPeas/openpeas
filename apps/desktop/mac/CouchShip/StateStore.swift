// Keeps the latest state from the core with one long poll at a time:
// `GET /v1/state?since={version}&wait=25` answers at once when something changed, else after
// 25 s with the same state. When the core is not there, it tries again every 2 s.

import Foundation
import Observation
import SwiftUI

@MainActor
@Observable
final class StateStore {
    private(set) var link: Link = .starting
    /// The state kept in parts: a view reading one part is drawn again
    /// only when that part changed. Kept whole in one property, every change of a task's last
    /// activity drew the whole main window again (about 6% of the main thread with busy windows).
    private(set) var shell = ShellPart()
    private(set) var cards: [Card] = []
    private(set) var tasks: [TaskItem] = []
    private(set) var computer = Computer()
    private(set) var daily: Daily?
    private(set) var projects: [ProjectInfo] = []
    private(set) var page = PagePart()
    private(set) var settings: JSON = .null
    private(set) var setup: JSON = .null
    private(set) var clone = ClonePart()
    /// Contacts (desktop-contacts.md): only the pages that show them read it.
    private(set) var people: JSON = .null
    /// The tasks "stuck halfway" (the rail's dot): changes far less often than the tasks.
    private(set) var halfwayTasks: [TaskItem] = []
    /// The whole state, typed for the pages (reads every part: a view using it is drawn again on
    /// any change; the frame and the rail read only their parts, `view(_:)`).
    var ui: UIState { view(Part.allCases) }
    let client: CoreClient
    @ObservationIgnored private var task: Task<Void, Never>?
    /// The state as the core sent it last; `ui` is this with the cards just taken by their window.
    @ObservationIgnored private var base = UIState()
    /// Cards answered on this computer that their window took (gone from the core's list without
    /// becoming "Not sent", "Expired" or answered elsewhere): shown `delivered` for a moment, then they
    /// go (the green tick stays about 1 second, then they fold away).
    @ObservationIgnored private var delivered: [String: (card: Card, at: Date)] = [:]

    /// Answers given here to a question that went back to its window, by its card: the core drops such a question once the window has the answer, how it went comes after.
    private struct WindowAnswer { var card: Card; let at: Date; var msg: String?; var refused = false; var pc: Date? }
    @ObservationIgnored private var windowAnswers: [String: WindowAnswer] = [:]
    @ObservationIgnored private var waitingForResults: Task<Void, Never>?
    /// When a card was answered here: the core calls it "Not sent" after 5 seconds; up to 30 it is "Still sending…"
    /// (slow is not lost).
    @ObservationIgnored private var answeredAt: [String: Date] = [:]
    /// Without word for this long it did not get there; a question that did not take it comes back within as long.
    private static let answerTimes: TimeInterval = 30

    /// "Mark read", "Pin", "Unpin" count at once when clicked:
    /// drawn as clicked before the computer answers; the computer's version takes over once it has caught up, or after `hereKeeps` seconds without it (an old computer does not know these actions).
    @ObservationIgnored private var seenHere: [String: Date] = [:]
    @ObservationIgnored private var pinnedHere: [String: (on: Bool, at: Date)] = [:]
    private static let hereKeeps: TimeInterval = 10

    /// Merges the window took, by task: "The window got it" stays while it is at it, and for a moment before it moves.
    private(set) var merging: [String: Date] = [:]
    private static let mergeStarts: TimeInterval = 20

    /// "Merge" was pressed and its window has it: the button waits; it is back once the window stopped and it is still
    /// not merged.
    func mergeTaken(_ t: TaskItem) -> Bool {
        guard t.stage == "committed", let at = merging[t.id] else { return false }
        return t.busy || Date.now.timeIntervalSince(at) < Self.mergeStarts
    }

    /// "Merge" pressed on a row here (as the phone's `useMerge` and `mergeLinger`): the button
    /// turns into a green tick of its size and the third line says "Merging into {main}"; once merged "Merged into {main}"
    /// for a moment, then the row goes smoothly; the window done with its turn and still not merged: an orange line and
    /// "Retry". Kept in "Saved" meanwhile, even while the window is at it (it is not "Working on it" then).
    struct MergePress: Equatable {
        var at: Date
        /// The card answered, nil when it was said to the window ("Retry" with no card left).
        var card: String?
        var mergedAt: Date?
        var stopped = false
    }
    private(set) var mergePresses: [String: MergePress] = [:]
    /// "Merged into {main}" stays this long before the row goes (a little over 1 second).
    static let mergeLinger: TimeInterval = 1.2
    /// Taken by the window this long ago, the window not at work, still not merged: it stopped (the phone's `STOPPED_MS`:
    /// the computer reads the branches only now and then).
    static let mergeStops: TimeInterval = 45

    /// The tasks kept in "Saved" while their merge goes on.
    var mergeKeeps: Set<String> { Set(mergePresses.filter { !$0.value.stopped }.keys) }

    enum MergeLook: Equatable { case merging, slow, merged, stopped }

    /// How a merge pressed here stands; nil: not pressed here, or it went as before (Not sent, Expired, answered elsewhere).
    func mergeLook(_ t: TaskItem, card c: Card?) -> MergeLook? {
        guard let p = mergePresses[t.id] else { return nil }
        if p.mergedAt != nil { return .merged }
        if let c, c.id == p.card {
            switch c.sending {
            case .unsent?, .expired?, .pc?, .phone?: return nil
            case .slow?: return .slow
            default: break
            }
        }
        return p.stopped ? .stopped : .merging
    }

    /// "Merge" or "Retry": the card answered when there is one to answer, else said to the window, which is called
    /// back if it was closed (the phone's `mergeSend`).
    func pressMerge(_ t: TaskItem, card: Card?) {
        let answer = card.flatMap { $0.isOpen || $0.sending == .unsent ? $0 : nil }
        withAnimation(Motion.move) { mergePresses[t.id] = MergePress(at: .now, card: answer?.id) }
        if let c = answer {
            act(["type": "answerCard", "card_id": c.id, "choice": "merge"])
        } else {
            let main = t.mainBranch ?? card?.mainBranch ?? "main"
            let store = self
            Task { await Outbox.shared.send(store, task: t.id, text: "Merge \(t.branch ?? card?.branch ?? "this branch") into \(main).", resume: true) }
        }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.mergeStops + 0.2))
            self?.followMerges()
        }
    }

    /// Merged: the line for a moment, then gone; stopped without merging: said so.
    private func followMerges() {
        let now = Date.now
        for (id, p) in mergePresses {
            guard let t = base.mini.tasks.first(where: { $0.id == id }) else { mergePresses[id] = nil; continue }
            if p.mergedAt == nil, ["merged", "released", "verified"].contains(t.stage) {
                withAnimation(Motion.move) { mergePresses[id]?.mergedAt = now }
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(Self.mergeLinger))
                    guard let self, self.mergePresses[id]?.mergedAt == now else { return }
                    withAnimation(Motion.removal) { self.mergePresses[id] = nil }
                }
            } else if p.mergedAt == nil, !p.stopped, !t.busy, now.timeIntervalSince(p.at) >= Self.mergeStops,
                      !base.mini.cards.contains(where: { $0.id == p.card && ($0.isOpen || $0.sending == .sending || $0.sending == .unsent) }) {
                withAnimation(Motion.move) { mergePresses[id]?.stopped = true }
            }
        }
    }

    /// The parts of the state.
    enum Part: CaseIterable { case shell, cards, tasks, computer, daily, projects, page, settings, setup, clone, people }

    /// The top-level odds and ends.
    struct ShellPart: Equatable, Sendable {
        var version: UInt64 = 0
        var screen = "mini"
        var badge = 0
        var coreVersion = ""
        var banners: [Banner] = []
        var notify: [Notify] = []
        var results: JSON = .null
        var ask: JSON = .null
    }

    /// Me and my clone.
    struct ClonePart: Equatable, Sendable {
        var profile: JSON = .null
        var clone: JSON = .null
    }

    /// The main window's page and its data.
    struct PagePart: Equatable, Sendable {
        var main: JSON = .null
        var detail: Detail?
        var diff: TaskDiff?
    }

    /// A state with only `parts` filled in, read from those parts alone (the rest left empty).
    func view(_ parts: [Part]) -> UIState {
        var s = UIState()
        for p in parts {
            switch p {
            case .shell:
                s.version = shell.version
                s.screen = shell.screen
                s.badge = shell.badge
                s.coreVersion = shell.coreVersion
                s.banners = shell.banners
                s.notify = shell.notify
                s.results = shell.results
                s.ask = shell.ask
            case .cards: s.mini.cards = cards
            case .tasks: s.mini.tasks = tasks
            case .computer: s.mini.computer = computer
            case .daily: s.mini.daily = daily
            case .projects: s.mini.projects = projects
            case .page:
                s.main = page.main
                s.pageDetail = page.detail
                s.pageDiff = page.diff
            case .settings: s.settings = settings
            case .setup: s.setup = setup
            case .clone:
                s.profile = clone.profile
                s.clone = clone.clone
            case .people: s.people = people
            }
        }
        return s
    }

    /// Lays a new whole state into the parts, each only when it changed.
    private func put(_ s: UIState) {
        let sh = ShellPart(version: s.version, screen: s.screen, badge: s.badge, coreVersion: s.coreVersion,
                           banners: s.banners, notify: s.notify, results: s.results, ask: s.ask)
        if sh != shell { shell = sh }
        if s.mini.cards != cards { cards = s.mini.cards }
        let moved = s.mini.tasks != tasks || s.mini.computer.archivedProjects != computer.archivedProjects
        if s.mini.tasks != tasks {
            tasks = s.mini.tasks
            Split.known = tasks
        }
        if s.mini.computer != computer { computer = s.mini.computer }
        if moved {
            let half = Mini.listed(tasks, computer).filter(TasksModel.isHalfway)
            if half != halfwayTasks { halfwayTasks = half }
        }
        if s.mini.daily != daily { daily = s.mini.daily }
        if s.mini.projects != projects { projects = s.mini.projects }
        let pg = PagePart(main: s.main, detail: s.pageDetail, diff: s.pageDiff)
        if pg != page { page = pg }
        if s.settings != settings { settings = s.settings }
        if s.setup != setup { setup = s.setup }
        if s.people != people { people = s.people }
        let mine = ClonePart(profile: s.profile, clone: s.clone)
        if mine != clone {
            clone = mine
            CloneTongue.check(self)
        }
    }

    init(client: CoreClient) {
        self.client = client
    }

    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in await self?.run() }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    /// After how many misses in a row the core counts as down.
    nonisolated static func isDown(misses: Int) -> Bool { misses >= 2 }

    /// For tests and screenshots: a state as if the core had sent it.
    func show(_ s: UIState) {
        take(s)
        link = .up(CoreState([:]))
    }

    /// A new state from the core: what left the list while on its way from here was taken.
    private func take(_ new: UIState) {
        let now = Date()
        let ids = Set(new.mini.cards.map(\.id))
        for c in base.mini.cards where (c.sending == .sending || c.sending == .unsent) && !ids.contains(c.id) {
            var d = c
            d.sending = .delivered
            delivered[c.id] = (d, now)
            if c.kind == "merge", c.answer == "merge" || c.answer == nil {
                merging[c.taskId] = now
                let id = c.taskId
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(Self.mergeStarts + 0.1))
                    if let self, self.tasks.first(where: { $0.id == id })?.busy != true { self.merging[id] = nil }
                }
            }
            settleDelivered()
        }
        base = new
        if !mergePresses.isEmpty { followMerges() }
        refresh()
    }

    private func refresh() {
        let now = Date()
        delivered = delivered.filter { now.timeIntervalSince($0.value.at) < Motion.handed }
        var s = base
        marksHere(&s, now: now)
        // A question that went back to its window and can be answered from here is a card as any other.
        for t in s.mini.tasks {
            if let c = t.windowCard(s.mini.cards), delivered[c.id] == nil { s.mini.cards.append(c) }
        }
        settle(&s, now: now)
        // Not taken yet, within 30 seconds and the computer here answering: slow, not lost.
        answeredAt = answeredAt.filter { now.timeIntervalSince($0.value) < Self.answerTimes + 5 }
        if link != .down {
            for i in s.mini.cards.indices where s.mini.cards[i].sending == .unsent && s.mini.cards[i].window == nil {
                if let at = answeredAt[s.mini.cards[i].id], now.timeIntervalSince(at) < Self.answerTimes { s.mini.cards[i].sending = .slow }
            }
        }
        let ids = Set(s.mini.cards.map(\.id))
        for (id, d) in delivered where !ids.contains(id) {
            var c = d.card
            // After its tick, a permission card shrinks to its one line.
            if c.kind == "permission" && now.timeIntervalSince(d.at) >= Motion.delivered { c.sending = .handed }
            if c.kind == "permission" || now.timeIntervalSince(d.at) < Motion.delivered { s.mini.cards.append(c) }
        }
        put(s)
    }

    /// This task was really put in front of the person: if it has a new result it counts as seen, and the blue dot and the card on the home page go away at once (the same action as "Mark read").
    /// Recorded explicitly: the computer no longer guesses "details open means seen" for us, since a task opened into a terminal stayed blue forever
    /// and one open with nobody looking never turned blue again. When it counts as in front of the person: its conversation page is open and the window is in use (`SeenWhenShown`); its terminal is the front one
    /// tab; clicking it opens it into the terminal (`TerminalDock.open`) or sends it to their own terminal (`Terminals.go`); its own page on its card in the small window.
    /// Merely being listed does not count. Nothing is sent when there is no new result. Returns whether it was sent.
    @discardableResult
    func markSeen(_ id: String) -> Bool {
        guard tasks.first(where: { $0.id == id })?.unseen == true else { return false }
        act(["type": "seenTask", "task_id": id])
        return true
    }

    /// Whether it is in front of the person: unread, drawn here for real, and the window in use (the app in front). All three.
    nonisolated static func looked(unseen: Bool, showing: Bool, active: Bool) -> Bool { unseen && showing && active }

    /// The ones just clicked "Mark read" or "Pin" here are drawn as clicked first; no need to remember once the computer's version has caught up.
    private func marksHere(_ s: inout UIState, now: Date) {
        guard !seenHere.isEmpty || !pinnedHere.isEmpty else { return }
        seenHere = seenHere.filter { now.timeIntervalSince($0.value) < Self.hereKeeps }
        pinnedHere = pinnedHere.filter { now.timeIntervalSince($0.value.at) < Self.hereKeeps }
        for i in s.mini.tasks.indices {
            let id = s.mini.tasks[i].id
            if seenHere[id] != nil {
                if s.mini.tasks[i].unseen { s.mini.tasks[i].unseen = false } else { seenHere[id] = nil }
            }
            if let p = pinnedHere[id] {
                if s.mini.tasks[i].pinned != p.on { s.mini.tasks[i].pinned = p.on } else { pinnedHere[id] = nil }
            }
        }
    }

    /// Clicked "Mark read", "Pin", "Unpin": drawn as clicked at once, then back to the computer's version if it has not caught up in time.

    private func markHere(_ type: String?, _ a: [String: Any]) {
        let now = Date()
        switch type {
        case "seenTask":
            guard let id = a["task_id"] as? String else { return }
            seenHere[id] = now
        case "pinTask":
            guard let id = a["task_id"] as? String, let on = a["pinned"] as? Bool else { return }
            pinnedHere[id] = (on, now)
        default: return
        }
        refresh()
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.hereKeeps + 0.1))
            self?.refresh()
        }
    }

    /// Where the answers to windows' own questions stand, on their cards.
    private func settle(_ s: inout UIState, now: Date) {
        for (id, a) in windowAnswers {
            var c = a.card
            let here = s.mini.cards.firstIndex { $0.id == id }, age = now.timeIntervalSince(a.at)
            let outcome = a.refused ? "failed" : a.msg.flatMap { Said.outcome(of: $0, in: base) } ?? (age < Self.answerTimes ? nil : "failed")
            switch outcome {
            case nil: c.sending = age < Receipt.slowAfter ? .sending : .slow
            case "applied":
                c.sending = .delivered
                delivered[id] = (c, now)
                windowAnswers[id] = nil
                if let here { s.mini.cards.remove(at: here) }
                settleDelivered()
                continue
            case "not_waiting":
                // Answered in its window meanwhile: one grey line for a moment, as any card answered elsewhere.
                if a.pc == nil { windowAnswers[id]?.pc = now }
                guard now.timeIntervalSince(a.pc ?? now) < 5 else {
                    windowAnswers[id] = nil
                    if let here { s.mini.cards.remove(at: here) }
                    continue
                }
                c.sending = .pc
            default:
                // Gone from its window too: nothing to press again for.
                guard here != nil || age < Self.answerTimes + 5 else { windowAnswers[id] = nil; continue }
                c.sending = .unsent
                if outcome == "cannot" { c.sendNote = L("inWindow.onlyThere") }
            }
            if let here { s.mini.cards[here] = c } else { s.mini.cards.append(c) }
        }
    }

    /// Looked at again after the tick, and after the line it leaves.
    private func settleDelivered() {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Motion.delivered + 0.05))
            self?.refresh()
            try? await Task.sleep(for: .seconds(Motion.handed - Motion.delivered))
            self?.refresh()
        }
    }

    private func answerWindow(_ card: Card, task: String, _ choice: String, reason: String?) {
        var c = card
        c.answer = choice
        c.sending = nil
        c.sendNote = nil
        let at = Date()
        windowAnswers[c.id] = WindowAnswer(card: c, at: at)
        refresh()
        var a: [String: Any] = ["type": "windowAct", "task_id": task, "action": "answer", "card_id": c.id, "choice": choice]
        if let reason { a["reason"] = reason }
        let body = try? JSONSerialization.data(withJSONObject: a)
        Task { [weak self, client] in
            let r = try? await client.action(json: body ?? Data())
            if self?.windowAnswers[c.id]?.at == at { self?.windowAnswer(c.id, msg: r?["msg_id"] as? String) }
        }
        // Its time runs out without a new state.
        guard waitingForResults == nil else { return }
        waitingForResults = Task { [weak self] in
            while let last = self?.windowAnswers.values.map(\.at).max(), Date().timeIntervalSince(last) < Self.answerTimes + 6 {
                try? await Task.sleep(for: .seconds(1))
                self?.refresh()
            }
            self?.waitingForResults = nil
        }
    }

    /// The core has the answer, under this id its result will come; nil: it did not take it.
    func windowAnswer(_ card: String, msg: String?) {
        guard windowAnswers[card]?.msg == nil else { return }
        windowAnswers[card]?.msg = msg
        windowAnswers[card]?.refused = msg == nil
        refresh()
    }

    /// Hands an action over; what it did shows in the next state.
    func act(_ a: [String: Any]) {
        let type = a["type"] as? String
        if let id = a["card_id"] as? String, let c = cards.first(where: { $0.id == id }) {
            // "Stop routine questions for this task" (no time limit):
            // allow this one, then the task is Routine auto until changed in the task.
            if type == "answerCard", a["choice"] as? String == "pause_hour" {
                act(["type": "answerCard", "card_id": id, "choice": "allow"])
                return act(["type": "setTier", "task_id": c.taskId, "tier": "auto"])
            }
            if type == "answerCard" && c.window == nil {
                answeredAt[id] = Date()
                // Looked at again when "Still sending…" has to turn into "Not sent".
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(Self.answerTimes + 0.1))
                    self?.refresh()
                }
            }
            // A window's own question: through `windowAct`.
            if let task = c.window {
                if type == "answerCard", let x = a["choice"] as? String { return answerWindow(c, task: task, x, reason: a["reason"] as? String) }
                if type == "cardLater" { return act(["type": "windowAct", "task_id": task, "action": a["later"] as? Bool == false ? "unlater" : "later"]) }
                if type == "cardIgnore" { return act(["type": "windowAct", "task_id": task, "action": a["ignored"] as? Bool == false ? "unignore" : "ignore"]) }
            }
        }
        markHere(type, a)
        guard let body = try? JSONSerialization.data(withJSONObject: a) else { return }
        let c = client
        Task { _ = try? await c.action(json: body) }
    }

    private func run() async {
        var since: UInt64?
        var boot: UInt64?
        var misses = 0
        while !Task.isCancelled {
            do {
                // Only what changed since our version comes, decoded off the main thread
                // (the whole state, three passes on the main thread, on
                // every change was a third of the app's busy time).
                // Windows at work change something several times a second: taken together, once a
                // second while a window of ours is seen, every five while none is (2026-12-04; each
                // was drawn on its own, seen or not). Cards and what is done here come at once.
                let seen = Seen.shared.main || Seen.shared.mini
                let data = try await client.stateParts(since: since, boot: boot, wait: 25, gather: seen ? 1000 : 5000)
                let old = base
                guard let (typed, b) = await Task.detached(priority: .userInitiated, operation: {
                    StateDelta.take(data, over: old)
                }).value else { throw CoreError.badAnswer("state") }
                since = typed.version
                boot = b
                if typed != base { take(typed) }
                let s = CoreState(typed)
                if link != .up(s) { link = .up(s) }
                misses = 0
            } catch CoreError.versionMismatch {
                link = .updating
                since = nil
                boot = nil
                try? await Task.sleep(for: .seconds(2))
            } catch {
                // One slow or lost answer is not "background not running" (a busy core took 11 s
                // once and the banner showed while it ran fine). Ask again at once; only a second
                // miss in a row says it is down. A core that is not running refuses at once, so
                // that still shows within about 2 s.
                misses += 1
                since = nil
                boot = nil
                if StateStore.isDown(misses: misses) { link = .down }
                try? await Task.sleep(for: .seconds(misses == 1 ? 0.3 : 2))
            }
        }
    }
}
