// How a task is written and where it stands in a list, the same on Home, "Tasks", in the mini window, the search and the
// empty terminals (on the phone `tasks/model.ts`, `pane/home.ts`); and
// the list of "Tasks" itself (only this computer's tasks): by when each last began to
// work, the latest first, ignored tasks and archived projects left out, by project.

import Foundation

/// The status dot at the top right of a task card (as the official sidebar): `need` yellow = Needs input, `run` grey (pulsing) = Working,
/// `still` grey (steady) = running but unresponsive for a long time, `fresh` blue = Unread, `fail` red = Failed (the last round stopped on an error; only shown when the official client gives
/// `reason: "error"`), `off` no dot (the space is kept). Priority: yellow > red > grey > blue.
enum TaskDot: Equatable { case need, run, still, fresh, fail, off }

/// How a task stands now, in a line that never says for how long it waited or worked;
/// only one that went quiet says for how long, that is something wrong.
struct TaskState: Equatable {
    enum Now: Equatable { case waiting, inWindow, running, quiet(Int), idle, closed, failed }
    let now: Now
    /// What it does now, or where it got to once nothing moves and nothing waits.
    let line: StateLine
    /// The steps its window listed, for the ring (or "3/5" in words) of one at work.
    let at: Dial.At?
    /// What it does this moment, under its step's words: only while it really works, never
    /// how long.
    let beat: Beat?
    /// Its turn ended and it waits for work it left running: the line says so.
    let behind: Bool
    /// The small dot at the top right
    let dot: TaskDot
    enum Beat: Equatable {
        case thinking, running
        /// "Working", "Working · command" (was "Working out the next step", "Running a command"): no time.
        var words: String { L(self == .running ? "beat.runNow" : "beat.thinkingNow") }
    }

    /// Which dot, without building text (with hundreds of tasks it is computed for each one); the same priority as the line below. `asked`: a card is waiting here for an answer.
    /// A card put in "Later" and a window do not count as "Needs input"; the dot follows whether it is working.
    /// `put`: only what is left in "Later" (`putOff`): working is still green (red when silent for long), otherwise no dot and no blue "Unread" dot (as on the phone).
    static func dotOf(_ t: TaskItem, asked: Bool, put: Bool = false, now: Date = Date()) -> TaskDot {
        if t.windowWaits || asked { return .need }
        if put { return t.inWindow == nil && t.busy ? (t.quietMin(now: now) != nil ? .still : .run) : .off }
        // Its window's dialog put off: it waits there, not at work (no green)
        if t.inWindow != nil { return t.unseen ? .fresh : .off }
        if t.failed { return .fail }
        // At work counts as at work even shown put away or closed (one being woken; the core now
        // shows it open meanwhile, older data may not): the dot, the line, the group and "Working" say the same.
        if (t.window == "closed" || t.window == "collapsed") && !t.busy { return t.unseen ? .fresh : .off }
        if t.busy { return t.quietMin(now: now) != nil ? .still : .run }
        return t.unseen ? .fresh : .off
    }

