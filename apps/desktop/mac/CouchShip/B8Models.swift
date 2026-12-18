// The data of “Today”, “Auto-approve” and “Activity” as the core puts it in `main`
// (today = the phones' daily batch + `daily.recap`; auto = `auto.state` +
// projects, what always asks, recent commands; log = the phones' `log`). Read leniently.

import Foundation

struct Suggestion: Identifiable, Equatable {
    let id: String
    let stableKey: String
    let title: String
    /// Why today, one plain sentence (protocol 5.3 `why`): under the title on the card and in “Why this”.
    let why: String?
    /// What to do and where it stops: “What to do”.
    let detail: String?
    /// What Claude read in the records; only in the folded “Details” (no yellow tags).
    let basis: [(text: String, verified: Bool)]
    let actionKind: String
    let requiresHuman: Bool
    let projectKey: String?
    let cost: String?
    let batchId: String
    /// What was already done about it (`ignore`, `start`, `snooze`, `never`), from the core: the card shows it handled.
    var taken: String? = nil
    /// The task it is about, as the core finds it (`task_ref` in the batch is a window or a branch).
    var taskId: String? = nil
    static func == (a: Suggestion, b: Suggestion) -> Bool { a.id == b.id && a.title == b.title && a.taken == b.taken && a.taskId == b.taskId }
    /// Claude cannot help: “Done” instead of “Start”.
    var cannotHelp: Bool { actionKind == "cannot_help" }
}

/// One of “For later”: put off, kept by the computer until started, marked
/// done or ignored, as it was when put off.
struct LaterItem: Identifiable, Equatable {
    var id: String { stableKey }
    let stableKey: String
    let title: String
    let why: String?
    let projectKey: String?
    let actionKind: String
    let revisit: Bool
    let since: String?
    var cannotHelp: Bool { actionKind == "cannot_help" }

    static func list(_ a: JSON) -> [LaterItem] {
        a.array.compactMap { x in
            guard let k = x["stable_key"].string, let t = x["title"].string else { return nil }
            return LaterItem(stableKey: k, title: t, why: (x["why"].string ?? x["note"].string).flatMap { $0.isEmpty ? nil : $0 },
                             projectKey: x["project_key"].string, actionKind: x["action_kind"].string ?? "can_run",
                             revisit: x["revisit"].bool ?? false, since: x["later_since"].string)
        }
    }
}

struct Revisit: Identifiable, Equatable {
    let id: String
    let stableKey: String
    let title: String
    let note: String?
    let quote: String?
    let projectKey: String?
    let batchId: String
    var taken: String? = nil
}

/// What the computer counted for a stretch of days
/// (`daily.recap.periods.*.stats`): every count an integer, 0 when missing; `usd` only when priced.
struct RecapStats: Equatable {
    var done = 0, merges = 0, releases = 0, files = 0, linesAdded = 0, linesRemoved = 0
    var commands = 0, claudeMin = 0, auto = 0, phone = 0, tokens = 0
    var usd: Double?

    init() {}
    init(_ j: JSON) {
        done = j["done"].int ?? 0
        merges = j["merges"].int ?? 0
        releases = j["releases"].int ?? 0
        files = j["files"].int ?? 0
        linesAdded = j["lines_added"].int ?? 0
        linesRemoved = j["lines_removed"].int ?? 0
        commands = j["commands"].int ?? 0
        claudeMin = j["claude_min"].int ?? 0
        auto = j["auto"].int ?? 0
        phone = j["phone"].int ?? 0
        tokens = j["tokens"].int ?? 0
        usd = j["usd"].double
    }
}

/// One line of a number's list (`lists.*`): which task, and what of it the number counted.
struct RecapRow: Identifiable, Equatable {
    let id: Int
    /// The task, to open its detail; it may have left the ledger (then the row can't be opened).
    let taskRef: String?
    let name: String
    let project: String
    let at: Date?
    var files: Int?
    var added: Int?
    var removed: Int?
    var n: Int?
    var min: Int?
    /// The command let through (`auto`) or what was answered on the phone (`phone`).
    var text: String?
    var tokens: Int?
    var usd: Double?

