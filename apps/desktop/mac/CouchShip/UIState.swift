// The core's state as the pages read it. Decoding never fails as a
// whole: a missing field is nil, an unknown one is ignored, and one bad card or task is dropped
// without taking the rest with it ("unknown fields are always ignored").

import Foundation

enum ISO {
    nonisolated(unsafe) private static let frac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) private static let plain = ISO8601DateFormatter()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return frac.date(from: s) ?? plain.date(from: s)
    }
}

/// An array where an element that does not decode is skipped.
struct Lossy<T: Decodable>: Decodable {
    var items: [T]
    init(from d: Decoder) throws {
        var c = try d.unkeyedContainer()
        var out: [T] = []
        while !c.isAtEnd {
            if let v = try? c.decode(T.self) { out.append(v) } else { _ = try? c.decode(Skip.self) }
        }
        items = out
    }
    private struct Skip: Decodable {}
}

/// Any JSON value, for the parts the pages read loosely (`main`, `setup`).
enum JSON: Decodable, Equatable, Sendable {
    case null, bool(Bool), num(Double), str(String), arr([JSON]), obj([String: JSON])
    init(from d: Decoder) throws {
        let c = try d.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .num(n) }
        else if let s = try? c.decode(String.self) { self = .str(s) }
        else if let a = try? c.decode([JSON].self) { self = .arr(a) }
        else if let o = try? c.decode([String: JSON].self) { self = .obj(o) }
        else { self = .null }
    }
    subscript(_ k: String) -> JSON { if case .obj(let o) = self { o[k] ?? .null } else { .null } }
    subscript(_ i: Int) -> JSON { if case .arr(let a) = self, a.indices.contains(i) { a[i] } else { .null } }
    var string: String? { if case .str(let s) = self { s } else { nil } }
    var double: Double? { if case .num(let n) = self { n } else { nil } }
    var int: Int? { double.map { Int($0) } }
    var bool: Bool? { if case .bool(let b) = self { b } else { nil } }
    var array: [JSON] { if case .arr(let a) = self { a } else { [] } }
    var isNull: Bool { self == .null }
    /// Decodes this value as `T` (re-encoded through JSONSerialization).
    func decode<T: Decodable>(_ t: T.Type) -> T? {
        guard let data = try? JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed]) else { return nil }
        return try? UIState.decoder.decode(T.self, from: data)
    }
    var any: Any {
        switch self {
        case .null: NSNull()
        case .bool(let b): b
        case .num(let n): n
        case .str(let s): s
        case .arr(let a): a.map(\.any)
        case .obj(let o): o.mapValues(\.any)
        }
    }
}

struct DiffLine: Decodable, Equatable, Sendable {
    var op: String
    var text: String
}

/// One step of a run command in plain words: `k` names the sentence.
struct ExplainStep: Decodable, Equatable, Sendable {
    var k: String
    var x: String?
}

/// A run command in plain words, worked out by the core.
struct CmdExplain: Decodable, Equatable, Sendable {
    /// `read`, `local`, `remote`, `delete` or `unknown`.
    var impact: String
    var steps: [ExplainStep]
    var more: Int?
}

struct QuestionOption: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var label: String
    var description: String?
    /// "Claude is asking": one of the desktop app's own buttons (`commit`, `create_pr`, `merge`); its
    /// words are ours, in plain language.
    var app: String?

    /// The app button's words in the person's language; the label as written otherwise.
    func shown(main: String?) -> QuestionOption {
        var o = self
        switch app {
        case "commit": o.label = L("closing.app.commit")
        case "create_pr": o.label = L("closing.app.create_pr")
        case "merge": o.label = L("closing.app.merge %@", main ?? "main")
        // The three replies to "suggest a new task"
        case "new_task": o.label = L("proposal.start")
        case "here": o.label = L("proposal.here")
        case "drop": o.label = L("proposal.drop")
        // The only button of "Do at your computer"
        case "got_it": o.label = L("atComputer.gotIt")
        default: break
        }
        return o
    }
}

/// "Suggest a new task": the window offers to split work off into a task of its own.
struct Proposal: Decodable, Equatable, Sendable {
    var title: String
    /// What the new task is to do, as the window wrote it: folded away until clicked.
    var prompt: String
    var worktree: Bool?
    /// The window waits on the computer for the person to pick: nothing to click here.
    var wait: Bool?
}

/// "Do at your computer": in a turn the phone started, a step only the person can
/// do at the computer (a password, a sign-in in this computer's browser, a system dialog). One button, "Got it".
struct AtComputer: Decodable, Equatable, Sendable {
    /// What to do, the card's title.
    var what: String
    /// Why it cannot be done on the phone, the small line under it.
    var why: String?
}

/// One of several questions asked at once (`questions`).
struct QuestionPart: Decodable, Equatable, Sendable {
    var question: String
    var header: String?
    var options: [QuestionOption]
    var multi: Bool?
}

/// Where a card answered here, or just gone, stands.
enum Sending: String, Decodable, Sendable {
    case sending, unsent, phone, pc, expired
    /// A permission card answered here, taken, then shown one more moment as one line "{title} · Allowed
    /// Allow」 before the next card takes its place. Never sent by the core.
    case handed
    /// Answered on this computer and taken by the window: the core just drops such a card; the UI
    /// keeps it a moment as "✓ The window got it" (StateStore). Never sent by the core.
    case delivered
    /// Not taken yet after 5 seconds, within 30: "Still sending…", not red (slow is not lost).
    /// Never sent by the core.
    case slow
}