    /// `card`: the latest of it that waits for an answer here.
    init(_ t: TaskItem, card: Card? = nil, now: Date = Date()) {
        let files = (t.uncommitted ?? 0) > 0 ? L("tasks.uncommitted %lld", t.uncommitted!) : nil
        func with(_ a: String?) -> String? { [a, files].compactMap { $0 }.joined(separator: "  ").nonEmpty }
        let steps = t.busy ? t.checklistNow : nil
        at = steps?.at
        var beat: Beat?
        var behind = false
        // A card clicked "Later" (or then "Stop managing" from there), or a window dialog clicked "Later": not "Needs input", but "Later · what was asked"
        // ("Needs input" is only written when a question is really unanswered and not put in Later, as on the phone; it used to say "needs you")
        let putOff = Self.putOff(t, card)
        dot = Self.dotOf(t, asked: card != nil && !putOff, put: putOff, now: now)
        // Not running, not waiting for you: a finished round not yet seen gets blue "Unread", followed by where it got to;
        // a seen one gets where it got to, or `plain` if there is none
        func rest(_ plain: String) -> StateLine {
            let got = Self.got(t)
            if t.unseen { return StateLine(tag: L("tasks.stFresh"), tone: .fresh, text: got?.tag ?? with(nil)) }
            return got ?? StateLine(tag: L(plain), text: with(nil))
        }
        if putOff {
            // In its window's dialog: still "in the window" (no wheel, no red); a card put off: as it stands otherwise
            self.now = t.inWindow != nil ? .inWindow : t.busy ? .running : .idle
            let need = card.map { CardText.need($0, task: t) } ?? t.windowNeed
            line = StateLine(tag: L("decide.later"), text: need.text ?? with(nil))
        } else if t.inWindow != nil || t.waitingInWindow || card != nil {
            // What it waits for, in orange, and which thing it is: the card's own words, else what its window asks; then
            // not how many files too ("Needs your OK  changed 3 files" said nothing of what).
            // Official wording "Needs input · approve", "Needs input · reply"…, the same line as the Home card
            self.now = card != nil ? .waiting : .inWindow
            var need = card.map { CardText.need($0, task: t) } ?? t.windowNeed
            if need.text == nil { need.text = with(nil) }
            line = need
        } else if t.failed {
            // Cut off by an error, its window mostly gone with it: neither "Completed" nor "Closed"
            self.now = .failed
            line = StateLine(tag: L("tasks.stFailed"), tone: .quiet, text: with(nil))
        } else if (t.window == "closed" || t.window == "collapsed") && !t.busy {
            self.now = .closed
            line = rest("tasks.windowClosed")
        } else if let m = t.quietMin(now: now), t.busy {
            self.now = .quiet(m)
            line = StateLine(tag: L("run.quiet %@", Fmt.waited(m)), tone: .quiet, text: with(nil))
        } else if t.busy && t.behind {
            // Its turn ended, work it left running goes on; Claude carries on when that is done: still
            // "Working on it", saying what it waits for, without the wheel of a turn at work.
            self.now = .running
            behind = true
            // The card only says "Working · background"; which one (background command, helper, what is being watched) is seen by opening it
            line = StateLine(tag: L("tasks.stBehind"), tone: .run, text: with(nil))
        } else if t.busy {
            self.now = .running
            // The step's own words; nothing listed, only how many files it changed: what it does is said on the line
            // under it ("Working on it" "running a command" said the same thing twice).
            line = steps?.current.map { StateLine(text: $0.text) } ?? StateLine(text: with(nil))
            beat = t.running != nil ? .running : .thinking
        } else {
            self.now = .idle
            // One stopped on the computer says "Stopped" (it used to read the same as one paused)
            line = rest(t.window == "stopped" ? "tasks.stStopped" : "tasks.stIdle")
        }
        self.beat = beat
        self.behind = behind
    }

    /// Whether all this task's questions are put in "Later"; `card`: the one waiting here for an answer (`TasksModel.waits`).
    static func putOff(_ t: TaskItem, _ card: Card?) -> Bool {
        !t.windowWaits && (card.map(\.putOff) ?? (t.inWindow?.later == true))
    }

    /// The line where there is no ring beside it and no line of what it does under it (the mini window): "3/5" and the
    /// step, else "Working", "Working · command", in green first.
    var plain: StateLine {
        guard now == .running, !behind else { return line }
        let doing = L(beat == .running ? "run.cmd" : "run.doing")
        guard let at else { return StateLine(tag: doing, tone: .run, text: line.text) }
        return StateLine(tag: "\(at.n)/\(at.total)", tone: .run, text: line.isEmpty ? doing : line.words)
    }

    var quiet: Bool { if case .quiet = now { true } else { false } }
    /// With a ring in front.
    var works: Bool { now == .running || quiet }

    private static func got(_ t: TaskItem) -> StateLine? {
        switch t.stage {
        case "committed": StateLine(tag: L("where.saved"))
        case "merged": StateLine(tag: L("tasks.stMerged %@", t.mainBranch ?? "main"))
        case "released": StateLine(tag: L("where.released"))
        case "verified": StateLine(tag: L("tasks.stVerified"))
        case "no_change": StateLine(tag: L("tasks.noChange"))
        default: nil
        }
    }
}

extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

