import Foundation

// Handing off, taking over and reviewing on the computer: a matter and a draft are read into the shape here,
// and every place's words. Ported from the phone's apps/mobile/src/people/ask/view.ts, screens/ask/reviewModel.ts,
// screens/home/askCards.ts (pure functions, the UI only lays out), tested with the same examples (PeopleAskTests.swift).
// The backend gives facts (crates/core/src/people/desk_ask.rs: `people.ask` one matter, state `people.cards` a list); the words are written here.
// Always called “Your clone” and “{name}'s clone”; never says how long it has waited.

// MARK: - the phone's words by name

/// One of the phone's rows by its name and named blanks: `PT("ask.youTo", ["name": "Li"])`.
func PT(_ key: String, _ a: [String: Any] = [:]) -> String {
    let order = PeopleArgs.order[key] ?? []
    let full = "p." + key + (order.isEmpty ? "" : " " + Array(repeating: "%@", count: order.count).joined(separator: " "))
    let f = (previewStrings ?? Bundle.main).localizedString(forKey: full, value: nil, table: nil)
    guard !order.isEmpty else { return f }
    let args: [CVarArg] = order.map { k in (a[k].map { "\($0)" } ?? "") as NSString }
    return oneStop(String(format: f, locale: Locale.current, arguments: args))
}

/// Days and times as the phone counts them (the day starts at midnight here; Monday is 0).
enum AskDay {
    static func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }
    static func start(_ ms: Double) -> Date { Calendar.current.startOfDay(for: date(ms)) }
    /// Whole days from `a` to `b`.
    static func between(_ a: Double, _ b: Double) -> Int {
        Calendar.current.dateComponents([.day], from: start(a), to: start(b)).day ?? 0
    }
    static func weekday(_ ms: Double) -> Int { (Calendar.current.component(.weekday, from: date(ms)) + 5) % 7 }
    static func clock(_ ms: Double) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: date(ms))
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
    static func md(_ ms: Double) -> (m: Int, d: Int) {
        let c = Calendar.current.dateComponents([.month, .day], from: date(ms))
        return (c.month ?? 1, c.day ?? 1)
    }
    /// A due time as written in a brief: an ISO date (`2026-12-18`, the day itself here) or time.
    static func parse(_ s: String?) -> Double? {
        guard let s = s?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        if s.count == 10, s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil {
            let p = s.split(separator: "-").compactMap { Int($0) }
            var c = DateComponents()
            (c.year, c.month, c.day, c.hour) = (p[0], p[1], p[2], 12)
            return Calendar.current.date(from: c).map { $0.timeIntervalSince1970 * 1000 }
        }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d.timeIntervalSince1970 * 1000 }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s).map { $0.timeIntervalSince1970 * 1000 }
    }
}

// MARK: - a matter as the core gives it

struct AskItem: Equatable, Identifiable {
    var id: String
    var text: String
    var nice: Bool
    init(_ j: JSON) {
        id = j["item_id"].string ?? ""
        text = j["text"].string ?? ""
        nice = j["level"].string == "nice"
    }
    init(id: String, text: String, nice: Bool = false) { (self.id, self.text, self.nice) = (id, text, nice) }
}

struct AskOption: Equatable {
    var label: String
    var note: String?
    init(_ j: JSON) {
        label = j.string ?? j["label"].string ?? ""
        note = j["description"].string ?? j["note"].string
    }
    init(label: String, note: String? = nil) { (self.label, self.note) = (label, note) }
}

struct AskAnswer: Equatable {
    var text: String
    var by: String
    var who: String
    var at: Double
    var sources: [String]
    /// My clone's own call (not straight from the brief): I can change it.
    var tentative = false
}

/// A question of the matter (the phone's `Question`).
struct AskQuestion: Equatable, Identifiable {
    var id: String
    /// Who asked: `sender` / `taker`.
    var who: String
    var by: String
    var text: String
    var about: String?
    var options: [AskOption]
    var to: String?
    var at: Double
    var eventId: String
    var escalatedAt: Double?
    var answer: AskAnswer?

    init(_ j: JSON) {
        id = j["question_id"].string ?? ""
        who = j["who"].string ?? ""
        by = j["by"].string ?? "human"
        text = j["text"].string ?? ""
        about = j["about_item_id"].string
        options = j["options"].array.map(AskOption.init).filter { !$0.label.isEmpty }
        to = j["to"].string
        at = j["at_ms"].double ?? 0
        eventId = j["event_id"].string ?? ""
        escalatedAt = j["escalated"]["at_ms"].double
        let a = j["answer"]
        answer = a.isNull ? nil : AskAnswer(text: a["text"].string ?? "", by: a["by"].string ?? "human", who: a["who"].string ?? "",
                                            at: a["at_ms"].double ?? 0, sources: a["sources"].array.compactMap { $0["part"].string ?? $0["name"].string },
                                            tentative: a["tentative"].bool == true)
    }
    var escalated: Bool { escalatedAt != nil }
}

struct AskChange: Equatable {
    var item: String?
    var field: String?
    var from: String?
    var to: String?
    init(_ j: JSON) {
        item = j["item_id"].string
        field = j["field"].string
        from = j["from"].string
        to = j["to"].string
    }
}

/// One version of the brief (`folded.versions`, only on a matter's own page).
struct AskVersion: Equatable {
    var n: Int
    var eventId: String
    var from: String
    var by: String
    var at: Double
    var sourceMsg: String?
    var sourceAccount: String?
    var undoOf: String?
    var changes: [AskChange]
    var changedFields: [String]
    var fields: JSON
    var items: [AskItem]
    init(_ j: JSON) {
        n = j["n"].int ?? 1
        eventId = j["event_id"].string ?? ""
        from = j["from_account"].string ?? ""
        by = j["by"].string ?? "human"
        at = j["at_ms"].double ?? 0
        sourceMsg = j["source_msg_id"].string
        sourceAccount = j["source_account"].string
        undoOf = j["undo_of"].string
        changes = j["changes"].array.map(AskChange.init)
        changedFields = j["changed_fields"].array.compactMap(\.string)
        fields = j["fields"]
        items = j["items"].array.map(AskItem.init)
    }
    /// Whose words: the one who said the sentence, else who sent this version.
    var speaker: String { sourceAccount ?? from }
}

struct AskStep: Equatable {
    var eventId: String
    var at: Double
    var type: String
    var who: String
    var by: String?
    var skipped: Bool
    init(_ j: JSON) {
        eventId = j["event_id"].string ?? ""
        at = j["at_ms"].double ?? 0
        type = j["type"].string ?? ""
        who = j["who"].string ?? ""
        by = j["by"].string
        skipped = j["skipped"].bool ?? false
    }
}

struct AskEvent: Equatable {
    var id: String
    var at: Double
    var from: String
    var body: JSON
    init(_ j: JSON) {
        id = j["id"].string ?? ""
        at = j["at"].double ?? 0
        from = j["from"].string ?? ""
        body = j["body"]
    }
}

/// One matter (`people.ask`'s `ask`, or one of `people.cards.asks`).
struct AskMatter: Equatable, Identifiable {
    var id: String
    var peer: String
    /// `sender` (I asked) or `taker` (asked of me).
    var role: String
    var sender: String
    var taker: String
    /// Where it is (the fold's): `sent`, `clarifying`, `awaiting_accept`, `working`, `delivered`, `accepted`,
    /// `accepted_partial`, `declined`, `cancelled`, `given_up`.
    var state: String?
    var version: Int
    var items: [AskItem]
    var fields: JSON
    /// `awaiting_evidence` / `rejected` after a review sent it back.
    var mark: String?
    var deliveredByClone: Bool
    var takerSeenOk: Bool
    var itemStates: [String: String]
    var pendingDecisions: [String]
    var lastAt: Double
    /// Only mine: `ignored`, `known`, `project`, …
    var local: JSON
    /// `self.ask.links`: the task, the project, swapped from / to.
    var links: JSON
    /// `self.ask.check` / `restate` / `ai` / `cost` / `gloss` (`check`, `restate`, …).
    var told: JSON
    /// Where this computer is with one I took (`self.ask.take`).
    var take: JSON
    var task: JSON
    var theirLast: JSON
    var questions: [AskQuestion]
    var ack: JSON
    var accept: JSON
    var decline: JSON
    var cancel: JSON
    var giveup: JSON
    var progress: JSON
    var deliver: JSON
    var review: JSON
    var since: Double?
    var versions: [AskVersion]
    var steps: [AskStep]
    var events: [AskEvent]
    var drafts: [AskDraft]
    /// The window the matter became, as both people see it: `count`, `last_at`.
    var window: JSON

    init(_ j: JSON) {
        let f = j["folded"], p = j["page"]
        id = j["ask_id"].string ?? ""
        peer = j["peer"].string ?? ""
        role = j["role"].string ?? "sender"
        sender = j["sender"].string ?? ""
        taker = j["taker"].string ?? ""
        state = f["state"].string
        version = f["version"].int ?? 1
        items = f["items"].array.map(AskItem.init).filter { !$0.id.isEmpty }
        fields = f["fields"]
        mark = f["mark"].string
        deliveredByClone = f["delivered_by_clone"].bool ?? false
        takerSeenOk = f["taker_seen_ok"].bool ?? false
        if case .obj(let o) = f["item_states"] { itemStates = o.compactMapValues(\.string) } else { itemStates = [:] }
        pendingDecisions = f["pending_decisions"].array.compactMap(\.string)
        lastAt = j["last_event_ms"].double ?? f["last_event_at"].double ?? 0
        local = j["local"]
        links = j["links"]
        told = j["told"]
        take = j["take"]
        task = j["task"]
        theirLast = j["their_last"]
        questions = p["questions"].array.map(AskQuestion.init).filter { !$0.id.isEmpty }
        ack = p["ack"]
        accept = p["accept"]
        decline = p["decline"]
        cancel = p["cancel"]
        giveup = p["giveup"]
        progress = p["progress"]
        deliver = p["deliver"]
        review = p["review"]
        since = p["state_since"].double
        versions = f["versions"].array.map(AskVersion.init)
        steps = f["steps"].array.map(AskStep.init)
        events = j["events"].array.map(AskEvent.init)
        drafts = j["drafts"].array.map(AskDraft.init)
        window = j["window"]
    }

    var mine: Bool { role == "sender" }
    var title: String { fields["title"].string ?? "" }
    var web: Bool { peer.hasPrefix("web:") }
    var known: Bool { !local["known"].isNull }
    var ignored: Bool { local["ignored"].bool == true }
    var replacedBy: JSON { local["replaced_by"].isNull ? links["replaced_by"] : local["replaced_by"] }
    var swappedFrom: JSON { local["swapped_from"].isNull ? links["swapped_from"] : local["swapped_from"] }
    var final: Bool { AskText.finals.contains(state ?? "") }
    var beforeWork: Bool { AskText.before.contains(state ?? "") }
    /// The project: chosen here, the task's, as accepted, the taker's side's, as hinted.
    var project: String? {
        [local["project"].string, links["project"].string, task["project"].string, accept["project"].string, take["project"].string,
         fields["project_hint"].string].compactMap { $0?.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty }
    }
    /// The task this computer opened for it (taker) or it was sent from (sender).
    var taskId: String? { task["task_id"].string ?? links["task_id"].string ?? task["origin_task_id"].string ?? links["origin_task_id"].string }
    var takeStep: String? { take["step"].string }
    /// The last draft of a change request still being written.
    var revision: AskDraft? { drafts.last { !["sent", "dropped"].contains($0.stage) } }
    /// What my clone checked, when it is of this delivery.
    var check: JSON {
        let c = told["check"]
        guard !c.isNull, !deliver.isNull else { return .null }
        if let e = c["delivery_event_id"].string { return e == deliver["event_id"].string ? c : .null }
        return (c["at"].double ?? 0) >= (deliver["at_ms"].double ?? 0) ? c : .null
    }
}

/// A draft my clone is writing (`self.ask.draft` with when it last moved; protocol-people 10.1).
struct AskDraft: Equatable, Identifiable {
    var id: String
    var to: String
    /// `looking`, `asking`, `writing`, `ready`, `revising`, `sent`, `dropped`.
    var stage: String
    var turn: Int
    var said: String
    var brief: JSON
    var questions: [AskDraftQ]
    var mismatches: [JSON]
    var changes: [JSON]?
    var project: String?
    var projectName: String?
    var split: Int
    var reviseOf: String?
    /// The version a change-request draft changes (“Version N” shown from 2 on).
    var reviseVersion: Int?
    var updated: Double
    var trouble: JSON
    var swap: JSON
    var addsToWindow: Bool
    /// What my clone did so far (“Write a handoff”): `{kind: read|search|web|say|mine, file?, what?, text?}`.
    var steps: [JSON]
    /// What it does this moment; nil: it waits for me, or it is written.
    var doing: String?
    /// The questions I answered: `{text, picks, own?}`.
    var qa: [JSON]