struct Card: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var kind: String
    var taskId: String
    var since: Date?
    var choices: [String]?
    var title: String?
    var command: String?
    var tool: String?
    var file: String?
    var diff: [DiffLine]?
    var add: Int?
    var del: Int?
    var url: String?
    var params: String?
    var question: String?
    var options: [QuestionOption]?
    var multi: Bool?
    var freeText: Bool?
    /// Several questions asked at once, answered together (`parts:`).
    var questions: [QuestionPart]?
    /// "Claude is asking": asked by the window as its turn ended; the answer is said to it as words.
    var closing: Bool?
    /// "Suggest a new task": what the window offers to start (with `closing` set too).
    var proposal: Proposal?
    /// "Do at your computer": a step left for the computer (with `closing` set too).
    var atComputer: AtComputer?
    var text: String?
    var branch: String?
    var mainBranch: String?
    var commits: Int?
    var files: Int?
    var committedAt: Date?
    var say: String?
    /// Merge card: the changed files, the work being in a separate
    /// copy, what Claude said last.
    var fileNames: [String]?
    /// What each save on the branch says (its first line), oldest first: "What was done this time".
    var subjects: [String]?
    var inCopy: Bool?
    var lastWords: String?
    /// "Don't merge yet" was clicked: the mini window's "Just finished" leaves it out.
    var setAside: Bool?
    /// "Later": still open and answerable, listed on its own, counted nowhere.
    var later = false
    /// Ignored from "Later": in no list; still on the task's page.
    var ignored = false
    var answerHere: Bool?
    var project: String?
    var lastReleaseAt: Date?
    var liveVersion: String?
    var items: [ReleaseItem]?
    var sending: Sending?
    var answer: String?
    var explain: CmdExplain?
    /// How many times its task asked in the last 10 minutes, and what "Always allow from now on" keeps.
    var asksRecent: Int?
    var always: String?
    /// The task it is a question of that went back to its window and can still be answered from here
    /// (`in_window.card`): drawn and answered as any card (StateStore). Never sent by the core.
    var window: String?
    /// Why such an answer did not reach its window, in place of "Not sent".
    var sendNote: String?

    enum CodingKeys: String, CodingKey {
        case id, kind, since, choices, title, command, tool, file, diff, add, del, url, params, question
        case options, multi, questions, text, branch, commits, files, say, sending, answer
        case later, ignored
        case closing, proposal, atComputer = "at_computer", taskId = "task_id", freeText = "free_text", mainBranch = "main_branch"
        case committedAt = "committed_at", answerHere = "answer_here"
        case fileNames = "file_names", subjects, inCopy = "in_copy", lastWords = "last_words", setAside = "set_aside"
        case project, items, lastReleaseAt = "last_release_at", liveVersion = "live_version", explain
        case asksRecent = "asks_recent", always
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        taskId = (try? c.decode(String.self, forKey: .taskId)) ?? ""
        since = ISO.date(try? c.decode(String.self, forKey: .since))
        choices = try? c.decode([String].self, forKey: .choices)
        title = try? c.decode(String.self, forKey: .title)
        command = try? c.decode(String.self, forKey: .command)
        tool = try? c.decode(String.self, forKey: .tool)
        file = try? c.decode(String.self, forKey: .file)
        diff = try? c.decode([DiffLine].self, forKey: .diff)
        add = try? c.decode(Int.self, forKey: .add)
        del = try? c.decode(Int.self, forKey: .del)
        url = try? c.decode(String.self, forKey: .url)
        params = try? c.decode(String.self, forKey: .params)
        question = try? c.decode(String.self, forKey: .question)
        options = try? c.decode([QuestionOption].self, forKey: .options)
        multi = try? c.decode(Bool.self, forKey: .multi)
        freeText = try? c.decode(Bool.self, forKey: .freeText)
        questions = try? c.decode([QuestionPart].self, forKey: .questions)
        closing = try? c.decode(Bool.self, forKey: .closing)
        proposal = try? c.decode(Proposal.self, forKey: .proposal)
        atComputer = try? c.decode(AtComputer.self, forKey: .atComputer)
        text = try? c.decode(String.self, forKey: .text)
        branch = try? c.decode(String.self, forKey: .branch)
        mainBranch = try? c.decode(String.self, forKey: .mainBranch)
        options = options.map { os in os.map { $0.shown(main: mainBranch) } }
        commits = try? c.decode(Int.self, forKey: .commits)
        files = try? c.decode(Int.self, forKey: .files)
        committedAt = ISO.date(try? c.decode(String.self, forKey: .committedAt))
        say = try? c.decode(String.self, forKey: .say)
        fileNames = try? c.decode([String].self, forKey: .fileNames)
        subjects = try? c.decode([String].self, forKey: .subjects)
        inCopy = try? c.decode(Bool.self, forKey: .inCopy)
        lastWords = try? c.decode(String.self, forKey: .lastWords)
        setAside = try? c.decode(Bool.self, forKey: .setAside)
        later = (try? c.decode(Bool.self, forKey: .later)) ?? false
        ignored = (try? c.decode(Bool.self, forKey: .ignored)) ?? false
        answerHere = try? c.decode(Bool.self, forKey: .answerHere)
        project = try? c.decode(String.self, forKey: .project)
        lastReleaseAt = ISO.date(try? c.decode(String.self, forKey: .lastReleaseAt))
        liveVersion = try? c.decode(String.self, forKey: .liveVersion)
        items = try? c.decode([ReleaseItem].self, forKey: .items)
        sending = try? c.decode(Sending.self, forKey: .sending)
        answer = try? c.decode(String.self, forKey: .answer)
        explain = try? c.decode(CmdExplain.self, forKey: .explain)
        asksRecent = try? c.decode(Int.self, forKey: .asksRecent)
        always = try? c.decode(String.self, forKey: .always)
    }

    static func decodeOne(_ json: String) -> Card? {
        try? UIState.decoder.decode(Card.self, from: Data(json.utf8))
    }

    var commandLines: Int { command.map { $0.split(separator: "\n", omittingEmptySubsequences: false).count } ?? 0 }
    var isOpen: Bool { sending == nil }
    /// Holds something up for the person: every card but "Done", which is not counted as waiting
    /// and is mentioned once in the mini window's "Just finished".
    var waitsOnYou: Bool { kind != "merge" && !later && !blankAsk }
    /// Put in "Later", or ignored from there: the task's own line says "Later", not "Needs input".
    var putOff: Bool { later || ignored }
    /// Can be put off, or back (`card.later`): what waits for an answer, not a merge or a release.
    var canPutOff: Bool { isOpen && kind != "merge" && kind != "release" }
    var isGone: Bool { sending == .phone || sending == .pc || sending == .expired }
    /// Opened where it is in a list and answered there (not a plan, a release, a long change or several questions).
    var opensHere: Bool { answerHere == true && !isGone && !isHanded }
    /// One that must be opened to answer (several questions at once, multiple choices, a plan, a release, a large change) is still waiting: it is also spread open in the list, saying what is asked,
    /// and the button is "Answer"
    var goesIn: Bool { answerHere != true && isOpen }
    /// Answered here and not settled yet (on its way, not taken, or just taken): shown open, so what
    /// became of it is seen.
    var answeredHere: Bool { sending == .sending || sending == .slow || sending == .unsent || sending == .delivered }
    /// Taken a moment ago, shown as one line before the next card.
    var isHanded: Bool { sending == .handed }
    /// Whether it can be answered where it is in a list, for a card the core does not say it of (its `answer_here`): a
    /// command of six lines at most, a change of twelve, one question with two to four answers.
    var isShort: Bool {
        switch kind {
        case "permission": (choices ?? []).contains("allow") && commandLines <= 6 && (diff?.count ?? 0) <= 12
        case "question": multi != true && freeText != true && parts.count < 2 && (2...4).contains(options?.count ?? 0)
        default: false
        }
    }
    /// What kind of permission: `run`, `edit`, `web` or `tool`.
    var permKind: String {
        switch tool?.lowercased() {
        case "bash": "run"
        case "edit", "write", "multiedit", "notebookedit": "edit"
        case "web_fetch", "webfetch": "web"
        default: command != nil ? "run" : (file != nil ? "edit" : "tool")
        }
    }
}

/// A merged task a release takes along (the release card).
struct ReleaseItem: Decodable, Equatable, Sendable, Identifiable {
    var taskId: String
    var name: String
    var mergedAt: Date?
    var id: String { taskId }
    enum CodingKeys: String, CodingKey { case name; case taskId = "task_id", mergedAt = "merged_at" }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        taskId = try c.decode(String.self, forKey: .taskId)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        mergedAt = ISO.date(try? c.decode(String.self, forKey: .mergedAt))
    }
}

