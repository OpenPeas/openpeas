import Foundation

// Contacts on the computer: the `people` block of the state read into the shape used here, plus the small
// data-only rules (ordering, latest line, search, what can be blocked before adding someone, names and initials). Ported from the phone's apps/mobile/src/people/model.ts and format.ts,
// and tested with the same examples (PeopleTests.swift). The UI only draws what is given here.

/// One contact as the core gives it.
struct Person: Equatable, Identifiable, Sendable {
    var id: String
    var name: String?
    var remark: String?
    var email: String?
    /// The picture's file on this computer.
    var face: String?
    /// `me`, `receive`, `receive_work`.
    var tier: String
    /// `all`, `decisions`.
    var notify: String
    /// `ok`, `unreachable`, `needs_update`.
    var reach: String
    var since: Double?
    var unread: Int
    var rev: Int
    var gone = false
    /// `device`, `account`.
    var keyWarning: String?
    /// Not said hello yet: no name, no picture.
    var noHello = false
    var canAsk: Bool?
    var last: LastLine?
    var draft = false
    /// When I moved between the tiers (the core's `tier_log`): grey lines only I see.
    var tierLog: [TierMove] = []
    /// How what they entrust runs here: `auto`, `edits`, `ask`; none: never picked, the accept asks once.
    var takeMode: String?

    init(_ j: JSON) {
        id = j["id"].string ?? ""
        name = j["name"].string
        remark = j["remark"].string
        email = j["email"].string
        face = j["face"].string
        tier = j["tier"].string ?? "receive"
        notify = j["notify"].string ?? "all"
        reach = j["reach"].string ?? "ok"
        since = j["since"].double
        unread = j["unread"].int ?? 0
        rev = j["rev"].int ?? 0
        gone = j["gone"].bool ?? false
        keyWarning = j["key_warning"].string
        noHello = j["no_hello"].bool ?? false
        canAsk = j["can_ask"].bool
        last = j["last"].isNull ? nil : LastLine(j["last"])
        draft = j["draft"].bool ?? false
        takeMode = j["take_mode"].string
        tierLog = j["tier_log"].array.compactMap { m in
            guard let at = m["at"].double, let from = m["from"].string, let to = m["to"].string else { return nil }
            return TierMove(at: at, from: from, to: to)
        }
    }

    var shown: String { People.displayName(remark: remark, name: name, email: email) }
    var muted: Bool { notify != "all" }
    /// When it last moved: its last line, else when it became a contact.
    var movedAt: Double { last?.at ?? since ?? 0 }
}

/// The last line of a conversation, as facts (the Mac says them).
struct LastLine: Equatable, Sendable {
    /// `me`, `my_clone`, `them`, `their_clone`.
    var who: String
    /// `text`, `image`, `file`, `card`, `retracted`, `unreadable`, `other`.
    var kind: String
    var text: String?
    var file: String?
    var at: Double?
    /// Mine only: `sending`, `uploading`, `sent`, `failed`, `unreachable`, `update`, `terms`.
    var state: String?

    init(_ j: JSON) {
        who = j["who"].string ?? "them"
        kind = j["kind"].string ?? "other"
        text = j["text"].string
        file = j["file"].string
        at = j["at"].double
        state = j["state"].string
    }

    init(who: String, kind: String, text: String? = nil, file: String? = nil, at: Double? = nil, state: String? = nil) {
        self.who = who
        self.kind = kind
        self.text = text
        self.file = file
        self.at = at
        self.state = state
    }

    var byClone: Bool { who == "my_clone" || who == "their_clone" }
    var mine: Bool { who == "me" || who == "my_clone" }
}

/// Someone asking to be a contact.
struct PeopleRequest: Equatable, Identifiable, Sendable {
    var id: String
    var account: String
    var email: String?
    var name: String?
    var face: String?
    var note: String?
    var via: String?
    var at: Double?
    var publicName: String?

    init(_ j: JSON) {
        id = j["id"].string ?? ""
        account = j["account"].string ?? ""
        email = j["email"].string
        name = j["name"].string
        face = j["face"].string
        note = j["note"].string
        via = j["via"].string
        at = j["at"].double
        publicName = j["public_name"].string
    }

    /// Who it is: the name they sent → their public name → before the @ (the phone's `requestName`).
    var shown: String {
        let n = People.clean(name ?? "")
        return People.displayName(remark: nil, name: n.isEmpty ? nil : String(n.prefix(20)), email: email, publicName: publicName)
    }
    var fromLink: Bool { via == "public_link" || via == "public_name" }
}

/// A new device of mine wanting my contacts.
struct PeopleJoin: Equatable, Identifiable, Sendable {
    var id: String
    var device: String
    var code: String?
    init(_ j: JSON) {
        id = j["id"].string ?? ""
        device = j["device"].string ?? ""
        code = j["code"].string
    }
}