    init(_ j: JSON) {
        id = j["draft_id"].string ?? ""
        to = j["to"].string ?? ""
        stage = j["stage"].string ?? "looking"
        turn = j["turn"].int ?? 1
        said = j["said"].string ?? ""
        brief = j["brief"]
        questions = j["questions"].array.map(AskDraftQ.init)
        mismatches = j["mismatches"].array
        changes = j["changes"].isNull ? nil : j["changes"].array
        project = j["project"].string
        projectName = j["project_name"].string
        split = j["split"].int ?? 0
        reviseOf = j["revise_of"]["ask_id"].string ?? j["revise_of"].string
        reviseVersion = j["revise_of"]["version"].int
        updated = j["updated_ms"].double ?? 0
        trouble = j["trouble"]
        swap = j["swap"]
        addsToWindow = j["adds_to_window"].bool ?? false
        steps = j["steps"].array
        doing = j["doing"].string
        qa = j["qa"].array
    }

    /// The title my clone gave it, else what I said (one line).
    var title: String {
        if let t = brief["title"].string, !t.isEmpty { return t }
        return said.split(whereSeparator: \.isNewline).first.map(String.init) ?? said
    }
    var items: [AskItem] { brief["items"].array.map(AskItem.init).filter { !$0.id.isEmpty } }
    var live: Bool { !["sent", "dropped"].contains(stage) }
}

struct AskDraftQ: Equatable, Identifiable {
    var id: String
    var text: String
    var multi: Bool
    var options: [AskOption]
    init(_ j: JSON) {
        id = j["question_id"].string ?? ""
        text = j["text"].string ?? ""
        multi = j["multi"].bool ?? false
        options = j["options"].array.map(AskOption.init).filter { !$0.label.isEmpty }
    }
    init(id: String, text: String, multi: Bool = false, options: [AskOption]) {
        (self.id, self.text, self.multi, self.options) = (id, text, multi, options)
    }
}

/// `people.cards`: every matter not over (and those waiting for my “Got it”), the drafts being written.
struct AskBook: Equatable {
    var asks: [AskMatter]
    var drafts: [AskDraft]
    init(_ people: JSON) {
        let drafts = people["cards"]["drafts"].array.map(AskDraft.init).filter { !$0.id.isEmpty && $0.live }
        // A change-request draft goes with its matter (its row says it), not on a row of its own.
        asks = people["cards"]["asks"].array.map(AskMatter.init).filter { !$0.id.isEmpty }.map { m in
            var m = m
            if m.drafts.isEmpty { m.drafts = drafts.filter { $0.reviseOf == m.id } }
            return m
        }
        self.drafts = drafts
    }
    func of(_ peer: String) -> [AskMatter] { asks.filter { $0.peer == peer } }
    func matter(_ id: String) -> AskMatter? { asks.first { $0.id == id } }
    func draft(_ id: String) -> AskDraft? { drafts.first { $0.id == id } }
}

// MARK: - the words

/// One row of the box over a conversation (contact-chat.md 2.2): what it is, how it stands, whether it waits for me.
struct AskRow: Equatable, Identifiable {
    /// The matter's id, or the draft's.
    var id: String
    var draft = false
    var line1: String
    var title: String
    var line3: String
    var urgent: Bool
    var button: String?
    var spinning = false
    var progress: (done: Int, total: Int)?
    var at: Double
    /// Where a click goes when not the matter itself: its change-request draft (`give:{draft}`).
    var opens: String?
    static func == (a: AskRow, b: AskRow) -> Bool {
        a.id == b.id && a.line1 == b.line1 && a.title == b.title && a.line3 == b.line3 && a.urgent == b.urgent && a.button == b.button
            && a.spinning == b.spinning && a.progress?.done == b.progress?.done && a.progress?.total == b.progress?.total && a.at == b.at
    }
}

struct AskText {
    let now: Double
    let nameOf: (String) -> String
    var unreachable: (String) -> Bool = { _ in false }

    static let finals: Set<String> = ["accepted", "accepted_partial", "declined", "cancelled", "given_up"]
    static let before: Set<String> = ["sent", "clarifying", "awaiting_accept"]