struct TaskItem: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var name: String
    var project: String
    var branch: String?
    var stage: String
    var busy: Bool
    var window: String
    var tier: String
    /// The permission mode its window runs in, in Claude Code's own words; nil from an older core.
    var mode: String?
    var lastActivity: Date?
    var lastCommand: String?
    var needsReopen: Bool
    var stuckMin: Int?
    var mainBranch: String?
    var commits: Int?
    var uncommitted: Int?
    var committedAt: Date?
    var mergedAt: Date?
    var verifiedAt: Date?
    var releasedAt: Date?
    var awayUntil: Date?
    var model: String?
    var modelLabel: String?
    var effort: String?
    /// The computer's window shows another model than the one in use:
    /// the model menu notes it.
    var modelWindowDiffers = false
    /// The first thing the person said to it; none for windows opened before install.
    var asked: String?
    /// The command running now and since when; none between commands.
    var running: String?
    var runningSince: Date?
    /// The running command in plain words (protocol `running_explain`).
    var runningExplain: CmdExplain?
    /// Claude Code says it waits on you in its own dialog; shown when no
    /// card of it is open here: answered only in the window.
    var waitingInWindow: Bool = false
    /// Swiped out of the lists: left out of them here too;
    /// it goes on, and is back by itself when something new happens in it.
    var hidden: Bool = false
    /// What it waits for in its window, where that window is and what the card's buttons can do
    /// (`in_window`); with `later` once put off.
    var inWindow: InWindowInfo?
    /// What it used since install on this computer, all four kinds of tokens, and the same at
    /// API prices when priced; none before its first request.
    var usageTokens: Int?
    var usageUsd: Double?
    /// When it was started: "Today 14:20 Start" at its top right; unknown for old ones.
    var startedAt: Date?
    /// When the running turn started (protocol `turn_since`), for the order of Home's "Working on it"; none while no turn runs.
    var turnSince: Date?
    /// When it last began to work (protocol `last_turn_at`): kept after the turn ends, for the
    /// order of "Tasks"; none from an older computer.
    var lastTurnAt: Date?
    /// Busy and waiting for nobody: when the window of it that has been still the longest last did something (protocol
    /// `quiet_since`). "N minutes quiet" counts from it; none from an older computer.
    var quietSince: Date?
    /// Its turn ended, but work it left running goes on (protocol `background`: background commands, subagents;
    /// without it a window at work was gone from Home). `busy` stays true meanwhile; this says it waits for that work.
    var behind = false
    /// What that work is, piece by piece; none from an older computer or while a turn runs.
    var background: BgWork?
    /// Its project publishes versions (protocol `release_check`): merged is not the end of it.
    var releaseCheck = false
    /// The steps the window listed with Claude Code's own checklist tool.
    var checklist: ChecklistInfo?
    /// The task it was split off from (protocol `parent`): a desktop session started from
    /// another one, or a stopped one carried on in a copy.
    var parent: String?
    /// A round finished and not yet seen in CouchShip (the official sidebar's blue dot): recorded by the computer, the same for phone and Mac; an older computer does not send it, treated as none
    var unseen = false
    /// Pin: pinned at the top of the task page, recorded by the computer; an older computer does not send it, treated as none
    var pinned = false
    /// Added before install, window never opened: history, not finished work, so Home's "Recent tasks" does not list it; an older computer does not send it, treated as none
    var history = false
    /// The last round stopped on an error (protocol `failed_at`), from what time; none once it works again or is waiting for you; an older computer does not send it
    var failedAt: Date?
    /// The "People" in the window: who is in it, added for this window or the whole project; none when nobody is
    var people: [TaskPerson] = []

    /// What the task is shown as: Claude's window title, the same as in the Claude sidebar
    /// (the first words alone did not match the sidebar).
    var title: String { name }
    /// Working in a separate copy, not in the project folder itself: the computer says so
    /// (`in_copy`, a linked worktree). The branch name stays off the screen (rule two).
    var inCopy: Bool { copy == true }
    var copy: Bool?
    /// "Usage 96.9M" after the model on a task's last line (CostLine); none before its first request.
    var usageShort: String? {
        guard let n = usageTokens, n > 0 else { return nil }
        return L("task.usageShort %@", Fmt.tokens(n))
    }
    /// "$243.10" at the line's end, always whole; none for a model not on the price list.
    var usageMoney: String? {
        guard usageShort != nil, let usd = usageUsd else { return nil }
        return UsageModel.money(usd)
    }

    enum CodingKeys: String, CodingKey {
        case id, name, project, branch, stage, busy, window, tier, commits, uncommitted, asked, running
        case lastActivity = "last_activity", lastCommand = "last_command", needsReopen = "needs_reopen"
        case copy = "in_copy"
        case stuckMin = "stuck_min", mainBranch = "main_branch", committedAt = "committed_at"
        case mergedAt = "merged_at", verifiedAt = "verified_at", awayUntil = "away_until", releasedAt = "released_at"
        case model, effort, modelLabel = "model_label", waitingInWindow = "waiting_in_window"
        case modelWindowDiffers = "model_window_differs"
        case inWindow = "in_window"
        case usage
        case runningExplain = "running_explain"
        case turnSince = "turn_since", checklist, startedAt = "started_at", releaseCheck = "release_check"
        case lastTurnAt = "last_turn_at", quietSince = "quiet_since"
        case background
        case hidden, parent
        case unseen, pinned, history
        case failedAt = "failed_at"
        case mode
        case people
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        project = (try? c.decode(String.self, forKey: .project)) ?? ""
        branch = try? c.decode(String.self, forKey: .branch)
        stage = (try? c.decode(String.self, forKey: .stage)) ?? "doing"
        busy = (try? c.decode(Bool.self, forKey: .busy)) ?? false
        window = (try? c.decode(String.self, forKey: .window)) ?? "open"
        tier = (try? c.decode(String.self, forKey: .tier)) ?? "ask"
        mode = try? c.decode(String.self, forKey: .mode)
        lastActivity = ISO.date(try? c.decode(String.self, forKey: .lastActivity))
        lastCommand = try? c.decode(String.self, forKey: .lastCommand)
        needsReopen = (try? c.decode(Bool.self, forKey: .needsReopen)) ?? false
        stuckMin = try? c.decode(Int.self, forKey: .stuckMin)
        mainBranch = try? c.decode(String.self, forKey: .mainBranch)
        copy = try? c.decode(Bool.self, forKey: .copy)
        waitingInWindow = (try? c.decode(Bool.self, forKey: .waitingInWindow)) ?? false
        hidden = (try? c.decode(Bool.self, forKey: .hidden)) ?? false
        inWindow = try? c.decode(InWindowInfo.self, forKey: .inWindow)
        commits = try? c.decode(Int.self, forKey: .commits)
        uncommitted = try? c.decode(Int.self, forKey: .uncommitted)
        committedAt = ISO.date(try? c.decode(String.self, forKey: .committedAt))
        mergedAt = ISO.date(try? c.decode(String.self, forKey: .mergedAt))
        verifiedAt = ISO.date(try? c.decode(String.self, forKey: .verifiedAt))
        awayUntil = ISO.date(try? c.decode(String.self, forKey: .awayUntil))
        releasedAt = ISO.date(try? c.decode(String.self, forKey: .releasedAt))
        model = try? c.decode(String.self, forKey: .model)
        modelLabel = try? c.decode(String.self, forKey: .modelLabel)
        effort = try? c.decode(String.self, forKey: .effort)
        modelWindowDiffers = (try? c.decode(Bool.self, forKey: .modelWindowDiffers)) ?? false
        asked = (try? c.decode(String.self, forKey: .asked)).flatMap { $0.isEmpty ? nil : $0 }
        let r = try? c.decode([String: String].self, forKey: .running)
        running = r?["command"].map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        runningSince = ISO.date(r?["since"])
        runningExplain = try? c.decode(CmdExplain.self, forKey: .runningExplain)
        let u = try? c.decode([String: Double].self, forKey: .usage)
        usageTokens = u?["tokens"].map { Int($0) }
        usageUsd = u?["usd"]
        startedAt = ISO.date(try? c.decode(String.self, forKey: .startedAt))
        turnSince = ISO.date(try? c.decode(String.self, forKey: .turnSince))
        lastTurnAt = ISO.date(try? c.decode(String.self, forKey: .lastTurnAt))
        quietSince = ISO.date(try? c.decode(String.self, forKey: .quietSince))
        behind = (try? c.decodeNil(forKey: .background)) == false
        background = try? c.decode(BgWork.self, forKey: .background)
        releaseCheck = (try? c.decode(Bool.self, forKey: .releaseCheck)) ?? false
        checklist = (try? c.decode(ChecklistInfo.self, forKey: .checklist)).flatMap { $0.items.isEmpty ? nil : $0 }
        parent = (try? c.decode(String.self, forKey: .parent)).flatMap { $0.isEmpty ? nil : $0 }
        unseen = (try? c.decode(Bool.self, forKey: .unseen)) ?? false
        pinned = (try? c.decode(Bool.self, forKey: .pinned)) ?? false
        history = (try? c.decode(Bool.self, forKey: .history)) ?? false
        failedAt = ISO.date(try? c.decode(String.self, forKey: .failedAt))
        people = (try? c.decode([TaskPerson].self, forKey: .people)) ?? []
    }

    /// The window's steps while they are about what runs now: none with no list, or a list
    /// all done before this turn began (a new question after it).
    var checklistNow: ChecklistInfo? {
        guard let c = checklist else { return nil }
        if c.items.contains(where: { $0.status != "completed" }) { return c }
        guard let since = turnSince, let at = c.changed else { return nil }
        return at >= since ? c : nil
    }
}

