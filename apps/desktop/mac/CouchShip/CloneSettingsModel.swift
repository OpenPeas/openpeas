// “Your clone” in Settings, once it is awake: what the page reads from the state beyond the waking's own (`CloneState`), and
// how a change goes: it shows at once, is sent, and “Saved” is said under it; refused, it goes back and says why.

import AppKit
import Foundation
import Observation
import SwiftUI

/// Someone it remembers.
struct ClonePerson: Equatable, Identifiable {
    struct Fact: Equatable, Identifiable { let id: String; let text: String }
    let id: String
    let name: String
    /// They gave a name.
    let named: Bool
    /// From the web page, not a contact.
    let web: Bool
    let last: Date?
    let facts: [Fact]
    /// “Don’t alert me when they write”, set by the person themselves.
    let muted: Bool
    /// A contact's account (none for the web): “Talk to {name}”.
    let peer: String?

    init(_ j: JSON) {
        id = j["visitor_ref"].string ?? ""
        let n = j["name"].string ?? ""
        name = n.isEmpty ? L("cset.noName") : n
        named = !n.isEmpty
        web = j["via"].string != "app"
        last = ISO.date(j["last_seen_at"].string)
        facts = j["remembered"].array.map { Fact(id: $0["fact_id"].string ?? "", text: $0["text"].string ?? "") }
        muted = j["muted"].bool ?? false
        peer = j["peer"].string
    }
}

/// A page it made for someone.
struct CloneMade: Equatable, Identifiable {
    let id: String
    let title: String
    let who: String
    let url: URL?
    let expires: Date?
    /// Only its picture is shown: `reported`, `paused`.
    let shotWhy: String?
    let hasShot: Bool

    init(_ j: JSON) {
        id = j["page_id"].string ?? ""
        title = j["title"].string ?? ""
        who = j["for"].string ?? ""
        // Opened in the browser: nothing but a page.
        url = j["url"].string.flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil }
        expires = ISO.date(j["expires_at"].string)
        shotWhy = j["view"].string == "shot" ? j["shot_why"].string ?? "paused" : nil
        hasShot = j["has_shot"].bool ?? false
    }

    /// “29 days left”: the days left, today's counted.
    func left(_ now: Date = Date()) -> String? {
        expires.map { L("cset.daysLeft %lld", max(0, Int((($0.timeIntervalSince(now)) / 86_400).rounded(.up)))) }
    }
}

/// A question of “Quiz”.
struct CloneQuiz: Equatable, Identifiable {
    let id: String
    let text: String
    let options: [String]
    let answer: Int?
    let fact: String
    let on: Bool
    /// False: not looked at yet, so nobody is asked it.
    let seen: Bool

    init(_ j: JSON) {
        id = j["quiz_id"].string ?? ""
        // The question itself is ours, in whichever language it was made.
        text = j["text_key"].string == "quiz.which" ? L("cset.quizAsk") : j["text"].string ?? ""
        options = j["options"].array.compactMap(\.string)
        answer = j["answer"].int
        fact = j["fact"].string ?? ""
        on = j["on"].bool ?? true
        seen = j["seen"].bool ?? true
    }
}

/// What the person said it may answer like this from now on (“Answer all like this”).
struct CloneLearned: Equatable, Identifiable {
    let id: String
    let question: String
    let answer: String
    init(_ j: JSON) {
        id = j["learned_id"].string ?? ""
        question = j["question"].string ?? ""
        answer = j["answer"].string ?? ""
    }
}

struct CloneSettings: Equatable {
    struct Price: Equatable { let item: String; let price: String }
    /// “Write-ups by your rules”: what it makes by his own rules.
    struct Rule: Hashable { var name: String; var text: String }
    let address: String?
    /// “One-line intro”, and one to take when there is none yet: the first that fits as it is written here.
    let oneLiner: String
    let idea: String?
    static let oneLinerMost = 60
    /// What the service would not take of the settings: `one_liner`, `name`, …
    let notSent: [String]
    /// The computer it lives on, when that is not this one.
    let homeName: String?
    /// Nil: this core does not know them.
    let rules: [Rule]?
    let chitchat: Bool
    let job: String?
    let judges: Bool
    let does: [String: Bool]
    let custom: [String]
    /// Those of his own that are ours, in the app's language, by what the core has.
    let customSaid: [String: String]
    let prices: [Price]
    let skills: [String: Bool]
    let perVisitor: Int
    let perDay: Int
    let approval: Bool
    let visitorLimit: Int?
    let totalLimit: Int?
    let people: [ClonePerson]
    let pages: [CloneMade]
    let quiz: [CloneQuiz]
    let learned: [CloneLearned]
    let reach: [String: Int]
    /// The service's own switch for making things: `on`, `off`, `screenshot_only`.
    let builds: String