    static func dot(_ xs: [String?]) -> String { xs.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
    static func str(_ j: JSON) -> String? { j.string.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } }
    /// A project's name, short (the phone's `shortProject`): a date before it (“261105-Project”) left out.
    static func short(_ p: String?) -> String? {
        let x = (p ?? "").trimmingCharacters(in: .whitespaces).replacingOccurrences(of: #"^\d{6,8}[-_ ]+(?=\S)"#, with: "", options: .regularExpression)
        return x.isEmpty ? nil : x
    }

    // ---- days

    /// “due Friday”, “due next Monday”, “Due today”; nothing without a due time.
    func dueLabel(_ v: JSON) -> String? {
        guard let at = AskDay.parse(v.string) else { return nil }
        let n = AskDay.between(now, at), left = 6 - AskDay.weekday(now)
        if n == 0 || n == 1 { return PT(n == 1 ? "ask.dueOnTomorrow" : "ask.dueOnToday") }
        let wd = PT("ask.wd\(AskDay.weekday(at))"), md = AskDay.md(at)
        let day = n > 1 && n <= left ? wd : n > left && n <= left + 7 ? PT("ask.dNext", ["d": wd]) : PT("ask.dDate", ["m": md.m, "d": md.d])
        return PT("ask.dueOn", ["d": day])
    }

    /// “Today 14:04”, “Yesterday 21:10”, “Dec 3 09:15”.
    func whenLabel(_ ms: Double) -> String {
        let n = AskDay.between(ms, now), t = AskDay.clock(ms), md = AskDay.md(ms)
        return n <= 0 ? PT("contactChat.today", ["t": t]) : n == 1 ? PT("contactChat.yesterday", ["t": t]) : PT("contactChat.onDate", ["m": md.m, "d": md.d, "t": t])
    }

    /// One row of “Finished”“Ignored” (the phone's screens/ask/ignoredView.ts `listRow`), from `people.asks`:
    /// “{name} handed to you · due Monday” / “You handed to {name}”, the title, how it ended (or when it was ignored).
    func pastRow(_ j: JSON, kind: String, name: String) -> (line1: String, title: String, line3: String) {
        let mine = j["role"].string == "sender"
        let who = PT(mine ? "ask.in.boxTo" : "ask.in.boxFrom", ["name": name])
        let due = kind == "ignored" ? dueLabel(j["due"]) : nil
        let line3 = kind == "ignored" ? PT("ask.in.ignoredAt", ["t": whenLabel(j["ignored_at"].double ?? j["at"].double ?? now)]) : endWord(j, name: name)
        return (AskText.dot([who, due]), j["title"].string ?? "", line3)
    }

    /// How one ended: “Today 15:02 you accepted”“Li accepted”“Li did not accept”“Switched to handing to Wang Wu”“You declined” (`endWord`).
    func endWord(_ j: JSON, name: String) -> String {
        if let other = j["replaced_by"]["peer"].string { return PT("ask.in.endSwapped", ["other": nameOf(other)]) }
        let mine = j["role"].string == "sender", t = whenLabel(j["ended_at"].double ?? j["at"].double ?? now)
        switch j["state"].string {
        case "accepted": return mine ? PT("ask.in.endTakenMine", ["t": t]) : PT("ask.in.endTaken", ["name": name])
        case "accepted_partial": return mine ? PT("ask.in.endPartMine", ["t": t]) : PT("ask.in.endPart", ["name": name])
        case "cancelled": return mine ? PT("ask.in.endCancelledMine", ["t": t]) : PT("ask.in.endCancelled", ["name": name])
        case "declined": return mine ? PT("ask.in.endDeclinedMine", ["name": name]) : PT("ask.in.endDeclined")
        case "given_up": return mine ? PT("ask.in.endGaveUpMine", ["name": name]) : PT("ask.in.endGaveUp")
        default: return ""
        }
    }

    /// “You handed to Li · about half a day · due Friday”; a draft “Handed to Li · …”; taken “Li handed to you · …”.
    func headLine(estimate: JSON, due: JSON, name: String, how: String) -> String {
        let who = PT(how == "draft" ? "ask.to" : how == "sent" ? "ask.youTo" : "ask.toYou", ["name": name])
        return Self.dot([who, Self.str(estimate).map { PT("ask.est", ["x": $0]) }, dueLabel(due) ?? PT("ask.noDue")])
    }

    /// What went wrong in the background (CC-229): grey, not waiting for me.
    func troubleLine(_ t: JSON, look: Bool = false) -> String {
        let o = t["outcome"].string ?? ""
        if look, o != "unsupported", let c = Self.str(t["card_text"]) { return c }
        if o == "quota" {
            if let at = AskDay.parse(t["resets_at"].string), at > now {
                let when = AskDay.between(now, at) == 0 ? AskDay.clock(at)
                    : (AskDay.between(now, at) == 1 ? PT("ask.dTomorrow") : PT("ask.dDate", ["m": AskDay.md(at).m, "d": AskDay.md(at).d])) + " " + AskDay.clock(at)
                return PT(look ? "ask.quotaLookAt" : "ask.quotaAt", ["t": when])
            }
            return PT(look ? "ask.quotaLook" : "ask.quota")
        }
        if o == "failed" || o == "refused", let c = Self.str(t["card_text"]) { return c }
        return PT(o == "failed" || o == "refused" ? "ask.readFailed" : o == "unsupported" ? "ask.pcOld" : "ask.pcLater")
    }

    // ---- who waits on whom

    /// What waits for me myself: the other side's questions my clone could not answer, or asked of me by name.
    static func waitingMe(_ m: AskMatter) -> [AskQuestion] {
        m.questions.filter { $0.who == (m.mine ? "taker" : "sender") && $0.answer == nil && ($0.escalated || $0.to == "human") }
    }

    /// Done so far: delivered, what my clone checked (else what they said); at work, what they reported.
    static func doneCount(_ m: AskMatter) -> (done: Int, total: Int) {
        (m.items.filter { result(m, $0.id).mark == "done" }.count, m.items.count)
    }

    /// The delivery came again after I sent it back: `cleared` (asked to make sure) or `redone`.
    static func again(_ m: AskMatter) -> String? {
        guard m.state == "delivered", let r = m.review["at_ms"].double, let d = m.deliver["at_ms"].double, r <= d else { return nil }
        switch m.review["body"]["outcome"].string {
        case "needs_evidence": return "cleared"
        case "reject": return "redone"
        default: return nil
        }
    }
    static func deliveredKey(_ m: AskMatter) -> String {
        switch again(m) {
        case "cleared": "ask.clearedWait"
        case "redone": "ask.redoneWait"
        default: "ask.deliveredWait"
        }
    }

    /// Their clone restated it and mine found it does not fit (self.ask.restate); not when a newer version came.
    static func restateOff(_ m: AskMatter) -> Bool {
        let r = m.told["restate"]
        guard m.mine, r["verdict"].string == "mismatch", m.beforeWork || m.state == "working", !m.known else { return false }
        if let v = m.versions.last, v.at > (r["at"].double ?? 0) { return false }
        return true
    }

    /// “Li has stopped and is waiting for Li to decide”…: what they reported when it stopped (CC-411); none while it goes.
    func stoppedLine(_ m: AskMatter) -> String? {
        guard m.mine, m.state == "working", !m.progress.isNull else { return nil }
        if let r = m.review["at_ms"].double, r > (m.progress["at_ms"].double ?? 0) { return nil }
        return progressWord(m.progress, name: nameOf(m.peer))
    }
    func progressWord(_ p: JSON, name: String, you: Bool = false) -> String? {
        let fixed = ["停下来了，在等本人拍板": "waits", "停下来了，在等本人看一眼": "idle", "卡住了": "stuck", "做完了，本人看过就交": "ready"]  // zh-ok: wire texts from the core
        let k = p["doing"].string ?? fixed[p["text"].string ?? ""]
        guard let key = ["waits": "ask.stopWaits", "idle": "ask.stopIdle", "stuck": "ask.stopStuck", "ready": "ask.stopReady"][k ?? ""] else { return nil }
        return PT(you ? key + "You" : key, ["name": name])
    }

    // ---- the box over a conversation

    private func askedLine(_ qs: [AskQuestion], _ name: String) -> String {
        PT(qs.allSatisfy { $0.by == "human" } ? "ask.theyAsked" : "ask.cloneAsked", ["name": name, "n": qs.count])
    }

    /// A draft's row: my clone looking, asking, written, changing (a change-request draft goes on its matter's row).
    func draftRow(_ d: AskDraft) -> AskRow? {
        guard d.live, d.reviseOf == nil else { return nil }
        var r = AskRow(id: d.id, draft: true, line1: Self.dot([Self.short(d.projectName), PT("ask.to", ["name": nameOf(d.to)])]), title: d.title,
                       line3: "", urgent: false, at: d.updated)
        draftStep(d, into: &r)
        return r
    }
    private func draftStep(_ d: AskDraft, into r: inout AskRow) {
        switch d.stage {
        case "asking": (r.line3, r.urgent, r.button) = (PT("ask.nQuestions", ["n": d.questions.count]), true, PT("ask.goAnswer"))
        case "ready": (r.line3, r.urgent, r.button) = (PT(d.changes != nil ? "ask.changedWait" : "ask.writtenWait"), true, PT("ask.goSee"))
        default:
            if !d.trouble.isNull {
                (r.line3, r.urgent) = (troubleLine(d.trouble), false)
            } else {
                (r.line3, r.urgent, r.spinning) = (PT(d.stage == "looking" ? "ask.looking" : d.stage == "writing" ? "ask.writing" : "ask.changing"), false, true)
            }
        }
    }

    /// One I asked of someone (the phone's `askRow`); none once done or put away.
    func askRow(_ m: AskMatter) -> AskRow? {
        guard m.mine, let st = m.state, !m.known, !m.ignored, !["accepted", "accepted_partial", "cancelled"].contains(st) else { return nil }
        let name = nameOf(m.peer), project = Self.short(m.project)
        var r = AskRow(id: m.id, line1: Self.dot([project, PT("ask.youTo", ["name": name])]), title: m.title, line3: "", urgent: false, at: m.lastAt)
        func go(_ line: String, _ b: String) -> AskRow { var x = r; (x.line3, x.urgent, x.button) = (line, true, PT(b)); return x }
        func quiet(_ line: String) -> AskRow { var x = r; x.line3 = line; return x }
        if st == "declined" { return m.replacedBy.isNull ? go(PT("ask.notTaken", ["name": name]), "ask.goSee") : nil }
        if st == "given_up" { return m.replacedBy.isNull ? go(PT("ask.stopped", ["name": name]), "ask.goSee") : nil }
        if st == "delivered" {
            return m.deliveredByClone && !m.takerSeenOk ? quiet(PT("ask.review.byClone", ["name": name])) : go(PT(Self.deliveredKey(m), ["name": name]), "ask.goCheck")
        }
        let qs = Self.waitingMe(m)
        if !qs.isEmpty { return go(askedLine(qs, name), "ask.goReply") }
        if Self.restateOff(m) { return go(PT("home.ask.restateOff", ["name": name]), "ask.goSee") }
        if let d = m.revision {
            draftStep(d, into: &r)
            if r.urgent { r.opens = "give:\(d.id)" }
            return r
        }
        if unreachable(m.peer) { return quiet(PT("contactChat.cantReach", ["name": name])) }
        if !m.told["ai"].isNull, m.told["ai"]["outcome"].string != nil { return quiet(troubleLine(m.told["ai"])) }
        if st == "working" {
            var x = quiet(stoppedLine(m) ?? PT("ask.doing", ["name": name]))
            x.line1 = Self.dot([project, dueLabel(m.fields["due_at"]) ?? (project == nil ? PT("ask.youTo", ["name": name]) : nil)])
            x.progress = Self.doneCount(m)
            return x
        }
        return quiet(PT(st == "clarifying" ? "ask.cloneAsking" : "ask.sentWait", ["name": name]))
    }

    /// One asked of me: none once over or ignored.
    func takeRow(_ m: AskMatter, tier: String) -> AskRow? {
        guard !m.mine, let st = m.state, !m.final, !m.ignored else { return nil }
        let name = nameOf(m.peer), project = Self.short(m.project), step = m.takeStep ?? "new"
        let due = dueLabel(m.fields["due_at"])
        var r = AskRow(id: m.id, line1: Self.dot([project, PT("ask.in.boxFrom", ["name": name]), due]), title: m.title, line3: "", urgent: false,
                       at: m.lastAt)
        func go(_ line: String, _ b: String = "ask.in.go") -> AskRow { var x = r; (x.line3, x.urgent, x.button) = (line, true, PT(b)); return x }
        func quiet(_ line: String, spin: Bool = false) -> AskRow { var x = r; (x.line3, x.spinning) = (line, spin); return x }
        let qs = Self.waitingMe(m)
        if !qs.isEmpty { return go(PT("ask.in.cloneAskedN", ["name": name, "n": qs.count]), "ask.in.goReply") }
        if step == "paused" { return go(PT("ask.in.pausedTitle")) }
        if m.take["words"]["about"].string == "question" { return go(PT("ask.in.askHeldTitle", ["name": name])) }
        if step == "wait_project" { return go(PT("ask.in.whereTitle"), "ask.in.goPick") }
        if Self.before.contains(st) {
            switch step {
            case "reading", "discussing": return quiet(PT("ask.in.readingTitle"), spin: true)
            case "asking" where tier != "me", "ask_held" where tier != "me": return quiet(PT("ask.in.clarifying"), spin: true)
            case "discuss":
                let n = m.take["mismatches"].array.count
                return go(n > 0 ? PT("ask.in.differTitle", ["n": n]) : PT("ask.in.allFitTitle"))
            case "discussed": return quiet(PT("ask.in.waitAnswer", ["name": name]))
            case "answered": return go(PT("ask.in.answeredTitle", ["name": name]))
            case "read_failed": return quiet(PT("ask.in.failed"))
            default: return go(PT("ask.in.waitAccept"))
            }
        }
        if st == "delivered" {
            return quiet(m.deliveredByClone && !m.takerSeenOk ? PT("ask.in.cloneDelivered") : PT("ask.in.waitReview", ["name": name]))
        }
        // At work: the ring of how far it got.
        r.progress = Self.doneCount(m)
        switch step {
        case "wait_deliver":
            // Received by my clone, all done and nothing held back: it hands it over itself, not waiting for me (and no home card).
            let checks = m.take["checks"].array
            if tier != "me", !m.web, !checks.isEmpty, checks.allSatisfy({ $0["verdict"].string == "ok" }), AskText.str(m.take["held"]) == nil {
                return quiet(PT("ask.in.doingLine", ["name": name]), spin: true)
            }
            return go(PT(m.mark == "awaiting_evidence" ? "ask.in.checkedWait" : m.mark == "rejected" ? "ask.in.fixedWait" : "ask.in.doneTitle"))
        case "wait_rework":
            let n = m.review["body"]["items"].array.filter { ["need_proof", "not_done"].contains($0["verdict"].string ?? "") }.count
            return go(PT(m.mark == "awaiting_evidence" ? "ask.in.checkTitle" : "ask.in.backTitle", ["name": name, "n": max(1, n)]))
        case "reworking": return quiet(PT(m.mark == "awaiting_evidence" ? "ask.in.checking" : "ask.in.fixing"), spin: true)
        case "checking", "starting": return quiet(PT("ask.in.doingLine", ["name": name]), spin: true)
        case "start_failed": return quiet(PT("ask.in.startFailed"))
        default: return quiet(PT("ask.in.doingLine", ["name": name]))
        }
    }

    /// The box over a conversation: the matters with this person not done, drafts first, those waiting for me
    /// before the others, the latest first (contact-chat.md 2.2; at most 3 shown, “{N} more”).
    func rows(_ book: AskBook, peer: String, tier: String) -> [AskRow] {
        let drafts = book.drafts.filter { $0.to == peer }.compactMap(draftRow)
        let asks = book.of(peer).compactMap { $0.mine ? askRow($0) : takeRow($0, tier: tier) }
        return (drafts + asks).sorted { ($0.urgent ? 1 : 0, $0.at, $0.id) > ($1.urgent ? 1 : 0, $1.at, $1.id) }
    }

    // ---- a matter opened: its first block

    struct Top: Equatable {
        /// `warm`: light orange, waits for me.
        var warm: Bool
        var title: String
        var body: [String]
        var spin = false
        /// How far, as the ring on the left.
        var ring: Ring? = nil
        /// Light red, a red title: something like a password in what is handed over.
        var red = false
    }
    struct Ring: Equatable {
        var done: Int
        var total: Int
    }
    static func ring(_ m: AskMatter) -> Ring? {
        let c = doneCount(m)
        return c.total > 0 ? Ring(done: c.done, total: c.total) : nil
    }

    /// The block at the top of one I asked (delivered, not accepted, cancelled, handed in, working…): every state says where it is
    ///.
    func topOf(_ m: AskMatter) -> Top? {
        let name = nameOf(m.peer)
        let from = m.swappedFrom["peer"].string.map { [PT("ask.swapHidden", ["old": nameOf($0), "name": name])] } ?? []
        if Self.restateOff(m) {
            return Top(warm: true, title: PT("home.ask.restateOff", ["name": name]), body: [Self.str(m.told["restate"]["note"]) ?? PT("home.ask.restateHead", ["name": name])])
        }
        switch m.state {
        case "sent", "clarifying", "awaiting_accept":
            // Both clones talking: “Nothing for you to do”, unless one of its questions was passed on to me.
            let talking = m.state == "clarifying"
            return Top(warm: false, title: PT(talking ? "ask.clonesTalking" : "ask.sentWait", ["name": name]),
                       body: [PT(talking && Self.waitingMe(m).isEmpty ? "ask.clonesTalkingNote" : "ask.startsWhenTaken", ["name": name])] + from)
        case "declined":
            let why = Self.str(m.decline["reason"])
            return Top(warm: !m.known, title: PT("ask.notTakenThis", ["name": name]),
                       body: [why.map { PT("ask.theySaid", ["name": name, "text": $0]) } ?? PT("ask.noReason", ["name": name])]
                           + (m.replacedBy["peer"].string.map { [PT("ask.swappedTo", ["name": nameOf($0)])] } ?? []))
        case "given_up":
            let why = Self.str(m.giveup["note"])
            return Top(warm: !m.known, title: PT("ask.stoppedThis", ["name": name]),
                       body: [why.map { PT("ask.theySaid", ["name": name, "text": $0]) } ?? PT("ask.noReason", ["name": name])])
        case "cancelled": return Top(warm: false, title: PT("ask.youCancelled"), body: [PT("ask.theyWillSee", ["name": name])])
        case "delivered":
            // “Your clone checked: …” beside a ring of what is done.
            let r = ReviewView.of(m)
            let line = m.check.isNull ? checkLine(m) : PT("ask.review.checked", ["sum": ReviewView.summary(ok: r.ok, missing: r.missing, doubt: r.doubt)])
            return Top(warm: true, title: PT(Self.deliveredKey(m), ["name": name]), body: [line].compactMap { $0 },
                       ring: m.items.isEmpty ? nil : Ring(done: r.ok, total: m.items.count))
        case "accepted": return Top(warm: false, title: PT("ask.youTook"), body: [])
        case "accepted_partial": return Top(warm: false, title: PT("ask.youTookPart"), body: [])
        case "working":
            let c = Self.doneCount(m)
            guard let stop = stoppedLine(m) else {
                // “{name} is working”, “2 done, 2 left” beside the ring.
                let line = c.total > 0 ? [PT(c.done >= c.total ? "ask.doneAllSoon" : "ask.doneSoFar", ["n": c.done, "left": c.total - c.done, "name": name])] : []
                return Top(warm: false, title: PT("ask.doing", ["name": name]), body: line, ring: Self.ring(m))
            }
            let own = m.progress["doing"].string == "stuck" && m.progress["text"].string != "卡住了" && m.progress["fixed"].bool != true ? Self.str(m.progress["text"]) : nil  // zh-ok: wire text from the core
            return Top(warm: false, title: stop, body: own.map { [PT("ask.quote", ["x": $0])] } ?? [], ring: Self.ring(m))
        default: return nil
        }
    }

    /// “Your clone checked each one: 3 done, 1 unknown.”; none before it checked.
    func checkLine(_ m: AskMatter) -> String? {
        let c = m.check
        guard !c.isNull else { return m.told["ai"]["outcome"].string != nil ? troubleLine(m.told["ai"]) : nil }
        let checked = Set(c["items"].array.compactMap { $0["item_id"].string })
        let marks = m.items.filter { checked.contains($0.id) }.map { Self.result(m, $0.id).mark }
        guard !marks.isEmpty else { return nil }
        let n = { (k: String) in marks.filter { $0 == k }.count }
        let (done, ask, no) = (n("done"), n("ask"), n("no"))
        let parts = [done > 0 || (ask == 0 && no == 0) ? PT("ask.cDone", ["n": done]) : nil, ask > 0 ? PT("ask.cAsk", ["n": ask]) : nil,
                     no > 0 ? PT("ask.cNo", ["n": no]) : nil].compactMap { $0 }
        return PT("ask.checked", ["x": parts.joined(separator: PT("ask.comma"))])
    }

    /// “Version 2 · edited by Li: ...”: only theirs, only until I have looked at it (the phone's
    /// `versionLine`); none on the first version, for my own change, or once over.
    func versionLine(_ m: AskMatter, seen: Int? = nil) -> String? {
        guard let v = m.versions.last, v.n >= 2, m.state == "working" || m.beforeWork else { return nil }
        guard v.speaker == m.peer, (seen ?? AskSeen.version(m.id)) < v.n else { return nil }
        let prev = m.versions.count >= 2 ? m.versions[m.versions.count - 2] : nil
        return PT("ask.verByThem", ["n": v.n, "name": nameOf(m.peer), "what": whatChanged(v, prev)])
    }
    static let fieldKeys = ["one_line": "secWant", "want": "secWant", "why": "secWhy", "know_first": "secKnow", "fixed": "secFixed",
                            "your_choices": "secChoices", "open": "secOpen", "unsure": "secUnsure", "careful": "careful", "estimate": "fEstimate",
                            "due_at": "fDue", "title": "fTitle"]
    static func fieldName(_ k: String) -> String { fieldKeys[k].map { PT("ask.\($0)") } ?? k }
    static func changeCount(_ v: AskVersion) -> Int {
        v.changes.count + v.changedFields.filter { $0 != "want" || !v.changedFields.contains("one_line") }.count
    }
    func whatChanged(_ v: AskVersion, _ prev: AskVersion?) -> String {
        var first = ""
        if let c = v.changes.first {
            first = c.from != nil && c.to != nil ? "\(c.from!) → \(c.to!)" : c.to != nil ? PT("ask.added", ["x": c.to!]) : PT("ask.removed", ["x": c.from ?? ""])
        } else if let k = v.changedFields.first {
            let now = v.fields[k].array.compactMap(\.string), was = prev?.fields[k].array.compactMap(\.string) ?? []
            if let plus = now.first(where: { !was.contains($0) }) {
                first = PT("ask.added", ["x": plus])
            } else if let gone = was.first(where: { !now.contains($0) }) {
                first = PT("ask.removed", ["x": gone])
            } else {
                first = Self.fieldName(k)
            }
        }
        let n = Self.changeCount(v)
        return n > 1 ? PT("ask.andMore", ["x": first, "n": n]) : first
    }

    // ---- “Done when”

    struct ItemRow: Equatable, Identifiable {
        var id: String
        var n: Int
        var text: String
        var nice: Bool
        /// `num` (not started: a grey number), `todo` (an empty ring), `done` (a green tick), `ask` (an orange
        /// question mark), `no` (not done), `moved` (into the spin-off).
        var mark: String
        var note: String?
        var warm = false
        /// The screenshots handed with this line: each one's small copy, nil without one.
        var pictures: [String?] = []
    }

    /// The pictures of one line: theirs delivered to me, or mine waiting for my “Deliver”.
    static func pictures(_ m: AskMatter, _ item: String) -> [String?] {
        let d = m.mine ? m.deliver["body"] : m.take["delivery"]
        let ev = d["items"].array.first { $0["item_id"].string == item }?["evidence"].array ?? []
        return ev.filter { ($0["mime"].string ?? "").hasPrefix("image/") }.map { $0["thumb_jpeg_b64"].string }
    }

    /// What one line is now: delivered, what my clone checked counts, else what they wrote.
    static func result(_ m: AskMatter, _ item: String) -> (mark: String, why: String?) {
        if ["delivered", "accepted", "accepted_partial"].contains(m.state ?? ""),
           let d = m.deliver["body"]["items"].array.first(where: { $0["item_id"].string == item }) {
            let c = m.check["items"].array.first { $0["item_id"].string == item }
            let mark: String
            if let c {
                mark = c["verdict"].string == "ok" ? "done" : c["verdict"].string == "missing" ? "no" : "ask"
            } else {
                mark = ["done": "done", "not_done": "no", "moved": "todo"][d["result"].string ?? ""] ?? "ask"
            }
            return (mark, str(c?["note"] ?? .null) ?? (mark == "done" ? nil : saidHow(d["how_verified"])))
        }
        if m.beforeWork || m.state == "declined" { return ("num", nil) }
        if m.state == "working", !m.review.isNull, m.mark == "awaiting_evidence" || m.mark == "rejected",
           let x = m.review["body"]["items"].array.first(where: { $0["item_id"].string == item }) {
            let at = m.review["at_ms"].double ?? 0
            let again = m.events.contains { $0.at > at && $0.body["type"].string == "ask.progress" && $0.body["item_states"][item].string == "done" }
            let v = x["verdict"].string
            if !again, v == "not_done" || v == "need_proof" { return (v == "not_done" ? "no" : "ask", str(x["note"]) ?? str(m.review["body"]["note"])) }
            if v == "ok" { return ("done", nil) }
        }
        return (m.itemStates[item] == "done" ? "done" : "todo", nil)
    }

    /// What they wrote of how they checked: nothing, or only “Not checked”, is none (the phone's `saidHow`).
    static func saidHow(_ how: JSON) -> String? {
        guard let x = str(how)?.trimmingCharacters(in: .whitespaces) else { return nil }
        let bare = x.replacingOccurrences(of: #"[。.]$"#, with: "", options: .regularExpression).lowercased()
        let none: Set<String> = ["not tested", "未確認", "확인 안 함", "non testé", "sin probar", "没写", "not stated", "記載なし", "적지 않음", "non précisé", "sin indicar"]
        if x.range(of: #"^没有?验(过|证)?[。.]?$"#, options: .regularExpression) != nil || none.contains(bare) { return nil }  // zh-ok: matches Chinese "not verified"
        return x.replacingOccurrences(of: "没验过", with: "没试过").replacingOccurrences(of: "没有验过", with: "没试过")  // zh-ok: normalises Chinese wording
            .replacingOccurrences(of: "没有验", with: "没试").replacingOccurrences(of: "没验", with: "没试")  // zh-ok: normalises Chinese wording
    }

    func itemRows(_ m: AskMatter) -> [ItemRow] {
        let v = m.versions.last
        let answeredOn = Set(m.questions.filter { $0.answer?.by == "human" }.compactMap(\.about))
        let rows: [ItemRow] = m.items.enumerated().map { k, i in
            let x = Self.result(m, i.id)
            let changed = v.map { $0.n > 1 && m.state == "working" && answeredOn.contains(i.id) && $0.changes.contains { $0.item == i.id && $0.to != nil } } ?? false
            var note: String?
            switch x.mark {
            case "ask": note = x.why.map { PT("ask.unknownWhy", ["x": $0]) } ?? PT("ask.unknownOnly")
            case "no": note = x.why.map { PT("ask.notDoneWhy", ["x": $0]) } ?? PT("ask.notDoneOnly")
            default: note = changed ? PT("ask.verChanged", ["n": v?.n ?? 1]) : nil
            }
            return ItemRow(id: i.id, n: k + 1, text: i.text, nice: i.nice, mark: x.mark, note: note, warm: note != nil, pictures: Self.pictures(m, i.id))
        }
        // Delivered to me: not done first, then not known, then what this delivery added or changed, then done
        //; the same order keeps its numbers.
        if m.mine, m.state == "delivered" {
            let rank = { (r: ItemRow) -> Int in r.mark == "no" ? 0 : r.mark == "ask" ? 1 : r.note != nil ? 2 : 3 }
            return rows.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
        }
        // Taken by me, unsure / sent back / to check / changed: those lines first.
        if !m.mine, m.state == "working", ["wait_deliver", "wait_rework", "reworking"].contains(m.takeStep ?? "") || m.mark != nil {
            let rank = { (r: ItemRow) -> Int in r.warm || r.mark == "ask" ? 0 : r.mark != "done" ? 1 : r.note != nil ? 2 : 3 }
            return rows.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
        }
        return rows
    }

    /// The head's right side: “4 items” on one I asked (the ring on top says how far); “3/4 done”
    /// on one I took while at it, not “Your clone is checking” again (2.7).
    func itemsHead(_ m: AskMatter) -> String {
        let c = Self.doneCount(m)
        if m.state == "working" {
            return m.mine ? PT("ask.nItems", ["n": c.total]) : PT("ask.doneN", ["n": c.done, "m": c.total])
        }
        if ["delivered", "accepted", "accepted_partial"].contains(m.state ?? "") { return PT("ask.doneN", ["n": c.done, "m": c.total]) }
        return PT("ask.nItems", ["n": c.total])
    }

    // ---- “For you to decide”“You decided”“Your clone answered”

    struct QRow: Equatable, Identifiable {
        var id: String
        var text: String
        var sub: String
        var warm: Bool
        var tag: String?
    }
    struct QGroup: Equatable, Identifiable {
        var id: String
        var title: String
        var count: String
        var rows: [QRow]
        var waiting: Bool
    }

    func questionGroups(_ m: AskMatter) -> [QGroup] {
        let name = nameOf(m.peer)
        // What my clone answered on its own call shows too, so I can change it.
        let all = m.questions.filter { $0.who == (m.mine ? "taker" : "sender") && ($0.escalated || $0.to == "human" || ($0.answer?.by == "clone" && $0.answer?.tentative == true)) }
        let open = m.final ? [] : all.filter { $0.answer == nil }
        let byMe = all.filter { $0.answer != nil && $0.answer?.by != "clone" }
        let byClone = all.filter { $0.answer?.by == "clone" }
        func group(_ key: String, _ rows: [QRow], _ waiting: Bool = false) -> [QGroup] {
            rows.isEmpty ? [] : [QGroup(id: key, title: PT(key), count: PT("ask.nPlaces", ["n": rows.count]), rows: rows, waiting: waiting)]
        }
        return group("ask.waitYou", open.map { q in
            QRow(id: q.id, text: q.text, sub: PT(q.by == "human" ? "ask.theyAskedYou" : "ask.cantAnswer", ["name": name]), warm: true)
        }, true)
            + group("ask.youDecided", byMe.map { QRow(id: $0.id, text: $0.text, sub: $0.answer?.text ?? "", warm: false) })
            + group("ask.cloneAnswered", byClone.map { q in
                let said = q.answer?.text ?? ""
                let sub = q.answer?.sources.first.map { PT("ask.foundIn", ["x": said, "from": $0]) } ?? said
                return QRow(id: q.id, text: q.text, sub: sub, warm: false, tag: PT("ask.tentative"))
            })
    }

    // ---- full handoff text

    struct Line: Equatable { var text: String; var n: Int?; var nice = false; var note: String? }
    struct Section: Equatable, Identifiable {
        var id: String
        var title: String
        var lines: [Line]
        /// `plain`, `num`, `dot`.
        var list: String
    }
    struct Full: Equatable {
        var banner: String?
        var by: String?
        var said: String?
        var sections: [Section]
    }

    /// The brief whole, each part under its title; what the last version changed marked (the phone's `fullView`).
    func fullView(brief b: JSON, items: [AskItem], name: String, how: String, v: AskVersion? = nil, prev: AskVersion? = nil, said: String? = nil, byMe: Bool = false) -> Full {
        let v = (v?.n ?? 1) > 1 ? v : nil
        let taken = how == "taken"
        let decider = b["decider"].string == "taker" ? (taken ? PT("ask.youDecide") : PT("ask.theyDecide", ["name": name]))
            : taken ? PT("ask.theyDecide", ["name": name]) : PT("ask.youDecide")
        func was(_ k: String) -> String? {
            guard let v, v.changedFields.contains(k) else { return nil }
            let from = prev?.fields[k] ?? .null
            let t = k == "due_at" ? dueLabel(from) : Self.str(from)
            return t.map { PT("ask.verWas", ["n": v.n, "x": $0]) } ?? PT("ask.verAdded", ["n": v.n])
        }
        func one(_ key: String, _ title: String, _ k: String) -> [Section] {
            guard let t = Self.str(b[k]) else { return [] }
            return [Section(id: key, title: PT(title), lines: [Line(text: t, note: was(k))], list: "plain")]
        }
        func many(_ key: String, _ title: String, _ k: String) -> [Section] {
            let xs = b[k].array.compactMap(\.string).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            guard !xs.isEmpty else { return [] }
            let before = v?.changedFields.contains(k) == true ? (prev?.fields[k].array.compactMap(\.string) ?? []) : nil
            return [Section(id: key, title: PT(title, ["name": name]), lines: xs.map { t in
                Line(text: t, note: before.map { $0.contains(t) ? nil : PT("ask.verAdded", ["n": v?.n ?? 1]) } ?? nil)
            }, list: "dot")]
        }
        let lines: [Line] = items.enumerated().map { k, i in
            let c = v?.changes.first { $0.item == i.id }
            let note = c.map { $0.from == nil ? PT("ask.verAdded", ["n": v?.n ?? 1]) : PT("ask.verWas", ["n": v?.n ?? 1, "x": $0.from ?? ""]) }
            return Line(text: i.text, n: k + 1, nice: i.nice, note: note)
        } + (v?.changes ?? []).filter { $0.to == nil && $0.from != nil }.map { Line(text: "", note: PT("ask.verGone", ["n": v?.n ?? 1, "x": $0.from ?? ""])) }
        let head = Line(text: Self.dot([headLine(estimate: b["estimate"], due: b["due_at"], name: name, how: how), decider]), note: was("due_at") ?? was("estimate"))
        let want = Self.str(b["want"]) ?? Self.str(b["one_line"])
        var banner: String?, by: String?, saidLine: String?
        if let v {
            let only = !v.changes.isEmpty && v.changedFields.isEmpty && v.changes.allSatisfy { $0.from == nil }
            banner = PT(only ? "ask.verAddedN" : "ask.verChangedN", ["n": v.n, "m": Self.changeCount(v)]) + " · " + whenLabel(v.at)
            if v.undoOf != nil {
                by = PT(byMe ? "ask.undoneByYou" : "ask.undoneByThem", ["name": name])
            } else if let said {
                by = PT(byMe ? "ask.fromYourWords" : "ask.fromTheirWords", ["name": name])
                saidLine = PT("ask.quote", ["x": said])
            }
        }
        return Full(banner: banner, by: by, said: saidLine, sections: [Section(id: "who", title: PT("ask.secWho"), lines: [head], list: "plain")]
            + (want.map { [Section(id: "want", title: PT("ask.secWant"), lines: [Line(text: $0, note: was("want") ?? was("one_line"))], list: "plain")] } ?? [])
            + one("why", "ask.secWhy", "why") + one("know", "ask.secKnow", "know_first") + one("careful", "ask.careful", "careful")
            + [Section(id: "items", title: PT("ask.howDone"), lines: lines, list: "num")]
            + many("fixed", "ask.secFixed", "fixed") + many("choices", taken ? "ask.secTheirChoices" : "ask.secChoices", "your_choices")
            + many("open", "ask.secOpen", "open") + many("unsure", "ask.secUnsure", "unsure"))
    }

    /// “Copy all”: readable pasted anywhere.
    func fullText(title: String, project: String?, _ f: Full) -> String {
        let body = f.sections.map { s in
            ([PT("ask.secHead", ["x": s.title])] + s.lines.filter { !$0.text.isEmpty }.map { l in
                (s.list == "num" ? "\(l.n ?? 0). " : s.list == "dot" ? "- " : "") + (l.nice ? PT("ask.nicePar", ["x": l.text]) : l.text)
            }).joined(separator: "\n")
        }
        return ([project.map { "\(title)\n\($0)" } ?? title] + body).joined(separator: "\n\n")
    }

    // ---- all exchanges

    struct LogRow: Equatable, Identifiable {
        var id: String
        var at: Double
        /// `step`, `human`, `clone`.
        var kind: String
        var who: String
        /// A person's words: whose small picture (`me` / `peer`).
        var face: String?
        var text: String
        var sub: String?
        var warmSub = false
        var tag: String?
    }

    /// Every step of the matter in order, people's words with their picture, the clones' questions and answers.
    func logRows(_ m: AskMatter) -> [LogRow] {
        let name = nameOf(m.peer)
        var rows: [LogRow] = []
        func step(_ k: String, _ at: Double, _ text: String, _ sub: String? = nil) {
            rows.append(LogRow(id: k, at: at, kind: "step", who: PT("ask.stepWhere"), text: text, sub: sub))
        }
        func human(_ k: String, _ at: Double, _ mine: Bool, _ text: String) {
            rows.append(LogRow(id: k, at: at, kind: "human", who: mine ? PT("ask.youSay") : PT("ask.theySay", ["name": name]), face: mine ? "me" : "peer",
                               text: PT("ask.quote", ["x": text])))
        }
        for s in m.steps where !s.skipped {
            let b = m.events.first { $0.id == s.eventId }?.body ?? .null
            let mine = s.who == (m.mine ? "sender" : "taker"), at = s.at, k = s.eventId
            switch s.type {
            case "ask.brief": step(k, at, PT(mine ? "ask.lSent" : "ask.lGot", ["name": name, "n": 1]))
            case "ask.ack":
                rows.append(LogRow(id: k, at: at, kind: "clone", who: mine ? PT("contactChat.yourClone") : PT("contactChat.theirClone", ["name": name]),
                                   text: PT("ask.lAck", ["x": Self.str(b["restated"]) ?? ""]),
                                   sub: m.mine && m.told["restate"]["verdict"].string == "match" && m.told["restate"]["event_id"].string == k ? PT("ask.lAckOk") : nil))
            case "ask.question":
                guard let q = m.questions.first(where: { $0.eventId == k }) else { break }
                let clone = q.by == "clone"
                let who = clone ? (mine ? PT("ask.yourCloneAsks") : PT("ask.theirCloneAsks", ["name": name])) : mine ? PT("ask.youAsk") : PT("ask.theyAsk", ["name": name])
                var sub: String?
                if let a = q.answer {
                    let aMine = a.who == (m.mine ? "sender" : "taker")
                    sub = PT(a.by == "clone" ? (aMine ? "ask.yourCloneAnswers" : "ask.theirCloneAnswers") : aMine ? "ask.youAnswer" : "ask.theyAnswer", ["name": name, "x": a.text])
                } else if q.escalated || q.to == "human" {
                    sub = PT(q.who == (m.mine ? "sender" : "taker") ? "ask.askingThem" : "ask.askingYou", ["name": name])
                }
                let tentative = q.answer?.by == "clone" && (q.escalated || q.answer?.sources.isEmpty == true || q.answer?.tentative == true)
                rows.append(LogRow(id: k, at: at, kind: clone ? "clone" : "human", who: who, face: clone ? nil : (mine ? "me" : "peer"), text: q.text, sub: sub,
                                   tag: tentative ? PT("ask.tentative") : nil))
            case "ask.revise":
                guard let v = m.versions.first(where: { $0.eventId == k }) else { break }
                let i = m.versions.firstIndex(of: v) ?? 0
                step(k, at, PT(v.undoOf != nil ? (mine ? "ask.lUndoYou" : "ask.lUndoThem") : mine ? "ask.lReviseYou" : "ask.lReviseThem", ["name": name, "n": v.n]),
                     v.undoOf != nil ? nil : whatChanged(v, i > 0 ? m.versions[i - 1] : nil))
            case "ask.accept": step(k, at, PT(mine ? "ask.lTakenYou" : "ask.lTaken", ["name": name]))
            case "ask.progress":
                let n = b["item_states"].objKeys.filter { b["item_states"][$0].string == "done" }.count
                let said = Self.str(b["text"])
                let word = progressWord(b, name: name, you: mine) ?? (b["fixed"].bool == true || said == "在做" ? PT("ask.progressOn") : said)  // zh-ok: wire text from the core
                step(k, at, n > 0 ? PT("ask.doneN", ["n": Self.doneBy(m, at), "m": m.items.count]) : (word ?? ""), n > 0 ? word : nil)
            case "ask.deliver": step(k, at, PT(mine ? "ask.lDeliveredYou" : "ask.lDelivered", ["name": name]), Self.str(b["summary"]))
            case "ask.decline":
                step(k, at, PT(mine ? "ask.lDeclinedYou" : "ask.notTaken", ["name": name]))
                if let r = Self.str(b["reason"]) { human(k + "-say", at, mine, r) }
            case "ask.giveup":
                step(k, at, PT(mine ? "ask.lStoppedYou" : "ask.stopped", ["name": name]))
                if let r = Self.str(b["note"]) { human(k + "-say", at, mine, r) }
            case "ask.cancel": step(k, at, PT(mine ? "ask.youCancelled" : "ask.lCancelled", ["name": name]))
            case "ask.review":
                if let how = ["accept": "Took", "accept_partial": "TookPart", "needs_evidence": "Clear", "reject": "Back"][b["outcome"].string ?? ""] {
                    step(k, at, PT("ask.l\(how)\(mine ? "You" : "")", ["name": name]))
                }
                if let r = Self.str(b["note"]) { human(k + "-say", at, mine, r) }
            default: break
            }
        }
        return rows.filter { !$0.text.isEmpty }.sorted { $0.at < $1.at }
    }
    static func doneBy(_ m: AskMatter, _ at: Double) -> Int {
        m.items.filter { i in
            var s = ""
            for e in m.events where e.at <= at && e.body["type"].string == "ask.progress" { s = e.body["item_states"][i.id].string ?? s }
            return s == "done"
        }.count
    }
    /// “9 lines compared between clones”.
    static func cloneTalk(_ m: AskMatter) -> Int {
        m.steps.filter { !$0.skipped && $0.by == "clone" && ["ask.ack", "ask.question", "ask.answer", "ask.escalate"].contains($0.type) }.count
    }
    /// The log a day at a time; today's head says so.
    func byDays(_ rows: [LogRow]) -> [(title: String, rows: [LogRow])] {
        var out: [(key: Date, title: String, rows: [LogRow])] = []
        for r in rows {
            let k = AskDay.start(r.at)
            if out.last?.key != k {
                let n = AskDay.between(r.at, now), md = AskDay.md(r.at)
                out.append((k, n <= 0 ? PT("ask.dToday") : n == 1 ? PT("ask.dYesterday") : PT("ask.dDate", ["m": md.m, "d": md.d]), []))
            }
            out[out.count - 1].rows.append(r)
        }
        return out.map { ($0.title, $0.rows) }
    }

    /// “Started today 10:14”: when this step began, never how long it took.
    func sinceLine(_ m: AskMatter) -> String? {
        let t: Double?, key: String
        switch m.state {
        case "working": (t, key) = (m.accept["at_ms"].double ?? m.since, "ask.sinceWork")
        case "delivered": (t, key) = (m.deliver["at_ms"].double, "ask.sinceDelivered")
        case "sent", "clarifying", "awaiting_accept": (t, key) = (m.versions.first?.at ?? m.since, "ask.sinceSent")
        default: return nil
        }
        return t.map { PT(key, ["t": whenLabel($0)]) }
    }

    /// “Your clone spent $0.42 on this (API-equivalent cost)”; nothing spent, nothing said.
    static func costLine(_ m: AskMatter) -> String? {
        guard let usd = m.told["cost"]["cost_usd"].double, usd > 0 else { return nil }
        return PT("ask.cost", ["x": usd < 0.01 ? "$0.01" : String(format: "$%.2f", usd)])
    }

    // ---- a draft looked at before it goes

    func draftTop(_ d: AskDraft) -> Top {
        let name = nameOf(d.to)
        if d.stage == "revising" { return Top(warm: false, title: d.trouble.isNull ? PT("ask.changing") : troubleLine(d.trouble), body: [], spin: d.trouble.isNull) }
        if d.stage == "looking" || d.stage == "writing" {
            return Top(warm: false, title: d.trouble.isNull ? PT(d.stage == "looking" ? "ask.looking" : "ask.writing") : troubleLine(d.trouble), body: [], spin: d.trouble.isNull)
        }
        let left = d.mismatches.count
        let still = left > 0 ? PT("ask.stillDiff", ["n": left]) : nil
        if let c = d.changes {
            return Top(warm: true, title: PT("ask.changedLook"), body: [c.isEmpty ? PT("ask.changedNone") : PT("ask.changedN", ["n": c.count]), still].compactMap { $0 })
        }
        if let p = d.swap["peer"].string {
            return Top(warm: true, title: PT("ask.swapLook", ["name": name]), body: [PT(d.swap["revised"].bool == true ? "ask.swapSameLast" : "ask.swapSame", ["name": nameOf(p)])])
        }
        if left > 0 { return Top(warm: true, title: PT("ask.writtenDiff", ["n": left]), body: []) }
        return Top(warm: true, title: PT("ask.writtenLook"), body: [PT("ask.writtenFromSaid")])
    }

    /// Under a line of a draft: where it is not what I said (two fixed wordings, else the computer's own).
    static func mismatchLine(_ m: JSON) -> String {
        if m["kind"].string == "made_required" { return PT("ask.madeMust") }
        let t = m["text"].string ?? ""
        if m["kind"].string == "invented", t.range(of: "「[^」]+」.*「[^」]+」", options: .regularExpression) == nil { return PT("ask.invented") }
        return t
    }
}

extension JSON {
    /// An object's keys (none for anything else).
    var objKeys: [String] { if case .obj(let o) = self { Array(o.keys) } else { [] } }
}

// MARK: - the taker's page

/// What the page of one asked of me shows and lets me tap (ask-incoming.md, ask-deliver.md; the phone's
/// `incomingView`), from where this computer is with it (`self.ask.take`).
struct TakeView: Equatable {
    struct Btn: Equatable, Identifiable {
        /// `accept`, `discuss`, `ignore`, `decline`, `send_words`, `accept_direct`, `deliver`, `more`, `rework`, `stop_rework`,
        /// `send_question`, `drop_question`, `go_on`, `seen_ok`, `giveup`, `retry`; when it did not start, `open_terminal`, `open_privacy`.
        var id: String
        var label: String
        var primary = false
    }
    var top: AskText.Top?
    /// Two in a row, the primary on the right.
    var buttons: [[Btn]]
    /// The words my clone drafted for me to send (discuss requirements, a heads-up, a question for them): shown to be changed.
    var words: String?
    var wordsAbout: String?
    /// “What doesn’t match”: theirs and what my clone saw.
    var mismatches: [(theirs: String, mine: String?)]
    /// “Open in {project}” with “Change”, before it is taken.
    var openIn: String?
    /// The projects to start in (the clone is not sure where to open it).
    var projects: [String]
    var composer = false
    /// Something like a password in what goes: “Delivered to {name}” asks once more first.
    var secret = false
    /// The folder it could not start in (`start_failed`), for “Open it in Terminal”.
    var failPath: String?

    /// “Not started”, by why (the core's take `error`: `not_trusted`, `no_access`, `cant_write`, `no_answer`, `gone`, `other`;
    /// `error_path` the folder): what stuck, what to do, and the one button that helps beside “Try again”.
    static func startFail(_ take: JSON, project: String?) -> (title: String, body: String, path: String?, fix: (id: String, label: String)?) {
        let path = AskText.str(take["error_path"])
        let folder = path.map(TakePick.folderName) ?? AskText.short(project) ?? L("p.mac.take.thisFolder")
        switch take["error"].string ?? "other" {
        case "not_trusted":
            return (L("p.mac.take.failTrust %@", folder), L("p.mac.take.failTrustBody"), path,
                    path == nil ? nil : ("open_terminal", L("p.mac.take.openTerminal")))
        case "no_access":
            return (L("p.mac.take.failAccess %@", folder), L("p.mac.take.failAccessBody"), path, ("open_privacy", L("p.mac.take.openPrivacy")))
        case "cant_write": return (L("p.mac.take.failWrite %@", folder), L("p.mac.take.failWriteBody"), path, nil)
        case "no_answer": return (L("p.mac.take.failQuiet"), L("p.mac.take.failQuietBody"), path, nil)
        case "gone": return (L("p.mac.take.failGone %@", folder), L("p.mac.take.failGoneBody"), path, nil)
        default: return (L("p.mac.take.failOther"), L("p.mac.take.failOtherBody"), path, nil)
        }
    }

    static func == (a: TakeView, b: TakeView) -> Bool {
        a.top == b.top && a.buttons == b.buttons && a.words == b.words && a.wordsAbout == b.wordsAbout && a.openIn == b.openIn && a.projects == b.projects
            && a.composer == b.composer && a.secret == b.secret && a.failPath == b.failPath && a.mismatches.map(\.theirs) == b.mismatches.map(\.theirs) && a.mismatches.map(\.mine) == b.mismatches.map(\.mine)
    }

    static func of(_ m: AskMatter, _ t: AskText, tier: String) -> TakeView {
        let name = t.nameOf(m.peer), step = m.takeStep ?? "new", take = m.take
        var v = TakeView(top: nil, buttons: [], words: nil, wordsAbout: nil, mismatches: [], openIn: nil, projects: [])
        let w = take["words"]
        if let a = w["about"].string { (v.words, v.wordsAbout) = (w["text"].string, a) }
        v.mismatches = take["mismatches"].array.map { ($0["theirs"].string ?? "", AskText.str($0["mine"])) }
        func b(_ id: String, _ key: String, _ args: [String: Any] = [:], primary: Bool = false) -> Btn { Btn(id: id, label: PT(key, args), primary: primary) }
        let four = [[b("discuss", "ask.in.discuss"), b("accept", "ask.in.accept", primary: true)], [b("ignore", "ask.in.ignore"), b("decline", "ask.in.decline")]]
        switch m.state ?? "" {
        case "sent", "clarifying", "awaiting_accept":
            v.openIn = m.project
            if w["about"].string == "question" {
                v.top = .init(warm: true, title: PT("ask.in.askHeldTitle", ["name": name]), body: [PT("ask.in.askHeldBody")])
                v.buttons = [[b("drop_question", "ask.in.dropQuestion"), b("send_question", "ask.in.sendTo", ["name": name], primary: true)]]
                return v
            }
            switch step {
            case "reading", "discussing":
                v.top = .init(warm: false, title: PT("ask.in.readingTitle"), body: [], spin: true)
                v.buttons = four
            case "discuss":
                if v.mismatches.isEmpty {
                    v.top = .init(warm: true, title: PT("ask.in.allFitTitle"), body: [PT("ask.in.allFitBody", ["name": name])])
                    v.buttons = [[b("decline", "ask.in.decline"), b("accept", "ask.in.accept", primary: true)]]
                    v.composer = true
                } else {
                    v.top = .init(warm: true, title: PT("ask.in.differTitle", ["n": v.mismatches.count]), body: [PT("ask.in.differBody")])
                    v.buttons = [[b("send_words", "ask.in.sendTo", ["name": name], primary: true)], [b("accept_direct", "ask.in.acceptDirect"), b("decline", "ask.in.decline")]]
                }
            case "discussed":
                v.top = .init(warm: false, title: PT("ask.in.sentTitle", ["name": name]), body: [PT("ask.in.sentBody", ["name": name])])
                v.buttons = [[b("accept_direct", "ask.in.notWait")]]
                v.composer = true
            case "answered":
                let said = AskText.str(m.theirLast["body"]["text"]) ?? AskText.str(m.theirLast["body"]["answer"])
                v.top = .init(warm: true, title: PT("ask.in.answeredTitle", ["name": name]),
                              body: [said.map { PT("ask.quote", ["x": $0]) }, m.version > 1 ? PT("ask.in.revisedTo", ["n": m.version]) : nil].compactMap { $0 })
                v.buttons = four
            case "asking", "ask_held":
                v.top = .init(warm: false, title: PT("ask.in.talkingTitle", ["name": name]), body: [PT("ask.in.talkingBody")], spin: true)
                v.buttons = four
            case "wait_project":
                v.top = .init(warm: true, title: PT("ask.in.whereTitle"), body: [PT("ask.in.whereBody")])
                v.projects = take["projects"].array.compactMap { $0["name"].string }
            case "paused":
                v.top = .init(warm: true, title: PT("ask.in.pausedTitle"), body: [AskText.str(take["note"])].compactMap { $0 })
                v.buttons = [[b("go_on", "ask.in.goOn", primary: true)]]
            case "read_failed":
                v.top = .init(warm: false, title: PT("ask.in.failed"), body: [])
                v.buttons = [[b("retry", "ask.retry")]] + four
            default:
                let fromClone = tier != "me" && m.version > 1
                v.top = .init(warm: true, title: PT("ask.in.newTitle", ["name": name]), body: [fromClone ? PT("ask.in.newBodyClone", ["name": name]) : PT("ask.in.newBody")])
                v.buttons = four
            }
        case "working":
            v.composer = true
            let c = AskText.doneCount(m)
            switch step {
            case "wait_project":
                v.top = .init(warm: true, title: PT("ask.in.whereTitle"), body: [PT("ask.in.whereBody")])
                v.projects = take["projects"].array.compactMap { $0["name"].string }
            case "wait_deliver":
                let checks = take["checks"].array, ok = checks.filter { $0["verdict"].string == "ok" }.count
                let summary = AskText.str(take["delivery"]["summary"])
                let title = PT(m.mark == "awaiting_evidence" ? "ask.in.checkedTitle" : m.mark == "rejected" ? "ask.in.fixedTitle" : "ask.in.doneTitle")
                let body = checks.isEmpty ? PT("ask.in.doneBodyNoCheck", ["n": c.done, "name": name])
                    : ok == checks.count ? PT("ask.in.doneBody", ["n": ok, "name": name]) : PT("ask.in.unsureTitle", ["m": ok, "n": checks.count - ok])
                let held = AskText.str(take["held"]), at = Self.heldWhere(m)
                v.top = .init(warm: true, title: title, body: [summary, body, held.flatMap { heldWord($0, name: name) }, at].compactMap { $0 }, ring: AskText.ring(m))
                if held == "looks_like_secret" {
                    // Looks like a password matters most: its own title, the whole block light red, asked once more before it goes
                    //.
                    v.top = .init(warm: true, title: PT("ask.in.secretTitle"), body: [at, PT("ask.in.secretBody", ["name": name]), summary].compactMap { $0 }, red: true)
                    v.secret = true
                }
                v.buttons = [[b("more", "ask.in.more"), b("deliver", m.mark == nil ? "ask.in.deliverTo" : "ask.in.redeliver", ["name": name], primary: true)]]
                v.composer = false
            case "wait_rework":
                let items = m.review["body"]["items"].array.filter { ["need_proof", "not_done"].contains($0["verdict"].string ?? "") }
                let proof = m.mark == "awaiting_evidence"
                let note = AskText.str(m.review["body"]["note"])
                // What they said beside the ring, not under it.
                v.top = .init(warm: true, title: PT(proof ? "ask.in.checkTitle" : "ask.in.backTitle", ["name": name, "n": max(1, items.count)]),
                              body: proof ? [PT("ask.in.checkBody")] : [note.map { PT("ask.in.theySaid", ["name": name]) + PT("ask.quote", ["x": $0]) }].compactMap { $0 },
                              ring: AskText.ring(m))
                v.buttons = [[b("rework", proof ? "ask.in.goCheck" : "ask.in.goFix", primary: true)]]
            case "reworking":
                let proof = m.mark == "awaiting_evidence"
                v.top = .init(warm: false, title: PT(proof ? "ask.in.checkingTitle" : "ask.in.fixingTitle"),
                              body: [PT(proof ? "ask.in.checkingAfter" : "ask.in.fixingAfter", ["name": name])], spin: true)
                v.buttons = [[b("stop_rework", "ask.in.stopRework")]]
            case "paused":
                v.top = .init(warm: true, title: PT("ask.in.pausedTitle"), body: [AskText.str(take["note"])].compactMap { $0 })
                v.buttons = [[b("go_on", "ask.in.goOn", primary: true)]]
            case "start_failed":
                // Why it did not start, said: which folder and where it stuck, then what to do.
                let f = Self.startFail(take, project: m.project)
                v.top = .init(warm: true, title: f.title, body: [f.body])
                v.failPath = f.path
                v.buttons = [f.fix.map { [Btn(id: $0.id, label: $0.label), Btn(id: "retry", label: L("p.mac.take.tryAgain"), primary: true)] }
                             ?? [Btn(id: "retry", label: L("p.mac.take.tryAgain"), primary: true)]]
            default:
                if w["about"].string == "question" {
                    v.top = .init(warm: true, title: PT("ask.in.askHeldTitle", ["name": name]), body: [PT("ask.in.askHeldBody")])
                    v.buttons = [[b("drop_question", "ask.in.dropQuestion"), b("send_question", "ask.in.sendTo", ["name": name], primary: true)]]
                } else if take["untapped"].bool == true {
                    v.top = .init(warm: false, title: PT("ask.in.untappedTitle"), body: [PT("ask.in.untappedBody", ["name": name])])
                    v.buttons = [[b("giveup", "ask.in.giveupBtn")]]
                } else if let r = m.review["body"]["outcome"].string, m.mark != nil, r == "needs_evidence" || r == "reject" {
                    v.top = .init(warm: false, title: PT(r == "needs_evidence" ? "ask.in.checkTitle" : "ask.in.backTitle", ["name": name, "n": 1]), body: [], ring: AskText.ring(m))
                } else if c.total > 0 {
                    // At work: “Your clone is on it” with the ring; out of quota and when it comes back in the same block,
                    // not a line of its own.
                    let ai = m.told["ai"], o = ai["outcome"].string
                    let trouble = o == "quota" || o == "unsupported" ? t.troubleLine(ai) : nil
                    v.top = .init(warm: false, title: PT("ask.in.cloneDoing"),
                                  body: [c.done < c.total ? PT("ask.doneSoFar", ["n": c.done, "left": c.total - c.done]) : PT("ask.in.allDone"), trouble].compactMap { $0 },
                                  ring: AskText.ring(m))
                }
            }
        case "delivered":
            if m.deliveredByClone {
                v.top = .init(warm: false, title: PT("ask.in.cloneDoneTitle", ["name": name]), body: [PT("ask.in.cloneDoneBody", ["name": name])])
                if !m.takerSeenOk { v.buttons = [[b("seen_ok", "ask.in.seenOk")]] }
            } else {
                v.top = .init(warm: false, title: PT("ask.in.sentTitle2", ["name": name]), body: [PT("ask.in.sentBody2", ["name": name])])
            }
            v.composer = true
        case "accepted":
            v.top = .init(warm: false, title: PT("ask.in.takenTitle", ["name": name]), body: [PT("ask.in.takenBody"), PT("ask.in.takenNote", ["name": name])])
        case "accepted_partial":
            let kept = m.review["body"]["items"].array.filter { $0["verdict"].string == "ok" }.count
            let moved = m.review["body"]["items"].array.filter { $0["verdict"].string == "moved" }.count
            v.top = .init(warm: false, title: PT("ask.in.partTitle", ["name": name, "n": kept]), body: [PT("ask.in.partBody", ["m": moved])])
        case "cancelled":
            v.top = .init(warm: false, title: PT("ask.in.cancelledTitle", ["name": name]), body: [PT("ask.in.cancelledBody")])
        case "declined":
            v.top = .init(warm: false, title: PT("ask.in.declinedTitle"), body: [])
        case "given_up":
            v.top = .init(warm: false, title: PT("ask.in.stoppedTitle"), body: [PT("ask.in.stoppedBody")], ring: AskText.ring(m))
        default: break
        }
        if m.ignored, m.beforeWork {
            let at = m.local["ignored_at"].double
            v.top = .init(warm: false, title: PT("ask.in.ignoredTitle"), body: [at.map { PT("ask.in.ignoredBody", ["t": t.whenLabel($0), "name": name]) } ?? PT("ask.in.ignoredNote", ["name": name])])
            v.buttons = [[b("unignore", "ask.in.accept", primary: true)]]
        }
        return v
    }

    /// Why my clone held a delivery back, in words (the core's `held`, protocol-people 6; the phone's HELD). Not
    /// said: “I’ll reply myself” and “Not sure”, which the block says already.
    static func heldWord(_ h: String, name: String) -> String? {
        switch h {
        case "clone_may_not_send": PT("ask.in.heldOff")
        case "evidence_outside_workspace": PT("ask.in.heldOutside")
        case "looks_like_secret": PT("ask.in.heldSecret")
        case "too_big": PT("ask.in.heldBig")
        case "absolute_path": PT("ask.in.heldPath")
        case "old_version": PT("ask.in.heldOld", ["name": name])
        case "not_contact": PT("ask.in.heldNotContact", ["name": name])
        case "not_their_language": PT("ask.in.heldTongue", ["name": name])
        case "has_pictures": PT("ask.in.heldPictures", ["name": name])
        default: nil
        }
    }

    /// Where it was held: “Held back: “change the home banner to the winter one”, file a.ts” (never the words that looked like a password).
    static func heldWhere(_ m: AskMatter) -> String? {
        let at = m.take["held_at"].array.filter { $0["where"].string != "outside" }
        guard !at.isEmpty else { return nil }
        var parts: [String] = []
        for x in at {
            let w: String
            switch x["where"].string {
            case "item": w = m.items.first { $0.id == x["item_id"].string }.map { PT("ask.quote", ["x": $0.text]) } ?? PT("ask.in.heldSomeItem")
            case "file": w = PT("ask.in.heldFile", ["name": x["name"].string ?? ""])
            case "decision": w = PT("ask.in.heldDecision")
            default: w = PT("ask.in.heldSummary")
            }
            if !parts.contains(w) { parts.append(w) }
        }
        return PT("ask.in.heldWhere", ["what": parts.joined(separator: PT("ask.in.listSep"))])
    }
}

// MARK: - review (ask-review.md)

struct ReviewView: Equatable {
    /// `four` (Accept, Accept what is done so far, Have it checked, Send back), `two` (all done: Send back, Accept), `decideFirst` (left for me first),
    /// `after` (taken: “Let Claude continue”), `none`.
    var bottom: String
    var ok: Int
    var missing: Int
    var doubt: Int
    /// Left for me to decide on the delivery: `(id, text, chose, by clone?)`.
    var decisions: [Decision]
    /// Nothing checked by my clone for this delivery.
    var manual = false
    struct Decision: Equatable, Identifiable { var id: String; var text: String; var chose: String; var options: [String]; var byClone: Bool }

    static func of(_ m: AskMatter) -> ReviewView {
        let c = m.check["items"].array
        func v(_ id: String) -> String? { c.first { $0["item_id"].string == id }?["verdict"].string }
        let delivered = Set(m.deliver["body"]["items"].array.compactMap { $0["item_id"].string })
        var ok = 0, missing = 0, doubt = 0
        for i in m.items {
            switch v(i.id) {
            case "ok": ok += 1
            case "missing": missing += 1
            case .some: doubt += 1
            case nil:
                // Not checked: what they wrote counts as the phone shows it.
                let r = AskText.result(m, i.id).mark
                if r == "done" && delivered.contains(i.id) { ok += 1 } else if r == "no" { missing += 1 } else { doubt += 1 }
            }
        }
        let pend = Set(m.pendingDecisions)
        let fromCheck = m.check["decisions"].array
        let raw = fromCheck.isEmpty ? m.deliver["body"]["decisions"].array : fromCheck
        let decisions: [Decision] = raw.compactMap { d in
            guard let id = d["decision_id"].string, pend.contains(id), let chose = d["chose"].string else { return nil }
            let opts = [chose] + d["options"].array.compactMap(\.string).filter { $0 != chose }
            return Decision(id: id, text: d["text"].string ?? "", chose: chose, options: opts,
                            byClone: d["kind"].string == "clone_decided" || d["by"].string == "clone")
        }
        let bottom: String
        switch m.state {
        case "delivered": bottom = !decisions.isEmpty ? "decideFirst" : missing == 0 && doubt == 0 ? "two" : "four"
        case "accepted", "accepted_partial": bottom = "after"
        default: bottom = "none"
        }
        return ReviewView(bottom: bottom, ok: ok, missing: missing, doubt: doubt, decisions: decisions, manual: m.check.isNull)
    }

    /// My clone is still checking what they handed (nothing checked yet, no trouble said, the clone up on
    /// this computer): no buttons yet.
    static func checking(_ m: AskMatter, cloneUp: Bool) -> Bool {
        m.mine && m.state == "delivered" && m.check.isNull && m.told["ai"]["outcome"].string == nil && cloneUp
    }

    /// “Accept” asks once more when something is not done or not known, or nothing was checked (the phone's `takeAsk`);
    /// all done: nil, taken at once.
    func takeAsk() -> (title: String, body: String)? {
        if manual { return (PT("ask.review.takeUnchecked"), PT("ask.review.takeAskBody")) }
        guard missing > 0 || doubt > 0 else { return nil }
        let what = [missing > 0 ? PT("ask.review.partMissing", ["n": missing]) : nil, doubt > 0 ? PT("ask.review.takeDoubt", ["n": doubt]) : nil]
            .compactMap { $0 }.joined(separator: PT("ask.review.comma"))
        return (PT("ask.review.takeAsk", ["what": what]), PT("ask.review.takeAskBody"))
    }

    /// “Have {name} check it” when it fits half a row, else “Ask them to check” (the phone's `evidenceLabel`).
    static func evidenceLabel(_ name: String) -> String {
        let full = PT("ask.review.evidence", ["name": name])
        let width = full.unicodeScalars.reduce(0) { $0 + ((0x2e80...0xffef).contains($1.value) ? 17 : 9) }
        return width > (full.trimmingCharacters(in: .whitespaces).contains(" ") ? 270 : 140) ? PT("ask.review.evidencePlain") : full
    }

    /// “3 done, 1 not known yet.”; all done “All 4 done.”.
    static func summary(ok: Int, missing: Int, doubt: Int) -> String {
        if missing == 0 && doubt == 0 { return PT("ask.review.allOk", ["n": ok]) }
        let parts = [ok > 0 ? PT("ask.review.partOk", ["n": ok]) : nil, missing > 0 ? PT("ask.review.partMissing", ["n": missing]) : nil,
                     doubt > 0 ? PT("ask.review.partDoubt", ["n": doubt]) : nil].compactMap { $0 }
        return parts.joined(separator: PT("ask.review.comma")) + PT("ask.review.stop")
    }

    /// What a review says of each line (the phone's `acceptOut`, `partialOut`, `evidenceOut`, `rejectOut`).
    static func items(_ m: AskMatter, outcome: String, picked: Set<String> = [], said: String = "") -> [[String: Any]] {
        let c = m.check["items"].array
        func checked(_ id: String) -> [String: Any]? {
            guard let x = c.first(where: { $0["item_id"].string == id }) else { return nil }
            let note = AskText.str(x["say"]) ?? AskText.str(x["note"])
            switch x["verdict"].string {
            case "ok": return ["item_id": id, "verdict": "ok"]
            case "missing": return ["item_id": id, "verdict": "not_done"].merging(note.map { ["note": $0] } ?? [:]) { a, _ in a }
            default: return ["item_id": id, "verdict": "need_proof"].merging(note.map { ["note": $0] } ?? [:]) { a, _ in a }
            }
        }
        let delivered = Set(m.deliver["body"]["items"].array.compactMap { $0["item_id"].string })
        switch outcome {
        case "accept":
            return m.items.map { checked($0.id) ?? ["item_id": $0.id, "verdict": delivered.contains($0.id) ? "ok" : "need_proof"] }
        case "accept_partial":
            return m.items.map { i in ["item_id": i.id, "verdict": (picked.isEmpty ? checked(i.id)?["verdict"] as? String == "ok" : picked.contains(i.id)) ? "ok" : "moved"] }
        case "needs_evidence":
            if !picked.isEmpty { return m.items.filter { picked.contains($0.id) }.map { ["item_id": $0.id, "verdict": "need_proof"] } }
            return m.items.compactMap { checked($0.id) }
        default:
            return m.items.compactMap { i in
                if picked.contains(i.id) { return ["item_id": i.id, "verdict": "not_done", "note": said.trimmingCharacters(in: .whitespacesAndNewlines)] }
                guard var x = checked(i.id) else { return nil }
                if x["verdict"] as? String == "not_done" { x["verdict"] = "need_proof" }
                return x
            }
        }
    }
}

// MARK: - contacts' cards in Home “Waiting on you”

/// One card of a person's on Home and in the menu-bar window, among the tasks' by time.
struct PersonCard: Equatable, Identifiable {
    /// `ask:{kind}:{ask}`, `draft:{draft}`, `req:{request}`.
    var id: String
    /// `accept`, `mismatch`, `answered`, `escalated`, `asked`, `deliver`, `redeliver`, `rework`, `evidence`, `pickProject`,
    /// `declined`, `review`, `questions`, `draft`, `paused`, `askHeld`, `contact`.
    var kind: String
    /// This round: put off (“Later”) until a new one.
    var round: String
    var peer: String
    var askId: String?
    var draftId: String?
    var requestId: String?
    var web = false
    var project: String?
    /// The card's second line (the matter's title; “{name} wants to add you as a contact”).
    var title: String
    /// “Needs input · accept”.
    var need: String
    /// What follows it, grey.
    var gray: String
    /// Opened: a bolder line, one or two grey ones, a numbered list.
    var head: String
    var lines: [String]
    var list: [String] = []
    var go: String
    var since: Double
    /// The person's name for the first line.
    var name: String
}

enum PersonCards {
    /// A matter's card, if it waits for me (and which); the phone's `askCard`.
    static func card(_ m: AskMatter, _ t: AskText, tier: String) -> PersonCard? {
        guard !m.ignored, let st = m.state else { return nil }
        let name = t.nameOf(m.peer), ended = AskText.finals.contains(st)
        let since0 = m.since ?? m.lastAt
        func card(_ kind: String, need: String, gray: String, head: String, lines: [String] = [], list: [String] = [], go: String = PT("home.ask.goSee"),
                  since: Double? = nil, round: String? = nil) -> PersonCard {
            PersonCard(id: "ask:\(kind):\(m.id)", kind: kind, round: round ?? "\(kind):\(m.version)", peer: m.peer, askId: m.id, web: m.web, project: m.project,
                       title: m.title, need: need, gray: gray, head: head, lines: lines, list: list, go: go, since: since ?? since0, name: name)
        }
        let waiting = AskText.waitingMe(m)
        if !waiting.isEmpty, !ended {
            let round = "q:" + waiting.map(\.id).joined(separator: ",")
            let esc = waiting.filter(\.escalated)
            if let e = esc.first {
                return card("escalated", need: PT("home.ask.needReply"), gray: PT("home.ask.cloneAsked", ["name": name, "n": esc.count]), head: PT("home.ask.cloneAsks", ["name": name]),
                            lines: [e.text, PT("home.ask.cloneCant")], go: PT("home.ask.goReply"), since: e.escalatedAt, round: round)
            }
            return card("asked", need: PT("home.ask.needReply"), gray: PT("home.ask.humanAsked", ["name": name, "n": waiting.count]), head: PT("home.ask.humanAsks", ["name": name]),
                        lines: [waiting[0].text], go: PT("home.ask.goReply"), since: waiting[0].at, round: round)
        }
        if m.mine {
            if st == "delivered" {
                if m.deliveredByClone && !m.takerSeenOk { return nil }
                let prev = AskText.again(m)
                let r = ReviewView.of(m)
                let checked = !m.check.isNull
                let s = ReviewView.summary(ok: r.ok, missing: r.missing, doubt: r.doubt)
                let gray = prev == "cleared" ? PT("home.ask.redoProof") : prev == "redone" ? PT("home.ask.redoFixed")
                    : checked ? s.replacingOccurrences(of: #"[。.]$"#, with: "", options: .regularExpression) : PT("home.ask.deliveredWait")
                return card("review", need: PT("home.ask.needReview"), gray: gray,
                            head: checked ? PT("home.ask.deliveredSum", ["name": name, "sum": s]) : PT("home.ask.delivered", ["name": name]),
                            go: PT("home.ask.goReview"), since: m.deliver["at_ms"].double, round: "deliver:" + (m.deliver["event_id"].string ?? ""))
            }
            if (st == "declined" || st == "given_up"), !m.known, m.replacedBy.isNull {
                let why = AskText.str(st == "declined" ? m.decline["reason"] : m.giveup["note"])
                let said = why.map { PT("home.ask.said", ["name": name, "said": $0]) } ?? PT("home.ask.noReason", ["name": name])
                return st == "declined"
                    ? card("declined", need: PT("home.ask.needDecide"), gray: PT("home.ask.declined", ["name": name]), head: PT("home.ask.declinedHead", ["name": name]), lines: [said],
                           round: "decline:" + (m.decline["event_id"].string ?? ""))
                    : card("declined", need: PT("home.ask.needDecide"), gray: PT("ask.stopped", ["name": name]), head: PT("ask.stopped", ["name": name]), lines: [said],
                           round: "giveup:" + (m.giveup["event_id"].string ?? ""))
            }
            if AskText.restateOff(m) {
                return card("mismatch", need: PT("home.ask.needDecide"), gray: PT("home.ask.restateOff", ["name": name]), head: PT("home.ask.restateHead", ["name": name]),
                            lines: [AskText.str(m.told["restate"]["note"])].compactMap { $0 }, since: m.told["restate"]["at"].double,
                            round: "restate:" + (m.told["restate"]["event_id"].string ?? ""))
            }
            return nil
        }
        // Asked of me.
        if ended { return nil }
        let take = m.take, step = take["step"].string
        let sinceTake = take["at"].double ?? since0
        if step == "paused" {
            let note = AskText.str(take["note"])
            return card("paused", need: PT("home.ask.needGoOn"), gray: note ?? PT("home.ask.pausedGray"), head: PT("home.ask.pausedHead"), lines: [note].compactMap { $0 },
                        since: sinceTake, round: "paused:\(m.version):\(note ?? "")")
        }
        if step == "wait_project" {
            return card("pickProject", need: PT("home.ask.needProject"), gray: PT("home.ask.pickGray"), head: PT("home.ask.pickHead"), lines: [PT("home.ask.pickNote")],
                        go: PT("home.ask.goPick"), since: sinceTake, round: "pick:\(m.version)")
        }
        let words = take["words"]
        if words["about"].string == "question" {
            let said = AskText.str(words["text"])
            return card("askHeld", need: PT("home.ask.needNod"), gray: PT("home.ask.askHeldGray", ["name": name]), head: PT("home.ask.askHeldHead", ["name": name]),
                        lines: [said, PT("home.ask.askHeldNote")].compactMap { $0 }, since: sinceTake, round: "held:\(said ?? "")")
        }
        if AskText.before.contains(st) {
            if tier != "me", let s = step, ["reading", "asking", "ask_held"].contains(s) { return nil }
            if step == "discussing" || step == "discussed" || step == "reading" { return nil }
            let ms = take["mismatches"].array
            if step == "discuss", let x = ms.first {
                return card("mismatch", need: PT("home.ask.needDecide"), gray: PT("home.ask.mismatchN", ["n": ms.count]), head: PT("home.ask.mismatchHead", ["n": ms.count]),
                            lines: [PT("home.ask.theyWrote", ["name": name, "what": x["theirs"].string ?? ""])] + (AskText.str(x["mine"]).map { [PT("home.ask.cloneSaw", ["what": $0])] } ?? []),
                            since: sinceTake, round: "discuss:\(m.version):" + ms.compactMap { $0["theirs"].string }.joined(separator: "|"))
            }
            if step == "answered" {
                let said = AskText.str(m.theirLast["body"]["text"]) ?? AskText.str(m.theirLast["body"]["answer"])
                return card("answered", need: PT("home.ask.needAccept"),
                            gray: m.version > 1 ? PT("home.ask.answered", ["name": name, "v": m.version]) : PT("home.ask.workAnswered", ["name": name]),
                            head: PT("home.ask.answeredHead", ["name": name]), lines: [said, m.version > 1 ? PT("home.ask.answeredNote", ["v": m.version]) : nil].compactMap { $0 },
                            since: sinceTake, round: "answered:" + (take["answer_msg_id"].string ?? "\(m.version)"))
            }
            let due = t.dueLabel(m.fields["due_at"])
            let est = AskText.str(m.fields["estimate"])
            return card("accept", need: PT("home.ask.needAccept"),
                        gray: step == "discuss" ? PT("home.ask.allFit") : due.map { PT("home.ask.fromDue", ["name": name, "due": $0]) } ?? PT("home.ask.from", ["name": name]),
                        head: m.fields["one_line"].string ?? m.title,
                        lines: [AskText.dot([est.map { PT("home.ask.est", ["est": $0]) }, due, m.items.isEmpty ? nil : PT("home.ask.items", ["n": m.items.count])])].filter { !$0.isEmpty },
                        round: "accept:\(m.version)")
        }
        if st == "working" {
            let reviewRound = "review:" + (m.review["event_id"].string ?? "")
            if step == "wait_deliver" {
                let checks = take["checks"].array, ok = checks.filter { $0["verdict"].string == "ok" }.count
                if tier != "me", !m.web, ok == checks.count, AskText.str(take["held"]) == nil { return nil }
                let n = m.items.count
                let s = checks.isEmpty ? PT("home.ask.notChecked") : ok == n ? PT("home.ask.allOk", ["n": n]) : PT("home.ask.someOk", ["i": ok, "n": n])
                if let mark = m.mark {
                    let gray = mark == "awaiting_evidence" ? PT("home.ask.proofDone") : PT("home.ask.fixDone")
                    let what = AskText.str(take["delivery"]["summary"])?.replacingOccurrences(of: #"[。.！!\s]+$"#, with: "", options: .regularExpression)
                    return card("redeliver", need: PT("home.ask.needDeliver"), gray: gray,
                                head: what.map { PT(mark == "awaiting_evidence" ? "home.ask.proofWhat" : "ask.in.thisTime", ["what": $0]) } ?? gray,
                                lines: [s + " · " + PT("home.ask.youSend", ["name": name])], since: sinceTake, round: "re:" + reviewRound)
                }
                return card("deliver", need: PT(m.web ? "home.ask.needTell" : "home.ask.needDeliver"),
                            gray: checks.isEmpty ? PT("home.ask.doneNoCheck") : PT("home.ask.doneSum", ["sum": s]),
                            head: checks.isEmpty ? PT("home.ask.doneNoCheck") : PT("home.ask.doneHead", ["sum": s]),
                            lines: [PT(m.web ? "home.ask.webDone" : "home.ask.youSend", ["name": name])], since: sinceTake, round: "deliver:\(m.version)")
            }
            if step == "wait_rework" {
                let items = m.review["body"]["items"].array
                if m.mark == "awaiting_evidence" {
                    let asked = items.filter { $0["verdict"].string == "need_proof" }
                    let what = AskText.str(asked.first?["note"] ?? .null) ?? ""
                    let text = asked.first?["item_id"].string.flatMap { id in m.items.first { $0.id == id }?.text }
                    return card("evidence", need: PT("home.ask.needProof"), gray: PT("home.ask.cantTell", ["name": name, "n": max(1, asked.count)]),
                                head: PT("home.ask.cantTellHead", ["name": name, "what": what]), lines: [text.map { PT("home.ask.thisOne", ["text": $0]) }, PT("home.ask.notBack")].compactMap { $0 },
                                since: m.review["at_ms"].double, round: reviewRound)
                }
                let back = items.filter { $0["verdict"].string == "not_done" }
                let text = back.first?["item_id"].string.flatMap { id in m.items.first { $0.id == id }?.text }
                let said = AskText.str(m.review["body"]["note"])
                return card("rework", need: PT("home.ask.needFix"), gray: PT("home.ask.backN", ["name": name, "n": max(1, back.count)]),
                            head: said.map { PT("home.ask.said", ["name": name, "said": $0]) } ?? PT("home.ask.backN", ["name": name, "n": max(1, back.count)]),
                            lines: [text.map { PT("home.ask.backOne", ["text": $0]) }].compactMap { $0 }, since: m.review["at_ms"].double, round: reviewRound)
            }
        }
        return nil
    }

    /// A draft's card: my clone asks first (“Answer {N} questions”), or wrote it (“Send”).
    static func card(_ d: AskDraft, _ t: AskText) -> PersonCard? {
        guard d.reviseOf == nil else { return nil }
        let name = t.nameOf(d.to)
        switch d.stage {
        case "asking":
            return PersonCard(id: "draft:" + d.id, kind: "questions", round: "q:\(d.turn)", peer: d.to, draftId: d.id, project: d.projectName, title: d.title,
                              need: PT("home.ask.needAnswer", ["n": d.questions.count]), gray: PT("home.ask.askFirst"), head: PT("home.ask.askFirstHead"), lines: [],
                              list: d.questions.map(\.text), go: PT("home.ask.goAnswer"), since: d.updated, name: name)
        case "ready":
            let b = d.brief
            return PersonCard(id: "draft:" + d.id, kind: "draft", round: "ready:\(d.turn)", peer: d.to, draftId: d.id, project: d.projectName, title: d.title,
                              need: PT("home.ask.needSend"), gray: PT(d.changes != nil ? "home.ask.rewritten" : "home.ask.written"), head: b["one_line"].string ?? d.title,
                              lines: [t.headLine(estimate: b["estimate"], due: b["due_at"], name: name, how: "draft") + (d.items.isEmpty ? "" : " · " + PT("home.ask.items", ["n": d.items.count]))],
                              go: PT("home.ask.goSee"), since: d.updated, name: name)
        default: return nil
        }
    }

    /// Someone asking to be a contact: answered on the card.
    static func card(_ r: PeopleRequest) -> PersonCard {
        let web = r.fromLink
        return PersonCard(id: "req:" + r.id, kind: "contact", round: "req", peer: r.account, requestId: r.id, web: web, title: PT("home.ask.wantsAdd", ["name": r.shown]),
                          need: PT("home.ask.needAgree"), gray: (web ? r.note : r.email) ?? r.email ?? "", head: web ? (r.note ?? "") : (r.email ?? ""),
                          lines: web ? [r.email.map { PT("home.ask.fromLink", ["email": $0]) }].compactMap { $0 } : [], go: PT("home.ask.agree"), since: r.at ?? 0, name: r.shown)
    }

    /// Every card of the people part, the latest first; those put off (“Later”, this round) apart.
    static func all(_ s: PeopleState, _ book: AskBook, now: Double, later: Set<String> = []) -> (cards: [PersonCard], later: [PersonCard]) {
        guard s.ready else { return ([], []) }
        let t = AskText(now: now, nameOf: { id in s.person(id)?.shown ?? People.displayName(remark: nil, name: nil, email: nil) })
        let tier = { (id: String) in s.person(id)?.tier ?? "me" }
        let cards = book.asks.compactMap { card($0, t, tier: tier($0.peer)) } + book.drafts.compactMap { card($0, t) } + s.requests.map(card)
        let sorted = cards.sorted { ($0.since, $0.id) > ($1.since, $1.id) }
        return (sorted.filter { !later.contains($0.id + "|" + $0.round) }, sorted.filter { later.contains($0.id + "|" + $0.round) })
    }
}

/// “Later” on a person's card: kept here by card and round; a new round (a new question, delivered again) brings it back
/// (see the Home rows).
enum PersonLater {
    static let key = "people.later"
    /// Read by the pages that list them, so that they redraw when one is put off or back.
    static let tick = PersonLaterTick()
    static var set: Set<String> {
        _ = tick.n
        return Set(UserDefaults.standard.stringArray(forKey: key) ?? [])
    }
    static func put(_ c: PersonCard, _ later: Bool) {
        var s = set
        if later { s.insert(c.id + "|" + c.round) } else { s.remove(c.id + "|" + c.round) }
        // Only the last 200: old rounds go.
        UserDefaults.standard.set(Array(Array(s).suffix(200)), forKey: key)
        tick.n += 1
    }
}

@Observable
final class PersonLaterTick: @unchecked Sendable {
    var n = 0
}

extension UIState {
    /// The people part's cards on Home and in the menu-bar window (not those put off).
    func personCards(now: Date = Date()) -> (cards: [PersonCard], later: [PersonCard]) {
        PersonCards.all(PeopleState(people), AskBook(people), now: now.timeIntervalSince1970 * 1000, later: PersonLater.set)
    }
}

/// Which version of a matter I last looked at on this computer (the phone keeps `seen_version` on itself).
enum AskSeen {
    private static let key = "people.askSeen"
    static func version(_ id: String) -> Int { (UserDefaults.standard.dictionary(forKey: key)?[id] as? Int) ?? 1 }
    static func mark(_ id: String, _ n: Int) {
        var d = UserDefaults.standard.dictionary(forKey: key) ?? [:]
        guard (d[id] as? Int ?? 1) < n else { return }
        d[id] = n
        UserDefaults.standard.set(d, forKey: key)
    }
}