/// A window's checklist as it stands.
struct ChecklistInfo: Decodable, Equatable, Sendable {
    struct Step: Decodable, Equatable, Sendable, Identifiable {
        var id: String
        var text: String
        /// `pending`, `in_progress` or `completed`.
        var status: String
    }
    var items: [Step]
    /// When the computer last saw it change.
    var changed: Date?

    enum CodingKeys: String, CodingKey { case items, changed = "at" }
    init(items: [Step], at: Date?) { self.items = items; changed = at }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        items = (try? c.decode([Step].self, forKey: .items)) ?? []
        changed = ISO.date(try? c.decode(String.self, forKey: .changed))
    }

    var done: Int { items.filter { $0.status == "completed" }.count }
    /// The first step going, counted from 1, and its words on one line (a list item can hold line breaks).
    var current: (n: Int, text: String)? {
        items.firstIndex { $0.status == "in_progress" }.map { ($0 + 1, items[$0].text.split(whereSeparator: \.isNewline).joined(separator: " ")) }
    }
    /// What the ring shows: how many are done; the step going does not count yet
    /// ("6/6" as the sixth began read as finished).
    var at: Dial.At { Dial.At(n: done, total: items.count) }
}

extension TaskItem {
    /// The question that went back to its window, as a card, while it can be answered from here (the phone's `windowCard`).
    func windowCard(_ cards: [Card]) -> Card? {
        guard let i = inWindow, i.canAnswer, var c = i.card, !cards.contains(where: { $0.id == c.id || ($0.taskId == id && $0.kind != "merge") }) else { return nil }
        c.taskId = id
        c.window = id
        c.since = i.since ?? c.since
        c.later = i.later
        c.ignored = i.ignored
        c.sending = nil
        c.answerHere = c.isShort
        return c
    }

    static func decodeOne(_ json: String) -> TaskItem? { try? UIState.decoder.decode(TaskItem.self, from: Data(json.utf8)) }
}

struct Quota: Decodable, Equatable, Sendable {
    var pct: Int
    var resetAt: Date?
    enum CodingKeys: String, CodingKey { case pct; case resetAt = "reset_at" }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        pct = try c.decode(Int.self, forKey: .pct)
        resetAt = ISO.date(try? c.decode(String.self, forKey: .resetAt))
    }
}

/// A limit of another kind than the 5-hour and 7-day ones, under Claude Code's own name for it
/// (`quota.more`): whatever Claude Code reports is shown, so a kind it adds later needs
/// no new CouchShip. `pct` is what is left, as `Quota.pct`.
struct QuotaMore: Decodable, Equatable, Sendable, Identifiable {
    var id: String { kind }
    var kind: String
    var pct: Int
    var resetAt: Date?
    enum CodingKeys: String, CodingKey { case kind, pct; case resetAt = "reset_at" }
    init(kind: String, pct: Int, resetAt: Date?) {
        self.kind = kind
        self.pct = pct
        self.resetAt = resetAt
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        pct = min(100, max(0, try c.decode(Int.self, forKey: .pct)))
        resetAt = ISO.date(try? c.decode(String.self, forKey: .resetAt))
    }

    /// The most rows shown (the core passes on no more either).
    static let maxRows = 8

    /// The rows to show now, as the phone's `quotaMoreNow`: one past its reset time is left out (Claude Code drops it
    /// then too), one with no reset time stays; at most eight.
    static func rows(_ more: [QuotaMore]?, now: Date) -> [QuotaMore] {
        Array((more ?? []).filter { m in m.resetAt.map { $0 > now } ?? true }.prefix(maxRows))
    }

    /// What it is called, as the phone's `quotaMoreName`: `spend_limit` (documented: a gateway's
    /// spend limit) is "Spend limit"; `five_hour_x` / `seven_day_x` read "Weekly limit（X）" (Claude Code reports none
    /// today; the names follow its two); anything else is "Other limit (x)" with its own name.
    var name: String {
        if kind == "spend_limit" { return L("quota.spend") }
        if let x = Self.named(kind, after: "five_hour_") { return L("quota.h5Of %@", x) }
        if let x = Self.named(kind, after: "seven_day_") { return L("quota.d7Of %@", x) }
        let plain = kind.split(separator: "_").joined(separator: " ")
        return L("quota.other %@", plain.isEmpty ? kind : plain)
    }

    /// `seven_day_big_models` after `seven_day_` → "Big Models"; nil when the kind does not start so or nothing follows.
    private static func named(_ kind: String, after prefix: String) -> String? {
        guard kind.hasPrefix(prefix) else { return nil }
        let words = kind.dropFirst(prefix.count).split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }
        return words.isEmpty ? nil : words.joined(separator: " ")
    }
}

struct Quotas: Decodable, Equatable, Sendable {
    var h5: Quota?
    var d7: Quota?
    /// The other kinds Claude Code reports; nil when there are none or the core is an older one.
    var more: [QuotaMore]? = nil
}

extension Quotas {
    private enum Keys: String, CodingKey { case h5, d7, more }
    /// One kind that does not read is left out alone, never the whole computer row.
    private struct Loose: Decodable {
        let value: QuotaMore?
        init(from d: Decoder) throws { value = try? QuotaMore(from: d) }
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        h5 = try c.decodeIfPresent(Quota.self, forKey: .h5)
        d7 = try c.decodeIfPresent(Quota.self, forKey: .d7)
        let rows = (try? c.decodeIfPresent([Loose].self, forKey: .more))?.compactMap(\.value) ?? []
        var seen = Set<String>()
        let kept = rows.filter { !$0.kind.isEmpty && seen.insert($0.kind).inserted }
        more = kept.isEmpty ? nil : kept
    }
}

extension Quota {
    init(pct: Int, resetAt: Date?) {
        self.pct = pct
        self.resetAt = resetAt
    }

    /// Past its reset time and nothing newer measured: from 0, with no reset time (2026-12-04: in the morning it still
    /// said what was used the night before, one used up said "Back at 03:20" in red; the phone's `quotaNow`).
    func at(_ now: Date) -> Quota { resetAt.map { $0 <= now } == true ? Quota(pct: 100, resetAt: nil) : self }
}

extension Quotas {
    func at(_ now: Date) -> Quotas { Quotas(h5: h5?.at(now), d7: d7?.at(now), more: more) }
}

extension Computer {
    /// The limits as they stand now (`Quota.at`).
    var quotaNow: Quotas? { quota?.at(Date()) }
}

struct Relay: Decodable, Equatable, Sendable {
    var up: Bool
    /// Milliseconds since the epoch; 0 when never.
    var since: Double?
}