/// Something to ring for.
struct PeopleRing: Equatable, Identifiable, Sendable {
    var id: String
    /// `msg`, `request`.
    var kind: String
    var peer: String?
    var text: String?
    var file: String?
    var image = false
    var by: String?
    var request: String?
    var name: String?
    var email: String?
    init(_ j: JSON) {
        id = j["id"].string ?? ""
        kind = j["kind"].string ?? "msg"
        peer = j["peer"].string
        text = j["text"].string
        file = j["file"].string
        image = j["image"].bool ?? false
        by = j["by"].string
        request = j["request"].string
        name = j["name"].string
        email = j["email"].string
    }
}

/// The whole `people` part.
struct PeopleState: Equatable, Sendable {
    /// `no_phone`, `starting`, `signed_out`, `old_server`, `key_clash`, `need_keys`, `joining`, `ready`.
    var status: String
    var termsNeeded: Bool
    var online: Bool
    var me: JSON
    var unread: Int
    var contacts: [Person]
    var requests: [PeopleRequest]
    var joins: [PeopleJoin]
    var ring: [PeopleRing]
    var blocked: Int
    var joinCode: String?

    init(_ j: JSON) {
        status = j["status"].string ?? "no_phone"
        termsNeeded = j["terms_needed"].bool ?? false
        online = j["online"].bool ?? true
        me = j["me"]
        unread = j["unread"].int ?? 0
        contacts = j["contacts"].array.map(Person.init).filter { !$0.id.isEmpty }
        requests = j["requests"].array.map(PeopleRequest.init).filter { !$0.id.isEmpty }
        joins = j["joins"].array.map(PeopleJoin.init)
        ring = j["ring"].array.map(PeopleRing.init)
        blocked = j["blocked"].int ?? 0
        joinCode = j["join_code"].string
    }

    var ready: Bool { status == "ready" }
    /// What the page shows instead of the list: `no_phone`, `fetching`, `joining`, `old`, or nil.
    var cover: String? {
        switch status {
        case "no_phone", "signed_out": "no_phone"
        case "starting", "need_keys", "key_clash": "fetching"
        case "joining": "joining"
        case "old_server": "old"
        default: nil
        }
    }
    func person(_ id: String) -> Person? { contacts.first { $0.id == id } }
    var myEmail: String? { me["email"].string }
    var codeURL: String? { me["code_url"].string }
    var codeNeedsApp: Bool { me["code_needs_app"].bool ?? true }
    var named: Bool { me["named"].bool ?? false }
}

enum People {
    /// The rail's number: their sentences not looked at, everyone counted (muted too); 99+ past 99.
    static func badge(_ s: PeopleState) -> Int { s.contacts.reduce(0) { $0 + max(0, $1.unread) } }

    /// Newest first; the same time by id (contacts.md 3.4).
    /// Latest move on top; pinned ones (this computer's, PeopleMarks) above all others, among themselves also by latest move.
    static func sorted(_ list: [Person], pinned: [String: Double] = [:]) -> [Person] {
        list.sorted { a, b in
            let pa = pinned[a.id] != nil, pb = pinned[b.id] != nil
            if pa != pb { return pa }
            return a.movedAt != b.movedAt ? a.movedAt > b.movedAt : a.id < b.id
        }
    }

    static func sortedRequests(_ list: [PeopleRequest]) -> [PeopleRequest] {
        list.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
    }

    /// Search: the shown name, the note, the name they gave, the email.
    static func matches(_ p: Person, _ q: String) -> Bool {
        let s = q.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.isEmpty { return true }
        return [p.shown, p.remark ?? "", p.name ?? "", p.email ?? ""].contains { $0.lowercased().contains(s) }
    }

    /// No control characters, one space between words, none at either end.
    static func clean(_ s: String) -> String {
        let noCtl = String(s.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7f ? " " : Character($0) })
        return noCtl.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func emailPrefix(_ e: String?) -> String {
        guard let e else { return "" }
        let before = e.split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? e
        return before.trimmingCharacters(in: .whitespaces)
    }

    /// My note → the name they gave → their public name → before the @ → "·".
    static func displayName(remark: String?, name: String?, email: String?, publicName: String? = nil) -> String {
        for x in [remark, name, publicName] {
            let c = clean(x ?? "")
            if !c.isEmpty { return c }
        }
        let p = emailPrefix(email)
        return p.isEmpty ? "·" : p
    }