    @MainActor init(_ store: StateStore) { self.init(store.clone.clone) }

    init(_ c: JSON) {
        address = c["address"].string
        oneLiner = c["one_liner"].string ?? ""
        idea = c["one_liner_ideas"].array.lazy.map { i in Self.bare(CloneWords.say(i["key"].string, i["text"].string ?? "", CloneWords.args(i["args"]))) }
            .first { !$0.isEmpty && CloneText.fits($0, Self.oneLinerMost) }
        notSent = c["not_sent"].array.compactMap(\.string)
        homeName = c["home_name"].string
        rules = c["rules"].isNull ? nil : c["rules"].array.map { Rule(name: $0["name"].string ?? "", text: $0["text"].string ?? "") }
        chitchat = c["chitchat"].bool ?? true
        job = c["pro"]["job"].string
        judges = c["pro"]["on"].bool ?? false
        let d = c["do"], k = c["skills"]
        does = ["answer": d["answer"].bool ?? true, "send_materials": d["send_materials"].bool ?? true, "quote": d["quote"].bool ?? true,
                "follow_up": d["follow_up"].bool ?? false, "accept_files": d["accept_files"].bool ?? true]
        custom = d["custom"].array.compactMap(\.string)
        let set = c["setup"]["page"]["work"]["sets"].array.first { $0["field"].string == "do" } ?? .null
        customSaid = set["args"].array.reduce(into: [:]) { $0[$1["text"].string ?? ""] = CloneWord($1).shown }
        prices = c["prices"].array.map { Price(item: $0["item"].string ?? "", price: $0["price"].string ?? "") }
        skills = Dictionary(uniqueKeysWithValues: ["game", "page", "intro", "quiz"].map { ($0, k[$0].bool ?? true) })
        perVisitor = c["build_per_visitor"].int ?? 3
        perDay = c["build_daily_limit"].int ?? 20
        approval = c["approval_required"].bool ?? true
        visitorLimit = c["visitor_daily_limit"].int
        totalLimit = c["total_daily_limit"].int
        people = c["people"].array.map(ClonePerson.init)
        pages = c["pages"].array.map(CloneMade.init)
        quiz = c["quiz"].array.map(CloneQuiz.init)
        learned = c["learned"].array.map(CloneLearned.init)
        reach = ["all", "app", "web"].reduce(into: [:]) { $0[$1] = c["reach"][$1].int ?? 0 }
        builds = c["builds"].string ?? "on"
    }

    /// On its own a line has no full stop.
    static func bare(_ s: String) -> String { s.trimmingCharacters(in: CharacterSet(charactersIn: "。.").union(.whitespaces)) }

    /// The list as the person wrote it, a line each.
    var priceText: String { prices.map { $0.price.isEmpty ? $0.item : $0.item + L("cset.priceColon") + $0.price }.joined(separator: "\n") }

    /// What a menu offers, with what is set now in its place when it is none of them; `nil` (Any) last.
    static func choices(_ some: [Int], now: Int?, free: Bool = false) -> [Int?] {
        let all = Set(some).union(now.map { [$0] } ?? []).sorted()
        return all.map(Optional.some) + (free ? [nil] : [])
    }
}

/// The page's changes on their way. One at a time for each thing, and each thing on its own.
@MainActor
@Observable
final class CloneEdit {
    @ObservationIgnored let flow: CloneFlow
    /// What was set here, shown until the state has it.
    private(set) var here: [String: AnyHashable] = [:]
    /// Where “Saved” is said, for a moment.
    private(set) var done: String?
    /// What went wrong, and where.
    var problem: (at: String, text: String)?
    /// What the state has of each, as it was drawn last.
    @ObservationIgnored private var has: [String: AnyHashable] = [:]
    @ObservationIgnored private var turn: [String: Int] = [:]
    @ObservationIgnored private var saying: Task<Void, Never>?
    /// What was set here stays at least so long after it was taken (a state from just before may still come), and no longer
    /// than `most` though the state never says the same (it was changed elsewhere).
    @ObservationIgnored var least: Duration = .seconds(1.5)
    @ObservationIgnored var most: Duration = .seconds(8)

    init(_ store: StateStore) { flow = CloneFlow(store) }

    func on(_ key: String, _ now: Bool) -> Bool { value(key, now) }
    func value<T: Hashable>(_ key: String, _ now: T) -> T {
        has[key] = AnyHashable(now)
        return here[key] as? T ?? now
    }