/// One model to pick (`computer.models`).
struct ModelInfo: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var model: String
    var label: String
    var priceRatio: Double?
    var defaultEffort: String?
    var tag: JSON?
    enum CodingKeys: String, CodingKey { case id, model, label, tag; case priceRatio = "price_ratio", defaultEffort = "default_effort" }
    /// The short word in this language (zh-Hans counts as zh-CN), none when missing or over 8 letters.
    func tagText(_ lang: String) -> String? {
        guard let tag, case .obj(let o) = tag else { return nil }
        let l = lang.lowercased()
        let key = o.keys.first { $0.lowercased() == l }
            ?? o.keys.first { l.hasPrefix("zh") ? $0.lowercased().hasPrefix("zh") : $0.lowercased() == String(l.prefix(2)) }
        guard let k = key, let t = o[k]?.string, !t.isEmpty, t.count <= 8 else { return nil }
        return t
    }
}

struct Computer: Decodable, Equatable, Sendable {
    var label: String?
    var models: [ModelInfo]?
    var quota: Quotas?
    var todayTokens: Int?
    /// Today's cost at API prices; nil when nothing today was priced.
    var todayUsd: Double?
    var relay: Relay?
    /// The projects archived (`project.archive`, 2026-12-03), by name: their tasks are left out of the lists.
    var archivedProjects: [String] = []
    /// What the new task page shows and sends first: the last new
    /// task's model and effort, Claude Code's settings' model, or the latest task's; nil when none is known.
    var newTaskModel: NewTaskPick?
    /// The mode a new task starts on: as the person last had it on this computer, else `auto`.
    var newTaskMode: String?
    /// Claude Code's own slash commands, popped up over a task's message box when "/" is typed;
    /// nil when the computer did not read them.
    var commands: [SlashCommand]?
    /// The helpers a new task can be started as (`--agent`): Claude Code's own,
    /// by name; nil from an older core (no "Helper" on the page then).
    var agents: [String]?
    /// Whether "Use Chrome" starts on: as the last new task was started; nil from an older core
    /// (no switch then).
    var newTaskChrome: Bool?
    /// The computer is still reading the tasks and spending from before CouchShip, a new install's
    /// first minute or two (`reading_past`, 2026-12-18): home says so instead of looking empty.
    var readingPast = false
    enum CodingKeys: String, CodingKey {
        case label, quota, relay, models, commands, agents
        case newTaskChrome = "new_task_chrome"
        case readingPast = "reading_past"
        case todayTokens = "today_tokens"
        case todayUsd = "today_usd"
        case archivedProjects = "archived_projects"
        case newTaskModel = "new_task_model"
        case newTaskMode = "new_task_mode"
    }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        label = try? c.decode(String.self, forKey: .label)
        quota = try? c.decode(Quotas.self, forKey: .quota)
        todayTokens = try? c.decode(Int.self, forKey: .todayTokens)
        todayUsd = try? c.decode(Double.self, forKey: .todayUsd)
        relay = try? c.decode(Relay.self, forKey: .relay)
        models = try? c.decode(Lossy<ModelInfo>.self, forKey: .models).items
        archivedProjects = (try? c.decode([String].self, forKey: .archivedProjects)) ?? []
        newTaskModel = try? c.decode(NewTaskPick.self, forKey: .newTaskModel)
        newTaskMode = try? c.decode(String.self, forKey: .newTaskMode)
        commands = try? c.decode(Lossy<SlashCommand>.self, forKey: .commands).items
        agents = (try? c.decode(Lossy<AgentName>.self, forKey: .agents).items)?.map(\.name).filter { !$0.isEmpty }
        if agents?.isEmpty == true { agents = nil }
        newTaskChrome = try? c.decode(Bool.self, forKey: .newTaskChrome)
        readingPast = (try? c.decode(Bool.self, forKey: .readingPast)) ?? false
    }
}

/// One of `computer.agents`.
struct AgentName: Decodable, Equatable, Sendable {
    var name: String
}

/// A model and effort for a new task (`computer.new_task_model`).
struct NewTaskPick: Decodable, Equatable, Sendable {
    var model: String
    var effort: String?
}

struct Daily: Decodable, Equatable, Sendable {
    var pending: Int
    /// Today's batch, the same as the main window's "Today" `main.batch` (`daily_for_ui`): the mini
    /// window draws its suggestions from here (borrowing the main
    /// window's one page lost it to the usage page there). Null until the core sends it.
    var batch: JSON = .null
    /// "For later": there even with no batch for today.
    var later: JSON = .null
    /// "Not now" as the computer says it.
    var again: JSON = .null
    init(pending: Int, batch: JSON = .null, later: JSON = .null) {
        self.pending = pending
        self.batch = batch
        self.later = later
    }
    enum CodingKeys: String, CodingKey { case pending, batch, later, again }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        pending = try c.decode(Int.self, forKey: .pending)
        batch = (try? c.decode(JSON.self, forKey: .batch)) ?? .null
        later = (try? c.decode(JSON.self, forKey: .later)) ?? .null
        again = (try? c.decode(JSON.self, forKey: .again)) ?? .null
    }
}

/// A folder a new task can start in.
struct ProjectInfo: Decodable, Equatable, Sendable, Identifiable {
    var id: String
    var name: String
    var path: String
    var git: Bool
    var exists: Bool
    var lastUsed: Date?
    enum CodingKeys: String, CodingKey { case id, name, path, git, exists; case lastUsed = "last_used" }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        path = (try? c.decode(String.self, forKey: .path)) ?? ""
        git = (try? c.decode(Bool.self, forKey: .git)) ?? false
        exists = (try? c.decode(Bool.self, forKey: .exists)) ?? true
        lastUsed = ISO.date(try? c.decode(String.self, forKey: .lastUsed))
    }
}

struct Mini: Decodable, Equatable, Sendable {
    var cards: [Card] = []
    var projects: [ProjectInfo] = []
    var tasks: [TaskItem] = []
    var computer = Computer()
    var daily: Daily?
    /// The tasks the lists show: not ignored, their project not archived.
    var listed: [TaskItem] { Self.listed(tasks, computer) }
    static func listed(_ tasks: [TaskItem], _ computer: Computer) -> [TaskItem] {
        let archived = Set(computer.archivedProjects)
        return tasks.filter { !$0.hidden && !archived.contains($0.project) }
    }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        cards = (try? c.decode(Lossy<Card>.self, forKey: .cards).items) ?? []
        tasks = (try? c.decode(Lossy<TaskItem>.self, forKey: .tasks).items) ?? []
        computer = (try? c.decode(Computer.self, forKey: .computer)) ?? Computer()
        daily = try? c.decode(Daily.self, forKey: .daily)
        projects = Self.sortedProjects((try? c.decode(Lossy<ProjectInfo>.self, forKey: .projects).items) ?? [])
    }
    /// The projects, the one used last first.
    static func sortedProjects(_ p: [ProjectInfo]) -> [ProjectInfo] {
        p.sorted { ($0.lastUsed ?? .distantPast) > ($1.lastUsed ?? .distantPast) }
    }
    enum CodingKeys: String, CodingKey { case cards, tasks, computer, daily, projects }
}

struct Banner: Decodable, Equatable, Sendable {
    var kind: String
    var since: Double?
    var count: Int?
    /// `min_version`: the oldest app the server takes.
    var min: String?
}

struct Notify: Decodable, Equatable, Sendable {
    var id: String
    var kind: String
    var taskName: String
    var cardId: String
    enum CodingKeys: String, CodingKey { case id, kind; case taskName = "task_name", cardId = "card_id" }
}