extension TaskItem {
    /// Stopped on a dialog in its own window waiting for you, not put in "Later" (the same rule as `DecideModel.inWindow`).
    var windowWaits: Bool { inWindow.map { !$0.later } ?? waitingInWindow }

    /// Stopped on a dialog in its own window waiting for you, with no card of its own here: what you are asked to do. When only the fact of waiting is known, not what for,
    /// only "Needs input" is written, without guessing allow or reply (as on the phone).
    var windowNeed: StateLine {
        guard let i = inWindow else { return StateLine(tag: L("tasks.stNeed"), tone: .wait) }
        return StateLine(tag: L(i.waitsFor == "permission" ? "wait.allow" : "wait.reply"), tone: .wait,
                         text: i.asks?.split(whereSeparator: \.isWhitespace).joined(separator: " ").nonEmpty)
    }

    /// Its last turn was cut off by an error and nothing of it has started since (the phone's `failedNow`).
    var failed: Bool { failedAt != nil && !busy && inWindow == nil && !waitingInWindow }

    /// After how long without anything it is "not responding" (the core's `STUCK_MS`).
    static let quietAfter: TimeInterval = 30 * 60

    /// Busy, waiting for nobody and still for half an hour: for how many minutes. Counted from
    /// the computer's `quiet_since`, the window at work that has been still the longest. A newer computer (it sends
    /// `last_turn_at`) without `quiet_since`: nothing at work is still, no red. An older one with neither: its own
    /// `stuck_min`, as before (the same rule as the phone). Never for one waiting on the person, here or in its window.
    func quietMin(now: Date = Date()) -> Int? {
        guard busy, inWindow == nil, !waitingInWindow else { return nil }
        if let q = quietSince {
            let s = now.timeIntervalSince(q)
            return s >= Self.quietAfter ? Int(s / 60) : nil
        }
        return lastTurnAt == nil ? stuckMin : nil
    }
}

/// Done, and one step of the person's is missing: not merged yet; merged, its project publishes versions and it is not
/// out yet; out and not checked (`stuckKind` on the phone).
enum Halfway: Equatable {
    case merge, release, verify

    init?(_ t: TaskItem) {
        // The computer no longer guesses "waiting for you to merge", "go release", "Marked as checked" from the branch
        // (an already merged one still called merge, a very old one too): none is halfway. Only Claude asking puts merging
        // or releasing among what waits on the person; what is done shows in "Recent tasks" and the tasks page.
        return nil
    }

    /// When it was done, merged or released.
    func at(_ t: TaskItem) -> Date? {
        switch self {
        case .merge: t.committedAt ?? t.lastActivity
        case .release: t.mergedAt ?? t.lastActivity
        case .verify: t.releasedAt
        }
    }

    /// Its third line: what this time did (the first save's line, else the first line Claude said last); not known: how
    /// many files; else when it was done, or that it is.
    func did(_ t: TaskItem, merge c: Card?) -> String {
        if let x = c?.doneList.first { return x }
        if let w = c?.lastSaid, let l = MD.plain(w).split(whereSeparator: \.isNewline).first(where: { !$0.allSatisfy(\.isWhitespace) }) { return String(l) }
        if let n = c?.files, n > 0 {
            let names = (c?.fileNames ?? []).prefix(3).map { ($0 as NSString).lastPathComponent }
            return names.isEmpty ? L("merge.filesN %lld", n) : L("merge.files %lld %@", n, names.joined(separator: L("merge.sep")) + (n > names.count ? "…" : ""))
        }
        let key = self == .merge ? "tasks.atDone %@" : self == .release ? "tasks.atMerged %@" : "tasks.atReleased %@"
        return Fmt.with(key, at(t)) ?? L(self == .merge ? "where.ready" : self == .release ? "where.merged" : "where.released")
    }

    var button: String { L(self == .merge ? "btn.merge" : self == .release ? "btn.release" : "btn.verify") }
}