    /// The letter in the round picture: the name's first, capital; else the email's; else "·".
    static func initial(_ name: String?, email: String? = nil) -> String {
        let src = clean(name ?? "").isEmpty ? emailPrefix(email) : clean(name ?? "")
        return src.first.map { String($0).uppercased() } ?? "·"
    }

    /// The second line of a row and whether it is the quiet grey of someone gone.
    static func lastText(_ p: Person) -> (text: String, gone: Bool) {
        if p.reach == "unreachable" { return (L("p.contacts.cantReach"), true) }
        guard let l = p.last else { return ("", false) }
        let byClone = { (x: String) in l.who == "my_clone" ? L("p.contacts.byClone") + x : x }
        switch l.kind {
        case "text": return (byClone(clean(l.text ?? "")), false)
        case "image": return (byClone(L("p.contacts.lastImage")), false)
        case "file": return (byClone(L("p.contacts.lastFile %@", l.file ?? "")), false)
        case "retracted":
            return (l.mine ? L("p.contactChat.youRetracted") : L("p.contactChat.theyRetracted %@", p.shown), false)
        case "unreadable": return (L("p.contacts.lastLost"), false)
        case "other", "card": return (L("p.contacts.lastUnknown"), false)
        default: return ("", false)
        }
    }

    /// The row's time at the top right: as on the task cards (today the time, "Yesterday", then the date).
    static func rowTime(_ ms: Double?, now: Date = Date()) -> String {
        guard let ms, ms > 0 else { return "" }
        return Fmt.corner(Date(timeIntervalSince1970: ms / 1000), now: now) ?? ""
    }

    /// Like an email: one @, words on both sides, a dot and two letters after it (the phone's `isEmail`).
    static func isEmail(_ raw: String) -> Bool {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return s.count <= 254 && s.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$"#, options: .regularExpression) != nil
    }

    enum AddCheck: Equatable {
        case ok(String)
        /// `bad`, `self`, `already`, `blocked`.
        case no(String, Person?)
    }

    /// What this computer can say before a request goes; whether they have an
    /// account is never said here.
    static func checkAdd(_ raw: String, me: String?, contacts: [Person], blockedEmails: [String]) -> AddCheck {
        guard isEmail(raw) else { return .no("bad", nil) }
        let e = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let me, me.lowercased() == e { return .no("self", nil) }
        if let hit = contacts.first(where: { $0.email?.lowercased() == e }) { return .no("already", hit) }
        if blockedEmails.contains(where: { $0.lowercased() == e }) { return .no("blocked", nil) }
        return .ok(e)
    }

    /// The words of an add check that failed.
    static func addProblem(_ why: String, _ who: Person?) -> String {
        switch why {
        case "self": L("p.contactAdd.selfEmail")
        case "already": L("p.contactAdd.already %@", who?.shown ?? "")
        case "blocked": L("p.contactAdd.blocked")
        case "tooMany": L("p.contactAdd.tooMany")
        default: L("p.contactAdd.badEmail")
        }
    }

    /// The permission words: Automatic / Edit files without asking / Ask every step; `pick`: Automatic as offered, "Automatic (recommended)".
    static func takeModeWord(_ x: String, pick: Bool = false) -> String {
        switch x {
        case "edits": L("p.ask.in.takeMode.edits")
        case "ask": L("p.ask.in.takeMode.ask")
        default: pick ? L("p.ask.in.takeMode.autoPick") : L("p.ask.in.takeMode.auto")
        }
    }

    /// The small line under each in its menu.
    static func takeModeNote(_ x: String) -> String {
        switch x {
        case "edits": L("p.ask.in.takeMode.editsSub")
        case "ask": L("p.ask.in.takeMode.askSub")
        default: L("p.ask.in.takeMode.autoSub")
        }
    }

    /// The three tiers' words.
    static func tierWord(_ t: String) -> String {
        switch t {
        case "me": L("p.contactProfile.tierSelf")
        case "receive_work": L("p.contactProfile.tierCloneWork")
        default: L("p.contactProfile.tierClone")
        }
    }

    /// The small line under each tier in its menu (the phone's clone.tier*Note).
    static func tierNote(_ t: String, _ name: String) -> String {
        switch t {
        case "me": L("p.tp.clone.tierMeNote %@", name)
        case "receive_work": L("p.tp.clone.tierWorkNote %@", name)
        default: L("p.tp.clone.tierReceiveNote %@", name)
        }
    }
}

/// One line of a conversation (`people.thread`).
/// One move between the tiers (the phone's `tierLog.ts` TierMove).
struct TierMove: Equatable, Sendable {
    var at: Double
    var from: String
    var to: String
}

struct ChatLine: Equatable, Identifiable, Sendable {
    var id: String
    var who: String
    var kind: String
    var text: String?
    var at: Double
    var files: [ChatFile]
    var state: String?
    var canRetract = false
    var askId: String?
    var card: JSON