struct UIState: Decodable, Equatable, Sendable {
    var version: UInt64 = 0
    var screen = "mini"
    var badge = 0
    var coreVersion = ""
    var mini = Mini()
    var banners: [Banner] = []
    var notify: [Notify] = []
    var settings: JSON = .null
    var main: JSON = .null
    var setup: JSON = .null
    var ask: JSON = .null
    /// Who I am (name, picture, email) and my clone; null while contacts are not there (no phone connected yet).
    var profile: JSON = .null
    var clone: JSON = .null
    /// Contacts on this computer: always there, `status` says why not.
    var people: JSON = .null
    /// What came of the Mac's own requests (say, stop, tier…): `{ type, req_msg_id, outcome }`.
    var results: JSON = .null
    /// The task page's detail and changes, decoded once when `main` changes: decoded from `main` on every redraw, a 20 000-line diff took the app to 1 GB.
    /// They are taken out of `main`, so they are not kept twice.
    var pageDetail: Detail?
    var pageDiff: TaskDiff?

    enum CodingKeys: String, CodingKey {
        case version, screen, badge, mini, banners, notify, settings, main, setup, ask, results, profile, clone, people
        case coreVersion = "core_version"
    }

    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        version = (try? c.decode(UInt64.self, forKey: .version)) ?? 0
        screen = (try? c.decode(String.self, forKey: .screen)) ?? "mini"
        badge = (try? c.decode(Int.self, forKey: .badge)) ?? 0
        coreVersion = (try? c.decode(String.self, forKey: .coreVersion)) ?? ""
        mini = (try? c.decode(Mini.self, forKey: .mini)) ?? Mini()
        banners = (try? c.decode(Lossy<Banner>.self, forKey: .banners).items) ?? []
        notify = (try? c.decode(Lossy<Notify>.self, forKey: .notify).items) ?? []
        settings = (try? c.decode(JSON.self, forKey: .settings)) ?? .null
        takeMain((try? c.decode(JSON.self, forKey: .main)) ?? .null, typed: try? c.decode(MainTyped.self, forKey: .main))
        setup = (try? c.decode(JSON.self, forKey: .setup)) ?? .null
        ask = (try? c.decode(JSON.self, forKey: .ask)) ?? .null
        results = (try? c.decode(JSON.self, forKey: .results)) ?? .null
        profile = (try? c.decode(JSON.self, forKey: .profile)) ?? .null
        clone = (try? c.decode(JSON.self, forKey: .clone)) ?? .null
        people = (try? c.decode(JSON.self, forKey: .people)) ?? .null
    }

    static let decoder = JSONDecoder()

    /// The task page's detail and changes as they come in `main`.
    struct MainTyped: Decodable, Sendable {
        var detail: Detail?
        var diff: TaskDiff?
        enum CodingKeys: String, CodingKey { case detail, diff }
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            detail = try? c.decode(Detail.self, forKey: .detail)
            diff = try? c.decode(TaskDiff.self, forKey: .diff)
        }
    }

    /// A new `main`: its detail and changes kept typed, the rest as it came.
    mutating func takeMain(_ m: JSON, typed: MainTyped?) {
        pageDetail = typed?.detail
        pageDiff = typed?.diff
        if case .obj(var o) = m {
            o.removeValue(forKey: "detail")
            o.removeValue(forKey: "diff")
            main = .obj(o)
        } else {
            main = m
        }
    }

    static func decode(_ data: Data) -> UIState {
        (try? decoder.decode(UIState.self, from: data)) ?? UIState()
    }
}

// ------------------------------------------------------------------ the task page (main.detail, main.diff)

struct Running: Decodable, Equatable, Sendable {
    var command: String
    var since: Date?
    enum CodingKeys: String, CodingKey { case command, since }
    init(command: String, since: Date?) { self.command = command; self.since = since }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        command = try c.decode(String.self, forKey: .command)
        since = ISO.date(try? c.decode(String.self, forKey: .since))
    }
}

struct CommandRun: Decodable, Equatable, Sendable {
    var command: String
    var at: Date?
    /// The command in plain words, read by the core like a run card's; none when unread.
    var explain: CmdExplain?
    /// It failed.
    var error = false
    enum CodingKeys: String, CodingKey { case command, at, explain, error }
    init(command: String, at: Date?, explain: CmdExplain? = nil, error: Bool = false) {
        self.command = command; self.at = at; self.explain = explain; self.error = error
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        command = try c.decode(String.self, forKey: .command)
        at = ISO.date(try? c.decode(String.self, forKey: .at))
        explain = try? c.decode(CmdExplain.self, forKey: .explain)
        error = (try? c.decode(Bool.self, forKey: .error)) ?? false
    }
}

/// A step that is not a command (`steps`): a file
/// read, a search, an edit, a helper sent off, a web lookup.
struct ProcStep: Decodable, Equatable, Sendable {
    /// `read`, `search`, `edit`, `agent` or `web`.
    var kind: String
    var file: String?
    var what: String?
    var at: Date?
    /// For a helper: when it came back.
    var doneAt: Date?
    var error = false
    enum CodingKeys: String, CodingKey { case kind, file, what, at, error; case doneAt = "done_at" }
    init(kind: String, file: String? = nil, what: String? = nil, at: Date?, doneAt: Date? = nil, error: Bool = false) {
        self.kind = kind; self.file = file; self.what = what; self.at = at; self.doneAt = doneAt; self.error = error
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        file = try? c.decode(String.self, forKey: .file)
        what = try? c.decode(String.self, forKey: .what)
        at = ISO.date(try? c.decode(String.self, forKey: .at))
        doneAt = ISO.date(try? c.decode(String.self, forKey: .doneAt))
        error = (try? c.decode(Bool.self, forKey: .error)) ?? false
    }
}

/// A picture pasted with a message on the computer (`images`): the core keeps
/// it in `<data dir>/images`, the original as `<id>.orig.<ext>`, a preview as `<id>.jpg`.
struct MsgImage: Decodable, Equatable, Sendable {
    var id: String
    var name: String?
}

/// A file sent from a phone (protocol `file`): what the message is about. Its `text` is the
/// sentence the computer gave Claude, never shown; a picture is in the message's `images` too.
struct MsgFile: Decodable, Equatable, Sendable {
    var name: String
    var mime: String
    var size: Int?
    var isImage: Bool { mime.hasPrefix("image/") }
}

struct Message: Decodable, Equatable, Sendable {
    var who: String
    var via: String?
    var input: String?
    var text: String
    var images: [MsgImage] = []
    /// The names of the other files that went with the words.
    var attachments: [String] = []
    var at: Date?
    /// Said from a phone: when the phone sent it (protocol `sent_at`); it stands there in
    /// the conversation, not where the window took it.
    var sentAt: Date?
    var file: MsgFile?
    /// A note (`who: note`): `kind: model`, `outcome` applied / failed.
    var kind: String?
    var outcome: String?
    var modelLabel: String?
    var effort: String?
    var prevLabel: String?
    var prevEffort: String?
    var reason: String?
    /// Said in the middle of a turn, before a step.
    var mid = false
    /// A `kind: turn` note: how long the turn took, in milliseconds.
    var ms: Int?
    /// A `kind: drawing` note: the picture Claude drew for the person, a piece of SVG or HTML
    /// as it wrote it; only with `outcome: ok`. Drawn by `DrawingView`, kept apart from everything else.
    var code: String?
    enum CodingKeys: String, CodingKey {
        case who, via, input, text, images, attachments, at, kind, outcome, reason, effort, mid, ms, file, code
        case sentAt = "sent_at"
        case modelLabel = "model_label", prevLabel = "prev_label", prevEffort = "prev_effort"
    }
    init(who: String, text: String, at: Date?, via: String? = nil, mid: Bool = false, kind: String? = nil, outcome: String? = nil, ms: Int? = nil,
         sentAt: Date? = nil, file: MsgFile? = nil, images: [MsgImage] = [], attachments: [String] = [], code: String? = nil) {
        self.who = who; self.text = text; self.at = at; self.via = via; self.mid = mid
        self.kind = kind; self.outcome = outcome; self.ms = ms
        self.sentAt = sentAt; self.file = file; self.images = images; self.attachments = attachments; self.code = code
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        who = (try? c.decode(String.self, forKey: .who)) ?? "claude"
        via = try? c.decode(String.self, forKey: .via)
        input = try? c.decode(String.self, forKey: .input)
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        images = (try? c.decode([MsgImage].self, forKey: .images)) ?? []
        attachments = (try? c.decode([String].self, forKey: .attachments)) ?? []
        at = ISO.date(try? c.decode(String.self, forKey: .at))
        sentAt = ISO.date(try? c.decode(String.self, forKey: .sentAt))
        file = try? c.decode(MsgFile.self, forKey: .file)
        kind = try? c.decode(String.self, forKey: .kind)
        outcome = try? c.decode(String.self, forKey: .outcome)
        modelLabel = try? c.decode(String.self, forKey: .modelLabel)
        effort = try? c.decode(String.self, forKey: .effort)
        prevLabel = try? c.decode(String.self, forKey: .prevLabel)
        prevEffort = try? c.decode(String.self, forKey: .prevEffort)
        reason = try? c.decode(String.self, forKey: .reason)
        mid = (try? c.decode(Bool.self, forKey: .mid)) ?? false
        ms = try? c.decode(Int.self, forKey: .ms)
        code = try? c.decode(String.self, forKey: .code)
    }