    /// `what` goes to the core; `shown` is how `key` looks from now on. `clone.settings.set` unless said otherwise.
    func set(_ key: String, _ what: [String: Any], shown: AnyHashable? = nil, type: String = "clone.settings.set", timeout: Double = 30, then: @escaping @MainActor (CloneReply) -> Void = { _ in }) {
        let n = (turn[key] ?? 0) + 1
        turn[key] = n
        if problem?.at == key { problem = nil }
        if let shown { here[key] = shown }
        Task {
            let r = await flow.send(type, what, timeout: timeout)
            // Changed again meanwhile: the later one says how it went.
            guard turn[key] == n else { return then(r) }
            if r.ok { say(key) } else {
                withAnimation(Motion.move) {
                    here[key] = nil
                    problem = (key, r.text ?? L("clone.err.failed"))
                }
            }
            then(r)
            guard r.ok, let shown else { return }
            // Until the state says the same of this very thing: any other news would bring back what it was for a moment.
            let end = ContinuousClock.now + most
            try? await Task.sleep(for: least)
            while turn[key] == n, has[key] != shown, ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(60)) }
            if turn[key] == n { here[key] = nil }
        }
    }

    /// “Saved” for what went another way than `set`.
    func say(_ key: String) {
        saying?.cancel()
        withAnimation(Motion.move) { done = key }
        saying = Task {
            try? await Task.sleep(for: .seconds(1.6))
            if !Task.isCancelled { withAnimation(Motion.move) { done = nil } }
        }
    }

    /// Pictures: how it looks after a change, and after one that failed.
    func pose(done d: String? = nil, problem p: (at: String, text: String)? = nil) {
        done = d
        problem = p
    }
}

/// The files and pages it answers from, with what is on its way there. The whole list goes every time (what is not on it
/// is taken off), so one change at a time.
@MainActor
@Observable
final class CloneShelf {
    typealias Row = [String: Any]
    @ObservationIgnored private let flow: CloneFlow
    /// `clone.setup.set` while waking, `clone.settings.set` after.
    @ObservationIgnored private let type: String
    /// Being read: files by name, pages by address.
    private(set) var reading: [String] = []
    /// “Can be sent” turned here, until the state says the same.
    private(set) var sends: [String: Bool] = [:]
    private(set) var again: String?
    /// Why something was not taken: said until he does something else here, not until something else goes well.
    var problem: String?
    @ObservationIgnored private var last: Task<Void, Never>?
    /// The list as the core kept it last: the next change goes by it until the state has it too (what was just added would be
    /// taken off again).
    @ObservationIgnored private var given: (list: [Row], at: ContinuousClock.Instant)?
    @ObservationIgnored var most: Duration = .seconds(8)

    init(_ flow: CloneFlow, type: String) {
        self.flow = flow
        self.type = type
    }

    func sends(_ f: CloneFile) -> Bool { sends[f.path] ?? f.canSend }
    func settle(_ files: [CloneFile]) { sends = sends.filter { p, on in files.contains { $0.path == p && $0.canSend != on } } }

    func let_(_ f: CloneFile, go: Bool) {
        sends[f.path] = go
        problem = nil
        queue { [self] in
            guard let no = await hand({ $0 }) else { return }
            // This one alone goes back; what else was turned meanwhile waits for its own turn.
            sends[f.path] = nil
            problem = no
        }
    }

    func off(_ f: CloneFile) {
        problem = nil
        queue { [self] in if let no = await hand({ $0.filter { $0["path"] as? String != f.path } }) { problem = no } }
    }

    /// “Read it again”.
    func again(_ f: CloneFile) {
        guard again == nil else { return }
        again = f.path
        problem = nil
        queue { [self] in
            let no = await hand(timeout: 60) { $0.map { m in
                guard m["path"] as? String == f.path else { return m }
                return m.merging(["again": true]) { _, b in b }
            } }
            withAnimation(Motion.move) {
                again = nil
                if let no { problem = no }
            }
        }
    }

    /// What was dropped or picked together, files and addresses: each goes by itself, so that one that is not taken does not
    /// keep the others out; which were not, and why, is said once at the end.
    func add(_ urls: [URL]) {
        let have = CloneState(flow.store).files
        let new = urls.filter { u in !have.contains { $0.path == (u.isFileURL ? u.path : u.absoluteString) } }
        guard !new.isEmpty else { return }
        let name = { (u: URL) in u.isFileURL ? u.lastPathComponent : u.absoluteString }
        reading += new.map(name)
        problem = nil
        queue { [self] in
            var no: [(String, String)] = []
            for u in new {
                let why: String?
                if u.isFileURL {
                    var m: Row = ["path": u.path, "can_send": false]
                    // The core can't read a PDF: its words are taken out here.
                    if ClonePDF.isOne(u), let t = await ClonePDF.words(u) { m["text"] = t }
                    why = await hand { $0 + [m] }
                } else if let at = Self.address(u.absoluteString) {
                    why = await hand(timeout: 60) { $0 + [["path": at, "can_send": false]] }
                } else { why = L("clone.err.address") }
                withAnimation(Motion.move) { drop(name(u)) }
                if let why { no.append((name(u), why)) }
            }
            guard !no.isEmpty else { return }
            withAnimation(Motion.move) {
                problem = new.count == 1 ? no[0].1 : ([L("clone.filesNot %lld", no.count)] + no.map { L("clone.fileNot %@ %@", $0.0, $0.1) }).joined(separator: "\n")
            }
        }
    }