/// The order of tasks. "Tasks", its search and each project: by when each last began to work, the latest on top; one
/// whose turn ended stays where it began, it moves up only when a new turn begins. Home's and the mini window's "Working on it" as before: by when this round began, so that they keep their places while
/// several work at once (ordered by who just moved; the whole page kept jumping).
enum TaskOrder {
    /// When it last began to work; an older computer does not say: when anything last happened in its window.
    static func began(_ t: TaskItem) -> Date { t.lastTurnAt ?? t.lastActivity ?? .distantPast }
    /// The same, unknown when it is: what a card's corner says in a list in this order.
    static func lastBegan(_ t: TaskItem) -> Date? { t.lastTurnAt ?? t.lastActivity }

    /// "Tasks"'s order.
    static func list(_ a: TaskItem, _ b: TaskItem) -> Bool {
        let x = began(a), y = began(b)
        return x != y ? x > y : a.id < b.id
    }

    /// When this round began, of one at work.
    static func round(_ t: TaskItem) -> Date? {
        // At work is at work, shown put away or not.
        t.busy && Halfway(t) == nil ? t.turnSince ?? .distantPast : nil
    }

    /// "Working on it"'s order: those at work by when this round began, the rest by when anything last happened.
    static func before(_ a: TaskItem, _ b: TaskItem) -> Bool {
        switch (round(a), round(b)) {
        case let (x?, y?): x != y ? x > y : a.id < b.id
        case (_?, nil): true
        case (nil, _?): false
        case (nil, nil): TasksModel.at(a) != TasksModel.at(b) ? TasksModel.at(a) > TasksModel.at(b) : a.id < b.id
        }
    }

    /// How long one cut off by an error stays on Home (older ones only in "Tasks").
    static let failedShow: TimeInterval = 24 * 3600

    /// Cut off by an error and not set going again, the same rule as the phone's `homeFailed`: not ignored, not archived,
    /// no card waiting. One that runs by itself (nobody spoke in it) goes once a later run of it has begun.
    static func failed(_ tasks: [TaskItem], asking: Set<String>, archived: Set<String>, now: Date) -> [TaskItem] {
        tasks.filter { t in
            guard t.failed, let at = t.failedAt, !t.hidden, !archived.contains(t.project), !asking.contains(t.id),
                  now.timeIntervalSince(at) < failedShow else { return false }
            return t.asked != nil || !tasks.contains { $0.id != t.id && $0.asked == nil && $0.project == t.project && $0.name == t.name && began($0) > at }
        }
    }

    /// "Working on it" on Home and in the mini window: at work and waiting for nobody; those cut off by an error on top, then those
    /// that went quiet (they need looking at). "N running" does not count the first.
    /// `keep`: merges pressed here, shown in "Saved" while the window is at them (`StateStore.mergeKeeps`).
    static func running(_ s: UIState, keep: Set<String> = []) -> [TaskItem] {
        let asking = DecideModel.asking(s)
        let now = Date()
        let archived = Set(s.mini.computer.archivedProjects)
        let cut = failed(s.mini.tasks, asking: asking, archived: archived, now: now).sorted { $0.failedAt! != $1.failedAt! ? $0.failedAt! > $1.failedAt! : $0.id < $1.id }
        return cut + s.mini.tasks.filter { isRunning($0, asking: asking, archived: archived) && !keep.contains($0.id) }.sorted {
            let a = $0.quietMin(now: now) != nil, b = $1.quietMin(now: now) != nil
            return a != b ? a : before($0, $1)
        }
    }

    /// Whether a task counts as "Working": Home's block, the mini window's and "N running" by project use this one rule, so
    /// one number (the phone's `isRunning`; by project used to count a window open and doing
    /// nothing): at work, not ignored, its project not archived, nobody's answer awaited (a card, a question in its
    /// window). `asking`: tasks a card waits on (`DecideModel.asking` adds those asking in their window, as this does).
    static func isRunning(_ t: TaskItem, asking: Set<String>, archived: Set<String>) -> Bool {
        t.busy && !t.hidden && !archived.contains(t.project) && Halfway(t) == nil && !asking.contains(t.id)
            && t.inWindow == nil && !t.waitingInWindow
    }

    /// "Saved" on Home, the latest done first; one that asks something is above already.
    static func halfway(_ s: UIState, keep: Set<String> = []) -> [TaskItem] {
        let asking = DecideModel.asking(s)
        return done(s.mini.listed.filter { !asking.contains($0.id) }, keep: keep)
    }