    static func list(_ a: JSON) -> [RecapRow] {
        a.array.enumerated().map { i, x in
            RecapRow(id: i, taskRef: x["task_ref"].string, name: x["name"].string ?? "", project: x["project"].string ?? "",
                     at: ISO.date(x["at"].string), files: x["files"].int, added: x["added"].int, removed: x["removed"].int,
                     n: x["n"].int, min: x["min"].int, text: x["text"].string.flatMap { $0.isEmpty ? nil : $0 },
                     tokens: x["tokens"].int, usd: x["usd"].double)
        }
    }
}

/// One stretch the recap can show: the last day worked, the last 7 days, or since install.
struct RecapPeriod: Equatable, Identifiable {
    enum Kind: String, CaseIterable { case day, week, all }
    let kind: Kind
    var id: String { kind.rawValue }
    let from: String
    let to: String
    let stats: RecapStats
    /// Each number's list (`done`, `merges`, `releases`, `files`, `commands`, `claude`, `auto`,
    /// `phone`, `usage`), newest first, at most 100; how many more in `more`.
    let lists: [String: [RecapRow]]
    let more: [String: Int]
    /// Lists kept only from this day (since install: older days have only their numbers).
    let detailFrom: String?
    /// The counts added or recounted in this version (done, files, lines, commands, Claude's time, auto, the phone) only
    /// start on this day: before it they are not 0, they are not known.
    let countingSince: String?
    /// Which counts `countingSince` holds for, when the core says; else the new ones.
    let countingFields: Set<String>

    /// The counts `counting_since` holds for: merges, releases, usage and money are not.
    static let newFields: Set<String> = ["done", "files", "lines_added", "lines_removed", "commands", "claude_min", "auto", "phone"]

    init?(_ kind: Kind, _ j: JSON) {
        guard !j.isNull, let from = j["from"].string else { return nil }
        self.kind = kind
        self.from = from
        to = j["to"].string ?? from
        stats = RecapStats(j["stats"])
        var lists: [String: [RecapRow]] = [:]
        var more: [String: Int] = [:]
        for k in ["done", "merges", "releases", "files", "commands", "claude", "auto", "phone", "usage"] {
            lists[k] = RecapRow.list(j["lists"][k])
            if let n = j["lists"]["more"][k].int ?? j["more"][k].int { more[k] = n }
        }
        self.lists = lists
        self.more = more
        detailFrom = j["detail_from"].string
        countingSince = j["counting_since"].string
        let f = j["counting_fields"].array.compactMap(\.string)
        countingFields = f.isEmpty ? Self.newFields : Set(f)
    }

    /// Whether a count is known for this stretch: not when the whole stretch is before
    /// `countingSince` (shown 「—」, never 0).
    func known(_ field: String) -> Bool {
        guard let since = countingSince, countingFields.contains(field) else { return true }
        return to >= since
    }

    /// Whether a count started part way through this stretch (“counted from {date}” under it).
    func partly(_ field: String) -> Bool {
        guard let since = countingSince, countingFields.contains(field) else { return false }
        return from < since && to >= since
    }
}

struct Recap: Equatable {
    /// The last day worked before today (`YYYY-MM-DD`), when there was one in the last 7 days.
    let day: String?
    let gapDays: [String]
    /// The stretches there are, in the order of the switch: last day worked, 7 days, since install.
    let periods: [RecapPeriod]

    init?(_ r: JSON) {
        let p = r["periods"]
        let periods = RecapPeriod.Kind.allCases.compactMap { RecapPeriod($0, p[$0.rawValue]) }
        guard !periods.isEmpty else { return nil }
        self.periods = periods
        day = periods.first { $0.kind == .day }?.from
        gapDays = r["gap_days"].array.compactMap(\.string)
    }