    /// Where it stands in the conversation: when it was sent, else when it was said.
    var when: Date? { sentAt ?? at }

    /// What the conversation shows: a bubble (you / Claude), a centred note line, a picture Claude drew, or nothing (a `who` the app does not know).
    enum Shape: Equatable { case bubble, note(String, failed: Bool), drawing(DrawingState), hidden }
    var shape: Shape {
        switch who {
        case "you", "claude": return .bubble
        // A picture Claude drew for the person: drawn where it was drawn. Too big, or not sent by an older plugin in
        // that window (and anything a newer computer says that this app does not know): a sentence, never a blank.
        case "note" where kind == "drawing":
            if outcome == "ok", let c = code, !c.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .drawing(.ok(c)) }
            return .drawing(outcome == "too_big" ? .tooBig : .missing)
        case "note" where kind == "model":
            let time = at.map { Fmt.time.string(from: $0) } ?? ""
            let model = modelLabel ?? ""
            if outcome == "failed" {
                let why = reason.flatMap { $0.isEmpty ? nil : $0 } ?? L("note.modelNotOnPc")
                let was = [prevLabel, prevEffort.map { L("model.e_" + $0) }].compactMap { $0 }.joined(separator: " ")
                return .note(Fmt.flat(L("note.modelFailed %@ %@ %@ %@", model, why, was, time)), failed: true)
            }
            let depth = effort.map { L("model.e_" + $0) } ?? ""
            return .note(Fmt.flat(L("note.modelChanged %@ %@ %@", model, depth, time)), failed: false)
        // A question settled elsewhere and taken away by itself.
        case "note" where kind == "settled" && !text.isEmpty:
            return .note(L(outcome == "branch_gone" ? "note.settledGone %@" : "note.settledMerged %@", text), failed: false)
        default: return .hidden
        }
    }
}

struct Detail: Decodable, Equatable, Sendable {
    var taskId = ""
    var startedAt: Date?
    var running: [Running] = []
    var turnDoneAt: Date?
    var stoppedAt: Date?
    var commands: [CommandRun] = []
    var messages: [Message] = []
    var earlier = 0
    /// The other steps.
    var steps: [ProcStep] = []
    /// When the turn now running (or the last one) started.
    var turnStartedAt: Date?
    /// Its conversation read from Claude Code's own record (a task CouchShip has none of): `read`,
    /// `reading`, `none` (Claude keeps 30 days), `failed`, `unsupported` (an Intel Mac); nil for the others.
    var past: String?
    /// What Claude is doing this moment inside one model request (`live`): only while the task is busy and a request is under way; nil from an older core.
    var live: LiveNow?
    enum CodingKeys: String, CodingKey {
        case running, commands, messages, earlier, steps, past, live
        case taskId = "task_id", startedAt = "started_at", turnDoneAt = "turn_done_at", stoppedAt = "stopped_at"
        case turnStartedAt = "turn_started_at"
    }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        taskId = (try? c.decode(String.self, forKey: .taskId)) ?? ""
        startedAt = ISO.date(try? c.decode(String.self, forKey: .startedAt))
        running = (try? c.decode(Lossy<Running>.self, forKey: .running).items) ?? []
        turnDoneAt = ISO.date(try? c.decode(String.self, forKey: .turnDoneAt))
        stoppedAt = ISO.date(try? c.decode(String.self, forKey: .stoppedAt))
        commands = (try? c.decode(Lossy<CommandRun>.self, forKey: .commands).items) ?? []
        messages = (try? c.decode(Lossy<Message>.self, forKey: .messages).items) ?? []
        earlier = (try? c.decode(Int.self, forKey: .earlier)) ?? 0
        steps = (try? c.decode(Lossy<ProcStep>.self, forKey: .steps).items) ?? []
        turnStartedAt = ISO.date(try? c.decode(String.self, forKey: .turnStartedAt))
        past = try? c.decode(String.self, forKey: .past)
        live = try? c.decode(LiveNow.self, forKey: .live)
    }
}

/// [`Detail.live`]: `thinking` (the request went out, nothing visible: what it thinks is never shown), `writing` (its words
/// so far in `text`), `tool` (a tool call being written: `tool`, and `what`, the file's name or the command, once known).
struct LiveNow: Decodable, Equatable, Sendable {
    var phase: String
    var since: Date?
    var tool: String?
    var what: String?
    var text: String?
    enum CodingKeys: String, CodingKey { case phase, since, tool, what, text }
    init(phase: String, since: Date? = nil, tool: String? = nil, what: String? = nil, text: String? = nil) {
        self.phase = phase; self.since = since; self.tool = tool; self.what = what; self.text = text
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        phase = try c.decode(String.self, forKey: .phase)
        since = ISO.date(try? c.decode(String.self, forKey: .since))
        tool = try? c.decode(String.self, forKey: .tool)
        what = try? c.decode(String.self, forKey: .what)
        text = try? c.decode(String.self, forKey: .text)
    }
}

struct DiffHunk: Decodable, Equatable, Sendable { var lines: [DiffLine] }

struct DiffFile: Decodable, Equatable, Sendable, Identifiable {
    var path: String
    var new: Bool?
    var add: Int
    var del: Int
    var hidden: Bool?
    var binary: Bool?
    var cut: Bool?
    var hunks: [DiffHunk]?
    var id: String { path }
}

struct TaskDiff: Decodable, Equatable, Sendable {
    var taskId: String?
    var files: [DiffFile] = []
    var error: String?
    /// Changed files past the 200 listed, only counted.
    var more = 0
    /// Every file's lines came ("View changes" asked for them); else names and counts only.
    var lines = false
    enum CodingKeys: String, CodingKey { case files, error, more, lines; case taskId = "task_id" }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        taskId = try? c.decode(String.self, forKey: .taskId)
        files = (try? c.decode(Lossy<DiffFile>.self, forKey: .files).items) ?? []
        error = try? c.decode(String.self, forKey: .error)
        more = (try? c.decode(Int.self, forKey: .more)) ?? 0
        lines = (try? c.decode(Bool.self, forKey: .lines)) ?? false
    }
}

extension UIState {
    /// The task page's data, when the core's `main` is about `task` (on "Tasks" or the log page's
    /// right side).
    func detail(for task: String?) -> (Detail?, TaskDiff?) {
        guard ["task", "log"].contains(main["page"].string ?? ""), main["task_id"].string == task else { return (nil, nil) }
        return (pageDetail, pageDiff)
    }
}