    /// `keep`: merges pressed here, in their place as a merge until it is done and its line has gone.
    static func done(_ tasks: [TaskItem], keep: Set<String> = []) -> [TaskItem] {
        let kind = { (t: TaskItem) -> Halfway? in keep.contains(t.id) ? .merge : Halfway(t) }
        let at = { (t: TaskItem) -> Date in kind(t)?.at(t) ?? .distantPast }
        return tasks.filter { kind($0) != nil }.sorted { at($0) != at($1) ? at($0) > at($1) : $0.id < $1.id }
    }
}

struct TaskProjectRow: Identifiable, Equatable {
    var id: String { name }
    let name: String
    let halfway: Int
    let doing: Int
    let merged: Int
    let last: Date?
    var archived = false
}

struct TasksModel {
    let all: [TaskItem]
    let now: Date
    /// Every task listed, those at work first.
    let rows: [TaskItem]
    /// The same thing running by itself again and again (a check every 15 minutes was
    /// 20 of the first 30 rows): one row, its latest run, in `rows`; all its runs here by that run's id.
    let repeats: [String: [TaskItem]]
    /// Saved, one step left for you (its own level, Home's "All"): the latest done first.
    let halfway: [TaskItem]
    /// Ignored (on a phone or here, `task.hide`): a level of their own where they can be put back.
    let hidden: [TaskItem]
    private let archived: Set<String>
    /// The tasks with a card waiting for an answer, and the latest such card of each.
    private let asks: Set<String>
    private let waits: [String: Card]
    private let merges: [String: Card]

    init(_ s: UIState, now: Date, project: String? = nil, keep: Set<String> = []) {
        self.now = now
        let open = s.mini.cards.filter(\.isOpen)
        waits = Self.waits(open)
        asks = Set(waits.filter { !$0.value.putOff }.keys)
        merges = Dictionary(s.mini.cards.filter { $0.kind == "merge" }.map { ($0.taskId, $0) }, uniquingKeysWith: { a, _ in a })
        archived = Set(s.mini.computer.archivedProjects)
        all = s.mini.tasks.filter { project == nil || $0.project == project }
        // Inside an archived project its tasks are listed all the same.
        let off = project == nil ? archived : []
        let here = all.filter { !off.contains($0.project) }
        let listed = here.filter { !$0.hidden }.sorted(by: TaskOrder.list)
        let waiting = Set(open.map(\.taskId))
        let groups = Dictionary(grouping: listed.filter { Self.repeatKey($0, waiting: waiting) != nil }) { Self.repeatKey($0, waiting: waiting)! }
            .filter { $0.value.count >= Self.repeatMin }
            .mapValues { $0.sorted { Self.at($0) > Self.at($1) } }
        repeats = Dictionary(uniqueKeysWithValues: groups.values.map { ($0[0].id, $0) })
        let folded = Set(groups.values.flatMap { $0.dropFirst().map(\.id) })
        rows = listed.filter { !folded.contains($0.id) }
        halfway = TaskOrder.done(listed, keep: keep)
        hidden = here.filter(\.hidden).sorted { Self.at($0) > Self.at($1) }
    }

    /// At least this many of one name: two may only share it.
    static let repeatMin = 3

    /// What runs by itself: you said nothing in it, it made no changes of its own and waits on nobody; the
    /// same name in the same project is the same thing. One waiting on you keeps a row of its own.
    static func repeatKey(_ t: TaskItem, waiting: Set<String>) -> String? {
        // Pinned ones are not folded in
        guard t.asked == nil, t.inWindow == nil, !t.waitingInWindow, (t.commits ?? 0) == 0, t.stage == "doing" || t.stage == "no_change",
              !t.name.isEmpty, t.name != t.project, t.name != t.branch, !waiting.contains(t.id), !t.pinned else { return nil }
        return t.project + "\n" + t.name
    }

    /// The runs of the thing called `key` (`repeatKey`), the latest first.
    func runs(_ key: String) -> [TaskItem] {
        repeats.values.first { $0.first.flatMap { Self.repeatKey($0, waiting: asks) } == key } ?? []
    }