    func period(_ k: RecapPeriod.Kind) -> RecapPeriod? { periods.first { $0.kind == k } }
}

/// The card before today's suggestions: on or off by the setting,
/// not by a batch having come — so “Turn on daily suggestions” changes the page the moment it is clicked.
struct DailyState {
    let on: Bool
    let time: String
    let records: Bool
    let running: Bool
    let today: String?
    /// “Think” as the computer says it.
    let again: AgainLine

    init(_ d: JSON) {
        on = d["on"].bool ?? false
        time = d["time"].string ?? "07:30"
        records = d["records"].bool ?? true
        running = d["running"].bool ?? false
        today = d["today"].string
        again = AgainLine(d["again"])
    }
}

/// “Think”: thinking since when, and how the last one ended (`added`, `nothing_new`, `failed`).
struct AgainLine: Equatable {
    struct End: Equatable { let outcome: String; let added: Int; let reason: String?; let at: Date }
    let thinking: Bool
    let last: End?

    init(_ j: JSON) {
        thinking = j["thinking_since"].string != nil
        let l = j["last"]
        if let o = l["outcome"].string, let at = ISO.date(l["at"].string) {
            last = End(outcome: o, added: l["added"].int ?? 0, reason: l["reason"].string, at: at)
        } else {
            last = nil
        }
    }

    /// The last one ended after `d` (asked then): no longer waiting for it.
    func endedAfter(_ d: Date) -> Bool { last.map { $0.at >= d } ?? false }
}

struct TodayData {
    let suggestions: [Suggestion]
    let revisit: [Revisit]
    let status: String?
    let generatedAt: Date?
    let windowsRead: Int?
    let windowsEmpty: Int?
    let recap: Recap?
    let skippedNotes: [String]
    /// The day the batch was made for (`YYYY-MM-DD`, the computer's day).
    let day: String?
    /// Why a `skipped` batch was skipped: `no_records`, `failed`, `no_run`.
    let notice: String?
    /// The days of records it read (`source.read_from` / `read_to`, 2026-11-25); none in older batches.
    let readFrom: String?
    let readTo: String?
    /// “For later”.
    let later: [LaterItem]
    /// How many things you did about suggestions this batch was made with
    /// (“Based on your last {N} pieces of feedback”); none in older batches.
    let feedbackCount: Int?

    init(_ m: JSON) {
        let b = m["batch"]
        let batchId = b["batch_id"].string ?? ""
        status = b.isNull ? nil : (b["status"].string ?? "ok")
        day = b["day"].string
        notice = b["notice"].string
        suggestions = b["suggestions"].array.prefix(10).compactMap { s in
            guard let id = s["item_id"].string, let title = s["title"].string else { return nil }
            return Suggestion(id: id, stableKey: s["stable_key"].string ?? "", title: title,
                              why: s["why"].string.flatMap { $0.isEmpty ? nil : $0 }, detail: s["detail"].string,
                              basis: s["basis"].array.map { ($0["text"].string ?? "", $0["verified"].bool ?? false) },
                              actionKind: s["action_kind"].string ?? "start", requiresHuman: s["requires_human"].bool ?? false,
                              projectKey: s["project_key"].string,
                              cost: s["cost_note"].string, batchId: batchId, taken: s["taken"].string, taskId: s["task_id"].string)
        }
        revisit = b["revisit"].array.compactMap { r in
            guard let id = r["item_id"].string, let title = r["title"].string else { return nil }
            return Revisit(id: id, stableKey: r["stable_key"].string ?? "", title: title, note: r["note"].string,
                           quote: r["source_quote"].string, projectKey: r["project_key"].string, batchId: batchId,
                           taken: r["taken"].string)
        }
        let laterList = m["later"].isNull ? b["later"] : m["later"]
        later = LaterItem.list(laterList)
        feedbackCount = b["source"]["feedback_count"].int
        generatedAt = ISO.date(b["source"]["generated_at"].string)
        windowsRead = b["source"]["windows_read"].int
        windowsEmpty = b["source"]["windows_empty"].int
        readFrom = b["source"]["read_from"].string
        readTo = b["source"]["read_to"].string
        skippedNotes = b["skipped_notes"].array.compactMap(\.string)
        recap = Recap(m["recap"])
    }