/// A window waiting on the person in its own dialog (`in_window`).
struct InWindowInfo: Equatable, Decodable {
    /// `permission` or `input`.
    var waitsFor: String
    /// `background`, `claude_app`, `app` (named in `app`) or `terminal`.
    var place: String
    var app: String?
    /// Its own name on the Claude side, to look for it there.
    var windowName: String?
    /// A background window's short id (`claude attach {id}`).
    var shortId: String?
    var since: Date?
    /// What it wants to do and its command, from the card it had here.
    var asked: String?
    var command: String?
    /// `returned` or `not_here`.
    var why: String
    var canOpen: Bool
    var canStop: Bool
    var later: Bool
    /// Ignored from "Later": in no list; the window goes on waiting.
    var ignored = false
    /// What allowing its command does (`explain.impact`), what CouchShip
    /// said for the person before this wait (`said`), whether CouchShip brought the window back
    /// itself, and whether "Allow here" can answer it from here.
    var impact: String?
    var saidKind: String?
    var saidAt: Date?
    var broughtBack: Bool
    var canAllow: Bool
    /// The card this was here before it went back to the window, whole (2026-12-04); whether it can be answered from
    /// here, and if not why: `not_here` (it never came by CouchShip), `no_plugin` (CouchShip is not in that window now).
    var card: Card?
    var canAnswer: Bool
    var noAnswer: String?

    enum CodingKeys: String, CodingKey {
        case place, app, since, asked, command, why, later, ignored, explain, said, card
        case waitsFor = "waits_for", windowName = "window_name", shortId = "short_id"
        case canOpen = "can_open", canStop = "can_stop", broughtBack = "brought_back", canAllow = "can_allow"
        case canAnswer = "can_answer", noAnswer = "no_answer"
    }
    private struct ExplainImpact: Decodable { var impact: String? }
    private struct SaidFor: Decodable { var kind: String?; var at: String? }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        waitsFor = (try? c.decode(String.self, forKey: .waitsFor)) ?? "input"
        place = (try? c.decode(String.self, forKey: .place)) ?? "terminal"
        app = try? c.decode(String.self, forKey: .app)
        windowName = (try? c.decode(String.self, forKey: .windowName)).flatMap { $0.isEmpty ? nil : $0 }
        shortId = try? c.decode(String.self, forKey: .shortId)
        since = ISO.date(try? c.decode(String.self, forKey: .since))
        asked = (try? c.decode(String.self, forKey: .asked)).flatMap { $0.isEmpty ? nil : $0 }
        command = try? c.decode(String.self, forKey: .command)
        why = (try? c.decode(String.self, forKey: .why)) ?? "not_here"
        canOpen = (try? c.decode(Bool.self, forKey: .canOpen)) ?? false
        canStop = (try? c.decode(Bool.self, forKey: .canStop)) ?? false
        later = (try? c.decode(Bool.self, forKey: .later)) ?? false
        ignored = (try? c.decode(Bool.self, forKey: .ignored)) ?? false
        impact = (try? c.decode(ExplainImpact.self, forKey: .explain))?.impact
        let said = try? c.decode(SaidFor.self, forKey: .said)
        saidKind = said?.kind
        saidAt = ISO.date(said?.at)
        broughtBack = (try? c.decode(Bool.self, forKey: .broughtBack)) ?? false
        canAllow = (try? c.decode(Bool.self, forKey: .canAllow)) ?? false
        card = try? c.decode(Card.self, forKey: .card)
        canAnswer = (try? c.decode(Bool.self, forKey: .canAnswer)) ?? false
        noAnswer = try? c.decode(String.self, forKey: .noAnswer)
    }

    /// What it asks, where that is known: the question it had a card of here, or what a permission is for.
    var asks: String? {
        if let c = card, c.kind == "question" { return c.parts.isEmpty ? c.question : c.parts.map(\.question).joined(separator: " ") }
        return waitsFor == "permission" ? asked : nil
    }
    /// Why it can't be answered here.
    var cant: String {
        switch noAnswer {
        case "no_plugin": L("inWindow.cantNoPlugin")
        case "not_here": L("inWindow.cantNotHere")
        default: L("inWindow.onlyThere")
        }
    }

    /// The app's name as people know it (Terminal is "Terminal" on a Chinese Mac).
    var appName: String? { app.map { $0 == "Terminal" ? L("app.terminal") : $0 } }
    /// What it waits for, first on the card. After words CouchShip said for the person (a merge
    /// card's "Merge into main"…), the story starts there.
    func what(_ task: TaskItem) -> String {
        guard let kind = saidKind else {
            if waitsFor == "permission" { return asked.map { L("inWindow.askAllow %@", $0) } ?? L("inWindow.askAllowAny") }
            return L("inWindow.askReply")
        }
        let when = saidAt.map(Fmt.dayTime) ?? ""
        let main = task.mainBranch ?? "main"
        switch (kind, waitsFor == "permission", asked) {
        case ("merge", true, let a?): return L("inWindow.storyMerge %@ %@ %@", main, when, a)
        case ("merge", true, nil): return L("inWindow.storyMergeAny %@ %@", main, when)
        case ("merge", false, _): return L("inWindow.storyMergeReply %@ %@", main, when)
        case ("release", true, let a?): return L("inWindow.storyRelease %@ %@", when, a)
        case ("release", true, nil): return L("inWindow.storyReleaseAny %@", when)
        case ("release", false, _): return L("inWindow.storyReleaseReply %@", when)
        case (_, true, let a?): return L("inWindow.storyAnswer %@ %@", when, a)
        case (_, true, nil): return L("inWindow.storyAnswerAny %@", when)
        default: return L("inWindow.storyAnswerReply %@", when)
        }
    }
    /// What allowing it here does (the command's reach), under the buttons.
    var allowDoes: String? {
        guard canAllow, let impact else { return nil }
        return L("inWindow.allowDoes %@", L("explain.impact." + CardText.known(impact)))
    }
    /// What not answering does.
    var ifNot: String? {
        guard waitsFor == "permission" else { return nil }
        return L(saidKind == "merge" ? "inWindow.ifNotMerge" : "inWindow.ifNot")
    }
    /// Where it is, the second line.
    func whereLine(_ task: TaskItem) -> String {
        switch place {
        case "background" where broughtBack:
            guard let kind = saidKind else { return L("inWindow.whereBackAny") }
            let doing = L(kind == "merge" ? "inWindow.doingMerge" : kind == "release" ? "inWindow.doingRelease" : "inWindow.doingAnswer")
            return L("inWindow.whereBack %@", doing)
        case "background": return L("inWindow.whereBg")
        case "claude_app": return L("inWindow.whereApp %@", windowName ?? task.title)
        case "app": return appName.map { L("inWindow.whereIn %@", $0) } ?? L("inWindow.whereTerm")
        default: return L("inWindow.whereTerm")
        }
    }
    /// Where it is, short (the page about an updated Claude Code).
    var whereShort: String {
        switch place {
        case "background": return L("inWindow.shortBg")
        case "claude_app": return L("inWindow.shortApp")
        case "app": return appName.map { L("inWindow.shortIn %@", $0) } ?? L("inWindow.shortTerm")
        default: return L("inWindow.shortTerm")
        }
    }
    /// How to find it by hand, in "Details".
    func findLine(_ task: TaskItem) -> String {
        switch place {
        case "background": return L("inWindow.findBg %@", shortId ?? "")
        case "claude_app": return L("inWindow.findApp %@", windowName ?? task.title)
        case "app": return appName.map { L("inWindow.findIn %@", $0) } ?? L("inWindow.findTerm")
        default: return L("inWindow.findTerm")
        }
    }
    var whyLine: String { why == "returned" ? L("inWindow.whyReturned") : L("inWindow.whyNotHere") }
}