    /// "Ran by itself  Today 96 times" and what today's runs used together (one is little, ninety are not); all of
    /// them when none ran today.
    func repeatLine(_ runs: [TaskItem]) -> (line: StateLine, cost: CostLine?) {
        let today = runs.filter { Calendar.current.isDate(Self.at($0), inSameDayAs: now) }
        let some = today.isEmpty ? runs : today
        let tokens = some.compactMap(\.usageTokens).reduce(0, +)
        let usd = some.filter { ($0.usageTokens ?? 0) > 0 }.map(\.usageUsd)
        let words = Fmt.flat(today.isEmpty ? L("tasks.repeatAll %lld", runs.count) : L("tasks.repeatToday %lld", today.count)).components(separatedBy: "  ")
        return (StateLine(tag: words.first, text: words.dropFirst().joined(separator: "  ").nonEmpty),
                CostLine(usage: tokens > 0 ? L("task.usageShort %@", Fmt.tokens(tokens)) : nil,
                         money: tokens > 0 && !usd.contains(nil) ? UsageModel.money(usd.compactMap { $0 }.reduce(0, +)) : nil))
    }

    static func isHalfway(_ t: TaskItem) -> Bool { Halfway(t) != nil }

    /// The small grey heading in the middle of a task list. By time: Pin, Today, Yesterday, Earlier; by status: Needs input, Unread,
    /// Working、Other。
    enum Segment: Equatable {
        case pinned, today, yesterday, earlier
        case need, fresh, run, rest

        var title: String {
            switch self {
            case .pinned: L("tasks.pinned")
            case .today: L("day.today")
            case .yesterday: L("day.yesterday")
            case .earlier: L("tasks.earlier")
            case .need: L("home.needYou")
            case .fresh: L("home.fresh")
            case .run: L("home.running")
            case .rest: L("tasks.grpRest")
            }
        }
    }
    /// How to section: By time, By status, or not at all (the "one step left for you" page).
    enum Arrange: Equatable { case time, state, plain }
    /// One row in a list: whether a small heading comes before it.
    struct Placed: Equatable {
        let head: Segment?
        let task: TaskItem
    }

    /// Which section a task falls in when viewed by time: pinned ones form their own section without a date; the others go by the sort time (the latest start of work), which matches the order.
    func day(_ t: TaskItem) -> Segment {
        if t.pinned && repeats[t.id] == nil { return .pinned }
        let cal = Calendar.current, today = cal.startOfDay(for: now), at = TaskOrder.began(t)
        if at >= today { return .today }
        let yesterday = cal.date(byAdding: .day, value: -1, to: today) ?? today.addingTimeInterval(-86400)
        return at >= yesterday ? .yesterday : .earlier
    }

    /// Which group a task falls in when viewed by status: the same priority as its dot; the row that runs by itself over and over goes under "Other".
    func group(_ t: TaskItem) -> Segment {
        if repeats[t.id] != nil { return .rest }
        switch TaskState.dotOf(t, asked: asks.contains(t.id), put: TaskState.putOff(t, waits[t.id]), now: now) {
        case .need: return .need
        case .fresh: return .fresh
        case .run, .still, .fail: return .run
        case .off: return .rest
        }
    }

    /// How a list is laid out: `rows` is already sorted by time. By time, pinned ones are lifted to the front; by status, the four groups in order with the order inside a group unchanged; the first `limit` are listed,
    /// pinned ones are not bound by that number. A section with no tasks has no heading. `left`: how many are not listed.
    func laid(_ rows: [TaskItem], by: Arrange, limit: Int) -> (shown: [Placed], left: Int) {
        if by == .plain { return (rows.prefix(limit).map { Placed(head: nil, task: $0) }, max(0, rows.count - limit)) }
        let order: [Segment] = by == .state ? [.need, .fresh, .run, .rest] : [.pinned, .today, .yesterday, .earlier]
        let keyed: [(seg: Segment, task: TaskItem)] = rows.map { t in (by == .state ? group(t) : day(t), t) }
        // By time, today, Yesterday and earlier already follow each other; only pinned ones need moving forward; one stable sort by section order gets it all right
        var sorted: [(seg: Segment, task: TaskItem)] = []
        for s in order { sorted += keyed.filter { $0.seg == s } }
        let most = by == .time ? max(limit, sorted.filter { $0.seg == .pinned }.count) : limit
        var shown: [Placed] = []
        var last: Segment?
        for x in sorted.prefix(most) {
            shown.append(Placed(head: x.seg == last ? nil : x.seg, task: x.task))
            last = x.seg
        }
        return (shown, max(0, sorted.count - most))
    }