    enum RecapTitle: Equatable { case today, yesterday, weekday(String), date(String) }

    /// “What you did yesterday”, “What you did on Friday”, “What you did on Nov 3”.
    static func recapTitleKey(_ day: String, today: Date) -> RecapTitle {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = .current
        guard let d = f.date(from: day) else { return .date(day) }
        let cal = Calendar.current
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: d), to: cal.startOfDay(for: today)).day ?? 99
        if days == 0 { return .today }
        if days == 1 { return .yesterday }
        if days < 7 {
            let w = DateFormatter()
            w.setLocalizedDateFormatFromTemplate("EEEE")
            return .weekday(w.string(from: d))
        }
        return .date(Fmt.date.string(from: d))
    }
}

struct AutoItem: Identifiable, Equatable {
    let id: String
    let at: Date?
    let verdict: String
    let taskName: String
    let project: String
    let ruleId: String
    let ruleLabel: String
    let command: String
    let locked: Bool
    /// The command in plain words, worked out by the core (same shape as a card's);
    /// nil from an older core: only the raw command shows.
    var explain: CmdExplain? = nil
}

struct AutoRule: Identifiable, Equatable {
    let id: String
    let projectId: String
    let kind: String
    let pattern: String
    /// The class of commands in plain words, nil when the core did not send it.
    var explain: CmdExplain? = nil
}

struct RecentCommand: Identifiable, Equatable {
    var id: String { projectId + "|" + pattern }
    let projectId: String
    let command: String
    let pattern: String
    var explain: CmdExplain? = nil
}

struct BaseRule: Identifiable, Equatable {
    let id: String
    let kind: String
}

struct AutoData {
    /// “Let look-only commands run”.
    let readOnly: Bool
    let enabled: Bool
    let allowedToday: Int
    let deniedToday: Int
    let items: [AutoItem]
    let allRules: [AutoRule]
    let projects: [(id: String, name: String)]
    let base: [BaseRule]
    let allRecent: [RecentCommand]

    init(_ m: JSON) {
        let a = m["auto"]
        enabled = a["enabled"].bool ?? true
        readOnly = a["read_only"].bool ?? true
        allowedToday = a["today"]["allowed"].int ?? 0
        deniedToday = a["today"]["denied"].int ?? 0
        items = a["items"].array.compactMap { i in
            guard let id = i["id"].string else { return nil }
            return AutoItem(id: id, at: ISO.date(i["at"].string), verdict: i["verdict"].string ?? "allow",
                            taskName: i["task_name"].string ?? "", project: i["project"].string ?? "",
                            ruleId: i["rule_id"].string ?? "", ruleLabel: i["rule_label"].string ?? "",
                            command: i["command"].string ?? "", locked: i["locked"].bool ?? false,
                            explain: Self.explain(i["explain"]))
        }
        allRules = a["rules"].array.compactMap { r in
            guard let id = r["id"].string else { return nil }
            return AutoRule(id: id, projectId: r["project_id"].string ?? "", kind: r["kind"].string ?? "allow", pattern: r["pattern"].string ?? "",
                            explain: Self.explain(r["explain"]))
        }
        projects = m["projects"].array.compactMap { p in
            guard let id = p["id"].string else { return nil }
            return (id, p["name"].string ?? id)
        }
        base = m["baseline"].array.compactMap { b in b["id"].string.map { BaseRule(id: $0, kind: b["kind"].string ?? "deny") } }
        allRecent = m["recent"].array.compactMap { r in
            guard let p = r["project_id"].string, let pat = r["pattern"].string else { return nil }
            return RecentCommand(projectId: p, command: r["command"].string ?? pat, pattern: pat, explain: Self.explain(r["explain"]))
        }
    }