    /// A page, by its address; `ok` when it was read (the box is emptied then).
    func add(page typed: String, ok: @escaping @MainActor () -> Void) {
        problem = nil
        guard let at = Self.address(typed) else { problem = L("clone.err.address"); return }
        guard !CloneState(flow.store).files.contains(where: { $0.path == at }), !reading.contains(at) else { return ok() }
        reading.append(at)
        queue { [self] in
            let no = await hand(timeout: 60) { $0 + [["path": at, "can_send": false]] }
            withAnimation(Motion.move) {
                drop(at)
                if let no { problem = no }
            }
            if no == nil { ok() }
        }
    }

    /// As typed or pasted, with the `https://` nobody writes.
    nonisolated static func address(_ typed: String) -> String? {
        let t = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !t.contains(where: \.isWhitespace) else { return nil }
        let s = t.contains("://") ? t : "https://" + t
        guard let u = URL(string: s), u.scheme?.lowercased() == "https", let h = u.host(), h.contains(".") else { return nil }
        return s
    }

    private func drop(_ name: String) { if let i = reading.firstIndex(of: name) { reading.remove(at: i) } }

    private func queue(_ what: @escaping @MainActor () async -> Void) {
        let before = last
        last = Task {
            await before?.value
            await what()
        }
    }

    /// The list as the core has it now, with what was turned here.
    private var now: [Row] {
        let state = CloneState(flow.store).files.map { ["path": $0.path, "can_send": $0.canSend] as Row }
        let same = { (a: [Row], b: [Row]) in a.count == b.count && zip(a, b).allSatisfy { $0["path"] as? String == $1["path"] as? String && $0["can_send"] as? Bool == $1["can_send"] as? Bool } }
        if let g = given, same(g.list, state) || g.at.duration(to: .now) > most { given = nil }
        return (given?.list ?? state).map { m in
            guard let p = m["path"] as? String, let on = sends[p] else { return m }
            return m.merging(["can_send": on]) { _, b in b }
        }
    }

    /// The list, changed and handed over; why not, when it was not taken.
    private func hand(timeout: Double = 30, _ change: ([Row]) -> [Row]) async -> String? {
        let list = change(now)
        let r = await flow.send(type, ["materials": list], timeout: timeout)
        guard r.ok else { return r.text ?? L("clone.err.failed") }
        let kept = r.whole["materials"] as? [Row] ?? list
        given = (kept.map { ["path": $0["path"] ?? "", "can_send": $0["can_send"] ?? false] }, .now)
        return nil
    }

    /// Pictures: a page on its way, or why it did not come.
    func pose(reading r: [String] = [], problem p: String? = nil) {
        reading = r
        problem = p
    }
}

/// Words as the core and the server count and keep them.
enum CloneText {
    /// The server counts as JavaScript does: most emoji are two.
    static func fits(_ t: String, _ most: Int) -> Bool { t.utf16.count <= most }
    /// Cut to that, no letter in half.
    static func cut(_ t: String, _ most: Int) -> String {
        guard !fits(t, most) else { return t }
        var out = "", n = 0
        for c in t {
            n += String(c).utf16.count
            if n > most { break }
            out.append(c)
        }
        return out
    }
    /// On one line: tabs and line breaks are spaces, as the core keeps it.
    static func oneLine(_ t: String) -> String {
        t.split { c in c.isWhitespace || c.unicodeScalars.allSatisfy { CharacterSet.controlCharacters.contains($0) } }.joined(separator: " ")
    }
}

/// Tells the core which language this Mac is in, once for each time it is another than the core has: what the clone says to
/// its person in fixed words (the cards, the records) is in it from then on.
@MainActor
enum CloneTongue {
    private static var told: String?
    static func check(_ store: StateStore) {
        guard let has = store.clone.clone["lang"].string, !has.isEmpty else { return }
        let mine = AppLanguage.match(Bundle.main.preferredLocalizations), short = { (t: String) in t.prefix(2).lowercased() }
        guard short(has) != short(mine) else { told = nil; return }
        guard told != mine else { return }
        told = mine
        Task { if await !CloneFlow(store).send("clone.settings.set", ["lang": mine]).ok { told = nil } }
    }
}
