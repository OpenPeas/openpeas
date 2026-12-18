import Foundation

// People in a task: the data-only parts.
// Who a leading @ addresses and where this sentence goes on send are ported from the phone's apps/mobile/src/screens/task/peopleAt.ts and the `atLine` in people/window.ts,
// and tested with the same examples (TaskPeopleTests.swift); how people's words and matter cards are woven into the conversation follows `weave` in peopleCards.ts.
// A sentence has exactly one destination: what goes to the person never also goes to Claude; one that looks meant for a person but cannot be matched to one goes nowhere.

/// One person in a task's "People", as the state has it (`mini.tasks[].people`).
struct TaskPerson: Decodable, Equatable, Sendable, Hashable {
    var peer: String
    /// `window`: only this window; `project`: the whole project.
    var scope: String
}

enum PeopleAt {
    struct Name: Equatable, Sendable { var peer: String; var name: String }

    enum At: Equatable {
        /// Not for a person: said to Claude as usual.
        case none
        /// The list pops up: just typed @, half a name, two people with the same name.
        case pick([Name])
        /// To this person; `list`: longer names still listed.
        case to(peer: String, name: String, text: String, list: [Name])
    }

    /// Kept beside the words: whom the screen said it goes to, whom I picked, what was held.
    struct Mark: Equatable, Sendable {
        var aim: Name?
        var picked: String?
        var held: String?
        var isEmpty: Bool { aim == nil && picked == nil && held == nil }
    }

    enum Why: String, Equatable { case gone, absent, unclear, other, unread }
    enum Stop: String, Equatable { case empty, pick, wait, opening }
    enum Route: Equatable {
        case claude
        case person(peer: String, name: String, text: String)
        /// Not sent; said why (empty: only a name; pick: nobody picked; wait: the window's people not read yet).
        case stop(Stop)
        /// Not sent anywhere while the words stay the same; "Give to Claude" beside it.
        case held(Why, name: String)
    }

    /// `wait`: still reading; `ready`; `broken`: could not be read, not waited for.
    enum Roster { case wait, ready, broken }

    // ------------------------------------------------------------ the rule the plugin and the core share (window/at-lines.json)

    /// What may follow a name besides a blank; ".""/""-" do not (a file's name).
    static let afterName: Set<Character> = Set("，。：；！？、,:;!?")