    init(_ j: JSON) {
        id = j["id"].string ?? UUID().uuidString
        who = j["who"].string ?? "them"
        kind = j["kind"].string ?? "other"
        text = j["text"].string
        at = j["at"].double ?? 0
        files = j["files"].array.map(ChatFile.init)
        state = j["state"].string
        canRetract = j["can_retract"].bool ?? false
        askId = j["ask_id"].string
        card = j["card"]
    }

    /// A grey line only I see, in the middle (a tier move).
    init(note text: String, at: Double) {
        id = "tier-\(Int(at))"
        who = "note"
        kind = "note"
        self.text = text
        self.at = at
        files = []
        card = .null
    }

    var mine: Bool { who == "me" || who == "my_clone" }
    var byClone: Bool { who == "my_clone" || who == "their_clone" }
}

struct ChatFile: Equatable, Sendable {
    var name: String
    var mime: String
    var size: Int
    var thumb: String?
    var path: String?
    var expired = false
    init(_ j: JSON) {
        name = j["name"].string ?? ""
        mime = j["mime"].string ?? ""
        size = j["size"].int ?? 0
        thumb = j["thumb"].string
        path = j["path"].string
        expired = j["expired"].bool ?? false
    }
    var picture: Bool { mime.hasPrefix("image/") }
}

/// What the conversation page shows between lines: a time line when 5 minutes or more passed (the
/// phone's `chatView.ts` rule), and who said it (a clone's lines carry "Your clone" or "{name}'s clone").
enum ChatView {
    static let gap: Double = 5 * 60_000

    enum Item: Equatable, Identifiable {
        case time(Double)
        case line(ChatLine)
        var id: String {
            switch self {
            case .time(let t): "t\(Int(t))"
            case .line(let l): l.id
            }
        }
    }

    static func items(_ lines: [ChatLine]) -> [Item] {
        var out: [Item] = []
        var last: Double?
        for l in lines {
            if last.map({ l.at - $0 >= gap }) ?? true { out.append(.time(l.at)) }
            out.append(.line(l))
            last = l.at
        }
        return out
    }

    /// The tier moves put in among the lines by time (the phone's `withTierLines`, tierLog.ts): moved
    /// back and forth with nobody saying anything in between keeps only where it ended; ended where it
    /// began keeps nothing. `more`: older lines are still to come, so moves before the first line wait.
    static func withTierLines(_ lines: [ChatLine], _ log: [TierMove], more: Bool) -> [ChatLine] {
        guard !log.isEmpty else { return lines }
        let from = more ? lines.first?.at ?? 0 : 0
        var net: [TierMove] = []
        for x in log.sorted(by: { $0.at < $1.at }) {
            if let last = net.last, !lines.contains(where: { $0.at > last.at && $0.at <= x.at }) {
                net[net.count - 1] = TierMove(at: x.at, from: last.from, to: x.to)
            } else {
                net.append(x)
            }
        }
        let add = net.filter { $0.from != $0.to && $0.at >= from }.map { ChatLine(note: moveWords($0), at: $0.at) }
        return add.isEmpty ? lines : (lines + add).sorted { $0.at < $1.at }
    }

    static func moveWords(_ m: TierMove) -> String {
        let k = m.to == "me" ? "movedMe" : m.from == "me" ? (m.to == "receive" ? "movedOn" : "movedOnWork") : m.to == "receive" ? "movedReceive" : "movedWork"
        return L("p.tp.clone." + k)
    }

    /// The time line's words: "Today 14:20", "Yesterday 21:40", "Dec 1 9:00".
    static func timeWords(_ ms: Double) -> String { Fmt.dayTime(Date(timeIntervalSince1970: ms / 1000)) }

    /// The grey line over a clone's words.
    static func cloneLabel(_ l: ChatLine, name: String) -> String? {
        switch l.who {
        case "my_clone": L("p.contactChat.yourClone")
        case "their_clone": L("p.contactChat.theirClone %@", name)
        default: nil
        }
    }

    /// The words under one of my sentences, when it is not simply sent.
    /// `stuck`: they can no longer get anything from me: "Not sent" grey, nothing to retry.
    static func stateWords(_ l: ChatLine, name: String, stuck: Bool = false) -> (String, bad: Bool)? {
        switch l.state {
        case "failed" where stuck, "unreachable" where stuck: (L("p.contactChat.notDelivered"), false)
        case "failed": (L("p.contactChat.failed"), true)
        case "unreachable": (L("p.contactChat.cantReach %@", name), true)
        case "update": (L("p.contactChat.needsUpdate %@", name), true)
        case "sending", "uploading": nil
        default: nil
        }
    }
}