    /// `explain` as the cards have it ({impact, steps:[{k,x}], more}); nil when absent or odd.
    static func explain(_ j: JSON) -> CmdExplain? {
        guard !j.isNull, let e = j.decode(CmdExplain.self) else { return nil }
        return e
    }

    func rules(for project: String) -> [AutoRule] { allRules.filter { $0.projectId == project } }

    /// Recent commands of a project whose class is not a rule yet.
    func recent(for project: String) -> [RecentCommand] {
        let have = Set(rules(for: project).map(\.pattern))
        return allRecent.filter { $0.projectId == project && !have.contains($0.pattern) }
    }

    /// What CouchShip never allows in the person's place (older cores also sent refusals).
    var alwaysAsk: [BaseRule] { base.filter { $0.kind == "ask" } }

    /// The project whose name a decision carries (the decisions keep the name).
    func projectId(named name: String) -> String? { projects.first { $0.name == name }?.id }
}

struct LogItem: Identifiable, Equatable {
    let id: Int
    let at: Date?
    let kind: String
    let device: String
    let taskId: String?
    let taskName: String?
    let text: String?
    /// What the card answered was about: the card's own line, when the core sends it.
    var about: String? = nil
    /// The permission level before a change, when the core sends it.
    var from: String? = nil
}

struct LogData {
    let items: [LogItem]
    init(_ m: JSON) {
        items = m["items"].array.enumerated().map { i, v in
            LogItem(id: i, at: ISO.date(v["at"].string), kind: v["kind"].string ?? "", device: v["device"].string ?? "pc",
                    taskId: v["task_id"].string, taskName: v["task_name"].string, text: v["text"].string,
                    about: v["about"].string.flatMap { $0.isEmpty ? nil : $0 }, from: v["from"].string)
        }
    }

    /// “This computer” or the phone's name from the devices list.
    func deviceName(_ i: LogItem, devices: [Device]) -> String {
        if i.device == "pc" { return L("log.thisPc") }
        return devices.first { $0.id == i.device }?.label ?? L("log.aPhone")
    }
}

/// Times of day on “Today”“Activity”“Auto-approve”: as the system writes them (12 or
/// 24 hours), with a space between the part of the day and the digits (“6:47 AM”).
enum TimeText {
    /// One way of writing the part of the day in a column of times (never “morning” next to
    /// “AM”): AM/PM, not the flexible morning/noon/evening.
    nonisolated(unsafe) private static let columnFormat: DateFormatter = {
        let f = DateFormatter()
        let p = DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: .current) ?? "HH:mm"
        f.dateFormat = p.replacingOccurrences(of: "B", with: "a").replacingOccurrences(of: "b", with: "a")
        return f
    }()
    nonisolated(unsafe) private static let space = try? NSRegularExpression(pattern: "(\\p{Han})(\\d)")

    /// “9:37 AM” for a list of times.
    static func column(_ d: Date) -> String { spaced(columnFormat.string(from: d)) }
    /// “6:47 AM”“11:59 PM” for a time on its own in a sentence (never “23:59 AM”).
    static func time(_ d: Date) -> String { spaced(Fmt.time.string(from: d)) }
    /// A setting's 「07:30」 written the same way; as given when it does not read as a time.
    static func time(hhmm: String) -> String {
        let p = hhmm.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2, let d = Calendar.current.date(bySettingHour: p[0], minute: p[1], second: 0, of: Date()) else { return hhmm }
        return time(d)
    }
    static func spaced(_ s: String) -> String {
        guard let space else { return s }
        return space.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "$1 $2")
    }
}