    /// Whose name a line starts with: @ or ＠ (after blanks), a name of `names`, then a blank, a mark or the end;
    /// the longest name first. `who`: which of `names` (two: the same name twice); `text`: what is said.
    static func atLine(_ line: String, _ names: [String]) -> (who: [Int], name: String, text: String)? {
        let head = line.drop { $0.isWhitespace }
        guard let f = head.first, f == "@" || f == "＠" else { return nil }
        let rest = head.dropFirst()
        var seen = Set<String>()
        let uniq = names.filter { !$0.isEmpty && seen.insert($0).inserted }
        for name in uniq.sorted(by: { $0.unicodeScalars.count > $1.unicodeScalars.count }) {
            guard rest.hasPrefix(name) else { continue }
            var after = rest.dropFirst(name.count)
            if let c = after.first, afterName.contains(c) {
                while let c = after.first, afterName.contains(c) || c.isWhitespace { after = after.dropFirst() }
            } else if let c = after.first, !c.isWhitespace {
                continue
            }
            let who = names.indices.filter { names[$0] == name }
            return (who, name, after.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return nil
    }

    // ------------------------------------------------------------ the phone's peopleAt.ts

    private static func started(_ draft: String) -> Substring? {
        let head = draft.drop { $0.isWhitespace }
        guard let f = head.first, f == "@" || f == "＠" else { return nil }
        return head.dropFirst()
    }
    /// The sentence starts with @.
    static func hasAt(_ draft: String) -> Bool { started(draft) != nil }
    /// After the @, up to a blank or a mark.
    private static func word(_ draft: String) -> Substring {
        let r = started(draft) ?? ""
        return r.prefix { !$0.isWhitespace && !afterName.contains($0) }
    }
    /// A file: plain words.
    static func isFile(_ draft: String) -> Bool {
        let w = word(draft)
        if w.contains("/") || w.contains("\\") { return true }
        guard let dot = w.lastIndex(of: ".") else { return false }
        let ext = w[w.index(after: dot)...]
        return (1...8).contains(ext.count) && ext.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    /// A name written in the wrong case ("@zhe li") as the list writes it: only at the start, the rest untouched.
    private static func fixCase(_ draft: String, _ names: [Name]) -> String {
        guard let rest = started(draft) else { return draft }
        let restS = String(rest)
        let hit = names.sorted { $0.name.count > $1.name.count }.first { n in
            !n.name.isEmpty && restS.count >= n.name.count && String(restS.prefix(n.name.count)).lowercased() == n.name.lowercased()
        }
        guard let hit else { return draft }
        return String(draft.dropLast(restS.count)) + hit.name + String(restS.dropFirst(hit.name.count))
    }

    /// `names`: who is in this window now; `picked`: the one picked from the list (two with the same name).
    static func readAt(_ said: String, _ names: [Name], picked: String? = nil) -> At {
        let draft = fixCase(said, names)
        guard let rest = started(draft), !names.isEmpty else { return .none }
        let low = rest.lowercased()
        let longer = names.filter { $0.name.lowercased().hasPrefix(low) && $0.name != String(rest) }
        if let hit = atLine(draft, names.map(\.name)) {
            let who = hit.who.map { names[$0] }
            let one = who.count == 1 ? who[0] : who.first { $0.peer == picked }
            if let one { return .to(peer: one.peer, name: one.name, text: hit.text, list: longer) }
            return .pick(who)
        }
        return longer.isEmpty ? .none : .pick(longer)
    }

    /// Picked in the list: a name half written is filled in; the same name twice keeps what follows.
    static func fillAt(_ draft: String, _ name: String) -> String {
        let fixed = fixCase(draft, [Name(peer: "", name: name)])
        return atLine(fixed, [name]) != nil ? fixed : "@\(name) "
    }

    private static func flat(_ s: some StringProtocol) -> String { s.lowercased().filter { !$0.isWhitespace } }
    private static func latin(_ c: Character?) -> Bool {
        guard let c else { return false }
        return c.isASCII && (c.isLetter || c.isNumber)
    }
    /// Looks meant for one of my contacts: the name right (`sure`); half written, no blank after, a letter too many.
    static func contactLike(_ said: String, _ known: [Name]) -> (who: Name, sure: Bool)? {
        let draft = fixCase(said, known)
        if let hit = atLine(draft, known.map(\.name)) { return (known[hit.who[0]], true) }
        let w = flat(word(draft))
        if w.isEmpty { return nil }
        let who = known.first { n in
            let x = flat(n.name)
            if x.isEmpty { return false }
            // An English name ends on a word: someone called Sam is not "@sample".
            let next: Character? = w.count > x.count ? w[w.index(w.startIndex, offsetBy: x.count)] : nil
            return x.hasPrefix(w) || (w.hasPrefix(x) && !(latin(x.last) && latin(next)))
        }
        return who.map { ($0, false) }
    }

    /// Whether to wait for the window's people: none read yet; nobody to wait for; read badly or too long.
    static func roster(loaded: Bool, contacts: Int, ready: Bool, failed: Bool, late: Bool) -> Roster {
        if loaded && (contacts == 0 || ready) { return .ready }
        return late || (loaded && failed) ? .broken : .wait
    }

    /// Where the sentence goes when sent. `known`: all my contacts (nil: not read yet). The same words and lists,
    /// pressed as often as you like, give the same answer.
    static func route(_ draft: String, names: [Name], roster: Roster, known: [Name]?, mark: Mark = Mark(), opening: Bool = false, files: Bool = false) -> Route {
        if !hasAt(draft) || isFile(draft) { return .claude }
        let aim = mark.aim
        if roster == .wait {
            return aim != nil || known == nil || contactLike(draft, known ?? []) != nil ? .stop(.wait) : .claude
        }
        switch readAt(draft, names, picked: mark.picked) {
        case .pick: return .stop(.pick)
        case let .to(peer, name, text, _):
            // The screen named another with the same name: click who it is first.
            if let aim, aim.name == name, aim.peer != peer, mark.picked != peer { return .held(.other, name: name) }
            if opening { return .stop(.opening) }
            if text.isEmpty && !files { return .stop(.empty) }
            return .person(peer: peer, name: name, text: text)
        case .none:
            break
        }
        let like = contactLike(draft, known ?? [])
        if roster == .broken, let n = aim ?? like?.who { return .held(.unread, name: n.name) }
        if let aim { return .held(names.contains { $0.peer == aim.peer } ? .unclear : .gone, name: aim.name) }
        if let like { return .held(like.sure ? .absent : .unclear, name: like.who.name) }
        return .claude
    }

    /// What is kept follows the words and the list: whom the screen names is kept; @ deleted, picking again or a
    /// file, forgotten.
    static func nextMark(_ mark: Mark, _ draft: String, _ at: At) -> Mark {
        if !hasAt(draft) { return mark.isEmpty ? mark : Mark() }
        if case let .to(peer, name, _, _) = at {
            // The same name, someone else now: not quietly sent to the new one.
            if mark.aim?.peer == peer || (mark.aim?.name == name && mark.picked != peer) { return mark }
            var m = mark
            m.aim = Name(peer: peer, name: name)
            return m
        }
        var pick = false
        if case .pick = at { pick = true }
        if (pick || isFile(draft)) && mark.aim != nil {
            var m = mark
            m.aim = nil
            return m
        }
        return mark
    }

    /// The words over the box while the sentence is held or stopped.
    static func heldWords(_ r: Route) -> String? {
        switch r {
        case .held(let why, let name):
            switch why {
            case .gone: L("p.task.people.heldGone %@", name)
            case .absent: L("p.task.people.heldAbsent %@", name)
            case .unclear: L("p.task.people.heldUnclear %@", name)
            case .other: L("p.task.people.heldOther %@", name)
            case .unread: L("p.task.people.stopUnknown")
            }
        case .stop(let s):
            switch s {
            case .empty: L("p.task.people.stopEmpty")
            case .pick: L("p.task.people.stopPick")
            case .wait, .opening: L("p.task.people.stopUnknown")
            }
        default: nil
        }
    }
}

// ================================================================ what a task's page shows of the people

/// `people.task.view`'s answer.
struct TaskPeopleView: Equatable, Sendable {
    var here: [TaskPerson] = []
    /// Who was taken out, and when.
    var out: [String: Double] = [:]
    /// The sentences said in this window (with `peer`).
    var talk: [(peer: String, line: ChatLine)] = []
    var asks: [TaskAsk] = []
    var drafts: [TaskDraft] = []

    init() {}
    init(_ j: JSON) {
        here = j["here"].array.compactMap { x in x["peer"].string.map { TaskPerson(peer: $0, scope: x["scope"].string ?? "window") } }
        if case .obj(let o) = j["out"] { out = o.compactMapValues(\.double) }
        talk = j["talk"].array.map { (peer: $0["peer"].string ?? "", line: ChatLine($0)) }
        asks = j["asks"].array.map(TaskAsk.init)
        drafts = j["drafts"].array.map(TaskDraft.init).filter { $0.ready || $0.asking }
    }

    static func == (a: TaskPeopleView, b: TaskPeopleView) -> Bool {
        a.here == b.here && a.out == b.out && a.asks == b.asks && a.drafts == b.drafts
            && a.talk.map(\.peer) == b.talk.map(\.peer) && a.talk.map(\.line) == b.talk.map(\.line)
    }
}

/// A matter of this window.
struct TaskAsk: Equatable, Sendable {
    var askId: String
    var peer: String
    /// `sender` (I entrusted it from here) or `taker`.
    var role: String
    var state: String
    var title: String
    var items: Int
    var done: Int
    var at: Double
    var sentAt: Double?
    init(_ j: JSON) {
        askId = j["ask_id"].string ?? ""
        peer = j["peer"].string ?? ""
        role = j["role"].string ?? "sender"
        state = j["state"].string ?? "sent"
        title = j["title"].string ?? ""
        items = j["items"].int ?? 0
        done = j["done"].int ?? 0
        at = j["at"].double ?? 0
        sentAt = j["sent_at"].double
    }
    var mine: Bool { role == "sender" }
    var over: Bool { ["accepted", "accepted_partial", "declined", "cancelled", "given_up"].contains(state) }
}

/// What a window's Claude wrote here for someone, waiting for my click (`self.ask.draft`).
struct TaskDraft: Equatable, Sendable {
    var draftId: String
    var to: String
    var stage: String
    var title: String
    var oneLine: String?
    var items: Int
    var estimate: String?
    var due: String?
    var answered: Int
    var changed: Bool
    var revises: Bool
    var addsHere: Bool
    var at: Double
    init(_ j: JSON) {
        draftId = j["draft_id"].string ?? ""
        to = j["to"].string ?? ""
        stage = j["stage"].string ?? ""
        let b = j["brief"]
        title = b["title"].string ?? ""
        oneLine = b["one_line"].string
        items = b["items"].array.count
        estimate = b["estimate"].string
        due = b["due_at"].string
        answered = b["your_choices"].array.count
        changed = !j["changes"].array.isEmpty
        revises = j["revise_of"].string != nil
        addsHere = j["adds_to_window"].bool ?? false
        at = j["updated_ms"].double ?? j["at"].double ?? 0
    }
    var ready: Bool { stage == "ready" }
    var asking: Bool { stage == "asking" }
}

/// One matter's card in the task's conversation: one per matter, moved to the end when it
/// moves; folded to a line while nothing waits on me, open and orange when it does.
struct MatterCard: Equatable, Identifiable {
    enum Act: String, Equatable { case send, edit, review, see, known, swap, goOn, answer }
    struct Button: Equatable { var act: Act; var label: String; var main = false }
    var id: String
    var at: Double
    var peer: String
    var askId: String?
    var draftId: String?
    var warm: Bool
    var open: Bool
    var head: String?
    var sub: String
    var title: String
    var body: String?
    var items: Int?
    var small: [String] = []
    var acts: [Button] = []
    var progress: (done: Int, total: Int)?
    /// Taken out of this window since: "See the rest in Contacts ›".
    var elsewhere = false

    static func == (a: MatterCard, b: MatterCard) -> Bool {
        a.id == b.id && a.at == b.at && a.warm == b.warm && a.open == b.open && a.head == b.head && a.sub == b.sub
            && a.title == b.title && a.body == b.body && a.small == b.small && a.acts == b.acts && a.elsewhere == b.elsewhere
            && a.progress?.done == b.progress?.done && a.progress?.total == b.progress?.total
    }
}

enum TaskCards {
    private static func dot(_ xs: [String?]) -> String { xs.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }

    /// The cards of this window, oldest first. `name`: what I call someone. `went`: matters handed to Claude here
    /// ("Let Claude continue"): `going`, `done`, `failed`.
    static func cards(_ v: TaskPeopleView, name: (String) -> String, went: [String: String] = [:]) -> [MatterCard] {
        var out: [MatterCard] = []
        let here = Set(v.here.map(\.peer))
        for d in v.drafts {
            let n = name(d.to)
            if d.asking {
                out.append(MatterCard(id: "dr:" + d.draftId, at: d.at, peer: d.to, draftId: d.draftId, warm: true, open: true,
                                    head: L("p.tp.ask.goAnswer"), sub: L("p.tp.ask.to %@", n), title: d.title,
                                    acts: [.init(act: .answer, label: L("p.tp.ask.goAnswer"), main: true)]))
                continue
            }
            var small: [String] = []
            if !d.changed { small.append(d.answered > 0 ? L("p.tp.ask.writtenFrom %@", "\(d.answered)") : L("p.tp.ask.writtenFromSaid")) }
            if !here.contains(d.to) || d.addsHere { small.append(L("p.task.people.addsHere %@", n)) }
            let head = L(d.changed ? "p.tp.ask.changedWait" : "p.tp.ask.writtenWait")
            out.append(MatterCard(id: "dr:" + d.draftId, at: d.at, peer: d.to, draftId: d.draftId, warm: true, open: true, head: head,
                                sub: dot([L("p.tp.ask.to %@", n), d.estimate.map { L("p.tp.ask.est %@", $0) }, d.due.map(dueWords)]),
                                title: d.title, body: d.oneLine, items: d.items, small: small,
                                acts: [.init(act: .edit, label: L("p.tp.ask.edit")), .init(act: .send, label: L("p.tp.ask.sendTo %@", n), main: true)]))
        }
        for a in v.asks {
            var c = card(a, name: name(a.peer), went: went[a.askId])
            if let outAt = v.out[a.peer] {
                // Taken out since: the card stays where it was, folded; what is new is in "Contacts".
                c.elsewhere = true
                c.at = min(c.at, outAt)
                if a.at > outAt { c.warm = false; c.open = false; c.acts = []; c.body = nil; c.small = []; c.head = nil }
            }
            out.append(c)
        }
        return out.sorted { $0.at < $1.at }
    }

    static func card(_ a: TaskAsk, name n: String, went: String? = nil) -> MatterCard {
        let to = a.mine ? L("p.tp.ask.to %@", n) : L("p.tp.ask.toYou %@", n)
        var c = MatterCard(id: a.askId, at: a.at, peer: a.peer, askId: a.askId, warm: false, open: false, sub: to, title: a.title)
        let quiet = { (line: String?) in c.sub = dot([to, line]) }
        guard a.mine else {
            // Entrusted to me and opened in this window: who sent it; clicked, the matter.
            quiet(nil)
            return c
        }
        switch a.state {
        case "sent", "awaiting_accept":
            quiet(L("p.tp.ask.sentWait %@", n))
        case "working", "done", "stopped":
            quiet(L("p.tp.ask.doing %@", n))
            if a.items > 0 { c.progress = (a.done, a.items) }
        case "clarifying":
            c.warm = true; c.open = true
            c.head = L("p.tp.ask.goReply")
            c.acts = [.init(act: .see, label: L("p.tp.ask.goReply"), main: true)]
        case "delivered":
            c.warm = true; c.open = true
            c.head = L("p.tp.ask.deliveredWait %@", n)
            c.acts = [.init(act: .review, label: L("p.tp.ask.goCheck"), main: true)]
        case "accepted", "accepted_partial":
            c.open = true
            quiet(L(a.state == "accepted" ? "p.tp.ask.youTook" : "p.tp.ask.youTookPart"))
            switch went {
            case "going": c.small = [L("p.task.people.going")]
            case "done": c.small = [L("p.task.people.handed")]
            case "later": c.small = [L("p.task.people.goLater")]
            default:
                c.body = L("p.task.people.notSeen %@", n)
                if went == "failed" { c.small = [L("p.task.people.goFailed")] }
                c.acts = [.init(act: .goOn, label: L("p.task.people.goOn"))]
            }
        case "declined", "given_up":
            c.warm = true; c.open = true
            c.head = L(a.state == "declined" ? "p.tp.ask.notTaken %@" : "p.tp.ask.stopped %@", n)
            c.body = L("p.tp.ask.noReason %@", n)
            c.acts = [.init(act: .known, label: L("p.tp.ask.gotIt")), .init(act: .swap, label: L("p.tp.ask.swap"), main: true)]
        case "cancelled":
            quiet(L("p.tp.ask.youCancelled"))
        default:
            quiet(nil)
        }
        return c
    }

    /// "Due Friday"-style words of a due date (the phone's `dueLabel` short form): the day, as the rest of the Mac writes it.
    static func dueWords(_ iso: String) -> String {
        guard let d = ISO.date(iso) else { return iso }
        return Fmt.day(d)
    }

    /// The matters with someone, not over yet, sent last first: what a sentence to them hangs on.
    static func matters(_ v: TaskPeopleView, peer: String) -> [TaskAsk] {
        v.asks.filter { $0.peer == peer && !$0.over }.sorted { ($0.sentAt ?? 0) > ($1.sentAt ?? 0) }
    }

    /// The grey words over a person's sentence: "To Alex · Title", "Alex · Title".
    static func sayLabel(_ l: ChatLine, name: String, title: String?) -> String {
        let who: String
        switch l.who {
        case "my_clone": who = L("p.contactChat.yourClone")
        case "their_clone": who = L("p.contactChat.theirClone %@", name)
        case "me": who = L("p.task.people.saidTo %@", name)
        default: who = name
        }
        return dot([who, title])
    }

    // ------------------------------------------------------------ woven into the conversation (peopleCards.ts weave)

    /// People's sentences go in by time; a card that moved goes to the end and stays under Claude's work until I
    /// next speak. `times`, `you`: each row of the conversation, when and whether I said it. `before`: before which
    /// row; `tail`: at the end.
    static func weave<T>(_ list: [T], at: (T) -> Double, card: (T) -> Bool, times: [Double], you: [Bool]) -> (before: [Int: [T]], tail: [T]) {
        let end = times.count
        let sorted = list.enumerated().sorted { at($0.element) < at($1.element) || (at($0.element) == at($1.element) && $0.offset < $1.offset) }.map(\.element)
        var where_ = Array(repeating: end, count: sorted.count)
        var cap = end
        for k in stride(from: sorted.count - 1, through: 0, by: -1) {
            let x = sorted[k]
            var i = times.indices.first { j in times[j].isFinite && times[j] > at(x) && (!card(x) || you[j]) } ?? end
            i = min(i, cap)
            cap = i
            where_[k] = i
        }
        var before: [Int: [T]] = [:]
        var tail: [T] = []
        for (k, x) in sorted.enumerated() {
            if where_[k] >= end { tail.append(x) } else { before[where_[k], default: []].append(x) }
        }
        return (before, tail)
    }
}