    /// When anything last happened: activity in its window, done, merged, released.
    static func at(_ t: TaskItem) -> Date {
        [t.lastActivity, t.committedAt, t.mergedAt, t.releasedAt].compactMap { $0 }.max() ?? .distantPast
    }

    func isArchived(_ project: String) -> Bool { archived.contains(project) }

    func task(_ id: String) -> TaskItem? { all.first { $0.id == id } }

    func state(_ t: TaskItem) -> TaskState { TaskState(t, card: waits[t.id], now: now) }

    /// Task → the latest of its cards that waits for an answer (not "Done"); one not put off before those put off
    /// (a question still open makes it "Needs input" though an older one was put off).
    static func waits(_ open: [Card]) -> [String: Card] {
        Dictionary(open.filter { $0.kind != "merge" }.map { ($0.taskId, $0) }) { a, b in
            (a.putOff ? 0 : 1, a.since ?? .distantPast) >= (b.putOff ? 0 : 1, b.since ?? .distantPast) ? a : b
        }
    }

    /// The card with what it did, of one not merged yet.
    func merge(_ t: TaskItem) -> Card? { merges[t.id] }

    /// By project (TaskP1): moved in the last 7 days, the rest, and the archived ones.
    var projects: (recent: [TaskProjectRow], quiet: [TaskProjectRow], archived: [TaskProjectRow]) {
        let groups = Dictionary(grouping: all, by: \.project)
        let rows = groups.map { name, ts in
            TaskProjectRow(name: name, halfway: ts.filter { Halfway($0) != nil }.count,
                       // "N running", the number Home's "Working" shows for it.
                       doing: ts.filter { TaskOrder.isRunning($0, asking: asks, archived: archived) }.count,
                       merged: ts.filter { ($0.stage == "merged" && !$0.releaseCheck) || $0.stage == "verified" }.count,
                       last: ts.compactMap(\.lastActivity).max(), archived: archived.contains(name))
        }.sorted {
            // Same time: by name, so two openings list them in the same order.
            let a = $0.last ?? .distantPast, b = $1.last ?? .distantPast
            return a != b ? a > b : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        let on = rows.filter { !$0.archived }
        let recent = on.filter { now.timeIntervalSince($0.last ?? .distantPast) < 7 * 86400 }
        return (recent, on.filter { r in !recent.contains(r) }, rows.filter(\.archived))
    }
}

/// What came of something said from the Mac, by the request's `msg_id`.
enum Said {
    static func outcome(of id: String, in s: UIState) -> String? {
        s.results.array.first { $0["req_msg_id"].string == id }?["outcome"].string
    }

    /// `outcome`, with a "Run" the computer refused told apart by why: `refused_person` (you
    /// did not allow it), `refused_no_answer` (nobody answered), `refused_rule` (the computer's settings).
    static func outcomeWhy(of id: String, in s: UIState) -> String? {
        guard let r = s.results.array.first(where: { $0["req_msg_id"].string == id }), let o = r["outcome"].string else { return nil }
        if o == "refused" { return "refused_" + why(r["message"].string) }
        // A "Run" asked of Claude in words (the desktop app fallback).
        if o == "delivered" && r["message"].string == "asked" { return "delivered_asked" }
        return o
    }

    /// What a command that ran printed, when its result did not go to Claude (`ran_not_handed`); nil for
    /// anything else.
    static func output(of id: String, in s: UIState) -> String? {
        guard let r = s.results.array.first(where: { $0["req_msg_id"].string == id }), r["outcome"].string == "ran_not_handed" else { return nil }
        return r["message"].string ?? ""
    }

    nonisolated static func why(_ message: String?) -> String {
        switch message {
        case "person": "person"
        case "no_answer": "no_answer"
        default: "rule"
        }
    }
}
